#!/usr/bin/env node
// Dependabot PR readiness decision (issue #1649).
//
// Separates *allowlist updates* (which push a new head; handled by the
// dependabot-auto-merge.yml allowlist job) from *readiness*: approving and
// labeling requires positive evidence bound to the current head SHA — every
// check in the rollup successful, mergeStateStatus CLEAN, and no change
// requests. Empty, queued, or pending evidence, conflicts, owner blocks, or
// a changed head can never approve; negative or stale evidence clears a
// stale `merge-ready` label instead of letting it outlive a failure.
//
// GOAP-224 stands: this script never merges. A human merges Dependabot PRs.
//
// CLI:
//   node scripts/dependabot-readiness.mjs --evidence-file <fixture.json>
//   node scripts/dependabot-readiness.mjs --pr <n> --repo owner/name [--apply]
//
// Exit codes: 0 ready (approved/label ensured), 1 not ready or write
// failure, 2 usage error or head changed between evaluation and action.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MERGE_READY_LABEL = 'merge-ready';
export const BOT_LOGIN = 'github-actions[bot]';

/** Check conclusions / status states that are hard negative evidence. */
const FAILED = new Set([
  'FAILURE',
  'TIMED_OUT',
  'ACTION_REQUIRED',
  'CANCELLED',
  'STARTUP_FAILURE',
  'ERROR',
]);

/** The only positive check states. */
const SUCCEEDED = new Set(['SUCCESS']);

/** Mergeable states that deterministically block readiness. */
const BLOCKING_MERGE_STATES = new Set(['BLOCKED', 'DIRTY', 'DRAFT']);

/**
 * Latest review state per author login (last review wins; reviews from
 * deleted accounts have no author and are ignored).
 */
export function latestReviewByAuthor(reviews) {
  const latest = new Map();
  for (const review of reviews ?? []) {
    const login = review?.author?.login;
    if (!login) continue;
    latest.set(login, review.state);
  }
  return latest;
}

/** Normalize one statusCheckRollup entry (CheckRun or StatusContext shape). */
function entryState(entry) {
  if (!entry || typeof entry !== 'object') {
    return { state: 'PENDING', detail: 'malformed entry' };
  }
  if (entry.__typename === 'StatusContext') {
    return {
      state: String(entry.state ?? 'PENDING').toUpperCase(),
      detail: entry.context ?? 'status context',
    };
  }
  // CheckRun: a non-completed status or an absent conclusion is pending —
  // absence of a conclusion must never read as success.
  if (entry.status && String(entry.status).toUpperCase() !== 'COMPLETED') {
    return { state: 'PENDING', detail: entry.name ?? 'check run' };
  }
  return {
    state: String(entry.conclusion ?? 'PENDING').toUpperCase(),
    detail: entry.name ?? 'check run',
  };
}

/**
 * Pure readiness decision over fetched PR evidence.
 *
 * Returns `{ decision, reason }` where decision is one of:
 *   'approve+label' — positive evidence for the current head, not yet approved
 *   'label'         — positive evidence, bot already approved (idempotent)
 *   'clear-label'   — negative or stale evidence while the label is present
 *   'none'          — indeterminate evidence (empty/pending/behind): wait
 */
export function evaluateReadiness(evidence, options = {}) {
  const label = options.label ?? MERGE_READY_LABEL;
  const botLogin = options.botLogin ?? BOT_LOGIN;
  const hasLabel = (evidence.labels ?? []).some((entry) => entry?.name === label);
  const stale = hasLabel ? 'clear-label' : 'none';

  // Bind the decision to the head the evidence was collected for: a push
  // between evidence collection and review invalidates the evidence.
  if (
    evidence.evaluatedSha &&
    evidence.headRefOid &&
    evidence.evaluatedSha !== evidence.headRefOid
  ) {
    return {
      decision: stale,
      reason: `head changed: evidence is for ${evidence.evaluatedSha}, current head is ${evidence.headRefOid}`,
    };
  }

  // Owner review state: a change request from a human blocks (GOAP-228 —
  // never re-bless a PR the owner blocked).
  for (const [author, state] of latestReviewByAuthor(evidence.reviews)) {
    if (author !== botLogin && state === 'CHANGES_REQUESTED') {
      return { decision: stale, reason: `owner requested changes (${author})` };
    }
  }

  // Check evidence: an empty rollup carries no positive evidence.
  const rollup = Array.isArray(evidence.statusCheckRollup) ? evidence.statusCheckRollup : [];
  if (rollup.length === 0) {
    return { decision: 'none', reason: 'no checks reported for the current head' };
  }
  const states = rollup.map(entryState);
  const failed = states.filter((s) => FAILED.has(s.state));
  if (failed.length > 0) {
    return {
      decision: stale,
      reason: `failed: ${failed.map((s) => `${s.detail}=${s.state}`).join(', ')}`,
    };
  }

  // Anything not explicitly successful is unfinished (queued, pending,
  // in progress, skipped, unknown) and never positive evidence.
  const unfinished = states.filter((s) => !SUCCEEDED.has(s.state));
  if (unfinished.length > 0) {
    return {
      decision: 'none',
      reason: `checks unfinished: ${unfinished.map((s) => `${s.detail}=${s.state}`).join(', ')}`,
    };
  }

  const mergeState = String(evidence.mergeStateStatus ?? 'UNKNOWN').toUpperCase();
  if (BLOCKING_MERGE_STATES.has(mergeState)) {
    return {
      decision: stale,
      reason: `merge state ${mergeState} (conflict, draft, or missing required review/context)`,
    };
  }
  if (mergeState !== 'CLEAN') {
    // BEHIND / UNKNOWN / UNSTABLE are indeterminate: wait for reconciliation.
    return { decision: 'none', reason: `merge state ${mergeState} is not CLEAN` };
  }

  const botApproved = latestReviewByAuthor(evidence.reviews).get(botLogin) === 'APPROVED';
  return botApproved
    ? { decision: hasLabel ? 'none' : 'label', reason: 'current head already approved by bot' }
    : { decision: 'approve+label', reason: 'current head: all checks successful and mergeable' };
}

function printUsage() {
  process.stderr.write(
    [
      'Usage:',
      '  node scripts/dependabot-readiness.mjs --evidence-file <fixture.json>',
      '  node scripts/dependabot-readiness.mjs --pr <number> --repo <owner/name> [--apply] [--label <name>]',
      '',
      'Decide (default) prints the decision JSON. --apply also performs the',
      'approve/label actions via `gh` (never merges; GOAP-224).',
      'Exit codes: 0 ready, 1 not ready or write failure, 2 usage or stale head.',
    ].join('\n'),
  );
}

function fail(message, code) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--evidence-file') {
      opts.evidenceFile = argv[++i];
    } else if (arg === '--pr') {
      opts.pr = argv[++i];
    } else if (arg === '--repo') {
      opts.repo = argv[++i];
    } else if (arg === '--label') {
      opts.label = argv[++i];
    } else if (arg === '--apply') {
      opts.apply = true;
    } else if (arg === '-h' || arg === '--help') {
      printUsage();
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`, 2);
    }
  }
  if (!opts.evidenceFile && !(opts.pr && opts.repo)) {
    printUsage();
    process.exit(2);
  }
  return opts;
}

function runGh(args) {
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000 });
  if (r.error || r.status !== 0) {
    const reason = (r.stderr || r.error?.message || '').trim() || String(r.status);
    throw new Error(`gh ${args.join(' ')} failed: ${reason}`);
  }
  return r.stdout;
}

function fetchEvidence(opts) {
  return JSON.parse(
    runGh([
      'pr',
      'view',
      String(opts.pr),
      '--repo',
      opts.repo,
      '--json',
      'headRefOid,mergeStateStatus,statusCheckRollup,reviews,labels',
    ]),
  );
}

function currentHeadSha(opts) {
  return JSON.parse(
    runGh(['pr', 'view', String(opts.pr), '--repo', opts.repo, '--json', 'headRefOid']),
  ).headRefOid;
}

function applyDecision(opts, evidence, decision) {
  const label = opts.label ?? MERGE_READY_LABEL;
  const pr = String(opts.pr);
  if (decision === 'approve+label') {
    // Bind the review to the evaluated commit: re-check the head immediately
    // before acting so a push between fetch and write cannot approve stale
    // evidence (issue #1649).
    const head = currentHeadSha(opts);
    if (head !== evidence.headRefOid) {
      fail(`head changed before review: ${evidence.headRefOid} -> ${head}; not approving`, 2);
    }
    runGh([
      'pr',
      'review',
      pr,
      '--repo',
      opts.repo,
      '--approve',
      '--body',
      `Approved for head ${head}: all checks successful and mergeable at evaluation time. ` +
        'Merging stays manual per GOAP-224 (no auto-merge).',
    ]);
    runGh(['pr', 'edit', pr, '--repo', opts.repo, '--add-label', label]);
    process.stdout.write(`approved and labeled #${pr} at ${head}\n`);
    return;
  }
  if (decision === 'label') {
    runGh(['pr', 'edit', pr, '--repo', opts.repo, '--add-label', label]);
    process.stdout.write(`label ${label} ensured on #${pr}\n`);
    return;
  }
  if (decision === 'clear-label') {
    try {
      runGh(['pr', 'edit', pr, '--repo', opts.repo, '--remove-label', label]);
      process.stdout.write(`removed stale ${label} from #${pr}\n`);
    } catch (err) {
      // Removing an absent label is success for reconciliation; anything
      // else surfaces the cleanup error (issue #1649).
      if (/not found|does not exist|could not be/i.test(err.message)) {
        process.stderr.write(`label ${label} already absent on #${pr}\n`);
      } else {
        throw err;
      }
    }
  }
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  let evidence;
  try {
    evidence = opts.evidenceFile
      ? JSON.parse(readFileSync(resolve(opts.evidenceFile), 'utf8'))
      : fetchEvidence(opts);
  } catch (err) {
    fail(`evidence unavailable: ${err.message}`);
  }

  let result;
  try {
    result = evaluateReadiness(evidence, { label: opts.label });
  } catch (err) {
    fail(`readiness decision failed: ${err.message}`, 2);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);

  if (!opts.apply) {
    process.exit(result.decision === 'approve+label' || result.decision === 'label' ? 0 : 1);
  }
  // Apply mode: every decision that was applied (or needed no action)
  // succeeds; only gh write failures (or a stale head, exit 2 above) fail.
  if (result.decision !== 'none') {
    try {
      applyDecision(opts, evidence, result.decision);
    } catch (err) {
      fail(String(err?.message ?? err), 1);
    }
  }
  process.exit(0);
}

// Run as CLI only; vitest imports the exported pure functions.
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
