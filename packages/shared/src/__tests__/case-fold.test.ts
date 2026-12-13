import { describe, it, expect } from 'vitest';
import { normalizeTitleKey } from '../case-fold';

describe('normalizeTitleKey (issue #1603)', () => {
  it('case-folds non-ASCII titles that SQL lower() cannot', () => {
    expect(normalizeTitleKey('Überblick')).toBe('überblick');
    expect(normalizeTitleKey('ÜBERBLICK')).toBe('überblick');
    expect(normalizeTitleKey('ÉCOLE')).toBe('école');
    expect(normalizeTitleKey('École')).toBe('école');
  });

  it('unifies composed and decomposed accent spellings', () => {
    expect(normalizeTitleKey('U\u0308berblick')).toBe(normalizeTitleKey('Überblick'));
    expect(normalizeTitleKey('e\u0301cole')).toBe(normalizeTitleKey('école'));
  });

  it('keeps distinct accented titles distinct', () => {
    expect(normalizeTitleKey('Éclair')).not.toBe(normalizeTitleKey('école'));
    expect(normalizeTitleKey('Wald')).not.toBe(normalizeTitleKey('wald '));
  });

  it('preserves literal wildcard characters', () => {
    expect(normalizeTitleKey('100% Wald')).toBe('100% wald');
    expect(normalizeTitleKey('a_b')).toBe('a_b');
    expect(normalizeTitleKey('a\\b')).toBe('a\\b');
  });

  it('maps empty values to the empty key', () => {
    expect(normalizeTitleKey('')).toBe('');
    expect(normalizeTitleKey(null)).toBe('');
    expect(normalizeTitleKey(undefined)).toBe('');
  });
});
