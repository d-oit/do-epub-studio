/**
 * Per-fixture entry generators for the #1483 corpus (the
 * `generateCorpusEntry` switch). Fixture-specific spec/body builders live
 * in `./specs`; scaffolding builders in `./generate` — kept separate so
 * every file stays under the repo's 500-LOC cap.
 */
import { buildZip } from './zip';
import { buildEpubFromSpec, containerXml, opfXml } from './generate';
import { prng } from './resources';
import {
  ENCRYPTION_XML,
  annotationsSpec,
  fixedLayoutSpec,
  fontSpec,
  malformedBody,
  mediaOverlaySpec,
  remoteResourcesSpec,
  rtlVerticalSpec,
  scriptedBody,
  specWithBody,
  standardSpec,
  svgContentSpec,
  svgScriptBody,
  unsafeSchemesBody,
  urlEdgeCasesBody,
  xxeBody,
} from './specs';

// ---------------------------------------------------------------------------
// Corpus entry generators
// ---------------------------------------------------------------------------

export function generateCorpusEntry(id: string): Uint8Array {
  switch (id) {
    case 'epub2-ncx':
      return buildEpubFromSpec(
        standardSpec({ title: 'Epub Two NCX', version: '2.0', includeNcx: true }),
      );
    case 'epub3-nav':
      return buildEpubFromSpec(standardSpec({ title: 'Epub Three Nav', includeNavDoc: true }));
    case 'multiple-rootfiles':
      return buildEpubFromSpec(
        standardSpec({
          title: 'Multiple Rootfiles',
          rootfiles: [
            { fullPath: 'OEBPS/content.opf', mediaType: 'application/oebps-package+xml' },
            { fullPath: 'OEBPS/alt.opf', mediaType: 'application/oebps-package+xml' },
          ],
        }),
      );
    case 'rtl-vertical':
      return buildEpubFromSpec(rtlVerticalSpec());
    case 'fixed-layout':
      return buildEpubFromSpec(fixedLayoutSpec());
    case 'svg-content':
      return buildEpubFromSpec(svgContentSpec());
    case 'embedded-font':
      return buildEpubFromSpec(fontSpec());
    case 'remote-resources':
      return buildEpubFromSpec(remoteResourcesSpec());
    case 'encrypted-resources':
      return buildEpubFromSpec(
        standardSpec({ title: 'Encrypted Resources', encryptionXml: ENCRYPTION_XML }),
      );
    case 'media-overlay':
      return buildEpubFromSpec(mediaOverlaySpec());
    case 'annotations':
      return buildEpubFromSpec(annotationsSpec());
    case 'malformed-content-unclosed':
      return buildEpubFromSpec(specWithBody(malformedBody(), { title: 'Malformed Content' }));
    case 'malformed-zip-truncated': {
      const data = buildZip(
        [
          { name: 'mimetype', data: new TextEncoder().encode('application/epub+zip'), method: 0 },
          {
            name: 'META-INF/container.xml',
            data: new TextEncoder().encode(
              containerXml([
                { fullPath: 'OEBPS/content.opf', mediaType: 'application/oebps-package+xml' },
              ]),
            ),
          },
          {
            name: 'OEBPS/chapter1.xhtml',
            data: new TextEncoder().encode('<html><body>cut</body></html>'),
          },
        ],
        { truncateCentralDirectory: true },
      );
      // Cut inside the last entry's payload: no EOCD and an incomplete
      // compressed stream — any ZIP parser must reject this.
      return data.subarray(0, Math.floor(data.length * 0.55));
    }
    case 'malformed-zip-declared-size':
      return buildZip(
        [
          { name: 'mimetype', data: new TextEncoder().encode('application/epub+zip'), method: 0 },
          { name: 'OEBPS/chapter1.xhtml', data: new TextEncoder().encode('<html/>') },
        ],
        { forgeDeclaredSizes: { 'OEBPS/chapter1.xhtml': { usz: 0x7fffffff } } },
      );
    case 'missing-mimetype':
      return buildZip([
        {
          name: 'META-INF/container.xml',
          data: new TextEncoder().encode(
            containerXml([
              { fullPath: 'OEBPS/content.opf', mediaType: 'application/oebps-package+xml' },
            ]),
          ),
        },
        {
          name: 'OEBPS/content.opf',
          data: new TextEncoder().encode(
            opfXml(
              standardSpec({ title: 'Missing Mimetype', version: '2.0', includeNcx: true }),
              'OEBPS/content.opf',
            ),
          ),
        },
      ]);
    case 'mimetype-not-first':
      return buildZip([
        {
          name: 'META-INF/container.xml',
          data: new TextEncoder().encode(
            containerXml([
              { fullPath: 'OEBPS/content.opf', mediaType: 'application/oebps-package+xml' },
            ]),
          ),
        },
        { name: 'mimetype', data: new TextEncoder().encode('application/epub+zip'), method: 0 },
        {
          name: 'OEBPS/content.opf',
          data: new TextEncoder().encode(
            opfXml(standardSpec({ title: 'Mimetype Not First' }), 'OEBPS/content.opf'),
          ),
        },
      ]);
    case 'xxe-external-entity':
      return buildEpubFromSpec(specWithBody(xxeBody(), { title: 'XXE' }));
    case 'malformed-zip-traversal':
      return buildZip([
        { name: 'mimetype', data: new TextEncoder().encode('application/epub+zip'), method: 0 },
        {
          name: 'META-INF/container.xml',
          data: new TextEncoder().encode(
            containerXml([
              { fullPath: 'OEBPS/content.opf', mediaType: 'application/oebps-package+xml' },
            ]),
          ),
        },
        {
          name: '../../evil.xhtml',
          data: new TextEncoder().encode('<html><body>evil</body></html>'),
        },
      ]);
    case 'zip-bomb-ratio': {
      const bomb = Buffer.alloc(64 * 1024 * 1024);
      return buildZip([
        { name: 'mimetype', data: new TextEncoder().encode('application/epub+zip'), method: 0 },
        { name: 'OEBPS/blob.bin', data: bomb },
      ]);
    }
    case 'oversized-resource': {
      const rng = prng(0xc0ffee);
      const blob = Buffer.alloc(1536 * 1024);
      for (let i = 0; i < blob.length; i += 4) {
        blob.writeUInt32LE(Math.floor(rng() * 0x100000000), i);
      }
      return buildEpubFromSpec(
        standardSpec({
          title: 'Oversized Resource',
          items: [
            { id: 'big-blob', href: 'blob.bin', mediaType: 'application/octet-stream', data: blob },
          ],
        }),
      );
    }
    case 'script-event-handlers':
      return buildEpubFromSpec(specWithBody(scriptedBody(), { title: 'Script Event Handlers' }));
    case 'svg-script':
      return buildEpubFromSpec(specWithBody(svgScriptBody(), { title: 'SVG Script' }));
    case 'unsafe-schemes':
      return buildEpubFromSpec(specWithBody(unsafeSchemesBody(), { title: 'Unsafe Schemes' }));
    case 'url-edge-cases':
      return buildEpubFromSpec(specWithBody(urlEdgeCasesBody(), { title: 'URL Edge Cases' }));
    default:
      throw new Error(`No generator for corpus fixture: ${id}`);
  }
}

/** Deterministic corpus build — always regenerates every fixture. */
export function buildCorpus(ids: readonly string[]): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  for (const id of ids) out.set(id, generateCorpusEntry(id));
  return out;
}
