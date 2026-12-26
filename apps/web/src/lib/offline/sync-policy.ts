export const MAX_RETRY_ATTEMPTS = 5;

const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30000;

/**
 * Conflict reads (issue #1602) retry on their own budget: a 409 conflict
 * leaves the queued write untouched (REL-03), so the follow-up GET must not
 * consume the write retry counter or mark the write failed.
 */
export const MAX_CONFLICT_READ_ATTEMPTS = 5;

const CONFLICT_READ_BASE_DELAY_MS = 2000;
const CONFLICT_READ_MAX_DELAY_MS = 60_000;

export function calculateConflictReadDelay(attempt: number): number {
  return Math.min(CONFLICT_READ_MAX_DELAY_MS, CONFLICT_READ_BASE_DELAY_MS * 2 ** (attempt - 1));
}

export function calculateRetryDelay(attempt: number, retryAfterMs?: number | null): number {
  const delay = BASE_DELAY_MS * Math.pow(2, attempt);
  const capped = Math.min(delay, MAX_DELAY_MS);
  const randomValues = new Uint32Array(1);
  globalThis.crypto.getRandomValues(randomValues);
  const randomWord = randomValues[0] ?? 0;
  const randomFraction = randomWord / 0x1_0000_0000;
  const jitter = (randomFraction * 2 - 1) * (capped * 0.25);
  const exponential = Math.min(MAX_DELAY_MS, Math.floor(capped + jitter));
  if (retryAfterMs != null && retryAfterMs > 0) {
    return Math.min(MAX_DELAY_MS, Math.max(exponential, Math.floor(retryAfterMs)));
  }
  return exponential;
}

/**
 * Lower bound of calculateRetryDelay(attempt): the jitter is capped at ±25%
 * of the delay, so an item scheduled for retry at `attempt` can never have
 * been scheduled sooner than this. Used as the backoff gate for immediate
 * re-drains (mid-pass wakes, online events, SW messages), which must not
 * retry a failed item before its scheduled timer fires.
 */
export function minRetryDelayMs(attempt: number): number {
  const delay = BASE_DELAY_MS * Math.pow(2, attempt);
  return Math.floor((Math.min(delay, MAX_DELAY_MS) * 3) / 4);
}
