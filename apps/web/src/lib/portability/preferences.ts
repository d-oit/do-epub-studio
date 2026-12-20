import type { PortabilityPreferences } from '@do-epub-studio/schema';

export interface PreferenceActions {
  setTheme: (theme: PortabilityPreferences['theme']) => void;
  setFontFamily: (family: PortabilityPreferences['fontFamily']) => void;
  setFontSize: (size: PortabilityPreferences['fontSize']) => void;
  setLineHeight: (lineHeight: number) => void;
  setPageWidth: (width: PortabilityPreferences['pageWidth']) => void;
  setDirection: (direction: PortabilityPreferences['direction']) => void;
  setWritingMode: (mode: PortabilityPreferences['writingMode']) => void;
  setAiEnabled: (enabled: boolean) => void;
}

export interface ApplyPreferenceOptions {
  /** The device's on-device AI choice before the import. */
  currentAiEnabled: boolean;
  /** The user explicitly agreed, in the preview, to enable AI. */
  aiImportConfirmed: boolean;
}

/**
 * Restore the display preferences carried by an account archive, mirroring
 * what the export writes (every field, including line height).
 *
 * On-device AI is an opt-in gate for processing book content, so an archive
 * may only ever switch it on: a device that already opted in keeps its choice,
 * an opted-out device stays opted out unless the user explicitly confirmed in
 * the import preview. Enabling the gate is still not running inference.
 */
export function applyPortabilityPreferences(
  preferences: PortabilityPreferences,
  actions: PreferenceActions,
  options: ApplyPreferenceOptions,
): void {
  actions.setTheme(preferences.theme);
  actions.setFontFamily(preferences.fontFamily);
  actions.setFontSize(preferences.fontSize);
  actions.setLineHeight(preferences.lineHeight);
  actions.setPageWidth(preferences.pageWidth);
  actions.setDirection(preferences.direction);
  actions.setWritingMode(preferences.writingMode);
  if (!options.currentAiEnabled && preferences.aiEnabled && options.aiImportConfirmed) {
    actions.setAiEnabled(true);
  }
}
