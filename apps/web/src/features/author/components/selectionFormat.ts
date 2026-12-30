/**
 * Selection-aware formatting helpers for the chapter editor (#1697).
 * Transforms the selected range in a textarea instead of appending
 * placeholder HTML. Supports reversible toggles (wrap/unwrap).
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

  // Wrap the selection (or insert placeholder if empty)
  const textToWrap = range.text || placeholder;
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
 * Apply a block-level format (heading, paragraph, blockquote) to the
 * selected lines. Block formats operate on entire lines rather than
 * inline ranges.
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

  // Check if the line is already wrapped
  if (lineContent.startsWith(openTag) && lineContent.endsWith(closeTag)) {
    // Unwrap
    const unwrapped = lineContent.slice(openTag.length, -closeTag.length);
    const newContent = content.slice(0, lineStart) + unwrapped + content.slice(lineEnd);
    return {
      newContent,
      newSelectionStart: lineStart,
      newSelectionEnd: lineStart + unwrapped.length,
    };
  }

  // Wrap the line content
  const textToWrap = lineContent.trim() || placeholder;
  const wrapped = `${openTag}${textToWrap}${closeTag}`;
  const newContent = content.slice(0, lineStart) + wrapped + content.slice(lineEnd);

  return {
    newContent,
    newSelectionStart: lineStart + openTag.length,
    newSelectionEnd: lineStart + openTag.length + textToWrap.length,
  };
}
