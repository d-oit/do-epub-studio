/// <reference types="@cloudflare/workers-types" />
import { DurableObject } from 'cloudflare:workers';
import { matchBounded } from '@do-epub-studio/shared';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

interface RateLimitConfig {
  maxRequests: number;
  windowMs: number;
}

const DEFAULT_CONFIG: RateLimitConfig = {
  maxRequests: 100,
  windowMs: 60_000,
};

const MAX_REQUESTS_CAP = 100_000;
const MAX_WINDOW_MS = 86_400_000; // 24h

function parsePositiveInt(raw: string | null, fallback: number, max: number): number {
  if (raw === null || raw.trim() === '') return fallback;
  const parsed = Number(raw);
  const floored = Math.floor(parsed);
  if (!Number.isFinite(parsed) || floored < 1) return fallback;
  return Math.min(floored, max);
}

export class RateLimiterDO extends DurableObject {
  async alarm(): Promise<void> {
    const now = Date.now();
    const entries = await this.ctx.storage.list<RateLimitEntry>();
    const expired = [...entries].filter(([, e]) => now >= e.resetAt).map(([k]) => k);

    if (expired.length > 0) {
      await this.ctx.storage.delete(expired);
    }

    const remaining = [...entries].filter(([, e]) => now < e.resetAt);
    if (remaining.length > 0) {
      const nextReset = Math.min(...remaining.map(([, e]) => e.resetAt));
      await this.ctx.storage.setAlarm(nextReset);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'POST' && path.startsWith('/reset/')) {
      return this.handleReset(path.slice('/reset/'.length));
    }

    if (request.method === 'DELETE' && path.startsWith('/key/')) {
      return this.handleDeleteKey(path.slice('/key/'.length));
    }

    const checkMatch = matchBounded(/^\/check\/([^/]+)\/([^/]+)$/, path, 1024);
    if (request.method === 'GET' && checkMatch) {
      const key = checkMatch[1];
      const scope = checkMatch[2];
      if (!key || !scope) return new Response('Not found', { status: 404 });
      const maxRequests = parsePositiveInt(
        url.searchParams.get('maxRequests'),
        DEFAULT_CONFIG.maxRequests,
        MAX_REQUESTS_CAP,
      );
      const windowMs = parsePositiveInt(
        url.searchParams.get('windowMs'),
        DEFAULT_CONFIG.windowMs,
        MAX_WINDOW_MS,
      );
      return this.handleCheck(key, scope, { maxRequests, windowMs });
    }

    return new Response('Not found', { status: 404 });
  }

  private async handleCheck(
    namespace: string,
    key: string,
    config: RateLimitConfig,
  ): Promise<Response> {
    const entryKey = `${namespace}:${key}`;
    const now = Date.now();
    let entry = await this.ctx.storage.get<RateLimitEntry>(entryKey);

    if (!entry || now >= entry.resetAt) {
      entry = { count: 1, resetAt: now + config.windowMs };
      await this.ctx.storage.put(entryKey, entry);

      const currentAlarm = await this.ctx.storage.getAlarm();
      if (currentAlarm === null || currentAlarm > entry.resetAt) {
        await this.ctx.storage.setAlarm(entry.resetAt);
      }

      return Response.json({
        allowed: true,
        remaining: config.maxRequests - 1,
        resetAt: entry.resetAt,
      });
    }

    entry.count += 1;
    await this.ctx.storage.put(entryKey, entry);

    return Response.json({
      allowed: entry.count <= config.maxRequests,
      remaining: Math.max(0, config.maxRequests - entry.count),
      resetAt: entry.resetAt,
    });
  }

  private async handleDeleteKey(namespaceAndKey: string): Promise<Response> {
    // namespaceAndKey is "namespace/key" — split on first slash only
    const slashIdx = namespaceAndKey.indexOf('/');
    if (slashIdx === -1) {
      return new Response('Bad request', { status: 400 });
    }
    const namespace = namespaceAndKey.slice(0, slashIdx);
    const key = namespaceAndKey.slice(slashIdx + 1);
    if (!namespace || !key) {
      return new Response('Bad request', { status: 400 });
    }
    await this.ctx.storage.delete(`${namespace}:${key}`);
    return new Response(null, { status: 204 });
  }

  private async handleReset(namespace: string): Promise<Response> {
    if (namespace) {
      const entries = await this.ctx.storage.list<RateLimitEntry>({ prefix: `${namespace}:` });
      const keys = [...entries.keys()];
      if (keys.length > 0) {
        await this.ctx.storage.delete(keys);
      }
    } else {
      await this.ctx.storage.deleteAll();
    }
    return new Response(null, { status: 204 });
  }
}
