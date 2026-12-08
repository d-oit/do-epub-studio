#!/usr/bin/env node
/**
 * Deterministic conventional-commit changelog generator (#1540 / ADR-1024).
 *
 * Reads git commit history between `<from>` and `<to>`, groups conventional
 * commits into release-note sections compatible with
 * `scripts/release/check-release-notes.sh`, and optionally prepends hand-curated
 * highlights. Zero external binary dependencies.
 *
 * Usage:
 *   node scripts/release/generate-changelog.mjs --version 0.3.0 --from v0.2.0 --to HEAD
 *   node scripts/release/generate-changelog.mjs --version 0.3.0 --from v0.2.0 --highlights-file notes.md
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const CONVENTIONAL_RE = /^([a-z]+)(?:\(([^)]+)\))?(!)?:\s+(.+)$/;
const IGNORE_TYPES = new Set([
  'chore',
  'ci',
  'build',
  'style',
  'test',
  'tests',
  'docs',
  'refactor',
]);

/** Parse a single commit subject + body into a structured conventional-commit entry. */
export function parseConventionalCommit({ hash = '', subject = '', body = '' }) {
  const trimmedSubject = subject.trim();
  if (!trimmedSubject) return null;
  if (/^Merge (pull request|branch) /i.test(trimmedSubject)) return null;
  if (/^chore\(release\):/i.test(trimmedSubject)) return null;

  const match = trimmedSubject.match(CONVENTIONAL_RE);
  if (!match) {
    return null;
  }

  const [, rawType, scope = '', bang = '', rawDescription] = match;
  const type = rawType.toLowerCase();
  const description = rawDescription.trim();
  const breakingFooter = /(?:^|\n)BREAKING[- ]CHANGE:\s*(.+)/i.exec(body);
  const breaking = Boolean(bang) || Boolean(breakingFooter);
  const breakingNote = breakingFooter ? breakingFooter[1].trim() : description;

  return {
    hash: hash.slice(0, 8),
    type,
    scope: scope.trim(),
    description,
    subject: trimmedSubject,
    breaking,
    breakingNote,
  };
}

/** Group parsed commits into release-notes buckets and render a Markdown section. */
export function renderReleaseSection({
  version,
  date,
  commits,
  highlights = [],
  includeMaintenance = false,
}) {
  const cleanVersion = version.replace(/^v/, '');
  const sections = {
    breaking: [],
    security: [],
    features: [],
    fixes: [],
    performance: [],
    maintenance: [],
  };

  const seenSubjects = new Set();
  for (const raw of commits) {
    const subject = (raw.subject || '').trim();
    const parsed = parseConventionalCommit(raw);
    if (!parsed) {
      if (
        !includeMaintenance ||
        !subject ||
        /^Merge (pull request|branch) /i.test(subject) ||
        /^chore\(release\):/i.test(subject)
      ) {
        continue;
      }
      const dedupKey = subject.toLowerCase();
      if (seenSubjects.has(dedupKey)) continue;
      seenSubjects.add(dedupKey);
      sections.maintenance.push(`- ${subject}`);
      continue;
    }
    const dedupKey = parsed.subject.toLowerCase();
    if (seenSubjects.has(dedupKey)) continue;
    seenSubjects.add(dedupKey);

    if (parsed.breaking) {
      const prefix = parsed.scope ? `**${parsed.scope}**: ` : '';
      sections.breaking.push(`- ${prefix}${parsed.breakingNote}`);
    }

    if (parsed.type === 'security' || parsed.scope.toLowerCase() === 'security') {
      sections.security.push(`- ${parsed.subject}`);
    } else if (parsed.type === 'feat') {
      sections.features.push(`- ${parsed.subject}`);
    } else if (parsed.type === 'fix') {
      sections.fixes.push(`- ${parsed.subject}`);
    } else if (parsed.type === 'perf') {
      sections.performance.push(`- ${parsed.subject}`);
    } else if (includeMaintenance && IGNORE_TYPES.has(parsed.type)) {
      sections.maintenance.push(`- ${parsed.subject}`);
    }
  }

  const lines = [`## [${cleanVersion}] - ${date}`, ''];

  const cleanHighlights = highlights.map((h) => h.trim()).filter(Boolean);
  if (cleanHighlights.length > 0) {
    lines.push('### Highlights', '');
    for (const item of cleanHighlights) {
      lines.push(item.startsWith('- ') ? item : `- ${item}`);
    }
    lines.push('');
  }

  lines.push('### Breaking Changes', '');
  if (sections.breaking.length > 0) {
    lines.push(...sections.breaking);
  } else {
    lines.push('None.');
  }
  lines.push('');

  const orderedBuckets = [
    ['Security', sections.security],
    ['Features', sections.features],
    ['Bug Fixes', sections.fixes],
    ['Performance', sections.performance],
    ['Maintenance & Documentation', sections.maintenance],
  ];

  for (const [heading, items] of orderedBuckets) {
    if (items.length === 0) continue;
    lines.push(`### ${heading}`, '');
    lines.push(...items);
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

/** Read raw commits from git log between `fromRef` and `toRef`. */
export function readGitCommits({ repoRoot, fromRef, toRef = 'HEAD' }) {
  const range = fromRef ? `${fromRef}..${toRef}` : toRef;
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'])
    delete env[key];
  const raw = execFileSync(
    'git',
    ['-C', repoRoot, 'log', '--no-merges', '--format=%H%x1f%s%x1f%b%x1e', range],
    { encoding: 'utf8', env, maxBuffer: 32 * 1024 * 1024 },
  );
  return raw
    .split('\x1e')
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [hash = '', subject = '', body = ''] = record.split('\x1f');
      return { hash, subject, body };
    });
}

export function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      version: { type: 'string' },
      from: { type: 'string', default: '' },
      to: { type: 'string', default: 'HEAD' },
      date: { type: 'string', default: new Date().toISOString().slice(0, 10) },
      'highlights-file': { type: 'string', default: '' },
      'include-maintenance': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help || !values.version) {
    console.log(`Conventional-Commit Changelog Generator

Usage:
  node scripts/release/generate-changelog.mjs --version <X.Y.Z> [--from <tag>] [--to HEAD] [--date YYYY-MM-DD] [--highlights-file <path>] [--include-maintenance]
`);
    if (!values.help) process.exitCode = 1;
    return;
  }

  const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const highlights = values['highlights-file']
    ? // eslint-disable-next-line security/detect-non-literal-fs-filename -- explicit operator CLI argument for release highlights file
      readFileSync(resolve(values['highlights-file']), 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
    : [];

  const commits = readGitCommits({
    repoRoot,
    fromRef: values.from || undefined,
    toRef: values.to,
  });

  const markdown = renderReleaseSection({
    version: values.version,
    date: values.date,
    commits,
    highlights,
    includeMaintenance: values['include-maintenance'],
  });
  process.stdout.write(markdown);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
