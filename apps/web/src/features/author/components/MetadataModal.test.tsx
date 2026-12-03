import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AuthorPublication } from '@do-epub-studio/shared';
import { MetadataModal } from './MetadataModal';

vi.mock('../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: (key: string) => key, locale: 'en', setLocale: vi.fn() }),
}));

const publication: AuthorPublication = {
  title: 'My Book',
  creators: ['Author'],
  language: 'en',
  stylesheetAssetIds: [],
  chapters: [{ id: 'ch-1', title: 'Chapter 1', order: 0, contentHtml: '<p>Text</p>' }],
};

describe('MetadataModal', () => {
  it('accepts extended BCP 47 language tags', async () => {
    const onSave = vi.fn();
    const user = userEvent.setup();

    render(
      <MetadataModal
        isOpen
        onClose={vi.fn()}
        publication={publication}
        assets={[]}
        onSave={onSave}
      />,
    );

    const languageInput = screen.getByLabelText('author.metadata.language');
    expect(languageInput).toHaveAttribute('maxlength', '255');
    await user.clear(languageInput);
    await user.type(languageInput, 'en-u-ca-gregory');

    expect(languageInput).toHaveValue('en-u-ca-gregory');
    await user.click(screen.getByRole('button', { name: 'author.metadata.done' }));
    expect(onSave.mock.calls[0]?.[0]).toMatchObject({ language: 'en-u-ca-gregory' });
  });
});
