/**
 * Telemetry consent (ADR-092 D3 legal-basis follow-up, GOAP-1437 finding #2).
 *
 * Client diagnostics are sent to `VITE_TELEMETRY_ENDPOINT` only after the
 * reader explicitly opts in. The choice is stored locally (never on the
 * server) under one key; an absent value means "no choice yet", which is
 * treated exactly like a refusal, so nothing leaves the device by default.
 */
export const TELEMETRY_CONSENT_STORAGE_KEY = 'do-epub-telemetry-consent';

export type TelemetryConsent = 'granted' | 'denied';

export function getTelemetryConsent(): TelemetryConsent | null {
  try {
    const value = localStorage.getItem(TELEMETRY_CONSENT_STORAGE_KEY);
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    // Storage can be unavailable (blocked cookies / strict private mode).
    // Without a stored choice there is no consent.
    return null;
  }
}

export function setTelemetryConsent(choice: TelemetryConsent): void {
  try {
    localStorage.setItem(TELEMETRY_CONSENT_STORAGE_KEY, choice);
  } catch {
    // Nothing can be remembered; the session stays on the default (no send).
  }
}
