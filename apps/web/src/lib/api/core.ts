import { createSpanId, createTraceId } from '@do-epub-studio/shared';
import { logClientEvent } from '../client-logger';
import { getCurrentLocale } from '../../stores/locale';
import { useAuthStore } from '../../stores/auth';
import { resolveApiBaseUrl } from '../../config/api-origin';

/**
 * API base URL (issue #1482). Production builds must reach the Worker via a
 * configured `VITE_API_BASE_URL` or a same-origin `/api/*` route provided by
 * the hosting layer (Cloudflare Pages in production; Render's explicit demo
 * rewrite to Pages preview) — never a hardcoded localhost (banned in
 * docs/banned-patterns.md). `VITE_API_BASE_URL` is validated at build time
 * in `vite.config.ts` (https, no placeholders, no SPA-only host); an invalid
 * production value fails the build. Dev builds fall back to the local
 * Wrangler instance for `pnpm dev` without a `.env.local`.
 */
function getOrigin(): string {
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  if (typeof self !== 'undefined' && self.location?.origin) {
    return self.location.origin;
  }
  return '';
}

const apiOrigin = resolveApiBaseUrl({
  raw: import.meta.env.VITE_API_BASE_URL,
  isProduction: import.meta.env.PROD,
});

export const API_BASE_URL =
  apiOrigin.kind === 'configured'
    ? apiOrigin.url
    : import.meta.env.PROD
      ? getOrigin()
      : 'http://localhost:8787';

interface ApiResponse<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; traceId?: string };
}

export interface ApiRequestOptions extends RequestInit {
  token?: string;
  timeoutMs?: number;
  responseType?: 'json' | 'arrayBuffer';
}

/**
 * Endpoints that answer 401 for a failed *credential check* while the caller's
 * session is still valid. Tearing the session down on those responses logs the
 * user out for mistyping a password, so they are handed back to the caller.
 */
function isCredentialCheckEndpoint(endpoint: string): boolean {
  return (
    endpoint.includes('/api/access/request') ||
    endpoint.includes('/api/admin/login') ||
    endpoint.includes('/api/admin/account/password-change') ||
    endpoint.includes('/api/admin/account/step-up')
  );
}

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 200;
const MAX_RETRY_AFTER_MS = 120_000;
// Keep request handles, not bearer tokens, so an auth transition can abort stale work.
const authenticatedRequests = new Set<AbortController>();

/**
 * Parses a `Retry-After` header value (seconds or HTTP-date per RFC 7231)
 * into milliseconds. Returns null for absent/malformed values so callers
 * fall back to exponential backoff. Clamped to MAX_RETRY_AFTER_MS so a
 * malicious or broken server cannot lock the queue indefinitely.
 */
function parseRetryAfter(header: string | null): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (!trimmed) return null;

  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }

  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta <= 0) return 0;
    return Math.min(delta, MAX_RETRY_AFTER_MS);
  }

  return null;
}

useAuthStore.subscribe?.((state, previousState) => {
  if (state.sessionToken === previousState.sessionToken) return;
  for (const controller of authenticatedRequests) controller.abort();
  authenticatedRequests.clear();
});

function trackAuthenticatedRequest(
  sessionToken: string | null,
  controller: AbortController,
): () => void {
  if (!sessionToken) return () => {};
  if (useAuthStore.getState().sessionToken !== sessionToken) {
    controller.abort();
    return () => {};
  }

  authenticatedRequests.add(controller);
  return () => {
    authenticatedRequests.delete(controller);
  };
}

/**
 * Retries on network errors (TypeError) and 5xx; never on 4xx or timeouts.
 * A timeout aborts with a DOMException named `TimeoutError`, and a caller
 * cancellation with `AbortError` — neither is a network failure.
 */
function isRetryable(error: unknown, status?: number): boolean {
  if (status && status >= 500) return true;
  const name = (error as Error | undefined)?.name;
  if (name === 'TimeoutError' || name === 'AbortError') return false;
  return error instanceof TypeError;
}

/** Exponential backoff: 200ms, 400ms, 800ms. Honors server Retry-After hint when provided. */
function backoff(attempt: number, retryAfterMs?: number | null): Promise<void> {
  const exponentialDelay = INITIAL_BACKOFF_MS * 2 ** attempt;
  const delay =
    retryAfterMs != null ? Math.max(retryAfterMs, exponentialDelay) : exponentialDelay;
  return new Promise((resolve) => setTimeout(resolve, delay));
}

/** Bearer token of the request that was rejected, or null when it sent none. */
function requestToken(headers: HeadersInit | undefined): string | null {
  if (!headers) return null;
  const merged = new Headers(headers);
  const authorization = merged.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;
  return authorization.slice('Bearer '.length);
}

/**
 * Logs out only when the rejected request carries the session token that is
 * still current. Requests without a token cannot invalidate a live session,
 * and a stale request cannot sign out a newer session.
 */
function handleUnauthorized(rejectedToken: string | null) {
  const state = useAuthStore.getState();
  if (!rejectedToken || !state.sessionToken || rejectedToken !== state.sessionToken) return;
  state.logout('expired');
  // Load teardown code only when auth expires; it keeps IndexedDB out of the
  // shell's static dependency graph.
  void import('../offline/auth-loss-cleanup')
    .then(({ clearEncryptedDataOnAuthLoss }) => clearEncryptedDataOnAuthLoss(rejectedToken))
    .catch((err) => {
      const errorObj = err instanceof Error ? err : new Error(String(err));
      logClientEvent({
        level: 'error',
        traceId: createTraceId(),
        event: 'auth.teardown_failed',
        error: { name: errorObj.name, message: errorObj.message, stack: errorObj.stack },
      });
    });
  if (typeof window !== 'undefined' && 'caches' in window) {
    void window.caches.delete('book-content').catch(() => {});
  }
}

/** Core API request: observability, timeout, retry w/ backoff, error handling. */
export async function apiRequest<T>(endpoint: string, options: ApiRequestOptions = {}): Promise<T> {
  const { token, timeoutMs, responseType = 'json', ...requestInit } = options;
  const traceId = createTraceId();
  const spanId = createSpanId();
  let lastRetryAfterMs: number | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    if (attempt > 0) {
      await backoff(attempt - 1, lastRetryAfterMs);
      lastRetryAfterMs = null;
    }

    const controller = new AbortController();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      // Named so the catch below can distinguish our deadline from a caller
      // cancellation: an unnamed DOMException reports name === 'Error'.
      controller.abort(new DOMException('Request timeout', 'TimeoutError'));
    }, timeoutMs ?? DEFAULT_TIMEOUT_MS);

    if (requestInit.signal?.aborted) {
      controller.abort(requestInit.signal.reason);
    } else if (requestInit.signal) {
      requestInit.signal.addEventListener(
        'abort',
        () => controller.abort(requestInit.signal?.reason),
        { once: true },
      );
    }

    const headers: HeadersInit = {
      'Content-Type': 'application/json',
      'X-Trace-Id': traceId,
      'X-Span-Id': spanId,
      'Accept-Language': getCurrentLocale(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...requestInit.headers,
    };

    const sentToken = requestToken(headers);
    const releaseSessionRequest = trackAuthenticatedRequest(sentToken, controller);

    let responseStatus: number | undefined;
    try {
      // nosemgrep: node/ssrf — endpoint is always an internal path literal, never user-supplied
      const response = await fetch(`${API_BASE_URL}${endpoint}`, {
        ...requestInit,
        headers,
        signal: controller.signal,
      });
      clearTimeout(timeout);
      responseStatus = response.status;
      if (response.status === 401 && !isCredentialCheckEndpoint(endpoint)) {
        handleUnauthorized(sentToken);
        const err = new Error('Session expired');
        (err as Error & { status?: number }).status = 401;
        throw err;
      }
      if ((response.status >= 500 || response.status === 429) && attempt < MAX_RETRIES) {
        lastRetryAfterMs = parseRetryAfter(response.headers.get('Retry-After'));
        logClientEvent({
          level: 'warn',
          event: 'api.retry',
          traceId,
          spanId,
          metadata: {
            endpoint,
            status: response.status,
            attempt: attempt + 1,
            retryAfterMs: lastRetryAfterMs,
          },
        });
        continue;
      }
      if (responseType === 'arrayBuffer' && response.ok) {
        const data = await response.arrayBuffer();
        logClientEvent({
          level: 'info',
          event: 'api.success',
          traceId,
          spanId,
          metadata: { endpoint, status: response.status },
        });
        return data as T;
      }
      let data: ApiResponse<T> | undefined;
      try {
        data = (await response.json()) as ApiResponse<T>;
      } catch (error) {
        logClientEvent({
          level: 'error',
          event: 'api.parse-error',
          traceId,
          spanId,
          metadata: { endpoint, status: response.status },
          error: { name: (error as Error).name, message: (error as Error).message },
        });
        const parseErr = new Error('Invalid server response', { cause: error });
        const annotated = parseErr as Error & { status?: number; traceId?: string };
        annotated.status = response.status;
        annotated.traceId = response.headers.get('x-trace-id') ?? traceId;
        throw parseErr;
      }
      if (!data.ok) {
        const errorMessage = data.error?.message ?? 'Request failed';
        const apiError = new Error(errorMessage);
        const annotated = apiError as Error & { code?: string; status?: number; traceId?: string };
        annotated.code = data.error?.code;
        annotated.status = response.status;
        annotated.traceId = data.error?.traceId ?? response.headers.get('x-trace-id') ?? traceId;
        logClientEvent({
          level: 'error',
          event: 'api.error',
          traceId,
          spanId,
          metadata: { endpoint, status: response.status },
          error: { name: apiError.name, message: apiError.message, stack: apiError.stack },
        });
        throw apiError;
      }
      logClientEvent({
        level: 'info',
        event: 'api.success',
        traceId,
        spanId,
        metadata: { endpoint, status: response.status },
      });
      return data.data as T;
    } catch (error) {
      clearTimeout(timeout);
      const errorName = (error as Error).name;
      // Caller cancellation (unmount, superseded request) is not a failure and
      // must not be reported as one; only our own deadline is a timeout.
      if (
        !timedOut &&
        (controller.signal.aborted || errorName === 'AbortError' || requestInit.signal?.aborted)
      ) {
        logClientEvent({
          level: 'info',
          event: 'api.cancelled',
          traceId,
          spanId,
          metadata: { endpoint },
          error: { name: errorName, message: (error as Error).message },
        });
        throw error;
      }
      if (timedOut || errorName === 'TimeoutError') {
        logClientEvent({
          level: 'error',
          event: 'api.timeout',
          traceId,
          spanId,
          metadata: { endpoint },
          error: { name: errorName, message: (error as Error).message },
        });
        throw error;
      }
      if (!isRetryable(error, responseStatus) || attempt >= MAX_RETRIES) {
        logClientEvent({
          level: 'error',
          event: responseStatus && responseStatus >= 500 ? 'api.server-error' : 'api.network-error',
          traceId,
          spanId,
          metadata: { endpoint, attempt: attempt + 1 },
          error: {
            name: (error as Error).name,
            message: (error as Error).message,
            stack: (error as Error).stack,
          },
        });
        throw error;
      }
      logClientEvent({
        level: 'warn',
        event: 'api.retry',
        traceId,
        spanId,
        metadata: { endpoint, attempt: attempt + 1, error: (error as Error).message },
      });
    } finally {
      releaseSessionRequest();
    }
  }
  throw new Error('Max retries exceeded');
}

/** Non-throwing API helper: returns raw Response w/ observability + 401 handling. */
async function apiRaw(
  endpoint: string,
  method: string,
  data?: unknown,
  options?: ApiRequestOptions,
): Promise<Response> {
  const traceId = createTraceId();
  const spanId = createSpanId();
  const sentToken = requestToken(options?.headers);
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Request timeout', 'TimeoutError'));
  }, options?.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  if (options?.signal?.aborted) {
    controller.abort(options.signal.reason);
  } else if (options?.signal) {
    options.signal.addEventListener('abort', () => controller.abort(options.signal?.reason), {
      once: true,
    });
  }
  const releaseSessionRequest = trackAuthenticatedRequest(sentToken, controller);

  let res: Response;
  try {
    // nosemgrep: node/ssrf — endpoint is always an internal path literal, never user-supplied
    res = await fetch(`${API_BASE_URL}${endpoint}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'X-Trace-Id': traceId,
        'X-Span-Id': spanId,
        'Accept-Language': getCurrentLocale(),
        ...options?.headers,
      },
      body: data ? JSON.stringify(data) : undefined,
      ...options,
      signal: controller.signal,
    });
  } catch (error) {
    if (timedOut || (error as Error).name === 'TimeoutError') {
      logClientEvent({
        level: 'error',
        event: 'api-raw.timeout',
        traceId,
        spanId,
        metadata: { endpoint, method },
        error: { name: (error as Error).name, message: (error as Error).message },
      });
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    releaseSessionRequest();
  }

  if (res.status === 401 && !isCredentialCheckEndpoint(endpoint)) {
    handleUnauthorized(sentToken);
  }
  logClientEvent({
    level: res.ok ? 'info' : 'error',
    event: res.ok ? 'api-raw.success' : 'api-raw.error',
    traceId,
    spanId,
    metadata: { endpoint, method, status: res.status },
  });
  return res;
}

/** Convenience API helper methods for direct Response access. */
export const api = {
  get: (endpoint: string, options?: ApiRequestOptions) =>
    apiRaw(endpoint, 'GET', undefined, options),
  post: (endpoint: string, data?: unknown, options?: ApiRequestOptions) =>
    apiRaw(endpoint, 'POST', data, options),
  put: (endpoint: string, data?: unknown, options?: ApiRequestOptions) =>
    apiRaw(endpoint, 'PUT', data, options),
  delete: (endpoint: string, options?: ApiRequestOptions) =>
    apiRaw(endpoint, 'DELETE', undefined, options),
};

export function getApiUrl(path: string): string {
  return `${API_BASE_URL}${path}`;
}
