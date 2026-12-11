import DOMPurify from 'dompurify';
import type { Config } from 'dompurify';
import { checkDeadline, createDeadline } from '@do-epub-studio/shared';
import { EPUB_ALLOWED_URI_REGEXP } from './sanitizer-uri';
import { sanitizeDom } from './sanitizer';
import {
  EPUB_ADD_ATTR,
  EPUB_BODY_TAGS,
  SAFE_SVG_TAGS,
  SVG_EVENT_ATTRS,
} from './sanitizer-allowlists';
import { DEFAULT_EXTERNAL_URL_POLICY, type ExternalUrlPolicy } from './sanitizer-external-url';

/**
 * Footnote / noteref resolution for in-reader popovers (GOAP-1434, issue
 * #1545).
 *
 * Two extraction paths, both producing app-origin-safe HTML:
 *
 * 1. **Same-chapter** — the target element is looked up in the *live* (already
 *    sanitized) chapter document inside the sandboxed iframe. The chapter DOM
 *    has been through `createEpubSanitizerHook`, which strips namespaced
 *    `epub:type` (ADR-278 allowlist is shrink-only, so it cannot be passed
 *    through), so detection relies on `role` tokens and the structural
 *    `aside` heuristic.
 *
 * 2. **Cross-chapter** — the target chapter has not been rendered, so the
 *    caller supplies the *raw* chapter HTML (e.g. from the EPUB archive).
 *    Raw HTML still carries `epub:type`, so this path additionally honors
 *    `epub:type="footnote|endnote|rearnote"` on the target. Raw input is fully
 *    unsanitized and therefore always passes through the fragment sanitizer
 *    below before it may reach app-layer DOM.
 *
 * Both paths re-sanitize the extracted subtree: once the fragment leaves the
 * iframe sandbox boundary it is plain app-origin HTML, so it must satisfy the
 * same allowlist + href-policy contract as chapter content (ADR-035), minus
 * the head tags a fragment never legitimately contains.
 */

/** EPUB structural roles for footnote semantics (DPUB-ARIA). */
export const FOOTNOTE_ROLES = {
  noteref: 'doc-noteref',
  footnote: 'doc-footnote',
  endnote: 'doc-endnote',
  rearnote: 'doc-rearnote',
} as const;

/** EPUB structural `epub:type` values for footnote semantics (raw HTML only). */
export const FOOTNOTE_EPUB_TYPES = {
  noteref: 'noteref',
  footnote: 'footnote',
  endnote: 'endnote',
  rearnote: 'rearnote',
} as const;

const DEFAULT_FOOTNOTE_TIMEOUT_MS = 2_000;
/** Footnote bodies beyond this size are treated as malformed, not truncated. */
const MAX_FOOTNOTE_HTML_LENGTH = 65_536;
/** Plain-text excerpt cap for screen-reader announcements. */
export const MAX_FOOTNOTE_TEXT_LENGTH = 4_000;
const MAX_ID_LENGTH = 512;
const MAX_ROLE_LENGTH = 256;

export interface FootnoteExtractionOptions {
  externalUrlPolicy?: ExternalUrlPolicy;
  timeoutMs?: number;
  traceId?: string;
}

export interface FootnoteContent {
  /** Sanitized fragment HTML, safe to render in app-origin DOM. */
  html: string;
  /** Bounded plain-text excerpt for accessibility announcements. */
  text: string;
}

/**
 * True when `value` contains `token` as a whitespace-separated token.
 * ASCII-whitespace token scan (no regex) after a length guard — attribute
 * values on untrusted EPUB input must never reach an unbounded match
 * (ADR-034). HTML separates attribute tokens on any of space/tab/LF/CR/FF,
 * so a literal `' '` split would miss newline- or tab-authored markup.
 */
const ASCII_WHITESPACE = new Set([' ', '\t', '\n', '\r', '\f']);

function hasToken(value: string | null, token: string): boolean {
  if (!value || value.length > MAX_ROLE_LENGTH) return false;
  let start = -1;
  for (let i = 0; i < value.length; i++) {
    if (ASCII_WHITESPACE.has(value.charAt(i))) {
      if (start >= 0 && value.slice(start, i) === token) return true;
      start = -1;
    } else if (start < 0) {
      start = i;
    }
  }
  return start >= 0 && value.slice(start) === token;
}

export function hasRoleToken(el: Element, token: string): boolean {
  return hasToken(el.getAttribute('role'), token);
}

/** Only meaningful on raw (pre-sanitization) chapter HTML. */
export function hasEpubTypeToken(el: Element, token: string): boolean {
  return hasToken(el.getAttribute('epub:type'), token);
}

/**
 * Parses a footnote link href into its chapter part (null for same-document
 * fragments) and target id. Pure string slicing — no regex, so untrusted
 * hrefs have no backtracking surface (ADR-034).
 */
export function footnoteHrefTarget(
  href: string,
): { chapterHref: string | null; targetId: string } | null {
  const hashIndex = href.indexOf('#');
  if (hashIndex < 0) return null;
  const targetId = hashIndex + 1 < href.length ? href.slice(hashIndex + 1) : '';
  if (!targetId || targetId.length > MAX_ID_LENGTH) return null;
  const chapterHref = hashIndex > 0 ? href.slice(0, hashIndex) : null;
  return { chapterHref, targetId };
}

function looksLikeFootnoteContainer(el: Element): boolean {
  if (el.localName === 'aside') return true;
  return (
    hasRoleToken(el, FOOTNOTE_ROLES.footnote) ||
    hasRoleToken(el, FOOTNOTE_ROLES.endnote) ||
    hasRoleToken(el, FOOTNOTE_ROLES.rearnote) ||
    hasEpubTypeToken(el, FOOTNOTE_EPUB_TYPES.footnote) ||
    hasEpubTypeToken(el, FOOTNOTE_EPUB_TYPES.endnote) ||
    hasEpubTypeToken(el, FOOTNOTE_EPUB_TYPES.rearnote)
  );
}

export function isNoterefAnchor(anchor: Element): boolean {
  if (anchor.localName !== 'a' || !anchor.hasAttribute('href')) return false;
  return (
    hasRoleToken(anchor, FOOTNOTE_ROLES.noteref) ||
    hasEpubTypeToken(anchor, FOOTNOTE_EPUB_TYPES.noteref)
  );
}

/**
 * Resolves the footnote body element for a noteref href inside `doc`.
 * Accepts a target that is structurally footnote-like, or — when the anchor
 * itself is role/epub:type-marked — any target element it points to.
 * Returns null when the href has no fragment, the id is unknown, or neither
 * the target nor the anchor carries footnote semantics.
 */
export function resolveFootnoteTarget(
  doc: Document,
  href: string,
  anchor?: Element | null,
): Element | null {
  const target = footnoteHrefTarget(href);
  if (!target) return null;
  const el = doc.getElementById(target.targetId);
  if (!el) return null;
  if (looksLikeFootnoteContainer(el)) return el;
  if (anchor && isNoterefAnchor(anchor)) return el;
  return null;
}

function buildFootnotePurifyConfig(): Config {
  return {
    // Fragment allowlist: body + SVG tags. Head tags (style/link/meta/title)
    // are deliberately excluded — a footnote fragment never legitimately
    // contains them, and `style` would allow CSS injection into app origin.
    // `SAFE_SVG_TAGS` carries the SVG `<title>` element (legitimate in full
    // chapters as an accessible name), so it is filtered out here to keep
    // head-tag exclusion total for fragments.
    ALLOWED_TAGS: [...EPUB_BODY_TAGS, ...SAFE_SVG_TAGS.filter((tag) => tag !== 'title')],
    ADD_ATTR: [...EPUB_ADD_ATTR],
    ALLOWED_URI_REGEXP: EPUB_ALLOWED_URI_REGEXP,
    FORBID_ATTR: [...SVG_EVENT_ATTRS],
    ALLOW_ARIA_ATTR: true,
    ALLOW_DATA_ATTR: false,
    WHOLE_DOCUMENT: false,
    RETURN_DOM: false,
  };
}

/**
 * Collapses whitespace runs to single spaces so announcement text reads
 * naturally. Hand-rolled bounded loop over an already length-capped string —
 * no regex, so untrusted footnote text has no matching surface (ADR-034).
 */
function collapseWhitespace(s: string): string {
  let out = '';
  let pendingSpace = false;
  for (const ch of s) {
    if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r' || ch === '\f') {
      pendingSpace = out.length > 0;
      continue;
    }
    if (pendingSpace) {
      out += ' ';
      pendingSpace = false;
    }
    out += ch;
  }
  return out;
}

/**
 * Re-sanitizes an extracted footnote subtree for rendering outside the
 * sandboxed iframe: DOMPurify fragment pass (allowlist), then the same
 * TreeWalker pass the chapter pipeline uses for `on*` attributes and href
 * scheme/host policy. Fails closed (null) on over-length or empty output.
 */
export function sanitizeFootnoteContent(
  html: string,
  options?: FootnoteExtractionOptions,
): FootnoteContent | null {
  if (!html || html.length > MAX_FOOTNOTE_HTML_LENGTH) return null;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FOOTNOTE_TIMEOUT_MS;
  const traceId = options?.traceId;
  const policy = options?.externalUrlPolicy ?? DEFAULT_EXTERNAL_URL_POLICY;
  const deadline = createDeadline(timeoutMs);

  const cleaned = DOMPurify.sanitize(html, buildFootnotePurifyConfig());
  checkDeadline(deadline, 'footnote-sanitize', timeoutMs, traceId);
  if (!cleaned) return null;

  const parsed = new DOMParser().parseFromString(
    `<!DOCTYPE html><body>${cleaned}</body>`,
    'text/html',
  );
  const body = parsed.body;
  if (!body || body.children.length === 0) return null;

  sanitizeDom(body, deadline, timeoutMs, traceId, policy);
  checkDeadline(deadline, 'footnote-sanitize', timeoutMs, traceId);

  const rawText = collapseWhitespace((body.textContent ?? '').trim());
  if (!rawText) return null;

  return {
    html: body.innerHTML,
    text:
      rawText.length > MAX_FOOTNOTE_TEXT_LENGTH
        ? rawText.slice(0, MAX_FOOTNOTE_TEXT_LENGTH)
        : rawText,
  };
}

/**
 * Same-chapter extraction: resolves the target in the live chapter document
 * and returns sanitized footnote content, or null when the link is not a
 * footnote reference (caller should let the default behavior proceed).
 */
export function extractFootnoteFromDocument(
  doc: Document,
  href: string,
  anchor?: Element | null,
  options?: FootnoteExtractionOptions,
): FootnoteContent | null {
  const el = resolveFootnoteTarget(doc, href, anchor);
  if (!el) return null;
  return sanitizeFootnoteContent(el.outerHTML, options);
}

/**
 * Cross-chapter extraction: parses raw (unsanitized) chapter HTML, resolves
 * the footnote target by fragment id, and returns sanitized content. The
 * anchor is absent here, so the target must be structurally footnote-like
 * (aside / role / epub:type).
 */
export function extractFootnoteFromRawChapterHtml(
  rawChapterHtml: string,
  href: string,
  options?: FootnoteExtractionOptions,
): FootnoteContent | null {
  if (!rawChapterHtml || rawChapterHtml.length > MAX_FOOTNOTE_HTML_LENGTH * 16) return null;
  const target = footnoteHrefTarget(href);
  if (!target) return null;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FOOTNOTE_TIMEOUT_MS;
  const traceId = options?.traceId;
  const deadline = createDeadline(timeoutMs);

  const parsed = new DOMParser().parseFromString(rawChapterHtml, 'text/html');
  checkDeadline(deadline, 'footnote-extract', timeoutMs, traceId);
  const el = parsed.getElementById(target.targetId);
  if (!el || !looksLikeFootnoteContainer(el)) return null;

  return sanitizeFootnoteContent(el.outerHTML, options);
}
