import { unzipSync, strFromU8 } from 'fflate';
import {
  checkDeadline,
  createDeadline,
  matchAllBounded,
  matchBounded,
  testBounded,
} from '@do-epub-studio/shared';

const MAX_CONTAINER_BYTES = 64 * 1024;
const MAX_OPF_BYTES = 2 * 1024 * 1024;
const MAX_LINE_LENGTH = 4096;
const MAX_TARGET_LENGTH = 1024;
const MAX_PATH_LENGTH = 2048;
const MAX_ATTRS_LENGTH = 4096;
const DEFAULT_PARSE_TIMEOUT_MS = 5_000;

const SEVERITY_PREFIX_RE = /^(?:ERROR|WARNING|INFO|FATAL|USAGE)/i;
const FINDING_LINE_RE =
  /^(?:ERROR|WARNING|INFO|FATAL|USAGE)(?:\(([^)]{1,80})\))?:[ \t]{0,16}(.+)$/i;
const FINDING_LOC_RE = /\((\d{1,10})(?:,(\d{1,10}))?\)$/;
const DRIVE_PREFIX_RE = /^[a-zA-Z]:/;
const ROOTFILE_TAG_RE = /<rootfile\b([^<>]{0,4096})\/?>/gi;
const FULL_PATH_ATTR_RE = /\bfull-path[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,2048})["']/i;
const MEDIA_TYPE_ATTR_RE = /\bmedia-type[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,256})["']/i;
const PACKAGE_TAG_RE = /<package\b([^>]{0,4096})>/i;
const VERSION_ATTR_RE = /\bversion[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,32})["']/i;

function stripLeadingSlashes(value: string): string {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) === 47) start++;
  return start === 0 ? value : value.slice(start);
}

export class EpubExtractionError extends Error {
  constructor(
    readonly code:
      'INVALID_PACKAGE_PATH' | 'CONTAINER_TOO_LARGE' | 'OPF_TOO_LARGE' | 'CORRUPT_ARCHIVE',
    message: string,
  ) {
    super(message);
    this.name = 'EpubExtractionError';
  }
}

interface Finding {
  severity: 'error' | 'warning' | 'info';
  code: string;
  location: string | null;
  path: string | null;
  message: string;
}

function stripControlChars(str: string): string {
  let out = '';
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 32 && code !== 127) out += str[i];
  }
  return out;
}

export function normalizeFindingPath(rawPath: string | null | undefined): string | null {
  if (!rawPath) return null;
  let clean = stripControlChars(rawPath).trim().replace(/\\/g, '/');
  if (!clean) return null;
  const zipSep = clean.indexOf('!/');
  if (zipSep >= 0) clean = clean.slice(zipSep + 2);
  else {
    const epubIdx = clean.toLowerCase().indexOf('.epub/');
    if (epubIdx >= 0) clean = clean.slice(epubIdx + 6);
  }
  clean = stripLeadingSlashes(clean);
  if (!clean || clean.toLowerCase().endsWith('.epub')) return null;
  return clean.slice(0, 300);
}

function makeFinding(
  sev: string,
  rawCode: string | undefined,
  rawPath: string | null | undefined,
  line: number,
  col: number,
  rawMsg: string | undefined,
): Finding {
  const u = sev.toUpperCase();
  const severity = u === 'ERROR' || u === 'FATAL' ? 'error' : u === 'WARNING' ? 'warning' : 'info';
  const path = normalizeFindingPath(rawPath);
  let location: string | null = null;
  if (line > 0 && col > 0) location = `${line}:${col}`.slice(0, 300);
  else if (line > 0) location = `line ${line}`.slice(0, 300);
  const cleanMsg = stripControlChars(rawMsg ?? 'EPUBCheck finding')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
  return {
    severity,
    code: (rawCode ?? 'EPUBCHECK').slice(0, 80),
    location,
    path,
    message: cleanMsg || 'EPUBCheck finding',
  };
}

export function parseFindings(output: string): Finding[] {
  const findings: Finding[] = [];
  const deadline = createDeadline(DEFAULT_PARSE_TIMEOUT_MS);
  const lines = output.split('\n').slice(0, 1000);
  for (let i = 0; i < lines.length; i++) {
    if ((i & 63) === 0) checkDeadline(deadline, 'epubcheck-findings', DEFAULT_PARSE_TIMEOUT_MS);
    const line = (lines[i] ?? '').trim().slice(0, MAX_LINE_LENGTH);
    if (!testBounded(SEVERITY_PREFIX_RE, line, MAX_LINE_LENGTH)) continue;
    const match = matchBounded(FINDING_LINE_RE, line, MAX_LINE_LENGTH);
    const rest = match?.[2]?.trim() ?? line.slice(line.indexOf(':') + 1).trim();
    let rawPath: string | null = null,
      lineNum = -1,
      colNum = -1,
      msg = rest;
    const colonIdx = rest.indexOf(': ');
    if (colonIdx > 0) {
      const target = rest.slice(0, colonIdx).trim();
      msg = rest.slice(colonIdx + 2).trim();
      const locMatch = matchBounded(FINDING_LOC_RE, target, MAX_TARGET_LENGTH);
      if (locMatch) {
        lineNum = Number(locMatch[1]);
        colNum = locMatch[2] ? Number(locMatch[2]) : -1;
        rawPath = target.slice(0, target.lastIndexOf('('));
      } else {
        rawPath = target;
      }
    }
    const sevStr = match?.[1] ? line.slice(0, line.indexOf('(')) : line.slice(0, line.indexOf(':'));
    findings.push(makeFinding(sevStr, match?.[1], rawPath, lineNum, colNum, msg));
    if (findings.length >= 1000) break;
  }
  return findings;
}

export function parseJsonReport(reportText: string): Finding[] {
  let p: {
    messages?: Array<{
      id?: string;
      severity?: string;
      message?: string;
      locations?: Array<{ path?: string; line?: number; column?: number }>;
    }>;
  };
  try {
    p = JSON.parse(reportText) as typeof p;
  } catch {
    return [];
  }
  if (!p || !Array.isArray(p.messages)) return [];
  return p.messages.slice(0, 1000).map((i) => {
    const loc = i.locations?.[0];
    return makeFinding(
      i.severity ?? '',
      i.id,
      loc?.path,
      loc?.line ?? -1,
      loc?.column ?? -1,
      i.message,
    );
  });
}

const XML_ENTITIES: Record<string, string> = {
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&amp;': '&',
};
function decodeXml(s: string): string {
  return s.replace(/&(?:lt|gt|quot|apos|amp);/g, (e) => XML_ENTITIES[e] ?? e);
}

const TARGET_PROPERTIES_SET = new Set([
  'dc:language',
  'schema:accessMode',
  'schema:accessModeSufficient',
  'schema:accessibilityFeature',
  'schema:accessibilityHazard',
  'schema:accessibilitySummary',
  'schema:accessibilityControl',
  'schema:accessibilityAPI',
  'dcterms:conformsTo',
  'a11y:certifiedBy',
  'a11y:certifierCredential',
  'a11y:certifierReport',
]);

const META_TAG_REGEX = /<meta\b([^>]{0,4096})(?:>([^<]{0,2048})<\/meta>|\/?>)/gi;
const DC_LANG_REGEX = /<dc:language\b[^>]{0,512}>([^<]{0,128})<\/dc:language>/gi;
const LEGACY_ELEM_REGEX = /<(schema:[a-zA-Z]{1,64})\b[^>]{0,512}>([^<]{0,2048})<\/\1>/gi;
const PROP_REGEX = /\b(?:property|name)[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,128})["']/i;
const CONTENT_REGEX = /\bcontent[ \t]{0,8}=[ \t]{0,8}["']([^"']{0,2048})["']/i;

export function validateRootfilePath(rawPath: string): string {
  const p = rawPath.trim();
  if (
    !p ||
    p.length > MAX_PATH_LENGTH ||
    p.startsWith('/') ||
    p.startsWith('\\') ||
    testBounded(DRIVE_PREFIX_RE, p, MAX_PATH_LENGTH) ||
    p.includes('\\')
  ) {
    throw new EpubExtractionError('INVALID_PACKAGE_PATH', 'Invalid rootfile path');
  }
  const segments = p.split('/');
  if (segments.some((s) => s === '..' || s === '.' || !s)) {
    throw new EpubExtractionError('INVALID_PACKAGE_PATH', 'Path traversal in rootfile');
  }
  return segments.join('/');
}

export function extractRootfilePath(containerXml: string): string | null {
  if (!containerXml || containerXml.length > MAX_CONTAINER_BYTES) return null;
  const matches = matchAllBounded(ROOTFILE_TAG_RE, containerXml, MAX_CONTAINER_BYTES);
  let fallback: string | null = null;
  for (const match of matches) {
    const attrs = match[1] ?? '';
    const fullPath = matchBounded(FULL_PATH_ATTR_RE, attrs, MAX_ATTRS_LENGTH)?.[1];
    const isOpf =
      matchBounded(MEDIA_TYPE_ATTR_RE, attrs, MAX_ATTRS_LENGTH)?.[1]?.toLowerCase() ===
      'application/oebps-package+xml';
    if (fullPath) {
      if (isOpf) return fullPath;
      if (!fallback) fallback = fullPath;
    }
  }
  return fallback;
}

export function extractOpfFromZip(bytes: Uint8Array): {
  opf: string | null;
  opfPath: string | null;
} {
  let unzippedContainer: Record<string, Uint8Array>;
  try {
    unzippedContainer = unzipSync(bytes, { filter: (f) => f.name === 'META-INF/container.xml' });
  } catch {
    throw new EpubExtractionError('CORRUPT_ARCHIVE', 'Failed to read container.xml');
  }
  const containerBytes = unzippedContainer['META-INF/container.xml'];
  if (!containerBytes) return { opf: null, opfPath: null };
  if (containerBytes.byteLength > MAX_CONTAINER_BYTES) {
    throw new EpubExtractionError('CONTAINER_TOO_LARGE', 'container.xml too large');
  }
  const rawPath = extractRootfilePath(strFromU8(containerBytes));
  if (!rawPath) return { opf: null, opfPath: null };
  const normalizedOpfPath = validateRootfilePath(rawPath);

  let unzippedOpf: Record<string, Uint8Array>;
  try {
    unzippedOpf = unzipSync(bytes, {
      filter: (f) => {
        if (f.name === normalizedOpfPath) {
          if (f.originalSize && f.originalSize > MAX_OPF_BYTES)
            throw new EpubExtractionError('OPF_TOO_LARGE', 'OPF too large');
          return true;
        }
        return false;
      },
    });
  } catch (err) {
    if (err instanceof EpubExtractionError) throw err;
    throw new EpubExtractionError('CORRUPT_ARCHIVE', 'Failed to extract OPF');
  }
  const opfBytes = unzippedOpf[normalizedOpfPath];
  if (!opfBytes) return { opf: null, opfPath: normalizedOpfPath };
  if (opfBytes.byteLength > MAX_OPF_BYTES)
    throw new EpubExtractionError('OPF_TOO_LARGE', 'OPF too large');
  return { opf: strFromU8(opfBytes), opfPath: normalizedOpfPath };
}

export interface EpubContainerContext {
  navXml: string | null;
  navPath: string | null;
  resources: string[];
  spinePaths: string[];
}

const MANIFEST_ITEM_REGEX = /<item\b([^>]{0,4096})>/gi;
const SPINE_ITEMREF_REGEX = /<itemref\b([^>]{0,4096})>/gi;
const HREF_REGEX = /\bhref[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,2048})["']/i;
const ID_REGEX = /\bid[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,256})["']/i;
const IDREF_REGEX = /\bidref[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,256})["']/i;
const PROPERTIES_REGEX = /\bproperties[ \t]{0,8}=[ \t]{0,8}["']([^"']{1,512})["']/i;

function resolveToContainer(opfPath: string, href: string): string {
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  let decoded = href;
  try {
    decoded = decodeURIComponent(href);
  } catch {
    // keep raw href when percent-decoding fails
  }
  const normalized = stripLeadingSlashes(decoded.split('#')[0] ?? '');
  if (!normalized) return '';
  const segments = (opfDir + normalized).split('/');
  const out: string[] = [];
  for (const segment of segments) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(segment);
  }
  return out.join('/');
}

export function extractEpubContainerContext(
  bytes: Uint8Array,
  opf: string,
  opfPath: string,
): EpubContainerContext {
  if (!opf || opf.length > MAX_OPF_BYTES) {
    return { navXml: null, navPath: null, resources: [], spinePaths: [] };
  }

  const deadline = createDeadline(DEFAULT_PARSE_TIMEOUT_MS);
  const items = new Map<string, { href: string; properties: string }>();
  const resources: string[] = [];
  let count = 0;
  for (const m of matchAllBounded(MANIFEST_ITEM_REGEX, opf, MAX_OPF_BYTES)) {
    if ((count++ & 63) === 0) checkDeadline(deadline, 'opf-manifest', DEFAULT_PARSE_TIMEOUT_MS);
    const attrs = m[1] ?? '';
    const id = matchBounded(ID_REGEX, attrs, MAX_ATTRS_LENGTH)?.[1];
    const href = matchBounded(HREF_REGEX, attrs, MAX_ATTRS_LENGTH)?.[1];
    if (!id || !href) continue;
    const resolved = resolveToContainer(opfPath, href);
    if (!resolved) continue;
    const properties = matchBounded(PROPERTIES_REGEX, attrs, MAX_ATTRS_LENGTH)?.[1] ?? '';
    items.set(id, { href: resolved, properties });
    resources.push(resolved);
  }

  let navPath: string | null = null;
  for (const item of items.values()) {
    if (item.properties.split(/\s+/).includes('nav')) {
      navPath = item.href;
      break;
    }
  }

  const spinePaths: string[] = [];
  let spineCount = 0;
  for (const m of matchAllBounded(SPINE_ITEMREF_REGEX, opf, MAX_OPF_BYTES)) {
    if ((spineCount++ & 63) === 0) checkDeadline(deadline, 'opf-spine', DEFAULT_PARSE_TIMEOUT_MS);
    const idref = matchBounded(IDREF_REGEX, m[1] ?? '', MAX_ATTRS_LENGTH)?.[1];
    if (idref) {
      const item = items.get(idref);
      if (item) spinePaths.push(item.href);
    }
  }

  let navXml: string | null = null;
  if (navPath) {
    try {
      const unzippedNav = unzipSync(bytes, {
        filter: (f) => {
          if (f.name === navPath) {
            if (f.originalSize && f.originalSize > MAX_OPF_BYTES) return false;
            return true;
          }
          return false;
        },
      });
      const navBytes = unzippedNav[navPath];
      if (navBytes && navBytes.byteLength <= MAX_OPF_BYTES) {
        navXml = strFromU8(navBytes);
      }
    } catch {
      navXml = null;
    }
  }

  return { navXml, navPath, resources, spinePaths };
}

export function extractEpubVersion(opf: string): string | null {
  if (!opf || opf.length > MAX_OPF_BYTES) return null;
  const packageAttrs = matchBounded(PACKAGE_TAG_RE, opf, MAX_OPF_BYTES)?.[1];
  if (!packageAttrs) return null;
  const versionMatch = matchBounded(VERSION_ATTR_RE, packageAttrs, MAX_ATTRS_LENGTH);
  return versionMatch?.[1]?.trim().slice(0, 10) ?? null;
}

export function metadataFromOpf(
  opf: string,
): Array<{ key: string; value: string; provenance: 'opf' }> {
  if (!opf || opf.length > MAX_OPF_BYTES) return [];
  const deadline = createDeadline(DEFAULT_PARSE_TIMEOUT_MS);
  const metadata: Array<{ key: string; value: string; provenance: 'opf' }> = [];
  const seen = new Set<string>();
  function add(key: string, rawVal: string) {
    if (metadata.length >= 100) return;
    const value = decodeXml(rawVal).trim().slice(0, 500);
    if (!value || seen.has(`${key}:::${value}`)) return;
    seen.add(`${key}:::${value}`);
    metadata.push({ key, value, provenance: 'opf' });
  }
  for (const m of matchAllBounded(DC_LANG_REGEX, opf, MAX_OPF_BYTES)) {
    if (m[1]) add('dc:language', m[1]);
  }
  checkDeadline(deadline, 'opf-metadata', DEFAULT_PARSE_TIMEOUT_MS);
  for (const m of matchAllBounded(LEGACY_ELEM_REGEX, opf, MAX_OPF_BYTES)) {
    if (m[1] && m[2] && TARGET_PROPERTIES_SET.has(m[1])) add(m[1], m[2]);
  }
  checkDeadline(deadline, 'opf-metadata', DEFAULT_PARSE_TIMEOUT_MS);
  let metaIter = 0;
  for (const m of matchAllBounded(META_TAG_REGEX, opf, MAX_OPF_BYTES)) {
    if ((metaIter++ & 63) === 0) checkDeadline(deadline, 'opf-metadata', DEFAULT_PARSE_TIMEOUT_MS);
    const attrs = m[1] ?? '';
    const propMatch = matchBounded(PROP_REGEX, attrs, MAX_ATTRS_LENGTH);
    const propName = propMatch?.[1];
    if (propName && TARGET_PROPERTIES_SET.has(propName)) {
      const val = m[2]?.trim() || matchBounded(CONTENT_REGEX, attrs, MAX_ATTRS_LENGTH)?.[1]?.trim();
      if (val) add(propName, val);
    }
  }
  return metadata;
}
