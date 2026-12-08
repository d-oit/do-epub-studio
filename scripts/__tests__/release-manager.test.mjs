import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildChangelog,
  compareVersions,
  deriveBump,
  deriveRelease,
  isReleaseEligible,
} from '../release/release-manager.mjs';

const checkReleaseNotesPath = resolve('scripts/release/check-release-notes.sh');

function runGit(root, ...args) {
  const env = { ...process.env };
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR'])
    delete env[key];
  return execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function createRepo(version = '0.3.0') {
  const root = mkdtempSync(join(tmpdir(), 'release-manager-'));
  runGit(root, 'init', '-q', '-b', 'main');
  runGit(root, 'config', 'user.name', 'Release test');
  runGit(root, 'config', 'user.email', 'release-test@example.invalid');
  writeFileSync(join(root, 'VERSION'), `${version}\n`);
  writeFileSync(join(root, 'CHANGELOG.md'), `# Changelog\n\n## [Unreleased]\n\n`);
  runGit(root, 'add', 'VERSION', 'CHANGELOG.md');
  runGit(root, 'commit', '-q', '--no-verify', '-m', 'chore: initialize release fixture');
  runGit(root, 'tag', '-a', `v${version}`, '-m', `Release v${version}`);
  return root;
}

function commit(root, subject, body = '', files = {}) {
  for (const [path, content] of Object.entries(files)) writeFileSync(join(root, path), content);
  runGit(root, 'add', '-A');
  runGit(
    root,
    'commit',
    '-q',
    '--no-verify',
    '--allow-empty',
    '-m',
    subject,
    ...(body ? ['-m', body] : []),
  );
}

function withRepo(fn, version) {
  const root = createRepo(version);
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe('release-manager.mjs', () => {
  it('derives patch, minor, and pre-1.0 breaking changes from conventional commits', () => {
    withRepo((root) => {
      commit(root, 'fix(reader): restore chapter navigation');
      expect(deriveRelease({ repoRoot: root }).bump).toBe('patch');
      expect(deriveRelease({ repoRoot: root }).next).toBe('0.3.1');
    });
    withRepo((root) => {
      commit(root, 'feat(reader): add footnote popovers');
      expect(deriveRelease({ repoRoot: root }).bump).toBe('minor');
      expect(deriveRelease({ repoRoot: root }).next).toBe('0.4.0');
    });
    withRepo((root) => {
      commit(root, 'refactor(api)!: remove legacy response envelope');
      expect(deriveRelease({ repoRoot: root }).bump).toBe('minor');
      expect(deriveRelease({ repoRoot: root }).breaking).toBe(true);
    });
    withRepo((root) => {
      commit(
        root,
        'fix(api): remove legacy response envelope',
        'BREAKING CHANGE: clients must use the v2 envelope.',
      );
      expect(deriveRelease({ repoRoot: root }).next).toBe('2.0.0');
    }, '1.2.3');
    withRepo((root) => {
      commit(root, 'feat(api)!: remove legacy response envelope');
      expect(deriveRelease({ repoRoot: root }).next).toBe('2.0.0');
    }, '1.2.3');
  });

  it('uses patches for 0.0.x, ignores maintenance-only conventional commits, and patches unclassified commits', () => {
    expect(
      deriveBump('0.0.5', { breaking: true, feature: true, fix: false, release_worthy: 1 }),
    ).toBe('patch');
    withRepo((root) => {
      commit(root, 'docs(reader): clarify keyboard shortcuts');
      expect(deriveRelease({ repoRoot: root }).bump).toBe('none');
      commit(root, 'refresh demo copy');
      const report = deriveRelease({ repoRoot: root });
      expect(report.bump).toBe('patch');
      expect(report.nonconventional).toBe(true);
    });
  });

  it('requires three release-worthy commits unless force bypasses only that threshold', () => {
    expect(isReleaseEligible(2, 'minor')).toBe(false);
    expect(isReleaseEligible(2, 'minor', true)).toBe(true);
    expect(isReleaseEligible(0, 'patch', true)).toBe(false);
    expect(isReleaseEligible(3, 'none', true)).toBe(false);
  });

  it('distinguishes an untagged reviewed version from an unfinished previous release', () => {
    withRepo((root) => {
      commit(root, 'chore(release): v0.4.0', '', { VERSION: '0.4.0\n' });
      expect(deriveRelease({ repoRoot: root }).bump).toBe('pending');
      expect(deriveRelease({ repoRoot: root, published: [], publishedKnown: true }).bump).toBe(
        'pending-release',
      );
      expect(
        deriveRelease({ repoRoot: root, published: ['v0.3.0'], publishedKnown: true }).bump,
      ).toBe('pending');
    });
  });

  it('fails closed when VERSION regresses below the highest reachable tag', () => {
    withRepo((root) => {
      commit(root, 'chore: regress version', '', { VERSION: '0.2.9\n' });
      expect(() => deriveRelease({ repoRoot: root })).toThrow(
        /behind reachable release tag v0\.3\.0/,
      );
    });
  });

  it('moves Unreleased bullets into generated highlights and keeps prior sections', () => {
    const source = `# Changelog\n\n## [Unreleased]\n### Highlights\n- Keep keyboard reading position during orientation changes\n\n## [0.3.0] - 2026-11-30\n\n### Breaking Changes\n\nNone.\n`;
    const generated = buildChangelog(source, {
      version: '0.4.0',
      date: '2026-12-07',
      commits: [{ hash: 'abc123456', subject: 'feat(reader): add reflow stability', body: '' }],
    });
    expect(generated).toMatch(/## \[Unreleased\]\n\n## \[0\.4\.0\] - 2026-12-07/);
    expect(generated).toMatch(
      /### Highlights\n\n- Keep keyboard reading position during orientation changes/,
    );
    expect(generated).toMatch(/### Features\n\n- feat\(reader\): add reflow stability/);
    expect(generated).toMatch(/## \[0\.3\.0\] - 2026-11-30/);
    expect(generated).not.toMatch(/## \[Unreleased\]\n### Highlights/);

    const root = mkdtempSync(join(tmpdir(), 'release-notes-'));
    try {
      const file = join(root, 'CHANGELOG.md');
      writeFileSync(file, generated, 'utf8');
      const result = execFileSync('bash', [checkReleaseNotesPath, '0.4.0', '--file', file], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      expect(result).toMatch(/valid/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('compares semantic versions numerically', () => {
    expect(compareVersions('0.10.0', '0.9.9')).toBe(1);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('0.2.10', '0.3.0')).toBe(-1);
  });
});
