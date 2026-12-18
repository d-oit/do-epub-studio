/**
 * Tests for the Dependabot readiness decision (issue #1649).
 *
 * All GitHub responses are fixtures; the `gh` boundary is stubbed via PATH
 * for --apply tests. No test ever performs a real approval, label write, or
 * merge.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync, chmodSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evaluateReadiness, latestReviewByAuthor } from '../dependabot-readiness.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const scriptPath = resolve(__dirname, '../dependabot-readiness.mjs');

const HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const OTHER = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const checkRun = (name, conclusion, status = 'COMPLETED') => ({
  __typename: 'CheckRun',
  name,
  status,
  conclusion,
});
const statusCtx = (context, state) => ({ __typename: 'StatusContext', context, state });

const greenEvidence = {
  headRefOid: HEAD,
  mergeStateStatus: 'CLEAN',
  statusCheckRollup: [checkRun('CI / gate', 'SUCCESS'), statusCtx('labeller', 'SUCCESS')],
  reviews: [],
  labels: [],
};

describe('evaluateReadiness (issue #1649)', () => {
  it('approves and labels on positive evidence for the current head', () => {
    expect(evaluateReadiness(greenEvidence)).toEqual({
      decision: 'approve+label',
      reason: expect.stringContaining('all checks'),
    });
  });

  it('never approves on an empty rollup', () => {
    expect(evaluateReadiness({ ...greenEvidence, statusCheckRollup: [] }).decision).toBe('none');
  });

  it('never approves on queued, pending, or incomplete checks', () => {
    const cases = [
      [checkRun('ci', null, 'QUEUED')],
      [checkRun('ci', null, 'IN_PROGRESS')],
      [checkRun('ci', null, 'PENDING')],
      [checkRun('ci', undefined)],
      [statusCtx('ci', 'PENDING')],
      [statusCtx('ci', 'EXPECTED')],
    ];
    for (const rollup of cases) {
      expect(
        evaluateReadiness({ ...greenEvidence, statusCheckRollup: rollup }).decision,
        JSON.stringify(rollup),
      ).toBe('none');
    }
  });

  it('treats an unknown rollup entry shape as pending, never success', () => {
    expect(evaluateReadiness({ ...greenEvidence, statusCheckRollup: [{}] }).decision).toBe('none');
  });

  it('never approves on failed checks and clears a present label', () => {
    const failedRollups = [
      [checkRun('ci', 'FAILURE')],
      [checkRun('ci', 'TIMED_OUT')],
      [checkRun('ci', 'ACTION_REQUIRED')],
      [checkRun('ci', 'CANCELLED')],
      [statusCtx('ci', 'FAILURE')],
      [statusCtx('ci', 'ERROR')],
    ];
    for (const rollup of failedRollups) {
      const labeled = evaluateReadiness({
        ...greenEvidence,
        labels: [{ name: 'merge-ready' }],
        statusCheckRollup: rollup,
      });
      expect(labeled.decision, JSON.stringify(rollup)).toBe('clear-label');
      const unlabeled = evaluateReadiness({ ...greenEvidence, statusCheckRollup: rollup });
      expect(unlabeled.decision).toBe('none');
    }
  });

  it('never approves when a required context or review is missing (BLOCKED)', () => {
    // All reported checks green, yet GitHub reports BLOCKED — a required
    // context or review is absent, which is not positive evidence.
    expect(evaluateReadiness({ ...greenEvidence, mergeStateStatus: 'BLOCKED' }).decision).toBe(
      'none',
    );
  });

  it('clears the label on conflicts, drafts, and owner blocks', () => {
    const labeled = { ...greenEvidence, labels: [{ name: 'merge-ready' }] };
    expect(evaluateReadiness({ ...labeled, mergeStateStatus: 'DIRTY' }).decision).toBe(
      'clear-label',
    );
    expect(evaluateReadiness({ ...labeled, mergeStateStatus: 'DRAFT' }).decision).toBe(
      'clear-label',
    );
    expect(
      evaluateReadiness({
        ...labeled,
        reviews: [{ author: { login: 'octo-owner' }, state: 'CHANGES_REQUESTED' }],
      }).decision,
    ).toBe('clear-label');
  });

  it('waits on UNSTABLE, BEHIND, and UNKNOWN merge states', () => {
    for (const mergeStateStatus of ['UNSTABLE', 'BEHIND', 'UNKNOWN']) {
      expect(evaluateReadiness({ ...greenEvidence, mergeStateStatus }).decision).toBe('none');
    }
  });

  it('binds evidence to the head it was collected for', () => {
    const stale = { ...greenEvidence, evaluatedSha: OTHER };
    expect(evaluateReadiness({ ...stale, labels: [{ name: 'merge-ready' }] }).decision).toBe(
      'clear-label',
    );
    expect(evaluateReadiness(stale).decision).toBe('none');
  });

  it('approves only once (idempotent after bot approval)', () => {
    const approved = {
      ...greenEvidence,
      labels: [{ name: 'merge-ready' }],
      reviews: [{ author: { login: 'github-actions[bot]' }, state: 'APPROVED' }],
    };
    expect(evaluateReadiness(approved).decision).toBe('none');
    expect(evaluateReadiness({ ...approved, labels: [] }).decision).toBe('label');
  });

  it('uses the latest review per author (stale approvals do not count)', () => {
    const ownerBlocksAfterBotApproval = {
      ...greenEvidence,
      reviews: [
        { author: { login: 'github-actions[bot]' }, state: 'APPROVED' },
        { author: { login: 'octo-owner' }, state: 'CHANGES_REQUESTED' },
      ],
    };
    expect(evaluateReadiness(ownerBlocksAfterApproval()).decision).toBe('none');
    expect(evaluateReadiness(ownerBlocksAfterApproval()).reason).toContain('owner');
    expect(evaluateReadiness(ownerBlocksAfterApproval('APPROVED')).decision).toBe('approve+label');
  });

  function ownerBlocksAfterApproval(finalState = 'CHANGES_REQUESTED') {
    return {
      ...greenEvidence,
      reviews: [
        { author: { login: 'octo-owner' }, state: 'CHANGES_REQUESTED' },
        { author: { login: 'octo-owner' }, state: finalState },
      ],
    };
  }

  it('handles CheckRun and StatusContext shapes in one rollup', () => {
    expect(
      evaluateReadiness({
        ...greenEvidence,
        statusCheckRollup: [checkRun('a', 'SUCCESS'), statusCtx('b', 'SUCCESS')],
      }).decision,
    ).toBe('approve+label');
  });
});

describe('latestReviewByAuthor', () => {
  it('keeps the last review per author and skips deleted authors', () => {
    const latest = latestReviewByAuthor([
      { author: { login: 'a' }, state: 'CHANGES_REQUESTED' },
      { author: { login: 'a' }, state: 'APPROVED' },
      { state: 'APPROVED' },
      { author: { login: 'b' }, state: 'COMMENTED' },
    ]);
    expect(latest.get('a')).toBe('APPROVED');
    expect(latest.get('b')).toBe('COMMENTED');
    expect(latest.size).toBe(2);
  });
});

describe('CLI decision mode (--evidence-file, no writes)', () => {
  const tmp = resolve(__dirname, '.tmp-dependabot-readiness');

  beforeAll(() => {
    rmSync(tmp, { recursive: true, force: true });
    mkdirSync(tmp, { recursive: true });
  });

  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });

  const run = (evidence) => {
    const file = resolve(tmp, 'evidence.json');
    writeFileSync(file, JSON.stringify(evidence));
    return spawnSync('node', [scriptPath, '--evidence-file', file], {
      encoding: 'utf8',
      timeout: 30_000,
    });
  };

  it('exits 0 and prints the decision for ready evidence', () => {
    const r = run(greenEvidence);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).decision).toBe('approve+label');
  });

  it('exits 1 for not-ready evidence', () => {
    const r = run({ ...greenEvidence, statusCheckRollup: [] });
    expect(r.status).toBe(1);
    expect(JSON.parse(r.stdout).decision).toBe('none');
  });

  it('exits 2 on unknown arguments', () => {
    const r = spawnSync('node', [scriptPath, '--bogus'], { encoding: 'utf8' });
    expect(r.status).toBe(2);
  });
});

describe('--apply against a mocked gh boundary (no real writes)', () => {
  const base = resolve(__dirname, '.tmp-dependabot-apply');
  const binDir = resolve(base, 'bin');
  const callsLog = resolve(base, 'calls.log');
  const evidenceFile = resolve(base, 'evidence.json');

  beforeAll(() => {
    rmSync(base, { recursive: true, force: true });
    mkdirSync(binDir, { recursive: true });
    // Stub `gh`: record every invocation, serve the evidence fixture, and
    // answer bare headRefOid queries from HEAD_SHA.
    const stub = resolve(binDir, 'gh');
    const lines = [
      '#!/bin/sh',
      'echo "$@" >> "$CALLS_LOG"',
      'case "$*" in',
      '  *\'headRefOid,mergeStateStatus\'*) cat "$EVIDENCE_FILE" ;;',
      '  *headRefOid*) printf \'{"headRefOid":"%s"}\\n\' "$HEAD_SHA" ;;',
      "  *) printf '{}\\n' ;;",
      'esac',
      '',
    ];
    writeFileSync(stub, lines.join('\n'));
    chmodSync(stub, 0o755);
  });

  afterAll(() => {
    rmSync(base, { recursive: true, force: true });
  });

  function runApply(evidence, headSha) {
    writeFileSync(evidenceFile, JSON.stringify(evidence));
    rmSync(callsLog, { force: true });
    return spawnSync('node', [scriptPath, '--pr', '42', '--repo', 'o/r', '--apply'], {
      encoding: 'utf8',
      timeout: 60_000,
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        CALLS_LOG: callsLog,
        EVIDENCE_FILE: evidenceFile,
        HEAD_SHA: headSha,
      },
    });
  }

  const calls = () => readFileSync(callsLog, 'utf8').trim().split('\n');

  it('approves and labels exactly once, and never merges (GOAP-224)', () => {
    const r = runApply(greenEvidence, HEAD);
    expect(r.status).toBe(0);
    const log = calls();
    expect(log.some((line) => line.startsWith('pr review 42'))).toBe(true);
    expect(log.some((line) => line.includes(' --approve'))).toBe(true);
    expect(log.some((line) => line.includes(' --add-label merge-ready'))).toBe(true);
    expect(log.some((line) => line.includes('pr merge'))).toBe(false);
  });

  it('clears a stale label on failing evidence and never approves', () => {
    const failing = {
      ...greenEvidence,
      labels: [{ name: 'merge-ready' }],
      statusCheckRollup: [checkRun('ci', 'FAILURE')],
    };
    const r = runApply(failing, HEAD);
    expect(r.status).toBe(0); // clearing a stale label is a successful reconciliation
    const log = calls();
    expect(log.some((line) => line.includes('--remove-label'))).toBe(true);
    expect(log.some((line) => line.includes('--approve'))).toBe(false);
  });

  it('takes no action and exits 0 when evidence is indeterminate', () => {
    const pending = { ...greenEvidence, statusCheckRollup: [] };
    const r = runApply(pending, HEAD);
    expect(r.status).toBe(0);
    const writeCalls = calls().filter(
      (line) =>
        line.includes('--approve') ||
        line.includes('--add-label') ||
        line.includes('--remove-label'),
    );
    expect(writeCalls).toEqual([]);
  });

  it('aborts with exit 2 when the head changed between evaluation and review', () => {
    const r = runApply(greenEvidence, OTHER);
    expect(r.status).toBe(2);
    expect(calls().some((line) => line.includes('--approve'))).toBe(false);
  });
});
