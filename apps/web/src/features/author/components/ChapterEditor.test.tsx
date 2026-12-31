import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChapterDraft } from '@do-epub-studio/shared';
import { ChapterEditor } from './ChapterEditor';

const mocks = vi.hoisted(() => ({
  // Deliberately contains markup-significant characters so tests prove the
  // translated fallback is escaped before it reaches the HTML markup.
  translate: (key: string) => (key === 'author.chapter.linkText' ? 'Link & <text>' : key),
}));

vi.mock('../../../hooks/useTranslation', () => ({
  useTranslation: () => ({ t: mocks.translate }),
}));

vi.mock('./AuthorChapterPreview', () => ({
  AuthorChapterPreview: () => null,
}));

const CHAPTER: ChapterDraft = {
  id: 'chapter-1',
  title: 'Chapter one',
  order: 0,
  contentHtml: '',
};

function renderEditor(contentHtml: string) {
  const onUpdate = vi.fn();
  const onAppendMarkup = vi.fn();
  render(
    <ChapterEditor
      bookId="book-1"
      chapter={{ ...CHAPTER, contentHtml }}
      language="en"
      assets={[]}
      token={null}
      onUpdate={onUpdate}
      onAppendMarkup={onAppendMarkup}
    />,
  );
  return { onUpdate, onAppendMarkup };
}

function bodyTextarea(): HTMLTextAreaElement {
  return screen.getByLabelText<HTMLTextAreaElement>('author.chapter.content');
}

async function insertLink(user: ReturnType<typeof userEvent.setup>, url: string) {
  await user.type(screen.getByLabelText('author.chapter.linkUrl'), url);
  await user.click(screen.getByRole('button', { name: 'author.chapter.link' }));
}

describe('ChapterEditor handleInsertLink', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('uses the raw selected XHTML as the anchor text without double-encoding entities', async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderEditor('Fish &amp; Chips');
    bodyTextarea().setSelectionRange(0, 16);

    await insertLink(user, 'https://example.com');

    expect(onUpdate).toHaveBeenCalledWith({
      contentHtml: '<a href="https://example.com/">Fish &amp; Chips</a>',
    });
  });

  it('escapes the translated fallback when nothing is selected', async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderEditor('Fish &amp; Chips');
    bodyTextarea().setSelectionRange(0, 0);

    await insertLink(user, 'https://example.com');

    expect(onUpdate).toHaveBeenCalledWith({
      contentHtml: '<a href="https://example.com/">Link &amp; &lt;text&gt;</a>Fish &amp; Chips',
    });
  });

  it('rejects non-http(s) URLs without updating the content', async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderEditor('Fish &amp; Chips');
    bodyTextarea().setSelectionRange(0, 16);

    await insertLink(user, 'javascript:alert(1)');

    expect(onUpdate).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('author.chapter.linkInvalid');
  });
});
