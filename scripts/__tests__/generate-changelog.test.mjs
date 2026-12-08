import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseConventionalCommit, renderReleaseSection } from '../release/generate-changelog.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const checkReleaseNotesPath = resolve(__dirname, '../release/check-release-notes.sh');

describe('generate-changelog.mjs (#1540 / ADR-1024)', () => {
  it('parses conventional commits, scopes, and breaking-change indicators', () => {
    expect(
      parseConventionalCommit({
        hash: '1234567890abcdef',
        subject: 'feat(reader): add footnote popover (#1545)',
        body: '',
      }),
    ).toEqual({
      hash: '12345678',
      type: 'feat',
      scope: 'reader',
      description: 'add footnote popover (#1545)',
      subject: 'feat(reader): add footnote popover (#1545)',
      breaking: false,
      breakingNote: 'add footnote popover (#1545)',
    });

    const breakingBang = parseConventionalCommit({
      hash: 'abcdef12',
      subject: 'feat(api)!: require v2 token format',
      body: '',
    });
    expect(breakingBang?.breaking).toBe(true);

    const breakingFooter = parseConventionalCommit({
      hash: 'abcdef34',
      subject: 'refactor(worker): drop legacy v1 route',
      body: 'Details.\n\nBREAKING CHANGE: Clients must call /api/v2/books.',
    });
    expect(breakingFooter?.breaking).toBe(true);
    expect(breakingFooter?.breakingNote).toBe('Clients must call /api/v2/books.');

    expect(
      parseConventionalCommit({ subject: 'Merge pull request #12 from a/b', body: '' }),
    ).toBeNull();
    expect(parseConventionalCommit({ subject: 'chore(release): v0.3.0', body: '' })).toBeNull();
  });

  it('groups commits, prepends highlights, writes explicit None. breaking changes, and passes check-release-notes.sh', () => {
    const markdown = renderReleaseSection({
      version: '0.3.0',
      date: '2026-11-30',
      highlights: ['Wave 1 and Wave 2 security, harness, and dependency modernization.'],
      commits: [
        { hash: '111', subject: 'fix(security): bound SMIL XML regexes (#1549)', body: '' },
        { hash: '222', subject: 'feat(authoring): native EPUB 3 authoring (#1431)', body: '' },
        { hash: '333', subject: 'feat(authoring): native EPUB 3 authoring (#1431)', body: '' },
        { hash: '444', subject: 'fix(worker): escape markdown exports (#1440)', body: '' },
        { hash: '555', subject: 'perf(web): replace jszip with fflate (#1556)', body: '' },
        { hash: '666', subject: 'chore(deps): bump vitest', body: '' },
      ],
    });

    expect(markdown).toContain('## [0.3.0] - 2026-11-30');
    expect(markdown).toContain('### Highlights');
    expect(markdown).toContain('### Breaking Changes\n\nNone.');
    expect(markdown).toContain('### Security\n\n- fix(security): bound SMIL XML regexes (#1549)');
    expect(markdown).toContain(
      '### Features\n\n- feat(authoring): native EPUB 3 authoring (#1431)',
    );
    expect(markdown.match(/native EPUB 3 authoring/g)).toHaveLength(1);
    expect(markdown).toContain('### Bug Fixes\n\n- fix(worker): escape markdown exports (#1440)');
    expect(markdown).toContain('### Performance\n\n- perf(web): replace jszip with fflate (#1556)');
    expect(markdown).not.toContain('chore(deps): bump vitest');

    const maintenance = renderReleaseSection({
      version: '0.3.1',
      date: '2026-11-30',
      includeMaintenance: true,
      commits: [
        { subject: 'refresh demo copy', body: '' },
        { subject: 'docs(reader): clarify keyboard shortcuts', body: '' },
      ],
    });
    expect(maintenance).toContain(
      '### Maintenance & Documentation\n\n- refresh demo copy\n- docs(reader): clarify keyboard shortcuts',
    );

    const tmpDir = mkdtempSync(join(tmpdir(), 'changelog-gen-'));
    try {
      const filePath = join(tmpDir, 'CHANGELOG.md');
      writeFileSync(filePath, `# Changelog\n\n${markdown}`, 'utf8');
      const result = spawnSync('bash', [checkReleaseNotesPath, '0.3.0', '--file', filePath], {
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
    } finally {
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
