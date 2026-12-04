/**
 * External-URL policy for EPUB content (GOAP-224): host allowlists, scheme
 * gating, and the CSP egress guard (Layer 2).
 *
 * Kept out of `sanitizer.ts` (ADR-278 shrink-only ratchet): these helpers form
 * the external-URL policy surface, while `sanitizer.ts` applies them during
 * DOM traversal. `sanitizer.ts` re-exports the public policy types/functions.
 */
import { getScheme } from './sanitizer-uri';

/** Schemes that are kept on linkable (`use`/`image`) href attributes. */
const ALLOWED_SCHEMES: Record<string, true> = {
  http: true,
  https: true,
  mailto: true,
};

/**
 * Policy for absolute `http(s)` URLs in EPUB content (GOAP-224).
 * Strips untrusted hosts unless explicitly present in an allowlist.
 */
export interface ExternalUrlPolicy {
  mode: 'block-all' | 'allowlist';
  hosts?: string[];
}

export const DEFAULT_EXTERNAL_URL_POLICY: ExternalUrlPolicy = { mode: 'block-all' };

/** Upper bound for a hostname (max DNS label length): rejects absurd input. */
const MAX_HOST_LENGTH = 253;

/**
 * Extracts the lowercased, scheme/port/userinfo-stripped hostname from an
 * absolute `http://`/`https://` URL, or `null` if the value is not a
 * well-formed one. Char-scan based (no regex / URL-parser allocation), bounded
 * to DNS length — mirrors the constant-work approach of `getScheme`. An
 * unparseable value returns `null` so callers can default-deny.
 */
function isDnsHostCharCode(code: number): boolean {
  return (
    (code >= 97 && code <= 122) /* a-z */ ||
    (code >= 48 && code <= 57) /* 0-9 */ ||
    code === 45 /* - */ ||
    code === 46 /* . */
  );
}

/** Index just past the hostname segment: first '/', '?', '#' or end-of-string. */
function findHostEnd(val: string, start: number): number {
  let end = val.length;
  for (let i = start; i < end; i++) {
    const code = val.charCodeAt(i);
    if (code === 47 /* / */ || code === 63 /* ? */ || code === 35 /* # */) {
      end = i;
      break;
    }
  }
  return end;
}

/**
 * Returns `[hostStart, hostEnd]` for the actual hostname within `[start, ~)` of
 * `val`, or `null` if the resulting host is empty. Drops userinfo
 * ("user:pass@host") and any port (":8080").
 */
function stripHostCredentials(
  val: string,
  start: number,
  initialEnd: number,
): [number, number] | null {
  let hostStart = start;
  let end = initialEnd;
  for (let i = start; i < end; i++) {
    if (val.charCodeAt(i) === 64 /* @ */) hostStart = i + 1;
  }
  if (hostStart >= end) return null;
  for (let i = hostStart; i < end; i++) {
    if (val.charCodeAt(i) === 58 /* : */) {
      end = i;
      break;
    }
  }
  if (hostStart >= end) return null;
  return [hostStart, end];
}

/**
 * Extracts the lowercased, scheme/port/userinfo-stripped hostname from an
 * absolute `http://`/`https://` URL, or `null` if the value is not a
 * well-formed one. Char-scan based (no regex / URL-parser allocation), bounded
 * to DNS length — mirrors the constant-work approach of `getScheme`. An
 * unparseable value returns `null` so callers can default-deny.
 */
function parseHttpHost(val: string): string | null {
  const schemeIdx = val.indexOf('://');
  if (schemeIdx <= 0) return null;
  const hostStart = schemeIdx + 3;
  const hostEnd = findHostEnd(val, hostStart);
  if (hostEnd <= hostStart) return null;
  const span = stripHostCredentials(val, hostStart, hostEnd);
  if (span === null) return null;
  const [start, end] = span;
  if (end - start > MAX_HOST_LENGTH) return null;
  // Lowercase first so the char whitelist can be a-z/0-9/-/. regardless of
  // the source casing.
  let host = val.substring(start, end).toLowerCase();
  // Newer RFCs allow trailing dots; strip them so `example.com.` ===
  // `example.com` (also applies when a port follows, `example.com.:8443`).
  while (host.length > 0 && host.charCodeAt(host.length - 1) === 46 /* . */) {
    host = host.slice(0, -1);
  }
  if (host.length === 0) return null;
  for (let i = 0; i < host.length; i++) {
    if (!isDnsHostCharCode(host.charCodeAt(i))) return null;
  }
  return host;
}

/**
 * Whether a normalized host equals an allowlist entry or is a strict subdomain
 * of it. A malformed entry is skipped (never matches).
 */
function hostMatchesAllowlistEntry(host: string, entry: string): boolean {
  const normalized = parseHttpHost(entry.includes('://') ? entry : `https://${entry}`);
  if (normalized === null) return false;
  return host === normalized || host.endsWith(`.${normalized}`);
}

/**
 * Whether an absolute `http(s)` URL's host passes the given policy. Under
 * `block-all` (default) nothing passes; under `allowlist`, the host must equal
 * an entry or be a strict subdomain of one.
 */
export function isAllowedExternalHost(urlValue: string, policy: ExternalUrlPolicy): boolean {
  const hosts = policy.mode === 'allowlist' ? policy.hosts : undefined;
  if (!hosts || hosts.length === 0) return false;
  const host = parseHttpHost(urlValue);
  if (host === null) return false;
  for (const entry of hosts) {
    if (hostMatchesAllowlistEntry(host, entry)) return true;
  }
  return false;
}

/**
 * Whether a linkable element's `href`/`xlink:href` value must be stripped:
 * scheme-aware gate that keeps relative/fragment and `mailto:` URLs, applies
 * the host allowlist (default-deny) to absolute `http(s)` URLs, and drops every
 * other scheme (data:/javascript:/ftp:/…).
 */
export function shouldStripHref(val: string, policy: ExternalUrlPolicy): boolean {
  const scheme = getScheme(val);
  if (scheme === null) return false; // relative / fragment — keep
  if (scheme === 'http' || scheme === 'https') {
    // Host allowlist (Layer 1 of the external-URL guard): default-deny.
    return !isAllowedExternalHost(val, policy);
  }
  return ALLOWED_SCHEMES[scheme] !== true;
}

/**
 * Parity helper for the fetch-level egress guard (Layer 2): returns the
 * browser-security directives that keep book-local resources working while
 * default-denying external subresource egress.
 *
 * - `img-src 'self' blob: data:` keeps manifest resources (rewritten by epubjs
 *   to `blob:` URLs) and allowed `data:` images; in block-all mode NO external
 *   origin appears, so the browser cannot load any `http(s)` image.
 * - `style-src 'self' 'unsafe-inline' blob:` keeps book stylesheets (blob) and
 *   inline `<style>`/`style` attributes the sanitizer preserves.
 * - `font-src`/`media-src`/`connect-src` default-deny external egress.
 * - `object-src 'none'` / `frame-src 'none'` / `base-uri 'none'` / `form-action 'none'`
 *   harden against plugin/embedding/base-tag/form abuse.
 *
 * In allowlist mode, each allowlisted host (and its subdomains) is added as an
 * `https://<host>` source to `img-src`/`style-src`/`font-src`/`media-src`/
 * `connect-src`, so explicitly-allowed publishers/CDNs can load resources while
 * everything else stays blocked.
 */
export function buildExternalUrlCsp(policy: ExternalUrlPolicy): string {
  const origins: string[] = [];
  if (policy.mode === 'allowlist') {
    for (const entry of policy.hosts ?? []) {
      const host = parseHttpHost(entry.includes('://') ? entry : `https://${entry}`);
      if (host !== null) origins.push(`https://${host}`);
    }
  }
  const src = ["'self'", 'blob:', 'data:', ...origins].join(' ');
  const styleSrc = ["'self'", "'unsafe-inline'", 'blob:', 'data:', ...origins].join(' ');
  return [
    `img-src ${src}`,
    `style-src ${styleSrc}`,
    `font-src ${src}`,
    `media-src ${src}`,
    `connect-src ${"'self'" + (origins.length ? ` ${origins.join(' ')}` : '')}`,
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}
