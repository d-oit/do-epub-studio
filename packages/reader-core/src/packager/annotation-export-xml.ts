/**
 * EPUB package/container/encryption XML document parsing for annotation export.
 *
 * The generic XML toolkit and archive-path resolution live in cohesive
 * submodules (ADR-278 shrink-only ratchet), re-exported here so the module's
 * public API is unchanged:
 * - `annotation-export-xml-utils.ts` — saxes wrapper, tag/attr helpers
 * - `annotation-export-xml-path.ts` — archive path normalization/resolution
 */
import {
  decodeXml,
  EpubAnnotationExportError,
  MAX_CONTAINER_XML_BYTES,
  MAX_ENCRYPTION_XML_BYTES,
} from './annotation-export-archive';
import {
  attribute,
  closeTagStart,
  elementPrefix,
  hasToken,
  localName,
  parseXml,
  utf8ByteLength,
} from './annotation-export-xml-utils';
import { resolvePackageHref } from './annotation-export-xml-path';

export {
  attribute,
  closeTagStart,
  elementPrefix,
  hasToken,
  insertBefore,
  localName,
  parseXml,
} from './annotation-export-xml-utils';
export {
  normalizeArchivePath,
  relativeArchiveHref,
  resolvePackageHref,
} from './annotation-export-xml-path';

const XHTML_MEDIA_TYPE = 'application/xhtml+xml';
const NCX_MEDIA_TYPE = 'application/x-dtbncx+xml';
const MAX_XML_BYTES = 2 * 1024 * 1024;
const FONT_OBFUSCATION_ALGORITHMS: Record<string, true> = {
  'http://www.idpf.org/2008/embedding': true,
  'http://ns.adobe.com/pdf/enc#RC': true,
};

export interface ManifestItem {
  id: string;
  href: string;
  mediaType: string;
  properties: string;
}

export interface SpineItem {
  idref: string;
}

export interface EpubPackageDocument {
  xml: string;
  version: string;
  manifestItems: ManifestItem[];
  spineItems: SpineItem[];
  manifestPrefix: string;
  spinePrefix: string;
  manifestCloseOffset: number;
  spineCloseOffset: number;
  language: string;
  navPath: string | null;
  ncxPath: string | null;
  /** CFI element step of the `spine` element inside `package` (e.g. 6 for the standard third child). */
  spineStep: number;
}

export interface EpubSpineTarget {
  index: number;
  path: string;
  idref: string;
}

export interface EpubPackageUpdate {
  appendixPath: string;
  appendixHref: string;
  itemId: string;
  opfXml: string;
  navPath: string | null;
  navXml: string | null;
  ncxPath: string | null;
  ncxXml: string | null;
}

export function parseContainerRootfile(xml: string): string {
  if (utf8ByteLength(xml) > MAX_CONTAINER_XML_BYTES) {
    throw new TypeError('EPUB container.xml exceeds the XML size limit');
  }
  let rootfile: string | null = null;
  parseXml(xml, 'EPUB container.xml', {
    open(tag, stack, depth) {
      const name = localName(tag.name);
      const parent = stack.length > 0 ? localName(stack[stack.length - 1] as string) : null;
      if (depth === 1 && name !== 'container') {
        throw new TypeError('EPUB container.xml has no container root element');
      }
      if (name === 'rootfile' && parent === 'rootfiles' && rootfile === null) {
        rootfile = attribute(tag, 'full-path');
      }
    },
  });
  if (!rootfile) throw new TypeError('EPUB container.xml has no rootfile');
  return rootfile;
}

export function parsePackageDocument(xml: string, packagePath: string): EpubPackageDocument {
  if (utf8ByteLength(xml) > MAX_XML_BYTES) {
    throw new TypeError('EPUB package document exceeds the XML size limit');
  }
  const manifestItems: ManifestItem[] = [];
  const spineItems: SpineItem[] = [];
  let version = '';
  let packageSeen = false;
  let manifestCloseOffset = -1;
  let spineCloseOffset = -1;
  let manifestPrefix = '';
  let spinePrefix = '';
  let languageDepth = 0;
  let languageBuffer = '';
  let language = 'en';
  let navPath: string | null = null;
  let ncxPath: string | null = null;
  let packageChildOrdinal = 0;
  let spineStep = 6;
  parseXml(xml, `EPUB package document ${packagePath}`, {
    open(tag, stack, depth) {
      const name = localName(tag.name);
      const parent = stack.length > 0 ? localName(stack[stack.length - 1] as string) : null;
      if (depth === 2 && parent === 'package') {
        packageChildOrdinal += 1;
        if (name === 'spine') spineStep = packageChildOrdinal * 2;
      }
      if (depth === 1) {
        if (name !== 'package') throw new TypeError('EPUB package document has no package root');
        packageSeen = true;
        version = attribute(tag, 'version') ?? '';
      }
      if (name === 'manifest' && parent === 'package') manifestPrefix = elementPrefix(tag.name);
      if (name === 'spine' && parent === 'package') spinePrefix = elementPrefix(tag.name);
      if (name === 'manifest' && parent === 'package' && manifestCloseOffset !== -1) {
        throw new TypeError('EPUB package document has duplicate manifests');
      }
      if (name === 'spine' && parent === 'package' && spineCloseOffset !== -1) {
        throw new TypeError('EPUB package document has duplicate spines');
      }
      if (name === 'item' && parent === 'manifest') {
        const id = attribute(tag, 'id');
        const href = attribute(tag, 'href');
        const mediaType = attribute(tag, 'media-type');
        if (!id || !href || !mediaType) throw new TypeError('EPUB manifest item is incomplete');
        manifestItems.push({
          id,
          href,
          mediaType,
          properties: attribute(tag, 'properties') ?? '',
        });
      }
      if (name === 'itemref' && parent === 'spine') {
        const idref = attribute(tag, 'idref');
        if (!idref) throw new TypeError('EPUB spine itemref has no idref');
        spineItems.push({ idref });
      }
      if (name === 'language' && parent === 'metadata' && languageDepth === 0) {
        languageDepth = depth;
        languageBuffer = '';
      }
    },
    text(value) {
      if (languageDepth > 0 && languageBuffer.length < 128) {
        languageBuffer += value.slice(0, 128 - languageBuffer.length);
      }
    },
    close(tag, stack, depth, position) {
      const name = localName(tag.name);
      const parent = depth > 1 ? localName(stack[depth - 2] as string) : null;
      if (name === 'manifest' && parent === 'package') {
        if (manifestCloseOffset !== -1)
          throw new TypeError('EPUB package document has duplicate manifests');
        manifestCloseOffset = closeTagStart(xml, tag.name, position);
      }
      if (name === 'spine' && parent === 'package') {
        if (spineCloseOffset !== -1)
          throw new TypeError('EPUB package document has duplicate spines');
        spineCloseOffset = closeTagStart(xml, tag.name, position);
      }
      if (name === 'language' && depth === languageDepth && languageDepth > 0) {
        language = languageBuffer.trim() || 'en';
        languageDepth = 0;
      }
    },
  });

  if (!packageSeen || (version !== '2.0' && !version.startsWith('3.'))) {
    throw new TypeError(`Unsupported EPUB package version: ${version || 'missing'}`);
  }
  if (manifestCloseOffset < 0 || spineCloseOffset < 0 || manifestItems.length === 0) {
    throw new TypeError('EPUB package document is missing its manifest or spine');
  }

  const ids = new Set<string>();
  for (const item of manifestItems) {
    if (ids.has(item.id)) throw new TypeError('EPUB manifest contains duplicate item IDs');
    ids.add(item.id);
    const path = resolvePackageHref(item.href, packagePath);
    if (hasToken(item.properties, 'nav')) {
      if (navPath) throw new TypeError('EPUB package document has multiple navigation documents');
      if (path && item.mediaType === XHTML_MEDIA_TYPE) navPath = path;
    }
    if (item.mediaType === NCX_MEDIA_TYPE) {
      if (ncxPath) throw new TypeError('EPUB package document has multiple NCX documents');
      if (path) ncxPath = path;
    }
  }
  for (const item of spineItems) {
    if (!ids.has(item.idref)) throw new TypeError('EPUB spine references an unknown manifest item');
  }
  if (version.startsWith('3.') && !navPath) {
    throw new TypeError('EPUB 3 package has no resolvable navigation document');
  }
  if (version === '2.0' && !ncxPath) {
    throw new TypeError('EPUB 2 package has no resolvable NCX navigation document');
  }
  return {
    xml,
    version,
    manifestItems,
    spineItems,
    manifestPrefix,
    spinePrefix,
    manifestCloseOffset,
    spineCloseOffset,
    language,
    navPath,
    ncxPath,
    spineStep,
  };
}

/**
 * Reject any encryption document whose algorithms are not the permitted font
 * obfuscation schemes. Signatures, DRM rights and LCP licenses are rejected in
 * the export pipeline before this runs; a malformed document fails closed.
 */
export function validateEncryptionFile(bytes: Uint8Array): void {
  const xml = decodeXml(bytes, 'META-INF/encryption.xml', MAX_ENCRYPTION_XML_BYTES);
  const algorithms: string[] = [];
  parseXml(xml, 'EPUB encryption document', {
    open(tag, _stack, depth) {
      const name = localName(tag.name);
      if (depth === 1 && name !== 'encryption') {
        throw new TypeError('EPUB encryption document has no encryption root element');
      }
      if (name === 'EncryptionMethod') {
        const algorithm = attribute(tag, 'Algorithm');
        if (algorithm === null) {
          throw new TypeError('EPUB encryption document has an EncryptionMethod without Algorithm');
        }
        algorithms.push(algorithm);
      }
    },
  });
  if (algorithms.length === 0) {
    throw new TypeError('EPUB encryption document declares no encryption algorithms');
  }
  for (const algorithm of algorithms) {
    if (FONT_OBFUSCATION_ALGORITHMS[algorithm] !== true) {
      // Capability error, not a malformed-document error: the caller maps this
      // to a dedicated export failure so users see "unsupported encryption".
      throw new EpubAnnotationExportError(
        'ENCRYPTION_UNSUPPORTED',
        `EPUB encryption algorithm is not supported: ${algorithm}`,
      );
    }
  }
}

export function getSpineTargets(
  packageDocument: EpubPackageDocument,
  packagePath: string,
): EpubSpineTarget[] {
  const manifestById = new Map(packageDocument.manifestItems.map((item) => [item.id, item]));
  const targets: EpubSpineTarget[] = [];
  packageDocument.spineItems.forEach((spineItem, index) => {
    const manifestItem = manifestById.get(spineItem.idref);
    if (!manifestItem || manifestItem.mediaType !== XHTML_MEDIA_TYPE) return;
    const path = resolvePackageHref(manifestItem.href, packagePath);
    if (path) targets.push({ index, path, idref: spineItem.idref });
  });
  return targets;
}
