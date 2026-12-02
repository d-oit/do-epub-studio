/**
 * Differential runner for the durable EPUB corpus (issue #1483).
 *
 * Compares the corpus manifest's expectations against an external EPUBCheck
 * runner (local jar or deployed runner HTTP endpoint). Disagreements are never
 * silent: every known divergence must be triaged in `known-diffs.ts`; any
 * untriaged error-level EPUBCheck finding on a fixture whose archive passes
 * validation fails the differential.
 *
 * Node-only (child_process for the jar runner); the verdict logic itself is
 * environment-neutral and unit-tested with injected fake runners.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateCorpusEntry } from './entries';
import { CORPUS_ENTRIES } from './manifest';
import { KNOWN_DIFFS } from './known-diffs';
import type { CorpusEntry } from './types';

export interface RunnerFinding {
  severity: string;
  code: string;
  message: string;
}

export interface RunnerResult {
  safetyStatus: string;
  conformanceStatus: string;
  findings: RunnerFinding[];
}

/** A runner executes one corpus archive through an external validator. */
export type DifferentialRunner = (bytes: Uint8Array) => Promise<RunnerResult>;

export interface DifferentialRow {
  fixture: string;
  verdict: 'ok' | 'UNTRIAGED-DISAGREEMENT' | 'rejected-as-expected' | 'REJECTED-UNEXPECTED';
  triaged: string[];
  untriagedEpubcheckErrors: string[];
  epubcheckErrors: string[];
  epubcheckErrorDetails: RunnerFinding[];
  expectedErrors: string[];
}

/** A runner invocation that threw instead of producing a verdict. */
export interface RunnerFailure {
  fixture: string;
  message: string;
}

export interface DifferentialReport {
  failures: number;
  rows: DifferentialRow[];
  runnerFailures: RunnerFailure[];
}

export interface FeatureCoverage {
  tag: string;
  fixtures: number;
  browserable: number;
}

interface EpubcheckReport {
  messages?: Array<{ ID?: string; severity?: string; message?: string }>;
}

/**
 * Run the differential over the corpus with an injected runner.
 * Environment-neutral so the triage/verdict logic stays unit-testable.
 */
export async function runDifferential(
  runner: DifferentialRunner,
  entries: readonly CorpusEntry[] = CORPUS_ENTRIES,
): Promise<DifferentialReport> {
  const triaged = new Map<string, Set<string>>();
  for (const diff of KNOWN_DIFFS) {
    const set = triaged.get(diff.fixtureId) ?? new Set();
    set.add(diff.epubcheckCode);
    triaged.set(diff.fixtureId, set);
  }

  let failures = 0;
  const rows: DifferentialRow[] = [];
  // Runner failures are returned, never logged: this module is shared by the
  // CLI-free unit layer and the CI job, and a swallowed diagnostic is how a
  // misconfigured jar reads as a clean pass.
  const runnerFailures: RunnerFailure[] = [];
  for (const entry of entries) {
    const expectedErrors = entry.expectedDiagnostics
      .filter((d) => d.severity === 'error')
      .map((d) => d.code);
    if (entry.expectedArchive.kind === 'reject') {
      // Rejected archives never reach EPUBCheck; avoid parsing malformed or
      // adversarial ZIPs in the external validator.
      rows.push({
        fixture: entry.id,
        verdict: 'rejected-as-expected',
        triaged: [],
        untriagedEpubcheckErrors: [],
        epubcheckErrors: [],
        epubcheckErrorDetails: [],
        expectedErrors,
      });
      continue;
    }

    const bytes = generateCorpusEntry(entry.id);
    let result;
    try {
      result = await runner(bytes);
    } catch (error) {
      runnerFailures.push({
        fixture: entry.id,
        message: error instanceof Error ? error.message : String(error),
      });
      failures += 1;
      continue;
    }
    if (result.safetyStatus === 'rejected') {
      rows.push({
        fixture: entry.id,
        verdict: 'REJECTED-UNEXPECTED',
        triaged: [],
        untriagedEpubcheckErrors: [],
        epubcheckErrors: [],
        epubcheckErrorDetails: [],
        expectedErrors,
      });
      failures += 1;
      continue;
    }

    const errorFindings = result.findings.filter(
      (f) => f.severity === 'ERROR' || f.severity === 'FATAL',
    );
    const errors = errorFindings.map((f) => f.code);
    const mined = triaged.get(entry.id) ?? new Set();
    const untriaged = errors.filter((code) => !mined.has(code));

    rows.push({
      fixture: entry.id,
      verdict: untriaged.length === 0 ? 'ok' : 'UNTRIAGED-DISAGREEMENT',
      untriagedEpubcheckErrors: untriaged,
      triaged: errors.filter((code) => mined.has(code)),
      epubcheckErrors: errors,
      epubcheckErrorDetails: errorFindings,
      expectedErrors,
    });
    if (untriaged.length > 0) failures += 1;
  }

  return { failures, rows, runnerFailures };
}

/**
 * Summarize durable-corpus coverage by feature tag (issue #1483: "CI reports
 * corpus coverage by feature").
 */
export function summarizeFeatureCoverage(
  entries: readonly CorpusEntry[] = CORPUS_ENTRIES,
): FeatureCoverage[] {
  const byTag = new Map<string, { fixtures: number; browserable: number }>();
  for (const entry of entries) {
    for (const tag of entry.featureTags) {
      const current = byTag.get(tag) ?? { fixtures: 0, browserable: 0 };
      current.fixtures += 1;
      if (entry.browserable) current.browserable += 1;
      byTag.set(tag, current);
    }
  }
  return [...byTag.entries()]
    .map(([tag, counts]) => ({ tag, ...counts }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
}

/** Node-only jar runner: one `java -jar epubcheck -j` process per archive. */
export function makeJarRunner(jar: string): DifferentialRunner {
  return async (bytes) => {
    const workDir = await mkdtemp(join(tmpdir(), 'corpus-diff-'));
    try {
      const inputPath = join(workDir, 'input.epub');
      const reportPath = join(workDir, 'epubcheck-report.json');
      await writeFile(inputPath, bytes);
      let stderr = '';
      let exitCode: number | null = null;
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const child = spawn('java', ['-Xmx512m', '-jar', jar, '-j', reportPath, inputPath]);
      const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
      child.stderr?.on('data', (chunk: Buffer) => {
        stderr += chunk.toString();
      });
      child.on('error', reject);
      child.on('close', (code) => {
        clearTimeout(timer);
        exitCode = code;
        if (code !== null && code !== 0 && code !== 1) reject(new Error(`epubcheck exit ${code}`));
        else resolve();
      });
      await promise;
      let raw: string;
      try {
        raw = await readFile(reportPath, 'utf8');
      } catch {
        // EPUBCheck exits 1 without writing a report when the jar is missing or
        // unreadable; that must never read as a clean run.
        throw new Error(
          `epubcheck wrote no report for ${jar} (exit ${exitCode}): ${stderr.trim() || 'no stderr'}`,
        );
      }
      const report = JSON.parse(raw) as EpubcheckReport;
      const findings: RunnerFinding[] = (report.messages ?? []).map((m) => ({
        severity: (m.severity ?? '').toUpperCase(),
        code: m.ID ?? 'EPUBCHECK',
        message: m.message ?? '',
      }));
      return { safetyStatus: 'accepted', conformanceStatus: 'completed', findings };
    } finally {
      await rm(workDir, { recursive: true, force: true });
    }
  };
}
