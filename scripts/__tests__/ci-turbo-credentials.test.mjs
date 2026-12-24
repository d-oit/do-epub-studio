/**
 * Workflow contract test: Turbo remote-cache credentials in .github/workflows/ci.yml
 * must be scoped to the steps that actually use remote caching, injected only on
 * trusted refs (push / merge_group / schedule / workflow_dispatch), and absent
 * from workflow-level env, setup diagnostics, and all unrelated steps.
 *
 * Issue: #1686
 *
 * All values are synthetic; no real tokens are read or printed.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { load as loadYaml } from 'js-yaml';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CI_PATH = resolve(__dirname, '../../.github/workflows/ci.yml');

const TRUSTED_EVENTS = ['push', 'merge_group', 'schedule', 'workflow_dispatch'];
const UNTRUSTED_EVENTS = ['pull_request'];

/**
 * Simulate the GitHub Actions expression:
 *   ${{ github.event_name != 'pull_request' && secrets.TURBO_TOKEN || '' }}
 * Returns the effective env value for a given event and secret presence.
 */
function resolveCredentialExpr(eventName, secretValue) {
  if (eventName !== 'pull_request' && secretValue) {
    return secretValue;
  }
  return '';
}

/**
 * Check whether a step's env block contains the conditional credential
 * injection pattern (trusted-ref guard + secret reference).
 */
function hasConditionalCredential(stepEnv, secretName) {
  if (!stepEnv || typeof stepEnv !== 'object') return false;
  const val = stepEnv[secretName];
  if (typeof val !== 'string') return false;
  return (
    val.includes("github.event_name != 'pull_request'") && val.includes(`secrets.${secretName}`)
  );
}

/**
 * Check whether a step's env block unconditionally injects a secret
 * (i.e. references secrets.X without the trusted-ref guard).
 */
function hasUnconditionalCredential(stepEnv, secretName) {
  if (!stepEnv || typeof stepEnv !== 'object') return false;
  const val = stepEnv[secretName];
  if (typeof val !== 'string') return false;
  return (
    val.includes(`secrets.${secretName}`) && !val.includes("github.event_name != 'pull_request'")
  );
}

let workflow;

beforeAll(() => {
  const raw = readFileSync(CI_PATH, 'utf8');
  workflow = loadYaml(raw);
});

describe('ci.yml Turbo credential scoping (issue #1686)', () => {
  describe('workflow-level env', () => {
    it('does not set TURBO_TOKEN at workflow level', () => {
      expect(workflow.env).toBeDefined();
      expect(workflow.env.TURBO_TOKEN).toBeUndefined();
    });

    it('does not set TURBO_TEAM at workflow level', () => {
      expect(workflow.env.TURBO_TEAM).toBeUndefined();
    });

    it('keeps TURBO_TELEMETRY_DISABLED at workflow level (telemetry is independent)', () => {
      expect(workflow.env.TURBO_TELEMETRY_DISABLED).toBeDefined();
    });
  });

  describe('setup job diagnostics', () => {
    it('has no TURBO_TOKEN or TURBO_TEAM in any setup step env', () => {
      const setup = workflow.jobs.setup;
      expect(setup).toBeDefined();
      for (const step of setup.steps) {
        const env = step.env || {};
        expect(
          env.TURBO_TOKEN,
          `setup step "${step.name || step.uses}" must not set TURBO_TOKEN`,
        ).toBeUndefined();
        expect(
          env.TURBO_TEAM,
          `setup step "${step.name || step.uses}" must not set TURBO_TEAM`,
        ).toBeUndefined();
      }
    });

    it('does not echo credential presence in any setup step', () => {
      const setup = workflow.jobs.setup;
      for (const step of setup.steps) {
        const run = step.run || '';
        expect(
          run.includes('TURBO_TOKEN set:'),
          `setup step "${step.name}" must not echo TURBO_TOKEN presence`,
        ).toBe(false);
        expect(
          run.includes('TURBO_TEAM set:'),
          `setup step "${step.name}" must not echo TURBO_TEAM presence`,
        ).toBe(false);
      }
    });
  });

  describe('turbo-using steps have conditional credentials', () => {
    // Steps whose run command invokes turbo (directly or via a pnpm script
    // that wraps `turbo run`). Each must carry the trusted-ref-guarded
    // credential injection so remote caching works on trusted refs only.
    const TURBO_STEPS = [
      { job: 'fast-check', stepName: 'Run fast checks (scoped to changed packages)' },
      { job: 'lint', stepName: 'Lint' },
      { job: 'typecheck', stepName: 'Typecheck' },
      { job: 'test', stepName: 'Run tests with coverage' },
      { job: 'quality-gate', stepName: 'Run full quality gate' },
      { job: 'build', stepName: 'Build' },
    ];

    for (const { job, stepName } of TURBO_STEPS) {
      it(`${job} / "${stepName}" injects TURBO_TOKEN with trusted-ref guard`, () => {
        const jobDef = workflow.jobs[job];
        expect(jobDef, `job "${job}" must exist`).toBeDefined();
        const step = jobDef.steps.find((s) => s.name === stepName);
        expect(step, `step "${stepName}" in job "${job}" must exist`).toBeDefined();
        expect(
          hasConditionalCredential(step.env, 'TURBO_TOKEN'),
          `${job}/${stepName} must conditionally inject TURBO_TOKEN`,
        ).toBe(true);
      });

      it(`${job} / "${stepName}" injects TURBO_TEAM with trusted-ref guard`, () => {
        const jobDef = workflow.jobs[job];
        const step = jobDef.steps.find((s) => s.name === stepName);
        expect(
          hasConditionalCredential(step.env, 'TURBO_TEAM'),
          `${job}/${stepName} must conditionally inject TURBO_TEAM`,
        ).toBe(true);
      });
    }
  });

  describe('non-turbo steps have no credentials', () => {
    // Steps that do NOT invoke turbo must not receive cache credentials.
    // This includes diagnostics, dependency installation, test tooling,
    // direct pnpm --filter commands, and artifact uploads.
    const NON_TURBO_STEPS = [
      { job: 'setup', stepName: 'Toolchain Diagnostics' },
      { job: 'setup', stepName: 'Turbo local cache status (no remote credentials)' },
      { job: 'fast-check', stepName: 'Run scripts unit tests (fail-closed gate pins)' },
      { job: 'web-ui-tests', stepName: 'Run web-ui audit suite' },
      { job: 'epubcheck-fixtures', stepName: 'Validate synthetic fixtures with EPUBCheck' },
      { job: 'dep-scan', stepName: 'pnpm audit' },
      { job: 'pre-commit', stepName: 'Run pre-commit hooks' },
      { job: 'worker-build', stepName: 'Build Worker (dry-run)' },
      { job: 'test', stepName: 'Run unit tests for scripts' },
      { job: 'build', stepName: 'Check bundle size' },
      { job: 'build', stepName: 'Build baseline and collect metrics' },
      { job: 'build', stepName: 'Generate SBOM' },
    ];

    for (const { job, stepName } of NON_TURBO_STEPS) {
      it(`${job} / "${stepName}" has no TURBO_TOKEN or TURBO_TEAM`, () => {
        const jobDef = workflow.jobs[job];
        expect(jobDef, `job "${job}" must exist`).toBeDefined();
        const step = jobDef.steps.find((s) => s.name === stepName);
        expect(step, `step "${stepName}" in job "${job}" must exist`).toBeDefined();
        const env = step.env || {};
        expect(env.TURBO_TOKEN, `${job}/${stepName} must not set TURBO_TOKEN`).toBeUndefined();
        expect(env.TURBO_TEAM, `${job}/${stepName} must not set TURBO_TEAM`).toBeUndefined();
      });
    }

    it('no step anywhere unconditionally injects TURBO_TOKEN or TURBO_TEAM', () => {
      for (const [jobId, jobDef] of Object.entries(workflow.jobs)) {
        for (const step of jobDef.steps || []) {
          const label = `${jobId}/${step.name || step.uses || 'unnamed'}`;
          expect(
            hasUnconditionalCredential(step.env, 'TURBO_TOKEN'),
            `${label} must not unconditionally inject TURBO_TOKEN`,
          ).toBe(false);
          expect(
            hasUnconditionalCredential(step.env, 'TURBO_TEAM'),
            `${label} must not unconditionally inject TURBO_TEAM`,
          ).toBe(false);
        }
      }
    });

    it('no job-level env injects TURBO_TOKEN or TURBO_TEAM', () => {
      for (const [jobId, jobDef] of Object.entries(workflow.jobs)) {
        const env = jobDef.env || {};
        expect(
          env.TURBO_TOKEN,
          `job "${jobId}" must not set TURBO_TOKEN at job level`,
        ).toBeUndefined();
        expect(
          env.TURBO_TEAM,
          `job "${jobId}" must not set TURBO_TEAM at job level`,
        ).toBeUndefined();
      }
    });
  });

  describe('credential resolution across event scenarios', () => {
    // Synthetic secret values — never real tokens.
    const SYNTHETIC_TOKEN = 'synthetic-token-for-test-only';
    const SYNTHETIC_TEAM = 'synthetic-team-for-test-only';

    it('trusted main push resolves credentials when secrets are present', () => {
      expect(resolveCredentialExpr('push', SYNTHETIC_TOKEN)).toBe(SYNTHETIC_TOKEN);
      expect(resolveCredentialExpr('push', SYNTHETIC_TEAM)).toBe(SYNTHETIC_TEAM);
    });

    it('merge queue (merge_group) resolves credentials when secrets are present', () => {
      expect(resolveCredentialExpr('merge_group', SYNTHETIC_TOKEN)).toBe(SYNTHETIC_TOKEN);
      expect(resolveCredentialExpr('merge_group', SYNTHETIC_TEAM)).toBe(SYNTHETIC_TEAM);
    });

    it('scheduled run resolves credentials when secrets are present', () => {
      expect(resolveCredentialExpr('schedule', SYNTHETIC_TOKEN)).toBe(SYNTHETIC_TOKEN);
    });

    it('workflow_dispatch resolves credentials when secrets are present', () => {
      expect(resolveCredentialExpr('workflow_dispatch', SYNTHETIC_TOKEN)).toBe(SYNTHETIC_TOKEN);
    });

    it('same-repository PR resolves empty credentials (no remote cache)', () => {
      // Even though secrets are technically available to same-repo PRs,
      // the trusted-ref guard ensures they are not injected.
      expect(resolveCredentialExpr('pull_request', SYNTHETIC_TOKEN)).toBe('');
      expect(resolveCredentialExpr('pull_request', SYNTHETIC_TEAM)).toBe('');
    });

    it('fork PR resolves empty credentials (secrets absent anyway)', () => {
      // Fork PRs never receive secrets; the guard is belt-and-suspenders.
      expect(resolveCredentialExpr('pull_request', '')).toBe('');
      expect(resolveCredentialExpr('pull_request', undefined)).toBe('');
    });

    it('trusted push with missing secrets resolves empty (local cache fallback)', () => {
      expect(resolveCredentialExpr('push', '')).toBe('');
      expect(resolveCredentialExpr('push', undefined)).toBe('');
      expect(resolveCredentialExpr('merge_group', '')).toBe('');
    });

    it('all trusted events are covered by the guard condition', () => {
      for (const event of TRUSTED_EVENTS) {
        expect(event).not.toBe('pull_request');
        expect(resolveCredentialExpr(event, SYNTHETIC_TOKEN)).toBe(SYNTHETIC_TOKEN);
      }
    });

    it('all untrusted events resolve empty', () => {
      for (const event of UNTRUSTED_EVENTS) {
        expect(resolveCredentialExpr(event, SYNTHETIC_TOKEN)).toBe('');
      }
    });
  });

  describe('required job names preserved', () => {
    // Issue #1686: "Keep the existing required job names and gate aggregation."
    const REQUIRED_JOBS = [
      'changes',
      'setup',
      'pre-commit',
      'lint',
      'typecheck',
      'test',
      'build',
      'quality-gate',
    ];

    for (const jobId of REQUIRED_JOBS) {
      it(`job "${jobId}" still exists`, () => {
        expect(workflow.jobs[jobId], `required job "${jobId}" must exist`).toBeDefined();
      });
    }
  });
});
