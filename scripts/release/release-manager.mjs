#!/usr/bin/env node
/**
 * Deterministic release derivation and preparation for d.o.EPUB Studio.
 *
 * `next` is hermetic: it reads the reachable tag history and VERSION only.
 * A caller may pass `--published` to distinguish an unfinished previous
 * GitHub Release from an absent network observation. The automation workflow
 * is responsible for resolving that fact through release-identity.mjs.
 *
 * Usage:
 *   node scripts/release/release-manager.mjs status
 *   node scripts/release/release-manager.mjs next --format json [--published v0.3.0]
 *   node scripts/release/release-manager.mjs eligible 3 minor [--force]
 *   node scripts/release/release-manager.mjs prepare 0.4.0 --published v0.3.0
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readGitCommits, renderReleaseSection } from './generate-changelog.mjs';

const DEFAULT_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const VERSION_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const TAG_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
const RELEASE_THRESHOLD = 3;
const BUMPS = new Set(['major', 'minor', 'patch']);

function runGit(repoRoot, args) {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'])
    delete env[key];
  try {
    return execFileSync('git', ['-C', repoRoot, ...args], {
      encoding: 'utf8',
      env,
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trimEnd();
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    throw new Error(`git ${args.join(' ')} failed in ${repoRoot}: ${detail}`, { cause: error });
  }
}

export function parseVersion(value, source = 'version') {
  const match = String(value).trim().match(VERSION_RE);
  if (!match)
    throw new Error(
      `${source} must be a plain MAJOR.MINOR.PATCH version; got ${JSON.stringify(value)}`,
    );
  return match.slice(1).map(Number);
}

export function compareVersions(left, right) {
  const a = Array.isArray(left) ? left : parseVersion(left);
  const b = Array.isArray(right) ? right : parseVersion(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] < b[index] ? -1 : 1;
  }
  return 0;
}

function versionFromTag(tag) {
  const match = tag.match(TAG_RE);
  if (!match) return null;
  return match.slice(1).map(Number);
}

function sortedReleaseTags(tags) {
  return tags
    .filter((tag) => TAG_RE.test(tag))
    .sort((left, right) => compareVersions(versionFromTag(right), versionFromTag(left)));
}

export function classifyReleaseCommits(commits) {
  const result = {
    breaking: false,
    feature: false,
    fix: false,
    nonconventional: false,
    release_worthy: 0,
  };

  for (const commit of commits) {
    const subject = (commit.subject || '').trim();
    if (!subject || /^Merge (pull request|branch) /i.test(subject)) continue;
    const match = subject.match(/^([a-z]+)(?:\([^)]*\))?(!)?:\s+/i);
    const type = match?.[1]?.toLowerCase() || '';
    const breaking =
      Boolean(match?.[2]) || /(?:^|\n)BREAKING[- ]CHANGE:\s*\S/im.test(commit.body || '');
    const feature = type === 'feat';
    const fix = type === 'fix' || type === 'perf';
    const conventional = Boolean(match);

    result.breaking ||= breaking;
    result.feature ||= feature;
    result.fix ||= fix;
    result.nonconventional ||= !conventional;
    if (breaking || feature || fix || !conventional) result.release_worthy += 1;
  }
  return result;
}

export function deriveBump(currentVersion, classified) {
  const [major, minor] = parseVersion(currentVersion);
  if (classified.release_worthy === 0) return 'none';
  if (major === 0 && minor === 0) return 'patch';
  if (classified.breaking) return major === 0 ? 'minor' : 'major';
  if (classified.feature) return 'minor';
  return 'patch';
}

export function nextVersion(currentVersion, bump) {
  const [major, minor, patch] = parseVersion(currentVersion);
  switch (bump) {
    case 'major':
      return `${major + 1}.0.0`;
    case 'minor':
      return `${major}.${minor + 1}.0`;
    case 'patch':
      return `${major}.${minor}.${patch + 1}`;
    default:
      return currentVersion;
  }
}

export function deriveRelease({
  repoRoot = DEFAULT_ROOT,
  ref = 'HEAD',
  published = [],
  publishedKnown = false,
} = {}) {
  const root = resolve(repoRoot);
  const head = runGit(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
  const current = readVersionAt(root, head);
  const reachableTags = sortedReleaseTags(
    runGit(root, ['tag', '--merged', head, '--list', 'v[0-9]*']).split('\n'),
  );
  const allTags = new Set(runGit(root, ['tag', '--list', 'v[0-9]*']).split('\n').filter(Boolean));
  const basis = reachableTags[0] || 'none';
  const basisVersion = basis === 'none' ? null : versionFromTag(basis);
  const currentTag = `v${current}`;

  if (basisVersion && compareVersions(current, basisVersion) < 0) {
    throw new Error(
      `VERSION ${current} is behind reachable release tag ${basis}; refusing to derive a release`,
    );
  }
  if (allTags.has(currentTag) && basis !== currentTag) {
    throw new Error(
      `tag ${currentTag} exists but is not reachable from ${head}; refusing to derive a release`,
    );
  }

  const range = basis === 'none' ? head : `${basis}..${head}`;
  const commits = readGitCommits({
    repoRoot: root,
    fromRef: basis === 'none' ? undefined : basis,
    toRef: head,
  });
  const classified = classifyReleaseCommits(commits);
  const commitCount = Number(runGit(root, ['rev-list', '--count', range]));
  const result = {
    basis,
    breaking: classified.breaking,
    commits: commitCount,
    current,
    feature: classified.feature,
    fix: classified.fix,
    head,
    next: current,
    nonconventional: classified.nonconventional,
    release_worthy: classified.release_worthy,
    bump: 'none',
  };

  if (publishedKnown && basis !== 'none' && !new Set(published).has(basis)) {
    result.bump = 'pending-release';
    result.next = '';
    return result;
  }

  if (!basisVersion || compareVersions(current, basisVersion) > 0) {
    result.bump = 'pending';
    return result;
  }

  result.bump = deriveBump(current, classified);
  result.next = nextVersion(current, result.bump);
  return result;
}

function readVersionAt(repoRoot, commit) {
  const value = runGit(repoRoot, ['show', `${commit}:VERSION`]);
  parseVersion(value, `VERSION at ${commit}`);
  return value.trim();
}

export function isReleaseEligible(releaseWorthyCount, bump, force = false) {
  if (!Number.isInteger(releaseWorthyCount) || releaseWorthyCount < 1 || !BUMPS.has(bump))
    return false;
  return force || releaseWorthyCount >= RELEASE_THRESHOLD;
}

function extractUnreleasedHighlights(body) {
  const highlights = [];
  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^#{2,6}\s/.test(line)) continue;
    if (/^[-*]\s+/.test(line)) {
      highlights.push(line.replace(/^[-*]\s+/, ''));
      continue;
    }
    throw new Error(`Unreleased changelog content must be headings or bullet items; got: ${line}`);
  }
  return highlights;
}

export function buildChangelog(changelog, { version, date, commits }) {
  parseVersion(version, 'release version');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw new Error(`release date must be YYYY-MM-DD; got ${JSON.stringify(date)}`);
  }
  const title = /^# Changelog[ \t]*\r?\n/.exec(changelog);
  if (!title || title.index !== 0) throw new Error('CHANGELOG.md must start with # Changelog');
  const rest = changelog.slice(title[0].length);
  const unreleased = /^\s*## \[Unreleased\][ \t]*\r?\n/.exec(rest);
  if (!unreleased) throw new Error('CHANGELOG.md must have one leading ## [Unreleased] section');
  const bodyStart = title[0].length + unreleased[0].length;
  const afterUnreleased = changelog.slice(bodyStart);
  const nextHeading = /^## \[[^\]]+\]/m.exec(afterUnreleased);
  const body = nextHeading ? afterUnreleased.slice(0, nextHeading.index) : afterUnreleased;
  const history = nextHeading ? afterUnreleased.slice(nextHeading.index).trim() : '';
  const highlights = extractUnreleasedHighlights(body);
  const section = renderReleaseSection({
    version,
    date,
    commits,
    highlights,
    includeMaintenance: true,
  });
  return `${title[0]}\n## [Unreleased]\n\n${section.trimEnd()}${history ? `\n\n${history}` : ''}\n`;
}

export function prepareRelease({
  repoRoot = DEFAULT_ROOT,
  version,
  date = new Date().toISOString().slice(0, 10),
  published = [],
  publishedKnown = false,
}) {
  const root = resolve(repoRoot);
  if (root !== DEFAULT_ROOT)
    throw new Error(
      'prepare only operates on this checkout; use --root for read-only derivation only',
    );
  const state = deriveRelease({ repoRoot: root, published, publishedKnown });
  if (!publishedKnown && state.basis !== 'none') {
    throw new Error(
      `prepare requires verified completion for ${state.basis}; pass --published only after checking its receipt`,
    );
  }
  if (!BUMPS.has(state.bump) || state.next !== version) {
    throw new Error(
      `requested ${version} does not match the derived release ${state.bump} ${state.next}`,
    );
  }
  if (runGit(root, ['status', '--porcelain']).length > 0) {
    throw new Error('prepare requires a clean working tree');
  }

  execFileSync(
    'bash',
    [resolve(root, 'scripts/release/check-version-monotonicity.sh'), version, '--repo', root],
    {
      cwd: root,
      stdio: 'inherit',
    },
  );
  const commits = readGitCommits({
    repoRoot: root,
    fromRef: state.basis === 'none' ? undefined : state.basis,
    toRef: state.head,
  });
  const changelogPath = resolve(root, 'CHANGELOG.md');
  const changelog = readFileSync(changelogPath, 'utf8');
  const updatedChangelog = buildChangelog(changelog, { version, date, commits });
  writeFileSync(changelogPath, updatedChangelog, 'utf8');

  execFileSync('bash', [resolve(root, 'scripts/release/version-propagation.sh'), version], {
    cwd: root,
    stdio: 'inherit',
  });
  execFileSync('bash', [resolve(root, 'scripts/release/check-release-notes.sh'), version], {
    cwd: root,
    stdio: 'inherit',
  });
  return { ...state, version };
}

function formatPlain(result) {
  return [
    `current=${result.current}`,
    `basis=${result.basis}`,
    `commits=${result.commits}`,
    `release_worthy=${result.release_worthy}`,
    `bump=${result.bump}`,
    `next=${result.next}`,
    `breaking=${result.breaking}`,
    `feature=${result.feature}`,
    `fix=${result.fix}`,
    `head=${result.head}`,
  ].join('\n');
}

function usage() {
  return `usage: release-manager.mjs <command> [options]

  status                       print current version, tag basis, and derived bump
  next --format json           emit derivation as JSON
  eligible <count> <bump>      check the three-commit release batch threshold
  prepare <version> --published <tag[,tag]>  prepare after verifying the prior release receipt

options:
  --root <dir>                 repository root for read-only status/next
  --ref <rev>                  revision to inspect (default HEAD)
  --published <tag[,tag]>      tags with a verified completed release; empty means none
  --force                      bypass only the release-worthy commit-count threshold
`;
}

export function main(argv = process.argv.slice(2)) {
  const [command = '', ...args] = argv;
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: true,
    options: {
      root: { type: 'string', default: DEFAULT_ROOT },
      ref: { type: 'string', default: 'HEAD' },
      format: { type: 'string', default: 'plain' },
      published: { type: 'string' },
      force: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help || !command) {
    process.stdout.write(usage());
    return;
  }

  if (command === 'eligible') {
    const count = Number(positionals[0]);
    const bump = positionals[1];
    if (!Number.isInteger(count) || positionals.length !== 2)
      throw new Error('eligible requires <release-worthy-count> <major|minor|patch>');
    process.stdout.write(`${isReleaseEligible(count, bump, values.force)}\n`);
    return;
  }
  if (command === 'prepare') {
    if (positionals.length !== 1) throw new Error('prepare requires one version');
    const publishedKnown = values.published !== undefined;
    const published = publishedKnown
      ? values.published
          .split(',')
          .map((tag) => tag.trim())
          .filter(Boolean)
      : [];
    const result = prepareRelease({
      repoRoot: values.root,
      version: positionals[0],
      published,
      publishedKnown,
    });
    process.stdout.write(`Prepared release ${result.version} from ${result.basis}.\n`);
    return;
  }
  if (command !== 'status' && command !== 'next') throw new Error(`unknown command: ${command}`);
  if (positionals.length > 0) throw new Error(`${command} does not accept positional arguments`);
  if (!['plain', 'json'].includes(values.format)) throw new Error('--format must be plain or json');

  const publishedKnown = values.published !== undefined;
  const published = publishedKnown
    ? values.published
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)
    : [];
  const result = deriveRelease({
    repoRoot: values.root,
    ref: values.ref,
    published,
    publishedKnown,
  });
  process.stdout.write(
    values.format === 'json' ? `${JSON.stringify(result)}\n` : `${formatPlain(result)}\n`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`release-manager: ${error.message}`);
    process.exitCode = 1;
  }
}
