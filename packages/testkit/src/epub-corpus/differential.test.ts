/* eslint-disable @typescript-eslint/no-non-null-assertion -- test assertions */
import { describe, expect, it } from 'vitest';
import { CORPUS_ENTRIES } from './manifest';
import { KNOWN_DIFFS } from './known-diffs';
import {
  runDifferential,
  summarizeFeatureCoverage,
  type DifferentialRunner,
  type RunnerFinding,
} from './differential';

const okRunner: DifferentialRunner = () =>
  Promise.resolve({ safetyStatus: 'accepted', conformanceStatus: 'completed', findings: [] });

describe('runDifferential', () => {
  it('reports ok for fixtures EPUBCheck accepts cleanly', async () => {
    const { failures, rows } = await runDifferential(okRunner, CORPUS_ENTRIES.slice(0, 2));
    expect(failures).toBe(0);
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.verdict === 'ok')).toBe(true);
  });

  it('accepts a rejection the manifest expects and fails an unexpected one', async () => {
    let runnerCalls = 0;
    const rejectAll: DifferentialRunner = () => {
      runnerCalls += 1;
      return Promise.resolve({
        safetyStatus: 'rejected',
        conformanceStatus: 'rejected',
        findings: [],
      });
    };
    const parseable = CORPUS_ENTRIES.find((e) => e.expectedParses);
    const rejectable = CORPUS_ENTRIES.find((e) => e.expectedArchive.kind === 'reject');
    expect(parseable).toBeDefined();
    expect(rejectable).toBeDefined();

    const mixed = await runDifferential(rejectAll, [parseable!, rejectable!]);
    expect(mixed.rows.find((row) => row.fixture === rejectable!.id)?.verdict).toBe(
      'rejected-as-expected',
    );
    expect(mixed.rows.find((row) => row.fixture === parseable!.id)?.verdict).toBe(
      'REJECTED-UNEXPECTED',
    );
    expect(mixed.failures).toBe(1);
    expect(runnerCalls).toBe(1);
  });

  it('triages a known diff family and fails on untriaged error findings', async () => {
    const first = CORPUS_ENTRIES[0];
    expect(first).toBeDefined();
    const known = KNOWN_DIFFS.find((diff) => diff.fixtureId === first!.id);
    const findings: RunnerFinding[] = [];
    if (known) findings.push({ severity: 'ERROR', code: known.epubcheckCode, message: 'triaged' });
    findings.push({ severity: 'ERROR', code: 'UNK-001', message: 'untriaged' });

    const runner: DifferentialRunner = () =>
      Promise.resolve({
        safetyStatus: 'accepted',
        conformanceStatus: 'completed',
        findings,
      });

    if (known) {
      const triagedOnly = await runDifferential(
        () =>
          Promise.resolve({
            safetyStatus: 'accepted',
            conformanceStatus: 'completed',
            findings: [findings[0]!],
          }),
        [first!],
      );
      expect(triagedOnly.failures).toBe(0);
      expect(triagedOnly.rows[0]?.triaged).toContain(known.epubcheckCode);
    }

    const { failures, rows } = await runDifferential(runner, [first!]);
    expect(failures).toBe(1);
    expect(rows[0]?.untriagedEpubcheckErrors).toContain('UNK-001');
    expect(rows[0]?.epubcheckErrorDetails).toContainEqual({
      severity: 'ERROR',
      code: 'UNK-001',
      message: 'untriaged',
    });
  });

  it('counts runner failures as failures and reports why', async () => {
    const failingRunner: DifferentialRunner = () => Promise.reject(new Error('runner down'));
    const { failures, rows, runnerFailures } = await runDifferential(
      failingRunner,
      CORPUS_ENTRIES.slice(0, 1),
    );
    expect(failures).toBe(1);
    expect(rows).toHaveLength(0);
    expect(runnerFailures).toEqual([{ fixture: CORPUS_ENTRIES[0]!.id, message: 'runner down' }]);
  });
});

describe('summarizeFeatureCoverage', () => {
  it('aggregates fixtures and browserable counts per feature tag', () => {
    const coverage = summarizeFeatureCoverage();
    expect(coverage.length).toBeGreaterThan(0);
    expect(coverage.reduce((sum, row) => sum + row.fixtures, 0)).toBeGreaterThanOrEqual(
      CORPUS_ENTRIES.length,
    );
    for (const row of coverage) {
      expect(row.browserable).toBeLessThanOrEqual(row.fixtures);
      expect(row.fixtures).toBeGreaterThan(0);
    }
  });
});
