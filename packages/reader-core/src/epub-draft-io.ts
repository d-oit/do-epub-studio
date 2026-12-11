/**
 * Low-level IO helpers for epub-to-draft (issue #1544 Part A).
 * Worker-safe: saxes for XML, fflate for ZIP, no DOM.
 */
import { SaxesParser } from 'saxes';
import { Unzip, UnzipInflate } from 'fflate';

export async function readZipEntries(bytes: Uint8Array): Promise<Map<string, Uint8Array>> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const entries = new Map<string, Uint8Array>();
  const unzip = new Unzip((file) => {
    const chunks: Uint8Array[] = [];
    let total = 0;
    file.ondata = (err, data, final) => {
      if (err) {
        reject(err);
        return;
      }
      if (data.length > 0) {
        chunks.push(data);
        total += data.length;
      }
      if (final) {
        const out = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.length;
        }
        entries.set(file.name, out);
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  try {
    unzip.push(bytes, true);
    resolve();
  } catch (error) {
    reject(error);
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
export function parseContainerPath(containerXml: string): string | null {
  let fullPath: string | null = null;
  const parser = new SaxesParser();
  parser.on('opentag', (tag) => {
    if (tag.name === 'rootfile') {
      const attrs = tag.attributes as Record<string, string>;
      if (attrs['media-type'] === OPF_MEDIA_TYPE && attrs['full-path']) {
        fullPath = attrs['full-path'];
      }
    }
  });
  try {
    parser.write(containerXml).close();
  } catch {
    return null;
  }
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

export function parseOpf(opfXml: string): OpfData {
  const data: OpfData = { metadata: new Map(), manifest: [], spine: [] };
  const stack: string[] = [];
  let textTarget: string | null = null;
  const textBuf: string[] = [];
  const parser = new SaxesParser();
  parser.on('opentag', (tag) => {
    const attrs = tag.attributes as Record<string, string>;
    const local = localName(tag.name);
    stack.push(local);
    if (local === 'item' && stack.includes('manifest')) {
      data.manifest.push({
        id: attrs.id ?? '',
        href: attrs.href ?? '',
        mediaType: attrs['media-type'] ?? '',
        properties: (attrs.properties ?? '').split(/\s+/).filter(Boolean),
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
  return data;
}

/** Normalize an archive-relative path (resolves `.`/`..`, strips fragment/query). */
export function normalizeArchivePath(baseDir: string, href: string): string {
  const raw = href.split('#')[0]?.split('?')[0];
  if (!raw) return '';
  const merged = baseDir ? [...baseDir.split('/'), ...raw.split('/')] : raw.split('/');
  const out: string[] = [];
  for (const part of merged) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (out.length > 0) out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join('/');
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const source = new Uint8Array(bytes.length);
  source.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', source);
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
  let base = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!base) base = `chapter-${order + 1}`;
  if (base.length > 100) base = base.slice(0, 100).replace(/-+$/, '');
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate)) {
    candidate = `${base}-${suffix++}`.slice(0, 100);
  }
  used.add(candidate);
  return candidate;
}
