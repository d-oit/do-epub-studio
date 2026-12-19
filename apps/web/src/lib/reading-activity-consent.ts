/**
 * Reading-activity sync consent (GDPR purpose separation).
 *
 * Reading minutes and pages are a separate purpose from diagnostics: they are
 * stored on the server per book, day and account, while telemetry consent
 * (see `telemetry-consent.ts`) only covers error reports. This module keeps
 * the two independent. The choice is stored locally under one key; an absent
 * value means "no choice yet", which is treated exactly like a refusal, so
 * reading activity leaves the device by default only after an explicit opt-in.
 */
export const READING_ACTIVITY_CONSENT_STORAGE_KEY = 'do-epub-reading-activity-consent';

export type ReadingActivityConsent = 'granted' | 'denied';

export function getReadingActivityConsent(): ReadingActivityConsent | null {
  try {
    const value = localStorage.getItem(READING_ACTIVITY_CONSENT_STORAGE_KEY);
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    // Storage unavailable (blocked cookies / strict private mode): no consent.
    return null;
  }
}

export function setReadingActivityConsent(choice: ReadingActivityConsent): void {
  try {
    localStorage.setItem(READING_ACTIVITY_CONSENT_STORAGE_KEY, choice);
  } catch {
    // Nothing can be remembered; the session stays on the default (no send).
  }
}
