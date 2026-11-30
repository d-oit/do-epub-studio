import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  extractWorkerTarget,
  runWorkerSmoke,
  validateWorkerUrl,
  verifyDeployedWorker,
} from '../worker-deploy-smoke.mjs';

const workerConfigPath = fileURLToPath(
  new URL('../../apps/worker/wrangler.jsonc', import.meta.url),
);

function mockResponse(status, body, contentType = 'application/json') {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (name.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

describe('worker-deploy-smoke', () => {
  it('validates Worker URLs and rejects placeholder or non-HTTPS hosts', () => {
    expect(validateWorkerUrl('https://do-epub-studio-worker.example-org.workers.dev').ok).toBe(
      true,
    );
    expect(validateWorkerUrl('http://localhost:8787').ok).toBe(true);
    expect(validateWorkerUrl('http://[::1]:8787').ok).toBe(true);
    expect(validateWorkerUrl('').ok).toBe(false);
    expect(validateWorkerUrl('http://worker.prod.internal').ok).toBe(false);
    expect(validateWorkerUrl('https://api.example.com').ok).toBe(false);
    expect(validateWorkerUrl('https://<your-worker>.workers.dev').ok).toBe(false);
  });

  it('extracts script name, cron triggers, and queue consumers from config', () => {
    const config = {
      name: 'prod-worker',
      triggers: { crons: ['0 3 * * 0'] },
      queues: {
        consumers: [{ queue: 'prod-q', dead_letter_queue: 'prod-dlq' }],
      },
      env: {
        preview: {
          name: 'preview-worker',
          queues: {
            consumers: [{ queue: 'preview-q', dead_letter_queue: 'preview-dlq' }],
          },
        },
      },
    };

    expect(extractWorkerTarget(config, 'production')).toEqual({
      environment: 'production',
      scriptName: 'prod-worker',
      crons: ['0 3 * * 0'],
      consumers: [{ queue: 'prod-q', deadLetterQueue: 'prod-dlq' }],
    });
    expect(extractWorkerTarget(config, 'preview')).toEqual({
      environment: 'preview',
      scriptName: 'preview-worker',
      crons: [],
      consumers: [{ queue: 'preview-q', deadLetterQueue: 'preview-dlq' }],
    });
  });

  it('verifies /api/health, cron schedules, and Queue consumer + DLQ attachment for apps/worker/wrangler.jsonc', async () => {
    const requestedUrls = [];
    const fetchImpl = vi.fn(async (url) => {
      requestedUrls.push(String(url));
      if (String(url).endsWith('/api/health')) {
        return mockResponse(200, { ok: true, service: 'do-epub-studio-worker' });
      }
      if (String(url).includes('/workers/scripts/do-epub-studio-worker/schedules')) {
        return mockResponse(200, {
          success: true,
          result: { schedules: [{ cron: '0 3 * * 0' }] },
        });
      }
      if (String(url).includes('/queues')) {
        return mockResponse(200, {
          success: true,
          result: [
            {
              queue_name: 'do-epub-studio-epub-validation',
              consumers: [{ script: 'do-epub-studio-worker' }],
            },
            {
              queue_name: 'do-epub-studio-epub-validation-dlq',
              consumers: [],
            },
          ],
          result_info: { total_pages: 1 },
        });
      }
      return mockResponse(404, { success: false });
    });

    const outcome = await runWorkerSmoke({
      configPath: workerConfigPath,
      environment: 'production',
      workerUrl: 'https://do-epub-studio-worker.d-oit.workers.dev',
      env: { CLOUDFLARE_API_TOKEN: 'test-token', CLOUDFLARE_ACCOUNT_ID: 'acct-1' },
      log: { log: vi.fn(), error: vi.fn() },
      fetchImpl,
    });

    expect(outcome.ok).toBe(true);
    expect(outcome.checks).toHaveLength(3);
    expect(outcome.checks.every((check) => check.pass)).toBe(true);
    expect(requestedUrls).toEqual(
      expect.arrayContaining([
        'https://do-epub-studio-worker.d-oit.workers.dev/api/health',
        'https://api.cloudflare.com/client/v4/accounts/acct-1/workers/scripts/do-epub-studio-worker/schedules',
      ]),
    );
  });

  it('fails closed when the cron trigger is missing or the Queue consumer is detached', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/schedules')) {
        return mockResponse(200, { success: true, result: { schedules: [] } });
      }
      if (String(url).includes('/queues')) {
        return mockResponse(200, {
          success: true,
          result: [
            {
              queue_name: 'prod-q',
              consumers: [{ script: 'wrong-worker' }],
            },
          ],
          result_info: { total_pages: 1 },
        });
      }
      return mockResponse(503, 'unavailable', 'text/plain');
    });

    const outcome = await verifyDeployedWorker({
      accountId: 'acct-1',
      token: 'test-token',
      workerUrl: 'https://worker.d-oit.workers.dev',
      target: {
        environment: 'production',
        scriptName: 'do-epub-studio-worker',
        crons: ['0 3 * * 0'],
        consumers: [{ queue: 'prod-q', deadLetterQueue: 'prod-dlq' }],
      },
      fetchImpl,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.checks.find((c) => c.name === 'worker-health')?.pass).toBe(false);
    expect(outcome.checks.find((c) => c.name === 'worker-crons')?.detail).toContain('0 3 * * 0');
    expect(outcome.checks.find((c) => c.name === 'worker-queues')?.detail).toContain(
      'no consumer attached',
    );
    expect(outcome.checks.find((c) => c.name === 'worker-queues')?.detail).toContain('prod-dlq');
  });

  it('fails closed when Cloudflare credentials are absent', async () => {
    const log = { log: vi.fn(), error: vi.fn() };
    const fetchImpl = vi.fn();
    const outcome = await runWorkerSmoke({
      configPath: workerConfigPath,
      environment: 'production',
      env: {},
      log,
      fetchImpl,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe('CREDENTIALS_MISSING');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('fails closed when workerUrl is empty even if Cloudflare API checks pass', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/schedules')) {
        return mockResponse(200, { success: true, result: { schedules: [{ cron: '0 3 * * 0' }] } });
      }
      if (String(url).includes('/queues')) {
        return mockResponse(200, {
          success: true,
          result: [
            {
              queue_name: 'do-epub-studio-epub-validation',
              consumers: [{ script: 'do-epub-studio-worker' }],
            },
            {
              queue_name: 'do-epub-studio-epub-validation-dlq',
              consumers: [],
            },
          ],
          result_info: { total_pages: 1 },
        });
      }
      return mockResponse(200, { ok: true });
    });

    const outcome = await runWorkerSmoke({
      configPath: workerConfigPath,
      environment: 'production',
      workerUrl: '',
      env: { CLOUDFLARE_API_TOKEN: 'test-token', CLOUDFLARE_ACCOUNT_ID: 'acct-1' },
      log: { log: vi.fn(), error: vi.fn() },
      fetchImpl,
    });

    expect(outcome.ok).toBe(false);
    expect(outcome.checks.find((c) => c.name === 'worker-health')?.pass).toBe(false);
    expect(outcome.checks.find((c) => c.name === 'worker-health')?.detail).toContain('empty');
  });

  it('retries transient edge propagation failures before succeeding', async () => {
    let attempts = 0;
    const sleepImpl = vi.fn(async () => {});
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).endsWith('/api/health')) {
        attempts += 1;
        return attempts === 1
          ? mockResponse(502, 'propagating', 'text/plain')
          : mockResponse(200, { ok: true });
      }
      if (String(url).includes('/queues')) {
        return mockResponse(200, {
          success: true,
          result: [
            {
              queue_name: 'do-epub-studio-epub-validation-preview',
              consumers: [{ service: 'do-epub-studio-worker-preview' }],
            },
            {
              queue_name: 'do-epub-studio-epub-validation-preview-dlq',
              consumers: [],
            },
          ],
          result_info: { total_pages: 1 },
        });
      }
      return mockResponse(200, { success: true, result: { schedules: [] } });
    });

    const outcome = await runWorkerSmoke({
      configPath: workerConfigPath,
      environment: 'preview',
      workerUrl: 'https://do-epub-studio-worker-preview.d-oit.workers.dev',
      retries: 2,
      env: { CLOUDFLARE_API_TOKEN: 'test-token', CLOUDFLARE_ACCOUNT_ID: 'acct-1' },
      log: { log: vi.fn(), error: vi.fn() },
      fetchImpl,
      sleepImpl,
    });

    expect(outcome.ok).toBe(true);
    expect(sleepImpl).toHaveBeenCalledTimes(1);
  });
});
