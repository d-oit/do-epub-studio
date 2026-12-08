import DOMPurify from 'dompurify';
import type { Config } from 'dompurify';
import { checkDeadline, createDeadline } from '@do-epub-studio/shared';
import { EPUB_ALLOWED_URI_REGEXP, getScheme } from './sanitizer-uri';
import {
  collectHostInjectedNodes,
  copyElementAttributes,
  rehomeHostInjectedNodes,
  spliceSanitizedContent,
} from './sanitizer-document';
import {
  EPUB_ALLOWED_TAGS,
  EPUB_ADD_ATTR,
  SAFE_SVG_TAGS,
  SVG_ALLOWED_ATTRS,
  SVG_EVENT_ATTRS,
} from './sanitizer-allowlists';
import {
  buildExternalUrlCsp,
  DEFAULT_EXTERNAL_URL_POLICY,
  shouldStripHref,
  type ExternalUrlPolicy,
} from './sanitizer-external-url';

// Re-export the external-URL policy surface so sanitizer.ts keeps its public
// API unchanged (index.ts does `export * from './sanitizer'`).
export {
  buildExternalUrlCsp,
  DEFAULT_EXTERNAL_URL_POLICY,
  isAllowedExternalHost,
  type ExternalUrlPolicy,
} from './sanitizer-external-url';

const SANITIZE_TIMEOUT_MS = 5_000;
const TREEWALKER_CHECK_INTERVAL = 100;
const SANITIZE_CACHE_MAX = 10;

/**
 * Cache-key prefix for the per-hook sanitizer LRU (GOAP-224 C6).
 *
 * `createEpubSanitizerHook()` builds a fresh in-memory `Map` per hook and, per
 * book load, a new hook is constructed — so the cache never outlives a book
 * session and there is no cross-build persistence to invalidate. The version
 * still matters: it is embedded in every cache key (`${version}:${href}`), so
 * bumping it when allowlists/behavior change guarantees that a long-lived hook
 * created with a newer policy never serves output sanitized under an older
 * policy, and separate-policy hooks never share entries (each captures its own
 * copy at construction; no caller passes it explicitly).
 */
export const SANITIZER_POLICY_VERSION = 4;

function buildPurifyConfig(): Config {
  return {
    // Explicit allowlist — only known-safe SVG tags survive (no HTML tags).
    ALLOWED_TAGS: SAFE_SVG_TAGS,
    // ALLOWED_ATTR replaces DOMPurify's HTML default attribute list entirely.
    // Using ADD_ATTR would layer SVG attrs on top of the HTML defaults, leaving
    // data-*, aria-*, and event-like attributes from the HTML set in play.
    ALLOWED_ATTR: [...SVG_ALLOWED_ATTRS],
    // Belt-and-suspenders: block href/xlink:href on filter primitives (feImage
    // SSRF) and all event handlers even if ALLOWED_ATTR misses one.
    FORBID_ATTR: [...SVG_EVENT_ATTRS, 'href', 'xlink:href'],
    ALLOW_ARIA_ATTR: true,
    ALLOW_DATA_ATTR: false,
    WHOLE_DOCUMENT: false,
    RETURN_DOM_FRAGMENT: false,
    RETURN_DOM: false,
  };
}

let cachedConfig: Config | null = null;

function getConfig(): Config {
  if (!cachedConfig) {
    cachedConfig = buildPurifyConfig();
  }
  return cachedConfig;
}

export function sanitizeSvg(svgContent: string): string {
  return DOMPurify.sanitize(svgContent, getConfig());
}

/**
 * NOTE — intentional divergence from the external-URL policy (owl-watch
 * tracker "Inconsistent href sanitization policy between document and SVG
 * pass"): `sanitizeSvg` is for UNTRUSTED standalone SVG snippets and
 * unconditionally strips every `href`/`xlink:href` (FORBID_ATTR), regardless
 * of `ExternalUrlPolicy`. It has no production callers today. The EPUB content
 * pipeline (`sanitizeDom` → `sanitizeEpubDocument`/`createEpubSanitizerHook`)
 * is where per-book host allowlists apply, on a sanitizer that has already
 * vetted the document. If `sanitizeSvg` ever needs to honor a host allowlist,
 * switch it to the DOM pass + policy (like `createSvgSanitizerHook`) instead
 * of weakening FORBID_ATTR.
 */

/**
 * Case-insensitive ASCII comparison against an all-lowercase target, without
 * allocating a lowercased copy of `value` (`value.toLowerCase()` allocated a
 * string per element in the DOM traversal).
 *
 * SVG local names preserve the authored case in XML parse mode (`feImage`,
 * `FeImage`, `FEIMAGE`, …) — the HTML-mode adjustment table only runs when the
 * document is parsed as HTML — so linkable-name matching must stay
 * case-insensitive (GOAP-229).
 */
function equalsIgnoreCase(value: string, lower: string): boolean {
  if (value.length !== lower.length) return false;
  for (let i = 0; i < value.length; i++) {
    // `| 32` lowercases A-Z. It can only land on a lowercase-letter code for
    // actual letters, so non-letters cannot match an all-lowercase target.
    if ((value.charCodeAt(i) | 32) !== lower.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Sanitizes one element's attributes in place: strips `on*` event handlers and
 * applies the scheme + host policy to hrefs on linkable elements. `el.localName`
 * is already lowercase for HTML/SVG so callers avoid `.toLowerCase()` overhead.
 *
 * `feImage` is included alongside `use`/`image`: it references an external
 * raster/filter resource via `href`/`xlink:href`, so an un-checked `data:`/
 * `ftp:`/`javascript:` href would otherwise slip through the EPUB pipeline
 * (pass (a) permits `href` on allowed SVG tags, and only this pass enforces
 * the scheme allowlist for non-`use`/`image` linkable elements).
 */
function sanitizeElementAttributes(el: Element, policy: ExternalUrlPolicy): void {
  const attrs = el.attributes;
  let isLinkable: boolean | undefined;

  for (let i = attrs.length - 1; i >= 0; i--) {
    const attr = attrs.item(i);
    if (!attr) continue;
    const name = attr.name;
    // Fast allocation-free event handler check for attributes starting with 'on'/'ON'
    // (111 = 'o'/'O', 110 = 'n'/'N' after ASCII case-lowercasing via `| 32`).
    if (
      name.length >= 2 &&
      (name.charCodeAt(0) | 32) === 111 &&
      (name.charCodeAt(1) | 32) === 110
    ) {
      el.removeAttribute(name);
      continue;
    }
    const isSrc = name === 'src';
    if (isSrc || name === 'href' || name === 'xlink:href') {
      if (!isSrc && isLinkable === undefined) {
        const localName = el.localName;
        isLinkable =
          localName === 'use' || localName === 'image' || equalsIgnoreCase(localName, 'feimage');
      }
      const isEpubImageBlob = isSrc && el.localName === 'img' && getScheme(attr.value) === 'blob';
      if (
        (isSrc || isLinkable) &&
        attr.value &&
        !isEpubImageBlob &&
        shouldStripHref(attr.value, policy)
      ) {
        el.removeAttribute(name);
      }
    }
  }
}

export function sanitizeDom(
  node: Document | DocumentFragment | Element,
  deadline?: number,
  timeoutMs?: number,
  traceId?: string,
  policy: ExternalUrlPolicy = DEFAULT_EXTERNAL_URL_POLICY,
): void {
  const root = node.nodeType === Node.DOCUMENT_NODE ? (node as Document).documentElement : node;
  if (!root) return;

  const ownerDoc = root.ownerDocument || (root.nodeType === Node.DOCUMENT_NODE ? root : null);
  if (!ownerDoc) return;

  // Use TreeWalker instead of querySelectorAll('*') to avoid creating a large static NodeList
  // and reduce memory pressure during traversal.
  const walker = ownerDoc.createTreeWalker(root, 1 /* NodeFilter.SHOW_ELEMENT */);

  // To match querySelectorAll('*') behavior, we skip the root element itself.
  let el = walker.nextNode() as Element | null;
  let nodeCount = 0;

  while (el) {
    if (deadline !== undefined && ++nodeCount % TREEWALKER_CHECK_INTERVAL === 0) {
      checkDeadline(deadline, 'epub-sanitize', timeoutMs ?? SANITIZE_TIMEOUT_MS, traceId);
    }

    if (el.hasAttributes()) {
      sanitizeElementAttributes(el, policy);
    }
    el = walker.nextNode() as Element | null;
  }
}

export function sanitizeEpubDocument(
  doc: Document,
  options?: { timeoutMs?: number; traceId?: string; externalUrlPolicy?: ExternalUrlPolicy },
): void {
  const timeoutMs = options?.timeoutMs ?? SANITIZE_TIMEOUT_MS;
  const traceId = options?.traceId;
  const policy = options?.externalUrlPolicy ?? DEFAULT_EXTERNAL_URL_POLICY;
  const deadline = createDeadline(timeoutMs);

  const root = doc.documentElement;
  if (!root) return;

  // Pass (a): DOMPurify allowlist on a clone
  const sanitized = DOMPurify.sanitize(root, {
    ALLOWED_TAGS: EPUB_ALLOWED_TAGS,
    ADD_ATTR: EPUB_ADD_ATTR,
    ALLOWED_URI_REGEXP: EPUB_ALLOWED_URI_REGEXP,
    FORBID_ATTR: SVG_EVENT_ATTRS,
    RETURN_DOM: true,
    WHOLE_DOCUMENT: true,
  });

  checkDeadline(deadline, 'epub-sanitize', timeoutMs, traceId);

  // DOMPurify 3.5.1 can return null when it rejects a forbidden or risky root.
  // Never leave the original, unsanitized document in place in that case: fail
  // closed by clearing the live root and its attributes while preserving the
  // root element identity held by epub.js.
  if (!sanitized) {
    root.replaceChildren();
    for (const attribute of Array.from(root.attributes)) {
      root.removeAttribute(attribute.name);
    }
    checkDeadline(deadline, 'epub-sanitize', timeoutMs, traceId);
    return;
  }

  // Pass (b): Sync sanitized state back to live document
  if (sanitized.localName === 'html') {
    const hostNodes = collectHostInjectedNodes(doc);
    if (!spliceSanitizedContent(doc, sanitized)) {
      // No head/body pair to splice into (malformed document): replace the
      // whole subtree, attributes of <html> (like lang, dir) included.
      root.replaceChildren(...sanitized.childNodes);
      copyElementAttributes(root, sanitized);
    }
    rehomeHostInjectedNodes(doc, hostNodes);
  } else {
    // If DOMPurify returned something else, just replace everything
    root.replaceChildren(sanitized);
  }

  checkDeadline(deadline, 'epub-sanitize', timeoutMs, traceId);

  // Pass (c): sanitizeDom() for href-scheme + event-attr enforcement
  sanitizeDom(doc, deadline, timeoutMs, traceId, policy);
}
export interface SanitizeHook {
  hook: (contents: { document?: Document; href?: string }) => void;
}

export function createEpubSanitizerHook(options?: {
  timeoutMs?: number;
  traceId?: string;
  policyVersion?: number;
  externalUrlPolicy?: ExternalUrlPolicy;
}): SanitizeHook {
  const policyVersion = options?.policyVersion ?? SANITIZER_POLICY_VERSION;
  const policy = options?.externalUrlPolicy ?? DEFAULT_EXTERNAL_URL_POLICY;
  const cache = new Map<string, string>();

  function keyFor(href: string): string {
    return `${policyVersion}:${href}`;
  }

  // GOAP-224 B5 (accepted-with-rationale): the cache stores serialized HTML
  // strings, so a cache HIT re-parses cached output with a browser-native
  // DOMParser + sanitizeDom instead of holding live Element nodes in the Map.
  // This is intentional — detached DOM nodes would keep large subtrees alive
  // per chapter (memory bloat + stale-reference risk), while the re-parse is
  // ~0.3-4ms for typical chapters (sub-ms to a few ms in the browser) and far
  // cheaper than re-running the multi-pass DOMPurify pipeline on a MISS.

  // Map iteration order === insertion order; on access we delete+re-set to
  // move the entry to the MRU position, giving true LRU eviction.
  function touch(href: string): string | undefined {
    const key = keyFor(href);
    const value = cache.get(key);
    if (value !== undefined) {
      cache.delete(key);
      cache.set(key, value);
    }
    return value;
  }

  function store(href: string, value: string): void {
    const key = keyFor(href);
    cache.set(key, value);
    if (cache.size > SANITIZE_CACHE_MAX) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
  }

  function hook(contents: { document?: Document; href?: string }): void {
    const doc = contents.document;
    if (!doc) return;
    const href = contents.href;
    if (href) {
      const cached = touch(href);
      if (cached !== undefined) {
        const root = doc.documentElement;
        const parser = new DOMParser();
        const cachedDoc = parser.parseFromString(cached, 'text/html');
        const cachedRoot = cachedDoc.documentElement;
        // Preserve host-injected epub.js nodes across the splice (see
        // collectHostInjectedNodes) — same contract as the MISS path. The
        // splice also keeps <head>/<body> by identity so the Contents object
        // epub.js captured before the hook still measures real size.
        const hostNodes = collectHostInjectedNodes(doc);
        if (cachedRoot.localName === 'html' && spliceSanitizedContent(doc, cachedRoot)) {
          rehomeHostInjectedNodes(doc, hostNodes);
        } else {
          root.replaceChildren(...cachedRoot.childNodes);
          copyElementAttributes(root, cachedRoot);
          rehomeHostInjectedNodes(doc, hostNodes);
        }
        const timeoutMs = options?.timeoutMs ?? SANITIZE_TIMEOUT_MS;
        const deadline = createDeadline(timeoutMs);
        sanitizeDom(doc, deadline, timeoutMs, options?.traceId, policy);
        return;
      }
    }

    sanitizeEpubDocument(doc, options);
    if (href) {
      store(href, doc.documentElement.outerHTML);
    }
  }

  return {
    hook,
  };
}

export function createSvgSanitizerHook(options?: {
  timeoutMs?: number;
  traceId?: string;
  externalUrlPolicy?: ExternalUrlPolicy;
}): (contents: { document?: Document }) => void {
  return (contents: { document?: Document }) => {
    const doc = contents.document;
    if (!doc) return;

    const timeoutMs = options?.timeoutMs ?? SANITIZE_TIMEOUT_MS;
    const traceId = options?.traceId;
    const policy = options?.externalUrlPolicy ?? DEFAULT_EXTERNAL_URL_POLICY;
    const deadline = createDeadline(timeoutMs);

    const svgElements = doc.querySelectorAll('svg');
    for (const svg of svgElements) {
      sanitizeDom(svg, deadline, timeoutMs, traceId, policy);
    }
  };
}

export interface ExternalUrlGuardHook {
  hook: (contents: { document?: Document } | Document) => void;
}

/**
 * Fetch-level egress guard (Layer 2 of the external-URL hardening): a rendition
 * content hook that injects a strict CSP `<meta>` into every rendered chapter
 * so the browser refuses external subresource fetches even if a URL evades the
 * sanitizer (e.g. a future bypass or a dynamically-injected element). The
 * sanitizer is Layer 1 and strips the same URLs at content-ingestion time; this
 * hook is the network-plane backstop.
 *
 * `contents` may be a `Contents` object (`.document`) or a raw `Document` —
 * mirroring the payload epubjs delivers to content hooks.
 */
export function createExternalUrlGuardHook(
  policy: ExternalUrlPolicy = DEFAULT_EXTERNAL_URL_POLICY,
): ExternalUrlGuardHook {
  const csp = buildExternalUrlCsp(policy);

  function hook(contents: { document?: Document } | Document): void {
    let doc: Document | null | undefined;
    if (contents && typeof contents === 'object' && 'document' in contents) {
      doc = contents.document;
    } else {
      doc = contents as Document | undefined;
    }
    if (!doc || !doc.head) return;
    const existing = doc.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
    if (existing) {
      existing.setAttribute('content', csp);
      return;
    }
    const meta = doc.createElement('meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', csp);
    doc.head.appendChild(meta);
  }

  return { hook };
}
