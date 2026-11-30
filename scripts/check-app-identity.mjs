#!/usr/bin/env node
// scripts/check-app-identity.mjs
// Repo guard for product identity (name + version) per ADR-104.
//
// 1. Reads apps/web/src/config/app-identity.json and asserts that
//    `name` and `shortName` are the canonical strings (d.o.EPUB Studio
//    / d.o.EPUB) — these are the only allowed spellings in source.
// 2. Scans tracked source/docs for any forbidden spellings of the
//    product name. Build artifacts and the canonical source itself
//    are excluded from the scan.
// 3. Asserts VERSION === root package.json `version`.
// 4. Asserts VERSION is >= the highest released version in CHANGELOG.md.
// 5. Asserts all per-package `package.json` `version` fields == VERSION.
//
// Fails CI on any drift. Run via `scripts/quality_gate.sh`.
//
// Usage:  node scripts/check-app-identity.mjs
// Exit:   0 = clean, 1 = drift detected, 2 = missing required file.
/* eslint-disable security/detect-non-literal-fs-filename, security/detect-object-injection */
// The whole point of this script is to walk every file in the repo
// and read its contents — every path and every array index is
// dynamic by design. The walker is bounded by SCAN_EXCLUDE_DIR_PREFIXES
// (skips node_modules, dist, .git, etc.) and SCAN_EXCLUDE_PATHS (the
// canonical source + the guard itself), so untrusted input cannot
// reach the filesystem APIs. Object-injection (lines[i]) is on a
// string array literal that we just split; no user data flows in.

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, relative, join, extname } from 'node:path';
import { listWorkspaceManifestPaths } from './lib/workspace-manifests.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..');

const APP_IDENTITY_PATH = resolve(REPO_ROOT, 'apps/web/src/config/app-identity.json');
const VERSION_PATH = resolve(REPO_ROOT, 'VERSION');
const ROOT_PKG_PATH = resolve(REPO_ROOT, 'package.json');
const CHANGELOG_PATH = resolve(REPO_ROOT, 'CHANGELOG.md');

const CANONICAL_NAME = 'd.o.EPUB Studio';
const CANONICAL_SHORT = 'd.o.EPUB';

// Disallowed forms (case-sensitive). "EPUB Studio" alone, "do EPUB Studio",
// "d.o. ePUB Studio", and the lowercase-e "ePUB" form are all forbidden.
// We must allow the canonical "d.o.EPUB Studio" (preceded by ".") while
// rejecting the bare "EPUB Studio" and other variants.
const FORBIDDEN_PATTERNS = [
  /\bdo EPUB Studio\b/,
  /\bd\.o\. ePUB Studio\b/,
  // Bare "EPUB Studio" — must not be preceded by "." (which is the
  // canonical "d.o.EPUB Studio" form). Negative lookbehind handles that.
  /(?<!\.)EPUB Studio\b/,
];

// Files that legitimately contain the brand name but use the canonical
// form. These are excluded from the scan so the canonical source itself
// is not flagged.
const SCAN_EXCLUDE_PATHS = new Set(
  [
    // Canonical source
    'apps/web/src/config/app-identity.json',
    'apps/web/src/config/app-identity.ts',
    'apps/web/src/i18n/en.ts',
    'apps/web/src/i18n/de.ts',
    'apps/web/src/i18n/fr.ts',
    'apps/web/src/features/auth/LoginPage.tsx',
    // The guard script itself
    'scripts/check-app-identity.mjs',
    // Identity-related plans: ADR-104 enumerates the offenders it
    // resolves, so we exclude it to allow the table to remain
    // historically accurate.
    'plans/104-adr-product-identity-and-version-governance.md',
    'plans/104-goap-production-readiness-gap-closure-2026-06-21.md',
    'plans/104-goap-execution-record-2026-06-22.md',
    // The parity test asserts the forbidden patterns are absent, so
    // it must reference them in some form. Excluding the test
    // preserves the assertion without the guard tripping on it.
    'apps/web/src/__tests__/app-identity-parity.test.tsx',
  ].map((p) => p.split('/').join('/')),
);

// Directory prefixes excluded from the scan.
// Note: checks are done against relative paths, so entries that appear
// at any nesting level (e.g. node_modules) must include a leading path
// segment to match deeply. Simpler entries match only at repo root.
const SCAN_EXCLUDE_DIR_PREFIXES = [
  '.claude/worktrees/', // gitignored agent worktrees (see .gitignore); not part of the repo tree — CI checkouts have no such dir
  '.git/',
  '.turbo/',
  'apps/web/dist/',
  'coverage/',
  'node_modules/',
  'plans/archive/',
  'playwright-report/',
  'reports/',
  'scripts/__tests__/',
  'storybook-static/',
  'test-results/',
];

// File extensions scanned.
const SCAN_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.json',
  '.md',
  '.html',
  '.yml',
  '.yaml',
  '.css',
]);

let failed = 0;
const errors = [];

function err(file, msg) {
  failed += 1;
  errors.push(`${file}: ${msg}`);
}

function readText(path) {
  return readFileSync(path, 'utf8');
}

function fileExists(path) {
  return existsSync(path);
}

function requireFile(path, label) {
  if (!fileExists(path)) {
    err(label, 'required file missing');
    process.exit(2);
  }
  return readText(path);
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const rel = relative(REPO_ROOT, full).split('\\').join('/');
    if (
      SCAN_EXCLUDE_DIR_PREFIXES.some(
        (p) => rel === p.slice(0, -1) || rel.startsWith(p) || rel.includes(`/${p}`),
      )
    ) {
      continue;
    }
    if (SCAN_EXCLUDE_PATHS.has(rel)) {
      continue;
    }
    let stat;
    try {
      stat = statSync(full);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      walk(full, out);
    } else if (stat.isFile() && SCAN_EXTENSIONS.has(extname(full))) {
      out.push(rel);
    }
  }
  return out;
}

function readTextSafe(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return '';
  }
}

function getCanonicalIdentity() {
  const raw = requireFile(APP_IDENTITY_PATH, 'app-identity.json');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    err('app-identity.json', `not valid JSON: ${e.message}`);
    process.exit(2);
  }
  return parsed;
}

function assertCanonicalIdentity(identity) {
  if (identity.name !== CANONICAL_NAME) {
    err('app-identity.json', `name must be "${CANONICAL_NAME}" (got "${identity.name}")`);
  }
  if (identity.shortName !== CANONICAL_SHORT) {
    err(
      'app-identity.json',
      `shortName must be "${CANONICAL_SHORT}" (got "${identity.shortName}")`,
    );
  }
}

function assertNoForbiddenSpellings(files) {
  for (const rel of files) {
    const text = readTextSafe(resolve(REPO_ROOT, rel));
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const pattern of FORBIDDEN_PATTERNS) {
        const match = line.match(pattern);
        if (match) {
          err(
            rel,
            `forbidden product name spelling "${match[0]}" (ADR-104) at line ${i + 1}: ${line.trim()}`,
          );
        }
      }
    }
  }
}

export function parseVersion(raw) {
  const m = raw.trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    raw: `${m[1]}.${m[2]}.${m[3]}`,
  };
}

export function cmpSemver(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
}

export function getHighestReachableTagVersion(repoRoot = REPO_ROOT) {
  try {
    const out = execFileSync(
      'git',
      ['-C', repoRoot, 'tag', '--merged', 'HEAD', '--list', 'v[0-9]*.[0-9]*.[0-9]*'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let highest = null;
    for (const line of out.split('\n')) {
      const trimmed = line.trim();
      if (!/^v\d+\.\d+\.\d+$/.test(trimmed)) continue;
      const parsed = parseVersion(trimmed.slice(1));
      if (parsed && (!highest || cmpSemver(parsed, highest) > 0)) {
        highest = parsed;
      }
    }
    return highest;
  } catch {
    return null;
  }
}

function getHighestReleasedVersion(changelogText) {
  // Released versions appear as `## [X.Y.Z] - YYYY-MM-DD`. `[Unreleased]`
  // and anything inside `[ ... ]` without a leading `##` is ignored.
  const headings = changelogText.match(/^##\s*\[(\d+\.\d+\.\d+)\][^\n]*$/gm) || [];
  let highest = null;
  for (const heading of headings) {
    const m = heading.match(/^##\s*\[(\d+\.\d+\.\d+)\]/);
    if (!m) continue;
    const parsed = parseVersion(m[1]);
    if (parsed && (!highest || cmpSemver(parsed, highest) > 0)) {
      highest = parsed;
    }
  }
  return highest;
}

function assertVersionParity(version) {
  const rootPkg = JSON.parse(requireFile(ROOT_PKG_PATH, 'root package.json'));
  if (rootPkg.version !== version.raw) {
    err('package.json', `root version "${rootPkg.version}" must equal VERSION "${version.raw}"`);
  }
}

function assertPerPackageVersions(version) {
  for (const manifestPath of listWorkspaceManifestPaths(REPO_ROOT).slice(1)) {
    const pkgPath = resolve(REPO_ROOT, manifestPath);
    const pkg = JSON.parse(readText(pkgPath));
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg)) {
      err(manifestPath, 'manifest must contain a JSON object');
      continue;
    }
    if (pkg.version !== version.raw) {
      err(
        relative(REPO_ROOT, pkgPath).split('\\').join('/'),
        `version "${pkg.version}" must equal VERSION "${version.raw}"`,
      );
    }
  }
}

function assertVersionAtLeastReleased(version) {
  if (!fileExists(CHANGELOG_PATH)) {
    err('CHANGELOG.md', 'required file missing');
    return;
  }
  const highest = getHighestReleasedVersion(readText(CHANGELOG_PATH));
  if (highest && cmpSemver(version, highest) < 0) {
    err(
      'VERSION',
      `VERSION "${version.raw}" is less than highest released changelog version "${highest.raw}" (ADR-104)`,
    );
  }
}

function assertVersionAtLeastReachableTag(version) {
  const highestTag = getHighestReachableTagVersion(REPO_ROOT);
  if (highestTag && cmpSemver(version, highestTag) < 0) {
    err(
      'VERSION',
      `VERSION "${version.raw}" is less than latest reachable git tag "v${highestTag.raw}" (ADR-1024)`,
    );
  }
}

function main() {
  const identity = getCanonicalIdentity();
  assertCanonicalIdentity(identity);

  const files = walk(REPO_ROOT);
  assertNoForbiddenSpellings(files);

  const versionRaw = requireFile(VERSION_PATH, 'VERSION');
  const version = parseVersion(versionRaw);
  if (!version) {
    err('VERSION', `not a valid semver string: "${versionRaw}"`);
  } else {
    assertVersionParity(version);
    assertPerPackageVersions(version);
    assertVersionAtLeastReleased(version);
    assertVersionAtLeastReachableTag(version);
  }

  if (failed > 0) {
    console.error('✗ App identity / version drift detected (ADR-104 / ADR-1024):');
    for (const line of errors) console.error(`  ${line}`);
    process.exit(1);
  }

  console.log(`✓ App identity and version governance clean (ADR-104 / ADR-1024).`);
  console.log(`  Canonical name:   ${identity.name} (${identity.shortName})`);
  console.log(`  VERSION:          ${version?.raw ?? '(invalid)'}`);
  console.log(`  Files scanned:    ${files.length}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
