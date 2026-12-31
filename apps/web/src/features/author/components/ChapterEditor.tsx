import { useState, useRef, useCallback } from 'react';
import type { AuthorAssetMetadata, ChapterDraft } from '@do-epub-studio/shared';
import { Button } from '../../../components/ui';
import { useTranslation } from '../../../hooks/useTranslation';
import { escapeHtml } from '../author-html';
import { AuthorChapterPreview } from './AuthorChapterPreview';
import { getSelectionRange, applyFormat, applyBlockFormat } from './selectionFormat';

// ─── Format tag constants ──────────────────────────────────────────────────
// Named constants: i18next/no-literal-string (jsx-only mode) flags raw literal
// arguments inside JSX, so the HTML tag tokens live here as canonical constants
// (same pattern as ExportNotesPanel/ToolbarIconButton). Module-scope literals sit
// outside JSX and the call sites pass identifiers, so the rule stays silent.
type BlockFormatTag = 'h2' | 'h3' | 'p' | 'blockquote';
type InlineFormatTag = 'strong' | 'em';

const BLOCK_TAG_HEADING2: BlockFormatTag = 'h2';
const BLOCK_TAG_HEADING3: BlockFormatTag = 'h3';
const BLOCK_TAG_PARAGRAPH: BlockFormatTag = 'p';
const BLOCK_TAG_QUOTE: BlockFormatTag = 'blockquote';
const INLINE_TAG_STRONG: InlineFormatTag = 'strong';
const INLINE_TAG_EMPHASIS: InlineFormatTag = 'em';

interface ChapterEditorProps {
  bookId: string;
  chapter: ChapterDraft;
  language: string;
  assets: readonly AuthorAssetMetadata[];
  token?: string | null;
  onUpdate: (updates: Partial<ChapterDraft>) => void;
  onAppendMarkup: (markup: string) => void;
}

export function ChapterEditor({
  bookId,
  chapter,
  language,
  assets,
  token,
  onUpdate,
  onAppendMarkup,
}: ChapterEditorProps) {
  const { t } = useTranslation();
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  /**
   * Apply inline formatting (strong, em) to the current selection.
   * Toggles: if already wrapped, unwraps. Restores selection after update.
   */
  const applyInlineFormat = useCallback(
    (tag: InlineFormatTag, placeholder: string) => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const range = getSelectionRange(textarea);
      const result = applyFormat(chapter.contentHtml, range, tag, placeholder);
      onUpdate({ contentHtml: result.newContent });
      // Restore selection after React re-renders
      requestAnimationFrame(() => {
        textarea.selectionStart = result.newSelectionStart;
        textarea.selectionEnd = result.newSelectionEnd;
        textarea.focus();
      });
    },
    [chapter.contentHtml, onUpdate],
  );

  /**
   * Apply block formatting (h2, h3, p, blockquote) to the current line(s).
   */
  const applyBlock = useCallback(
    (tag: BlockFormatTag, placeholder: string) => {
      const textarea = textareaRef.current;
      if (!textarea) return;
      const range = getSelectionRange(textarea);
      const result = applyBlockFormat(chapter.contentHtml, range, tag, placeholder);
      onUpdate({ contentHtml: result.newContent });
      requestAnimationFrame(() => {
        textarea.selectionStart = result.newSelectionStart;
        textarea.selectionEnd = result.newSelectionEnd;
        textarea.focus();
      });
    },
    [chapter.contentHtml, onUpdate],
  );

  const handleInsertLink = () => {
    try {
      const url = new URL(linkUrl);
      if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TypeError();
      const textarea = textareaRef.current;
      if (textarea) {
        const range = getSelectionRange(textarea);
        // Selected text is raw XHTML source (same as applyFormat): keep it raw
        // so existing entities are not double-encoded. Only the translated
        // fallback is plain text and needs escaping.
        const anchorText = range.text || escapeHtml(t('author.chapter.linkText'));
        const markup = `<a href="${escapeHtml(url.href)}">${anchorText}</a>`;
        const newContent =
          chapter.contentHtml.slice(0, range.start) + markup + chapter.contentHtml.slice(range.end);
        onUpdate({ contentHtml: newContent });
        requestAnimationFrame(() => {
          textarea.selectionStart = range.start + markup.length;
          textarea.selectionEnd = range.start + markup.length;
          textarea.focus();
        });
      } else {
        onAppendMarkup(
          `<a href="${escapeHtml(url.href)}">${escapeHtml(t('author.chapter.linkText'))}</a>`,
        );
      }
      setLinkUrl('');
      setLinkError(null);
    } catch {
      setLinkError(t('author.chapter.linkInvalid'));
    }
  };

  return (
    <section aria-label={t('author.tabs.editor')} className="mx-auto w-full max-w-5xl space-y-5">
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <div className="min-w-0 space-y-5">
          <div>
            <label htmlFor="chapter-title-input" className="mb-1 block text-sm font-semibold">
              {t('author.chapter.title')}
            </label>
            <input
              id="chapter-title-input"
              type="text"
              value={chapter.title}
              maxLength={255}
              onChange={(event) => onUpdate({ title: event.target.value })}
              className="min-h-11 w-full rounded-sm border border-border bg-surface px-4 py-2 text-base font-semibold text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
          </div>

          <fieldset className="rounded-sm border border-border bg-surface p-3">
            <legend className="px-1 text-sm font-semibold">{t('author.chapter.formatting')}</legend>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11"
                onClick={() => applyBlock(BLOCK_TAG_HEADING2, t('author.chapter.heading2Text'))}
              >
                {t('author.chapter.heading2')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11"
                onClick={() => applyBlock(BLOCK_TAG_HEADING3, t('author.chapter.heading3Text'))}
              >
                {t('author.chapter.heading3')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11"
                onClick={() => applyBlock(BLOCK_TAG_PARAGRAPH, t('author.chapter.paragraphText'))}
              >
                {t('author.chapter.paragraph')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11"
                onClick={() => applyBlock(BLOCK_TAG_QUOTE, t('author.chapter.quoteText'))}
              >
                {t('author.chapter.quote')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11"
                onClick={() =>
                  onAppendMarkup(
                    `<ul><li>${escapeHtml(t('author.chapter.listItemOne'))}</li><li>${escapeHtml(t('author.chapter.listItemTwo'))}</li></ul>`,
                  )
                }
              >
                {t('author.chapter.list')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11"
                onClick={() => applyInlineFormat(INLINE_TAG_STRONG, t('author.chapter.boldText'))}
              >
                {t('author.chapter.bold')}
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="min-h-11"
                onClick={() =>
                  applyInlineFormat(INLINE_TAG_EMPHASIS, t('author.chapter.italicText'))
                }
              >
                {t('author.chapter.italic')}
              </Button>
            </div>
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <div className="min-w-0 flex-1">
                <label htmlFor="chapter-link-url" className="mb-1 block text-sm font-medium">
                  {t('author.chapter.linkUrl')}
                </label>
                <input
                  id="chapter-link-url"
                  type="url"
                  value={linkUrl}
                  aria-describedby={linkError ? 'chapter-link-error' : undefined}
                  onChange={(event) => {
                    setLinkUrl(event.target.value);
                    setLinkError(null);
                  }}
                  className="min-h-11 w-full rounded-sm border border-border bg-background px-3 text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                />
                {linkError && (
                  <p
                    id="chapter-link-error"
                    className="mt-1 text-sm text-semantic-error-text"
                    role="alert"
                  >
                    {linkError}
                  </p>
                )}
              </div>
              <Button
                type="button"
                variant="secondary"
                className="min-h-11"
                onClick={handleInsertLink}
              >
                {t('author.chapter.link')}
              </Button>
            </div>
          </fieldset>

          <div>
            <label htmlFor="chapter-body-editor" className="mb-1 block text-sm font-semibold">
              {t('author.chapter.content')}
            </label>
            <p id="chapter-content-hint" className="mb-2 text-sm text-foreground-muted">
              {t('author.chapter.contentHint')}
            </p>
            <textarea
              ref={textareaRef}
              id="chapter-body-editor"
              rows={18}
              value={chapter.contentHtml}
              onChange={(event) => onUpdate({ contentHtml: event.target.value })}
              placeholder={t('author.chapter.contentPlaceholder')}
              aria-describedby="chapter-content-hint"
              className="min-h-80 w-full rounded-sm border border-border bg-surface p-4 font-mono text-base leading-relaxed text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
          </div>
          <AuthorChapterPreview
            bookId={bookId}
            chapter={chapter}
            language={language}
            assets={assets}
            token={token}
          />
        </div>
      </div>
    </section>
  );
}
