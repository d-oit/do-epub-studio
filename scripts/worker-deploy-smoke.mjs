#!/usr/bin/env node
/**
 * Post-deploy smoke verification for the standalone Cloudflare Worker (#1542).
 *
 * Verifies three operational invariants fail-closed against Cloudflare APIs
 * and the deployed Worker URL:
 *   1. Worker HTTP liveness (`GET <worker-url>/api/health` -> 200 JSON {"ok":true})
 *      when `--worker-url` is provided.
 *   2. Declared cron triggers (`triggers.crons`) are registered on the deployed
 *      Worker script via `/workers/scripts/{script}/schedules` (GOAP-305/310).
 *   3. Declared Queue consumers (`EPUB_VALIDATION_QUEUE`) are actively attached
 *      to the deployed Worker script and declared DLQs exist via `/queues`.
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  CLOUDFLARE_API_ROOT,
  cloudflareError,
  listCloudflareQueues,
  loadWranglerConfig,
  resolveCloudflareCredentials,
} from './lib/cloudflare-bindings.mjs';

const DEFAULT_CONFIG = fileURLToPath(new URL('../apps/worker/wrangler.jsonc', import.meta.url));
const DEFAULT_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 5_000;

/** Extract expected Worker script name, cron expressions, and queue consumers for an environment. */
export function extractWorkerTarget(config, environment = 'production') {
  const envBlock = environment === 'production' ? config : config?.env?.[environment];
  if (!envBlock) {
    throw new Error(`Environment '${environment}' not found in Wrangler configuration.`);
  }
  const scriptName = envBlock.name ?? (environment === 'production' ? config.name : undefined);
  if (!scriptName) {
    throw new Error(`Worker script name is missing for environment '${environment}'.`);
  }
  const crons = Array.isArray(envBlock.triggers?.crons) ? [...envBlock.triggers.crons] : [];
  const consumers = (envBlock.queues?.consumers ?? [])
    .filter((entry) => typeof entry?.queue === 'string' && entry.queue.trim())
    .map((entry) => ({
      queue: entry.queue.trim(),
      deadLetterQueue:
        typeof entry.dead_letter_queue === 'string' && entry.dead_letter_queue.trim()
          ? entry.dead_letter_queue.trim()
          : null,
    }));
  return { environment, scriptName, crons, consumers };
}

/** Validate a Worker origin URL for HTTP health probing (HTTPS or localhost only). */
export function validateWorkerUrl(raw) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return { ok: false, reason: 'Worker URL is empty' };
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, reason: `"${value}" is not a valid URL` };
  }
  const host = parsed.hostname.toLowerCase();
  const isLocal =
    host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
  if (parsed.protocol !== 'https:' && !isLocal) {
    return { ok: false, reason: `Worker URL must use https (got "${parsed.protocol}")` };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, reason: 'Worker URL must not contain credentials, query, or fragment' };
  }
  if (
    host === 'example.com' ||
    host.endsWith('.example.com') ||
    value.includes('<') ||
    value.includes('>')
  ) {
    return { ok: false, reason: `"${host}" is a placeholder host` };
  }
  return { ok: true, origin: `${parsed.protocol}//${parsed.host}` };
}

async function fetchJsonWithTimeout(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...options, signal: controller.signal });
    const contentType = (response.headers?.get?.('content-type') ?? '').toLowerCase();
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
    return { ok: response.ok, status: response.status, contentType, text, json };
  } finally {
    clearTimeout(timer);
  }
}

async function checkWorkerHealth({ workerUrl, fetchImpl, timeoutMs }) {
  const validated = validateWorkerUrl(workerUrl);
  if (!validated.ok) {
    return { name: 'worker-health', pass: false, detail: validated.reason };
  }
  try {
    const result = await fetchJsonWithTimeout(
      fetchImpl,
      `${validated.origin}/api/health`,
      { headers: { accept: 'application/json' }, redirect: 'follow' },
      timeoutMs,
    );
    if (result.status !== 200) {
      return { name: 'worker-health', pass: false, detail: `expected 200, got ${result.status}` };
    }
    if (
      result.contentType.includes('text/html') ||
      result.text.trimStart().startsWith('<!DOCTYPE')
    ) {
      return { name: 'worker-health', pass: false, detail: 'returned HTML instead of JSON' };
    }
    if (!result.json || result.json.ok !== true) {
      return { name: 'worker-health', pass: false, detail: 'expected JSON {"ok":true}' };
    }
    return {
      name: 'worker-health',
      pass: true,
      detail: `200 JSON {"ok":true} at ${validated.origin}/api/health`,
    };
  } catch (error) {
    return {
      name: 'worker-health',
      pass: false,
      detail: `request failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

async function checkWorkerCronSchedules({ apiBase, headers, target, fetchImpl, timeoutMs }) {
  if (target.crons.length === 0) {
    return {
      name: 'worker-crons',
      pass: true,
      detail: `no cron triggers declared for '${target.environment}'`,
    };
  }
  const url = `${apiBase}/workers/scripts/${encodeURIComponent(target.scriptName)}/schedules`;
  try {
    const result = await fetchJsonWithTimeout(fetchImpl, url, { headers }, timeoutMs);
    if (!result.ok || !result.json?.success) {
      const err = cloudflareError(result.json);
      return {
        name: 'worker-crons',
        pass: false,
        detail: `failed to query schedules for '${target.scriptName}': ${err?.message ?? `HTTP ${result.status}`}`,
      };
    }
    const schedules = result.json.result?.schedules ?? [];
    const liveCrons = new Set(
      schedules.map((item) => (typeof item?.cron === 'string' ? item.cron.trim() : '')),
    );
    const missing = target.crons.filter((cron) => !liveCrons.has(cron));
    if (missing.length > 0) {
      return {
        name: 'worker-crons',
        pass: false,
        detail: `missing cron trigger(s) on '${target.scriptName}': ${missing.join(', ')}`,
      };
    }
    return {
      name: 'worker-crons',
      pass: true,
      detail: `registered cron(s) on '${target.scriptName}': ${target.crons.join(', ')}`,
    };
  } catch (error) {
    return {
      name: 'worker-crons',
      pass: false,
      detail: `cron schedule check failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function consumerMatchesScript(consumer, scriptName) {
  return consumer?.script === scriptName || consumer?.service === scriptName;
}

async function checkWorkerQueues({ apiBase, headers, target, fetchImpl }) {
  if (target.consumers.length === 0) {
    return {
      name: 'worker-queues',
      pass: true,
      detail: `no queue consumers declared for '${target.environment}'`,
    };
  }
  const queueList = await listCloudflareQueues({ apiBase, headers, fetchImpl });
  if (queueList.error) {
    return {
      name: 'worker-queues',
      pass: false,
      detail: `failed to query Cloudflare Queues: ${queueList.error.message}`,
    };
  }

  const failures = [];
  for (const expected of target.consumers) {
    const liveQueue = queueList.queues.get(expected.queue);
    if (!liveQueue) {
      failures.push(`queue '${expected.queue}' not found`);
      continue;
    }
    const liveConsumers = Array.isArray(liveQueue.consumers) ? liveQueue.consumers : [];
    const attached = liveConsumers.some((consumer) =>
      consumerMatchesScript(consumer, target.scriptName),
    );
    if (!attached) {
      failures.push(`queue '${expected.queue}' has no consumer attached to '${target.scriptName}'`);
    }
    if (expected.deadLetterQueue && !queueList.queues.has(expected.deadLetterQueue)) {
      failures.push(`dead-letter queue '${expected.deadLetterQueue}' not found`);
    }
  }

  if (failures.length > 0) {
    return { name: 'worker-queues', pass: false, detail: failures.join('; ') };
  }
  const names = target.consumers.map((c) => c.queue).join(', ');
  return {
    name: 'worker-queues',
    pass: true,
    detail: `consumer(s) attached to '${target.scriptName}': ${names}`,
  };
}

/** Run standalone Worker post-deploy verification once. */
export async function verifyDeployedWorker({
  accountId,
  token,
  target,
  workerUrl,
  fetchImpl = globalThis.fetch,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}) {
  const apiBase = `${CLOUDFLARE_API_ROOT}/${encodeURIComponent(accountId)}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const checks = [
    await checkWorkerHealth({ workerUrl, fetchImpl, timeoutMs }),
    await checkWorkerCronSchedules({ apiBase, headers, target, fetchImpl, timeoutMs }),
    await checkWorkerQueues({ apiBase, headers, target, fetchImpl }),
  ];
  return { ok: checks.every((check) => check.pass), target, checks };
}

/** Parse config, verify credentials fail-closed, and run smoke checks with optional retries. */
export async function runWorkerSmoke({
  configPath = DEFAULT_CONFIG,
  environment = 'production',
  workerUrl = '',
  retries = 0,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  env = process.env,
  log = console,
  fetchImpl = globalThis.fetch,
  sleepImpl = sleep,
} = {}) {
  if (!existsSync(configPath)) {
    throw new Error(`Wrangler configuration file not found at: ${configPath}`);
  }
  const target = extractWorkerTarget(loadWranglerConfig(resolve(configPath)), environment);
  const credentials = resolveCloudflareCredentials(env);
  if (!credentials) {
    log.error(
      'Worker smoke failed: set both CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID; remote verification is required.',
    );
    return { ok: false, error: 'CREDENTIALS_MISSING', target, checks: [] };
  }

  let outcome;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    outcome = await verifyDeployedWorker({
      accountId: credentials.accountId,
      token: credentials.token,
      target,
      workerUrl,
      fetchImpl,
      timeoutMs,
    });
    if (outcome.ok || attempt === retries) break;
    await sleepImpl(RETRY_DELAY_MS);
  }

  for (const check of outcome.checks) {
    const mark = check.pass ? '✔' : '✘';
    log.log(`${mark} [${check.name}] ${check.detail}`);
  }
  const passed = outcome.checks.filter((check) => check.pass).length;
  log.log(
    `worker deploy smoke ${outcome.ok ? 'PASSED' : 'FAILED'} (${passed}/${outcome.checks.length} checks passed)`,
  );
  return outcome;
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      config: { type: 'string', default: DEFAULT_CONFIG },
      env: { type: 'string', default: 'production' },
      'worker-url': { type: 'string', default: '' },
      retries: { type: 'string', default: '0' },
      'timeout-ms': { type: 'string', default: String(DEFAULT_TIMEOUT_MS) },
      help: { type: 'boolean', default: false },
    },
  });

  if (values.help) {
    console.log(`Standalone Cloudflare Worker Post-Deploy Smoke Verifier

Usage:
  node scripts/worker-deploy-smoke.mjs --worker-url <url> [--config apps/worker/wrangler.jsonc] [--env production|preview] [--retries <n>]

Requires CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, and --worker-url. Verifies /api/health, declared cron triggers, and Queue consumer/DLQ attachment fail-closed.
`);
    return;
  }

  const retries = Math.max(0, Number.parseInt(values.retries, 10) || 0);
  const timeoutMs = Math.max(
    1_000,
    Number.parseInt(values['timeout-ms'], 10) || DEFAULT_TIMEOUT_MS,
  );
  const outcome = await runWorkerSmoke({
    configPath: resolve(values.config),
    environment: values.env,
    workerUrl: values['worker-url'],
    retries,
    timeoutMs,
  });
  if (!outcome.ok) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Worker smoke execution error: ${error.message}`);
    process.exitCode = 1;
  });
}
