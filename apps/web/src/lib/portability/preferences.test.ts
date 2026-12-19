import { describe, expect, it, vi } from 'vitest';
import { applyPortabilityPreferences, type PreferenceActions } from './preferences';

function makeActions() {
  return {
    setTheme: vi.fn(),
    setFontFamily: vi.fn(),
    setFontSize: vi.fn(),
    setLineHeight: vi.fn(),
    setPageWidth: vi.fn(),
    setDirection: vi.fn(),
    setWritingMode: vi.fn(),
    setAiEnabled: vi.fn(),
  } satisfies PreferenceActions;
}

const preferences = {
  theme: 'sepia',
  fontFamily: 'sans-serif',
  fontSize: 'large',
  lineHeight: 3,
  pageWidth: 'wide',
  direction: 'rtl',
  writingMode: 'vertical-rl',
  aiEnabled: true,
} as const;

describe('applyPortabilityPreferences', () => {
  it('restores every display preference, including line height', () => {
    const actions = makeActions();
    applyPortabilityPreferences(preferences, actions, {
      currentAiEnabled: false,
      aiImportConfirmed: false,
    });
    expect(actions.setTheme).toHaveBeenCalledWith('sepia');
    expect(actions.setFontFamily).toHaveBeenCalledWith('sans-serif');
    expect(actions.setFontSize).toHaveBeenCalledWith('large');
    expect(actions.setLineHeight).toHaveBeenCalledWith(3);
    expect(actions.setPageWidth).toHaveBeenCalledWith('wide');
    expect(actions.setDirection).toHaveBeenCalledWith('rtl');
    expect(actions.setWritingMode).toHaveBeenCalledWith('vertical-rl');
  });

  it('never enables on-device AI without an explicit confirmation', () => {
    const actions = makeActions();
    applyPortabilityPreferences(preferences, actions, {
      currentAiEnabled: false,
      aiImportConfirmed: false,
    });
    expect(actions.setAiEnabled).not.toHaveBeenCalled();
  });

  it('never disables on-device AI already opted in on the device', () => {
    const actions = makeActions();
    applyPortabilityPreferences({ ...preferences, aiEnabled: false }, actions, {
      currentAiEnabled: true,
      aiImportConfirmed: true,
    });
    expect(actions.setAiEnabled).not.toHaveBeenCalled();
  });

  it('enables on-device AI only after explicit confirmation', () => {
    const actions = makeActions();
    applyPortabilityPreferences(preferences, actions, {
      currentAiEnabled: false,
      aiImportConfirmed: true,
    });
    expect(actions.setAiEnabled).toHaveBeenCalledWith(true);
  });
});
