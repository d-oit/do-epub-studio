/**
 * Env-gated differential suite (issue #1483): the durable corpus manifest's
 * expectations vs a live EPUBCheck run.
 *
 * Skipped unless EPUBCHECK_JAR points at a local `epubcheck.jar` (Java
 * required). CI provisions both in the `corpus-differential` job; local unit
 * runs skip it, matching docs/epub-corpus-regression-policy.md ("the runner
 * requires a local epubcheck.jar or an EPUBCHECK_RUNNER_URL").
 *
 * This suite drives the same `makeJarRunner` + `runDifferential` pair the rest
 * of the harness uses, so a broken runner invocation surfaces as a runner
 * failure with the jar's own stderr instead of a bare ENOENT. Disagreements are
 * *not* silent expected failures: every code family we know the validators
 * diverge on must be triaged in `known-diffs.ts` (with a rationale). Any
 * untriaged error-level EPUBCheck finding on a fixture whose archive passes
 * validation fails this suite. With CORPUS_DIFF_REPORT set (CI), the verdicts
 * and per-feature coverage are written there for the job's artifact upload.
 */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- test assertions */
import { writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { makeJarRunner, runDifferential, summarizeFeatureCoverage } from './differential';

describe.skipIf(!process.env.EPUBCHECK_JAR)('corpus differential vs EPUBCheck', () => {
  it(
    'leaves no untriaged error-level EPUBCheck disagreement',
    async () => {
      const jar = process.env.EPUBCHECK_JAR;
      expect(jar).toBeTruthy();

      const { failures, rows, runnerFailures } = await runDifferential(makeJarRunner(jar!));

      // Per-feature corpus coverage travels with the report (issue #1483:
      // "CI reports corpus coverage by feature").
      const coverage = summarizeFeatureCoverage();
      expect(coverage.length).toBeGreaterThan(0);

      const reportPath = process.env.CORPUS_DIFF_REPORT;
      if (reportPath) {
        await writeFile(
          reportPath,
          `${JSON.stringify({ failures, runnerFailures, rows, coverage }, null, 2)}\n`,
        );
      }

      expect(runnerFailures).toEqual([]);
      expect(rows.filter((row) => row.verdict === 'UNTRIAGED-DISAGREEMENT')).toEqual([]);
      expect(failures).toBe(0);
    },
    15 * 60_000,
  );
});
