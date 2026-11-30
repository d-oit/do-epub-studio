/**
 * Edge cache helpers for read-mostly public endpoints.
 *
 * Cloudflare's `caches.default` is a per-colo cache that survives
 * Worker deployments and is shared across all origins in the zone. For
 * public, read-mostly routes (catalog, public book metadata) we
 * short-circuit the request before hitting D1.
 *
 * Reference: ADR-112 (stream upload + edge cache), Plan 198-F3 (cross-isolate cache).
 */

// Cache version stored in KV for cross-isolate invalidation, scoped per ENVIRONMENT
// so preview deployments can never invalidate production's edge cache.
// Falls back to per-isolate Map when KV is unavailable (local dev).
const KV_CACHE_KEY_PREFIX = 'edge-cache:version';
const LOCAL_CACHE_VERSIONS = new Map<string, string>();

function resolveCacheEnvKey(env?: EdgeCacheEnv): string {
  const envName = env?.ENVIRONMENT?.trim();
  return envName ? `${KV_CACHE_KEY_PREFIX}:${envName}` : KV_CACHE_KEY_PREFIX;
}

export interface EdgeCacheEnv {
  CACHE_KV?: KVNamespace;
  ENVIRONMENT?: string;
}

/**
 * Get the current cache version. Prefers KV (cross-isolate) over local (per-isolate).
 */
export async function getCacheVersion(env?: EdgeCacheEnv): Promise<string> {
  const key = resolveCacheEnvKey(env);
  if (env?.CACHE_KV) {
    try {
      const kvVersion = await env.CACHE_KV.get(key);
      if (kvVersion) return kvVersion;
    } catch {
      // KV unavailable, fall back to local
    }
  }
  return LOCAL_CACHE_VERSIONS.get(key) ?? 'v1';
}

/**
 * Increment the cache version to invalidate all edge-cached entries.
 * Writes to KV when available for cross-isolate propagation.
 */
export async function bumpCacheVersion(env?: EdgeCacheEnv): Promise<void> {
  const key = resolveCacheEnvKey(env);
  const newVersion = `v${Date.now()}`;
  LOCAL_CACHE_VERSIONS.set(key, newVersion);

  if (env?.CACHE_KV) {
    try {
      await env.CACHE_KV.put(key, newVersion, { expirationTtl: 86400 });
    } catch {
      // KV write failed; local version is still bumped for this isolate
    }
  }
}

const FORWARDED_HEADERS = ['Accept-Language', 'Accept'] as const;

export interface EdgeCacheOptions {
  /** Cache-Control header applied to the stored and returned response. */
  cacheControl: string;
  /** Optional override of the cache key prefix (default: edge-cache:CACHE_VERSION). */
  keyPrefix?: string;
  /** Optional env for KV-backed cache version lookup. */
  env?: EdgeCacheEnv;
}

/**
 * Look up a request in `caches.default` and return the stored response
 * when present. The cache key is derived from the original URL and the
 * subset of headers that affect content negotiation (Accept-Language,
 * Accept).
 */
export async function buildCacheKey(
  request: Request,
  env?: EdgeCacheEnv,
  prefix?: string,
): Promise<Request> {
  const version = await getCacheVersion(env);
  const resolvedPrefix = prefix ?? `edge-cache:${version}`;
  const url = new URL(request.url);
  const keyUrl = new URL(url.toString());
  keyUrl.searchParams.sort();
  const filtered = new Headers();
  for (const name of FORWARDED_HEADERS) {
    const value = request.headers.get(name);
    if (value) filtered.set(name, value);
  }
  // The Cache API only accepts http(s) keys and throws on any other scheme, so
  // the version/prefix rides in the path of a synthetic origin instead of
  // forming a `edge-cache:v1:...` URL. That scheme made every catalog request
  // fail with a 500 wherever `caches.default` exists (wrangler dev and
  // production), while unit tests — which have no Cache API — passed.
  const keyPath = `${keyUrl.pathname}${keyUrl.search}`;
  // Preview and production can share a cache and the KV invalidation version,
  // while reading different D1 databases. Preserve the request origin and
  // environment in every key so one deployment cannot serve another's catalog.
  const scope = `${encodeURIComponent(url.origin)}/${encodeURIComponent(env?.ENVIRONMENT ?? '')}`;
  const key = `https://edge-cache.invalid/${encodeURIComponent(resolvedPrefix)}/${scope}${keyPath}`;
  return new Request(key, { method: 'GET', headers: filtered });
}

interface EdgeCacheStorage {
  readonly default?: Cache;
}

export interface EdgeCacheContext {
  waitUntil: (promise: Promise<unknown>) => void;
}

/**
 * Short-circuit a request via `caches.default`. On hit, return the
 * stored Response with a `x-cache: HIT` header appended. On miss, call
 * `handler`, wrap the response in `Cache-Control` (if not already set),
 * and write it to the cache in the background via `ctx.waitUntil`.
 */
export async function withEdgeCache(
  request: Request,
  handler: () => Promise<Response>,
  options: EdgeCacheOptions,
  ctx: EdgeCacheContext,
): Promise<Response> {
  const cache = (globalThis as { caches?: EdgeCacheStorage }).caches;
  const cacheKey = await buildCacheKey(request, options.env, options.keyPrefix);

  if (cache?.default) {
    const hit = await cache.default.match(cacheKey);
    if (hit) {
      // Preserve the original Cache-Control from the cached response and
      // add a HIT marker for observability.
      const headers = new Headers(hit.headers);
      if (!headers.has('Cache-Control')) {
        headers.set('Cache-Control', options.cacheControl);
      }
      headers.set('x-cache', 'HIT');
      return new Response(hit.body, {
        status: hit.status,
        statusText: hit.statusText,
        headers,
      });
    }
  }

  const response = await handler();
  // Only cache fully-OK JSON responses. Streaming or auth-dependent
  // responses are skipped.
  if (
    response.status === 200 &&
    cache?.default &&
    response.body != null &&
    !response.headers.has('Cache-Control')
  ) {
    const headers = new Headers(response.headers);
    headers.set('Cache-Control', options.cacheControl);
    const toCache = new Response(response.clone().body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
    ctx.waitUntil(cache.default.put(cacheKey, toCache).catch(() => undefined));
  }
  if (response.status === 200) {
    const headers = new Headers(response.headers);
    if (!headers.has('Cache-Control')) {
      headers.set('Cache-Control', options.cacheControl);
    }
    headers.set('x-cache', 'MISS');
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  return response;
}

/** Default public-cache directive for read-mostly endpoints. */
export const PUBLIC_CACHE_CONTROL =
  'public, max-age=60, s-maxage=300, stale-while-revalidate=86400';
