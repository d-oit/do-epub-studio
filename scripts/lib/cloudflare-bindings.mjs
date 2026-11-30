/**
 * Shared Wrangler binding extraction, environment isolation checks (ADR-1014/1015),
 * and Cloudflare API helpers for preflight and standalone Worker deploy smoke checks.
 */
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const CLOUDFLARE_API_ROOT = 'https://api.cloudflare.com/client/v4/accounts';

/** Extract producer, consumer, and dead-letter queue references without duplicates. */
export function extractQueueBindings(config = {}) {
  const queues = new Map();
  for (const producer of config.queues?.producers ?? []) {
    const key = typeof producer?.queue === 'string' ? producer.queue : `producer:${queues.size}`;
    queues.set(key, { queue: producer?.queue, binding: producer?.binding, role: 'producer' });
  }
  for (const consumer of config.queues?.consumers ?? []) {
    const key = typeof consumer?.queue === 'string' ? consumer.queue : `consumer:${queues.size}`;
    if (!queues.has(key)) queues.set(key, { queue: consumer?.queue, role: 'consumer' });
    if (typeof consumer?.dead_letter_queue === 'string' && consumer.dead_letter_queue.trim()) {
      const dlqName = consumer.dead_letter_queue.trim();
      if (!queues.has(dlqName)) {
        queues.set(dlqName, { queue: dlqName, role: 'dead_letter_queue' });
      }
    }
  }
  return [...queues.values()];
}

/** Extract resource bindings from the raw Wrangler configuration. */
export function extractResourceBindings(config) {
  return {
    production: {
      d1: config.d1_databases ?? [],
      kv: config.kv_namespaces ?? [],
      r2: config.r2_buckets ?? [],
      queues: extractQueueBindings(config),
    },
    preview: {
      d1: config.env?.preview?.d1_databases ?? [],
      kv: config.env?.preview?.kv_namespaces ?? [],
      r2: config.env?.preview?.r2_buckets ?? [],
      queues: extractQueueBindings(config.env?.preview ?? {}),
    },
  };
}

/**
 * Enforce ADR-1014 / ADR-1015 production-vs-preview isolation for stateful bindings.
 * D1 databases, R2 buckets, and Queues/DLQs must never be shared across environments.
 * (KV namespaces may share an ID when keys are explicitly prefixed by ENVIRONMENT.)
 */
export function verifyEnvironmentIsolation(bindings) {
  const issues = [];
  const prodD1Ids = new Set(
    (bindings.production?.d1 ?? []).map((b) => b?.database_id).filter(Boolean),
  );
  const prodD1Names = new Set(
    (bindings.production?.d1 ?? []).map((b) => b?.database_name).filter(Boolean),
  );
  for (const previewDb of bindings.preview?.d1 ?? []) {
    if (previewDb?.database_id && prodD1Ids.has(previewDb.database_id)) {
      issues.push({
        type: 'D1_ISOLATION_VIOLATION',
        name: previewDb.database_name ?? previewDb.database_id,
        env: 'preview',
        code: 0,
        message: `Preview D1 database '${previewDb.database_name ?? previewDb.database_id}' reuses production database_id '${previewDb.database_id}' (violates ADR-1014).`,
        resolution:
          'Provision a dedicated preview D1 database and update env.preview.d1_databases.',
      });
    } else if (previewDb?.database_name && prodD1Names.has(previewDb.database_name)) {
      issues.push({
        type: 'D1_ISOLATION_VIOLATION',
        name: previewDb.database_name,
        env: 'preview',
        code: 0,
        message: `Preview D1 database '${previewDb.database_name}' reuses a production database_name (violates ADR-1014).`,
        resolution: 'Use a distinct preview database_name in env.preview.d1_databases.',
      });
    }
  }

  const prodBuckets = new Set(
    (bindings.production?.r2 ?? []).map((b) => b?.bucket_name).filter(Boolean),
  );
  for (const previewBucket of bindings.preview?.r2 ?? []) {
    if (previewBucket?.bucket_name && prodBuckets.has(previewBucket.bucket_name)) {
      issues.push({
        type: 'R2_ISOLATION_VIOLATION',
        name: previewBucket.bucket_name,
        env: 'preview',
        code: 0,
        message: `Preview R2 bucket '${previewBucket.bucket_name}' reuses a production bucket_name (violates ADR-1014).`,
        resolution: 'Provision a dedicated preview R2 bucket and update env.preview.r2_buckets.',
      });
    }
  }

  const prodQueues = new Set(
    (bindings.production?.queues ?? []).map((b) => b?.queue).filter(Boolean),
  );
  for (const previewQueue of bindings.preview?.queues ?? []) {
    if (previewQueue?.queue && prodQueues.has(previewQueue.queue)) {
      issues.push({
        type: 'QUEUE_ISOLATION_VIOLATION',
        name: previewQueue.queue,
        env: 'preview',
        code: 0,
        message: `Preview Queue '${previewQueue.queue}' reuses a production queue name (violates ADR-1014).`,
        resolution: 'Provision a dedicated preview Queue/DLQ and update env.preview.queues.',
      });
    }
  }

  return issues;
}

/** Cloudflare API tokens and account IDs must be explicit; never guess an account. */
export function resolveCloudflareCredentials(env = process.env) {
  if (!env.CLOUDFLARE_API_TOKEN || !env.CLOUDFLARE_ACCOUNT_ID) return null;
  return {
    token: env.CLOUDFLARE_API_TOKEN,
    accountId: env.CLOUDFLARE_ACCOUNT_ID,
  };
}

export function loadWranglerConfig(configPath) {
  const { experimental_readRawConfig } = require('wrangler');
  const { rawConfig } = experimental_readRawConfig({ config: configPath });
  if (!rawConfig) throw new Error(`Unable to read Wrangler configuration at ${configPath}`);
  return rawConfig;
}

export function cloudflareError(data) {
  return data?.errors?.[0];
}

/** List Cloudflare Queues (full records) across paginated account API pages. */
export async function listCloudflareQueues({ apiBase, headers, fetchImpl }) {
  const queues = new Map();
  const pageSize = 100;

  for (let page = 1; page <= 100; page += 1) {
    let response;
    let data;
    try {
      response = await fetchImpl(`${apiBase}/queues?per_page=${pageSize}&page=${page}`, {
        headers,
      });
      data = await response.json().catch(() => null);
    } catch (error) {
      return {
        queues: null,
        error: {
          code: 0,
          message: `Network error listing Cloudflare Queues: ${error instanceof Error ? error.message : String(error)}`,
        },
      };
    }

    if (!response.ok || !data?.success || !Array.isArray(data.result)) {
      const error = cloudflareError(data);
      return {
        queues: null,
        error: {
          code: error?.code ?? response.status,
          message: error?.message ?? `Cloudflare API returned HTTP ${response.status}.`,
        },
      };
    }

    for (const queue of data.result) {
      if (typeof queue?.queue_name === 'string') {
        queues.set(queue.queue_name, queue);
      }
    }

    const totalPages = Number(data.result_info?.total_pages);
    if (data.result.length < pageSize || (Number.isFinite(totalPages) && page >= totalPages)) {
      return { queues, error: null };
    }
  }

  return {
    queues: null,
    error: { code: 0, message: 'Cloudflare Queue list exceeded the 100-page preflight limit.' },
  };
}
