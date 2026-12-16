import type { Env } from './env';

/**
 * Cloud editorial assistance provider allowlist (issue #1546, ADR-999 §3).
 *
 * A provider may serve dispatch requests only if it is named here after its
 * zero-training/zero-retention contract was checked against official
 * documentation. The runtime config (`ASSISTANCE_CLOUD_PROVIDER` +
 * `ASSISTANCE_CLOUD_API_KEY`) selects among allowlisted entries; anything
 * else — missing, unknown, or unkeyed — resolves to null and dispatch
 * answers 501 (fail-closed).
 *
 * Configuration alone still does not enable dispatch: the reader-core
 * `cloud-provider` qualification milestone must also be met with recorded
 * ADR-999 D5 evidence. Config and qualification are independent gates on
 * purpose, so neither can stand in for the other.
 */

const ALLOWED_ASSISTANCE_PROVIDERS = new Set(['cloudflare-workers-ai']);

export interface AssistanceProviderConfig {
  provider: string;
}

export type AssistanceDispatchRefusalReason = 'cloud_not_configured' | 'cloud_not_qualified';

export function resolveAssistanceProvider(env: Env): AssistanceProviderConfig | null {
  const provider = env.ASSISTANCE_CLOUD_PROVIDER?.trim();
  if (!provider || !ALLOWED_ASSISTANCE_PROVIDERS.has(provider)) {
    return null;
  }
  if (!env.ASSISTANCE_CLOUD_API_KEY) {
    return null;
  }
  return { provider };
}
