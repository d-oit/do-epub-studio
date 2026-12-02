import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  ACCESSIBILITY_FEATURE_VOCABULARY,
  ACCESSIBILITY_HAZARD_VOCABULARY,
  ACCESS_MODE_VOCABULARY,
  type AuthorAccessibilityMetadata,
} from '@do-epub-studio/shared';
import { MetadataAccessibilitySection } from './MetadataAccessibilitySection';

vi.mock('../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key, locale: 'en', setLocale: vi.fn() }),
}));

const baseAccessibility: AuthorAccessibilityMetadata = {
  accessModes: [],
  sufficientAccessModes: [],
  features: [],
  hazards: [],
};

describe('MetadataAccessibilitySection (issue #1543)', () => {
  it('renders the full declared vocabularies as labeled checkboxes', () => {
    render(<MetadataAccessibilitySection accessibility={baseAccessibility} onChange={() => {}} />);

    for (const mode of ACCESS_MODE_VOCABULARY) {
      expect(screen.getByLabelText(mode)).toBeInTheDocument();
    }
    for (const hazard of ACCESSIBILITY_HAZARD_VOCABULARY) {
      expect(screen.getByLabelText(hazard)).toBeInTheDocument();
    }
    for (const feature of ACCESSIBILITY_FEATURE_VOCABULARY) {
      expect(screen.getByLabelText(feature)).toBeInTheDocument();
    }
  });

  it('reports selection state and emits updated access modes on toggle', () => {
    const onChange = vi.fn();
    render(
      <MetadataAccessibilitySection
        accessibility={{ ...baseAccessibility, accessModes: ['textual'] }}
        onChange={onChange}
      />,
    );

    const textual = screen.getByLabelText<HTMLInputElement>('textual');
    const visual = screen.getByLabelText<HTMLInputElement>('visual');
    expect(textual.checked).toBe(true);
    expect(visual.checked).toBe(false);

    fireEvent.click(visual);
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ accessModes: ['textual', 'visual'] }),
    );
  });

  it('removes a previously selected hazard on untoggle', () => {
    const onChange = vi.fn();
    render(
      <MetadataAccessibilitySection
        accessibility={{ ...baseAccessibility, hazards: ['flashing'] }}
        onChange={onChange}
      />,
    );

    fireEvent.click(screen.getByLabelText('flashing'));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ hazards: [] }));
  });

  it('maps a blank accessibility summary to undefined', () => {
    const onChange = vi.fn();
    render(<MetadataAccessibilitySection accessibility={baseAccessibility} onChange={onChange} />);

    const summary = screen.getByLabelText('author.metadata.accessibility.summary');
    fireEvent.change(summary, { target: { value: '  ' } });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ summary: undefined }));
  });

  it('keeps the conformance evidence fields hidden until a claim is entered', () => {
    function Harness() {
      const [value, setValue] = useState<AuthorAccessibilityMetadata | undefined>(undefined);
      return (
        <MetadataAccessibilitySection
          accessibility={value}
          onChange={(accessibility) => setValue(accessibility)}
        />
      );
    }
    render(<Harness />);

    expect(
      screen.queryByLabelText('author.metadata.accessibility.certifiedBy'),
    ).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('author.metadata.accessibility.claim'), {
      target: { value: 'EPUB Accessibility 1.1 - WCAG 2.1 Level AA' },
    });

    expect(screen.getByLabelText('author.metadata.accessibility.certifiedBy')).toBeInTheDocument();
    expect(screen.getByLabelText('author.metadata.accessibility.evidence')).toBeInTheDocument();
  });

  it('clears the whole conformance claim when the claim text is emptied', () => {
    const onChange = vi.fn();
    render(
      <MetadataAccessibilitySection
        accessibility={{
          ...baseAccessibility,
          conformance: {
            claim: 'EPUB Accessibility 1.1 - WCAG 2.1 Level AA',
            certifiedBy: 'Reviewer',
            evidence: 'Reviewed chapter content.',
          },
        }}
        onChange={onChange}
      />,
    );

    fireEvent.change(screen.getByLabelText('author.metadata.accessibility.claim'), {
      target: { value: '' },
    });
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ conformance: undefined }));
  });
});
