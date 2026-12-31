import { escapeHtml } from '../author-html';

/**
 * Selection-aware formatting helpers for the chapter editor (#1697).
 * Transforms the selected range in a textarea instead of appending
 * placeholder HTML. Supports reversible toggles (wrap/unwrap).
 *
 * Selected text is already XHTML source and is always kept raw; only the
 * translated placeholder (plain text) is escaped before entering markup.
 */

export interface SelectionRange {
  start: number;
  end: number;
  text: string;
}

export interface FormatResult {
  newContent: string;
  newSelectionStart: number;
  newSelectionEnd: number;
}

/**
 * Get the current selection range from a textarea.
 */
export function getSelectionRange(textarea: HTMLTextAreaElement): SelectionRange {
  return {
    start: textarea.selectionStart,
    end: textarea.selectionEnd,
    text: textarea.value.slice(textarea.selectionStart, textarea.selectionEnd),
  };
}

/**
 * Check if the text immediately around a range is already wrapped in the
 * given tag. Returns the wrap boundaries if found, null otherwise.
 */
export function detectExistingWrap(
  content: string,
  start: number,
  end: number,
  tag: string,
): { wrapStart: number; wrapEnd: number } | null {
  const openTag = `<${tag}>`;
  const closeTag = `</${tag}>`;

  // Check if the selection is immediately preceded by openTag and followed by closeTag
  const beforeStart = content.slice(Math.max(0, start - openTag.length), start);
  const afterEnd = content.slice(end, end + closeTag.length);

  if (beforeStart === openTag && afterEnd === closeTag) {
    return { wrapStart: start - openTag.length, wrapEnd: end + closeTag.length };
  }

  return null;
}

/**
 * Apply a formatting tag to the selected range. If the selection is already
 * wrapped in the same tag, unwrap it (toggle). If no text is selected,
 * insert placeholder text wrapped in the tag.
 *
 * @param content - Current textarea content
 * @param range - Current selection range
 * @param tag - HTML tag to apply (e.g., 'strong', 'em', 'h2')
 * @param placeholder - Placeholder text when nothing is selected
 * @returns New content and selection positions
 */
export function applyFormat(
  content: string,
  range: SelectionRange,
  tag: string,
  placeholder: string,
): FormatResult {
  const openTag = `<${tag}>`;
  const closeTag = `</${tag}>`;

  // Check for existing wrap (toggle off)
  const existing = detectExistingWrap(content, range.start, range.end, tag);
  if (existing) {
    // Unwrap: remove the tags
    const newContent =
      content.slice(0, existing.wrapStart) +
      content.slice(existing.wrapStart + openTag.length, existing.wrapEnd - closeTag.length) +
      content.slice(existing.wrapEnd);
    return {
      newContent,
      newSelectionStart: existing.wrapStart,
      newSelectionEnd: existing.wrapStart + (range.end - range.start),
    };
  }

  // Wrap the selection (or insert the escaped placeholder if empty)
  const textToWrap = range.text || escapeHtml(placeholder);
  const wrapped = `${openTag}${textToWrap}${closeTag}`;
  const newContent = content.slice(0, range.start) + wrapped + content.slice(range.end);

  if (range.text) {
    // Select the wrapped text (inside the tags)
    return {
      newContent,
      newSelectionStart: range.start + openTag.length,
      newSelectionEnd: range.start + openTag.length + range.text.length,
    };
  }
  // Place the cursor after the inserted placeholder
  return {
    newContent,
    newSelectionStart: range.start + wrapped.length,
    newSelectionEnd: range.start + wrapped.length,
  };
}

/**
 * Block-level tags recognized as an existing block wrap when applying a
 * block format. Matching uses plain string operations (no regex) per ADR-034.
 * Inline tags (strong, em, a, ...) are deliberately excluded so block
 * formats compose with them instead of replacing them.
 */
const BLOCK_WRAP_TAGS = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'blockquote'] as const;

interface BlockLineTransform {
  text: string;
  innerStart: number;
  innerEnd: number;
}

/**
 * Detect an exact outer block-tag wrap on a single line, e.g. `<h2>text</h2>`.
 * Returns the wrapped tag and its inner content, or null when the line is not
 * simply wrapped. Lines holding several same-tag blocks are rejected so an
 * unwrap can never leave mismatched inner tags behind.
 */
function detectBlockWrap(line: string): { tag: string; inner: string } | null {
  for (const candidate of BLOCK_WRAP_TAGS) {
    const open = `<${candidate}>`;
    const close = `</${candidate}>`;
    if (
      line.length >= open.length + close.length &&
      line.startsWith(open) &&
      line.endsWith(close)
    ) {
      const inner = line.slice(open.length, line.length - close.length);
      if (inner.includes(open) || inner.includes(close)) continue;
      return { tag: candidate, inner };
    }
  }
  return null;
}

/**
 * Apply a block-level format (heading, paragraph, blockquote) to the
 * selected lines. Block formats operate on entire lines rather than
 * inline ranges. Each selected line is transformed independently:
 * a line already wrapped in the same tag is unwrapped (toggle), a line
 * wrapped in a different block tag is retagged instead of nested, and any
 * other non-blank line is wrapped. Blank lines inside a multi-line
 * selection are left unchanged; a fully blank selection inserts the
 * escaped placeholder as a new wrapped block.
 */
export function applyBlockFormat(
  content: string,
  range: SelectionRange,
  tag: string,
  placeholder: string,
): FormatResult {
  // Expand selection to full lines
  const lineStart = content.lastIndexOf('\n', range.start - 1) + 1;
  let lineEnd = content.indexOf('\n', range.end);
  if (lineEnd === -1) lineEnd = content.length;

  const lineContent = content.slice(lineStart, lineEnd);
  const openTag = `<${tag}>`;
  const closeTag = `</${tag}>`;

  // Fully blank selection: insert the escaped placeholder as a new block
  if (!lineContent.trim()) {
    const text = escapeHtml(placeholder);
    const wrapped = `${openTag}${text}${closeTag}`;
    const newContent = content.slice(0, lineStart) + wrapped + content.slice(lineEnd);
    return {
      newContent,
      newSelectionStart: lineStart + openTag.length,
      newSelectionEnd: lineStart + openTag.length + text.length,
    };
  }

  const transforms = lineContent.split('\n').map((line): BlockLineTransform => {
    if (!line.trim()) {
      return { text: line, innerStart: 0, innerEnd: line.length };
    }
    const existing = detectBlockWrap(line);
    if (existing?.tag === tag) {
      // Toggle off: unwrap this line
      return { text: existing.inner, innerStart: 0, innerEnd: existing.inner.length };
    }
    if (existing) {
      // Retag: replace the existing block tag instead of nesting a new one
      return {
        text: `${openTag}${existing.inner}${closeTag}`,
        innerStart: openTag.length,
        innerEnd: openTag.length + existing.inner.length,
      };
    }
    return {
      text: `${openTag}${line}${closeTag}`,
      innerStart: openTag.length,
      innerEnd: openTag.length + line.length,
    };
  });

  const newContent =
    content.slice(0, lineStart) +
    transforms.map((transform) => transform.text).join('\n') +
    content.slice(lineEnd);

  // Select from the first line's inner start to the last line's inner end
  let offset = lineStart;
  let newSelectionStart = lineStart;
  let newSelectionEnd = lineStart;
  for (const [index, transform] of transforms.entries()) {
    if (index === 0) newSelectionStart = offset + transform.innerStart;
    newSelectionEnd = offset + transform.innerEnd;
    offset += transform.text.length + 1;
  }
  return { newContent, newSelectionStart, newSelectionEnd };
}
