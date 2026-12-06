/**
 * Low-level IO helpers for epub-to-draft (issue #1544 Part A).
 * Worker-safe: saxes for XML, fflate for ZIP, no DOM.
 */
import { SaxesParser } from 'saxes';
import { Unzip, UnzipInflate } from 'fflate';
export class EpubDraftImportError extends Error {
  constructor(
    readonly code: 'EPUB_IMPORT_LIMIT' | 'EPUB_IMPORT_INVALID',
    message: string,
  ) {
    super(message);
    this.name = 'EpubDraftImportError';
  }
}

export interface ZipReadBudget {
  maxExpandedBytes: number;
  maxEntryBytes: number;
  maxEntryCount: number;
  deadline: number;
}
export interface XmlReadBudget {
  deadline: number;
  maxNestingDepth: number;
  maxElementCount: number;
  elementsParsed: number;
}

function assertBeforeDeadline(deadline: number): void {
  if (Date.now() > deadline) {
    throw new EpubDraftImportError('EPUB_IMPORT_LIMIT', 'EPUB import exceeded its time budget');
  }
}
function assertXmlElementBudget(budget: XmlReadBudget, depth: number): void {
  budget.elementsParsed += 1;
  if (depth > budget.maxNestingDepth || budget.elementsParsed > budget.maxElementCount) {
    throw new EpubDraftImportError(
      'EPUB_IMPORT_LIMIT',
      'EPUB import exceeded its XML parser limit',
    );
  }
}

function splitAsciiWhitespace(value: string): string[] {
  const parts: string[] = [];
  let start = -1;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const whitespace = code === 0x20 || (code >= 0x09 && code <= 0x0d);
    if (whitespace) {
      if (start >= 0) {
        parts.push(value.slice(start, index));
        start = -1;
      }
    } else if (start < 0) {
      start = index;
    }
  }
  if (start >= 0) parts.push(value.slice(start));
  return parts;
}

export async function readZipEntries(
  bytes: Uint8Array,
  budget: ZipReadBudget,
): Promise<Map<string, Uint8Array>> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const entries = new Map<string, Uint8Array>();
  let expandedBytes = 0;
  let entryCount = 0;
  let settled = false;
  const fail = (error: Error) => {
    if (settled) return;
    settled = true;
    reject(error);
  };
  const unzip = new Unzip((file) => {
    if (settled) return;
    try {
      assertBeforeDeadline(budget.deadline);
      entryCount += 1;
      if (entryCount > budget.maxEntryCount) {
        throw new EpubDraftImportError(
          'EPUB_IMPORT_LIMIT',
          'EPUB import exceeded its entry-count limit',
        );
      }
      const originalSize = file.originalSize;
      if (originalSize !== undefined && (!Number.isSafeInteger(originalSize) || originalSize < 0)) {
        throw new EpubDraftImportError(
          'EPUB_IMPORT_INVALID',
          'EPUB archive contains an invalid entry size',
        );
      }
      if (originalSize !== undefined) {
        if (originalSize > budget.maxEntryBytes) {
          throw new EpubDraftImportError(
            'EPUB_IMPORT_LIMIT',
            'EPUB import exceeded its per-entry size limit',
          );
        }
        if (originalSize > budget.maxExpandedBytes - expandedBytes) {
          throw new EpubDraftImportError(
            'EPUB_IMPORT_LIMIT',
            'EPUB import exceeded its expanded-size limit',
          );
        }
        expandedBytes += originalSize;
      }
      // ZIP data-descriptor entries omit their size in the local header.
      let output = new Uint8Array(originalSize ?? Math.min(1024, budget.maxEntryBytes));
      let written = 0;
      file.ondata = (error, data, final) => {
        if (settled) return;
        if (error) {
          fail(
            new EpubDraftImportError('EPUB_IMPORT_INVALID', 'EPUB entry could not be decompressed'),
          );
          return;
        }
        try {
          assertBeforeDeadline(budget.deadline);
          if (data.length > budget.maxEntryBytes - written) {
            throw new EpubDraftImportError(
              'EPUB_IMPORT_LIMIT',
              'EPUB import exceeded its per-entry size limit',
            );
          }
          if (originalSize !== undefined && data.length > originalSize - written) {
            throw new EpubDraftImportError(
              'EPUB_IMPORT_INVALID',
              'EPUB archive entry metadata is inconsistent',
            );
          }
          if (originalSize === undefined && data.length > budget.maxExpandedBytes - expandedBytes) {
            throw new EpubDraftImportError(
              'EPUB_IMPORT_LIMIT',
              'EPUB import exceeded its expanded-size limit',
            );
          }
          const required = written + data.length;
          if (required > output.length) {
            let capacity = output.length;
            while (capacity < required) {
              const nextCapacity = Math.min(budget.maxEntryBytes, Math.max(1024, capacity * 2));
              if (nextCapacity <= capacity) {
                throw new EpubDraftImportError(
                  'EPUB_IMPORT_LIMIT',
                  'EPUB import exceeded its per-entry size limit',
                );
              }
              capacity = nextCapacity;
            }
            const grown = new Uint8Array(capacity);
            grown.set(output.subarray(0, written));
            output = grown;
          }
          output.set(data, written);
          written = required;
          if (originalSize === undefined) expandedBytes += data.length;
          if (!final) return;
          if (
            (originalSize !== undefined && written !== originalSize) ||
            (file.originalSize !== undefined && written !== file.originalSize) ||
            entries.has(file.name)
          ) {
            throw new EpubDraftImportError(
              'EPUB_IMPORT_INVALID',
              'EPUB archive entry metadata is inconsistent',
            );
          }
          entries.set(file.name, originalSize === undefined ? output.slice(0, written) : output);
        } catch (caught) {
          fail(
            caught instanceof EpubDraftImportError
              ? caught
              : new EpubDraftImportError(
                  'EPUB_IMPORT_INVALID',
                  'EPUB entry could not be decompressed',
                ),
          );
        }
      };
      file.start();
    } catch (caught) {
      fail(
        caught instanceof EpubDraftImportError
          ? caught
          : new EpubDraftImportError(
              'EPUB_IMPORT_INVALID',
              'EPUB archive could not be decompressed',
            ),
      );
    }
  });
  unzip.register(UnzipInflate);
  try {
    unzip.push(bytes, true);
    resolve();
  } catch (caught) {
    fail(
      caught instanceof EpubDraftImportError
        ? caught
        : new EpubDraftImportError('EPUB_IMPORT_INVALID', 'EPUB archive could not be decompressed'),
    );
  }
  await promise;
  return entries;
}

export function localName(name: string): string {
  const colon = name.indexOf(':');
  return colon >= 0 ? name.slice(colon + 1) : name;
}

const OPF_MEDIA_TYPE = 'application/oebps-package+xml';

/** Extract the `rootfile` `full-path` pointing at the package document. */
export function parseContainerPath(containerXml: string, budget: XmlReadBudget): string | null {
  let fullPath: string | null = null;
  const parser = new SaxesParser();
  let eventCount = 0;
  let depth = 0;
  parser.on('opentag', (tag) => {
    eventCount += 1;
    depth += 1;
    assertXmlElementBudget(budget, depth);
    if ((eventCount & 127) === 0) assertBeforeDeadline(budget.deadline);
    if (tag.name === 'rootfile') {
      const attrs = tag.attributes as Record<string, string>;
      if (attrs['media-type'] === OPF_MEDIA_TYPE && attrs['full-path']) {
        fullPath = attrs['full-path'];
      }
    }
  });
  parser.on('closetag', () => {
    eventCount += 1;
    depth -= 1;
    if ((eventCount & 127) === 0) assertBeforeDeadline(budget.deadline);
  });
  try {
    parser.write(containerXml).close();
  } catch (error) {
    if (error instanceof EpubDraftImportError) throw error;
    return null;
  }
  assertBeforeDeadline(budget.deadline);
  return fullPath;
}

export interface OpfManifestItem {
  id: string;
  href: string;
  mediaType: string;
  properties: string[];
}

export interface OpfData {
  metadata: Map<string, string[]>;
  manifest: OpfManifestItem[];
  spine: string[]; // itemref idrefs, in order
}

const DC_METADATA_KEYS = new Set([
  'title',
  'creator',
  'language',
  'identifier',
  'description',
  'publisher',
  'rights',
]);

export function parseOpf(opfXml: string, budget: XmlReadBudget): OpfData {
  const data: OpfData = { metadata: new Map(), manifest: [], spine: [] };
  const stack: string[] = [];
  let textTarget: string | null = null;
  const textBuf: string[] = [];
  const parser = new SaxesParser();
  let eventCount = 0;
  parser.on('opentag', (tag) => {
    eventCount += 1;
    const attrs = tag.attributes as Record<string, string>;
    const local = localName(tag.name);
    stack.push(local);
    assertXmlElementBudget(budget, stack.length);
    if ((eventCount & 127) === 0) assertBeforeDeadline(budget.deadline);
    if (local === 'item' && stack.includes('manifest')) {
      data.manifest.push({
        id: attrs.id ?? '',
        href: attrs.href ?? '',
        mediaType: attrs['media-type'] ?? '',
        properties: splitAsciiWhitespace(attrs.properties ?? ''),
      });
    } else if (local === 'itemref' && stack.includes('spine') && attrs.idref) {
      data.spine.push(attrs.idref);
    } else if (stack.length === 3 && stack[1] === 'metadata' && DC_METADATA_KEYS.has(local)) {
      textTarget = local;
      textBuf.length = 0;
    }
  });
  parser.on('text', (text) => {
    if (textTarget) textBuf.push(text);
  });
  parser.on('closetag', (tag) => {
    eventCount += 1;
    if ((eventCount & 127) === 0) assertBeforeDeadline(budget.deadline);
    if (textTarget === localName(tag.name)) {
      const value = textBuf.join('').trim();
      if (value) {
        const list = data.metadata.get(textTarget);
        if (list) list.push(value);
        else data.metadata.set(textTarget, [value]);
      }
      textTarget = null;
      textBuf.length = 0;
    }
    stack.pop();
  });
  parser.write(opfXml).close();
  assertBeforeDeadline(budget.deadline);
  return data;
}
export function validateXmlDocument(source: string, budget: XmlReadBudget): void {
  const parser = new SaxesParser();
  let eventCount = 0;
  let depth = 0;
  parser.on('opentag', () => {
    eventCount += 1;
    depth += 1;
    assertXmlElementBudget(budget, depth);
    if ((eventCount & 127) === 0) assertBeforeDeadline(budget.deadline);
  });
  parser.on('closetag', () => {
    eventCount += 1;
    depth -= 1;
    if ((eventCount & 127) === 0) assertBeforeDeadline(budget.deadline);
  });
  try {
    parser.write(source).close();
  } catch (error) {
    if (error instanceof EpubDraftImportError) throw error;
    throw new EpubDraftImportError('EPUB_IMPORT_INVALID', 'EPUB chapter is not well-formed XHTML');
  }
  assertBeforeDeadline(budget.deadline);
}

/** Normalize an archive-relative path (resolves `.`/`..`, strips fragment/query). */
export function normalizeArchivePath(baseDir: string, href: string): string {
  let end = href.length;
  const hash = href.indexOf('#');
  const query = href.indexOf('?');
  if (hash >= 0 && hash < end) end = hash;
  if (query >= 0 && query < end) end = query;
  const raw = href.slice(0, end);
  if (!raw || raw.startsWith('/') || raw.startsWith('\\') || raw.includes('\\')) return '';
  const colon = raw.indexOf(':');
  const slash = raw.indexOf('/');
  if (colon >= 0 && (slash < 0 || colon < slash)) return '';
  const merged = baseDir ? [...baseDir.split('/'), ...raw.split('/')] : raw.split('/');
  const out: string[] = [];
  for (const encodedPart of merged) {
    if (encodedPart === '') continue;
    let part: string;
    try {
      part = decodeURIComponent(encodedPart);
    } catch {
      return '';
    }
    if (part.includes('/') || part.includes('\\') || part.includes('\0')) return '';
    if (part === '.') continue;
    if (part === '..') {
      if (out.length === 0) return '';
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digestInput =
    bytes.buffer instanceof ArrayBuffer
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : Uint8Array.from(bytes);
  const digest = await crypto.subtle.digest('SHA-256', digestInput);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function uniqueName(usedNames: Map<string, number>, name: string): string {
  const count = usedNames.get(name) ?? 0;
  usedNames.set(name, count + 1);
  if (count === 0) return name;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  return `${stem}-${count + 1}${ext}`;
}

export function allocateChapterId(value: string, order: number, used: Set<string>): string {
  let base = '';
  let lastWasDash = true;
  for (let index = 0; index < value.length && base.length < 100; index += 1) {
    const code = value.charCodeAt(index);
    const normalized = code >= 0x41 && code <= 0x5a ? code + 0x20 : code;
    const isAsciiAlphaNumeric =
      (normalized >= 0x30 && normalized <= 0x39) || (normalized >= 0x61 && normalized <= 0x7a);
    if (isAsciiAlphaNumeric) {
      base += String.fromCharCode(normalized);
      lastWasDash = false;
    } else if (!lastWasDash) {
      base += '-';
      lastWasDash = true;
    }
  }
  if (base.endsWith('-')) base = base.slice(0, -1);
  if (!base) base = `chapter-${order + 1}`;
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    const suffixText = `-${suffix++}`;
    candidate = `${base.slice(0, 100 - suffixText.length)}${suffixText}`;
  }
  used.add(candidate);
  return candidate;
}
