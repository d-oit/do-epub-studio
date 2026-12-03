import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthorPublication } from '@do-epub-studio/shared';
import { MetadataModal } from './MetadataModal';

function makePublication(overrides?: Partial<AuthorPublication>): AuthorPublication {
  return {
    title: 'Accessible Handbook',
    creators: ['Ada Author'],
    language: 'en',
    stylesheetAssetIds: [],
    chapters: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        order: 0,
        title: 'Chapter 1',
        contentHtml: '<p>Hello world</p>',
      },
    ],
    ...overrides,
  };
}

describe('MetadataModal accessibility metadata', () => {
  it('renders EPUB Accessibility 1.1 discovery metadata controls and persists edits on save', () => {
    const onSave = vi.fn();
    const onClose = vi.fn();

    render(
      <MetadataModal
        isOpen={true}
        onClose={onClose}
        publication={makePublication()}
        assets={[]}
        onSave={onSave}
      />,
    );

    expect(
      screen.getByRole('group', { name: /EPUB Accessibility 1\.1 discovery metadata/i }),
    ).toBeVisible();
    expect(screen.getByText(/manual review is still required/i)).toBeVisible();

    const visualCheckbox = screen.getByRole('checkbox', { name: 'Visual' });
    fireEvent.click(visualCheckbox);

    const altTextCheckbox = screen.getByRole('checkbox', { name: 'alternativeText' });
    fireEvent.click(altTextCheckbox);

    const hazardSelect = screen.getByLabelText(/Accessibility hazards/i);
    for (const hazard of ['noFlashingHazard', 'noMotionSimulationHazard', 'noSoundHazard']) {
      expect(screen.getByRole('option', { name: hazard })).toBeInTheDocument();
    }
    fireEvent.change(hazardSelect, { target: { value: 'noFlashingHazard' } });
    const summaryField = screen.getByLabelText(/Accessibility summary/i);
    fireEvent.change(summaryField, {
      target: { value: 'All non-decorative images include alternative text.' },
    });

    const sourceField = screen.getByLabelText(/Print page-break source/i);
    fireEvent.change(sourceField, {
      target: { value: 'ISBN 978-0-12-345678-9' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    expect(onSave).toHaveBeenCalledTimes(1);
    const saved = onSave.mock.calls[0]?.[0] as Partial<AuthorPublication>;
    expect(saved.accessibility).toEqual({
      accessModes: ['textual', 'visual'],
      accessModeSufficient: ['textual'],
      features: ['structuralNavigation', 'tableOfContents', 'readingOrder', 'alternativeText'],
      hazards: ['noFlashingHazard'],
      summary: 'All non-decorative images include alternative text.',
      pageBreakSource: 'ISBN 978-0-12-345678-9',
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('accepts extended BCP 47 tags without truncating them', async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();

    render(
      <MetadataModal
        isOpen
        onClose={vi.fn()}
        publication={makePublication()}
        assets={[]}
        onSave={onSave}
      />,
    );

    const languageInput = screen.getByLabelText(/language/i);
    expect(languageInput).toHaveAttribute('maxlength', '255');
    await user.clear(languageInput);
    await user.type(languageInput, 'en-u-ca-gregory');

    expect(languageInput).toHaveValue('en-u-ca-gregory');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({
      language: 'en-u-ca-gregory',
    });
  });

  it('prevents unchecking the last remaining access mode', () => {
    const onSave = vi.fn();
    render(
      <MetadataModal
        isOpen={true}
        onClose={vi.fn()}
        publication={makePublication({
          accessibility: {
            accessModes: ['textual'],
            accessModeSufficient: ['textual'],
            features: ['structuralNavigation'],
            hazards: ['none'],
          },
        })}
        assets={[]}
        onSave={onSave}
      />,
    );

    const textualCheckbox = screen.getByRole('checkbox', { name: 'Textual' });
    expect(textualCheckbox).toBeChecked();
    fireEvent.click(textualCheckbox);
    expect(textualCheckbox).toBeChecked();
  });
});
