import { checkDeadline, createDeadline } from '@do-epub-studio/shared';
import type { MediaOverlayClip, MediaOverlaySequence, MediaOverlayManifest } from './epub-types';
import {
  MAX_SMIL_BYTES,
  MAX_CLIPS_PER_SEQUENCE,
  MAX_CLIP_DURATION_SECONDS,
  MediaOverlayError,
  normalizePublicationPath,
  parseSmilClock,
  createSmilClip,
  injectEpubNamespaceLinear,
  parseSmilHeadlessFallback,
} from './media-overlay-smil';

export {
  MAX_SMIL_BYTES,
  MAX_CLIPS_PER_SEQUENCE,
  MAX_CLIP_DURATION_SECONDS,
  MediaOverlayError,
  normalizePublicationPath,
  parseSmilClock,
};

const DEFAULT_SMIL_TIMEOUT_MS = 5_000;

function getDirectory(filePath: string): string {
  const lastSlash = filePath.lastIndexOf('/');
  return lastSlash >= 0 ? filePath.slice(0, lastSlash) : '';
}

export interface ParseSmilOptions {
  maxClips?: number;
  maxDuration?: number;
  timeoutMs?: number;
  traceId?: string;
}

/**
 * Parses a SMIL XML document and returns a MediaOverlaySequence.
 * Resolves all text and audio references relative to the SMIL document directory.
 */
export function parseSmilDocument(
  smilXml: string,
  smilPath: string,
  options?: ParseSmilOptions,
): MediaOverlaySequence {
  if (!smilXml || typeof smilXml !== 'string') {
    throw new MediaOverlayError('Empty or invalid SMIL XML');
  }

  if (smilXml.length > MAX_SMIL_BYTES) {
    throw new MediaOverlayError(`SMIL document exceeds maximum size of ${MAX_SMIL_BYTES} bytes`);
  }

  const maxClips = options?.maxClips ?? MAX_CLIPS_PER_SEQUENCE;
  const maxDuration = options?.maxDuration ?? MAX_CLIP_DURATION_SECONDS;
  const timeoutMs = options?.timeoutMs ?? DEFAULT_SMIL_TIMEOUT_MS;
  const deadline = createDeadline(timeoutMs);
  checkDeadline(deadline, 'smil-parse', timeoutMs, options?.traceId);
  const smilDir = getDirectory(smilPath);

  const clips: MediaOverlayClip[] = [];
  let seqId: string | undefined;
  let textRef: string | undefined;

  const normalizedXml =
    smilXml.includes('epub:') && !smilXml.includes('xmlns:epub')
      ? injectEpubNamespaceLinear(smilXml)
      : smilXml;

  let parsedWithDom = false;
  if (typeof DOMParser !== 'undefined') {
    const parser = new DOMParser();
    const doc = parser.parseFromString(normalizedXml, 'application/xml');
    if (!doc.querySelector('parsererror')) {
      parsedWithDom = true;
      const seqElem = doc.querySelector('seq');
      if (seqElem) {
        seqId = seqElem.getAttribute('id') ?? undefined;
        const rawTextRef =
          seqElem.getAttribute('epub:textref') ?? seqElem.getAttribute('textref') ?? undefined;
        if (rawTextRef) textRef = normalizePublicationPath(smilDir, rawTextRef);
      }

      const parElements = Array.from(doc.querySelectorAll('par'));
      for (let i = 0; i < parElements.length; i++) {
        if ((i & 63) === 0) checkDeadline(deadline, 'smil-parse', timeoutMs, options?.traceId);
        if (clips.length >= maxClips) {
          throw new MediaOverlayError(`Clip count exceeds maximum allowed (${maxClips})`);
        }
        const par = parElements[i];
        const rawTextSrc = par?.querySelector('text')?.getAttribute('src');
        const audioNode = par?.querySelector('audio');
        const rawAudioSrc = audioNode?.getAttribute('src');
        if (!par || !audioNode || !rawTextSrc || !rawAudioSrc) continue;

        clips.push(
          createSmilClip(
            smilDir,
            par.getAttribute('id') ?? undefined,
            rawTextSrc,
            rawAudioSrc,
            audioNode.getAttribute('clipBegin'),
            audioNode.getAttribute('clipEnd'),
            maxDuration,
          ),
        );
      }
    }
  }
  if (!parsedWithDom) {
    const fallback = parseSmilHeadlessFallback(
      smilXml,
      smilDir,
      maxClips,
      maxDuration,
      deadline,
      timeoutMs,
      options?.traceId,
    );
    seqId = fallback.seqId;
    textRef = fallback.textRef;
    clips.push(...fallback.clips);
  }

  let totalDuration = 0;
  for (const c of clips) {
    if (c.clipEnd > totalDuration) {
      totalDuration = c.clipEnd;
    }
  }

  return { id: seqId, textRef, smilPath, clips, totalDuration };
}

/**
 * Finds the active MediaOverlayClip in a sequence matching the current playback time.
 */
export function findActiveClip(
  sequence: MediaOverlaySequence,
  currentTime: number,
): MediaOverlayClip | null {
  if (!sequence.clips || sequence.clips.length === 0) return null;

  for (const clip of sequence.clips) {
    if (currentTime >= clip.clipBegin && currentTime < clip.clipEnd) {
      return clip;
    }
  }

  return null;
}

export interface EpubManifestItemLike {
  id?: string;
  href?: string;
  'media-type'?: string;
  'media-overlay'?: string;
  properties?: string[];
}

export interface EpubBookLike {
  packaging?: {
    manifest?: Map<string, EpubManifestItemLike> | Record<string, EpubManifestItemLike>;
  };
  package?: {
    manifest?: Map<string, EpubManifestItemLike> | Record<string, EpubManifestItemLike>;
  };
  resolve?: (path: string) => string;
  load?: (path: string, type?: string) => Promise<unknown>;
  archive?: {
    getText?: (url: string) => Promise<string | null>;
    getBlob?: (url: string, mimeType?: string) => Promise<Blob | null>;
  };
}

/**
 * Extracts and parses all media overlay sequences from a loaded EPUB book instance.
 */
export async function extractMediaOverlays(book: unknown): Promise<MediaOverlayManifest> {
  const bookCandidate = book as EpubBookLike | null | undefined;
  const manifest = bookCandidate?.packaging?.manifest ?? bookCandidate?.package?.manifest;
  if (!bookCandidate || !manifest) {
    return { sequencesByChapter: {}, totalDuration: 0, hasMediaOverlays: false };
  }

  const manifestItems: EpubManifestItemLike[] =
    manifest instanceof Map ? Array.from(manifest.values()) : Object.values(manifest);
  const itemById = new Map<string, EpubManifestItemLike>();
  for (const it of manifestItems) {
    if (it?.id) itemById.set(it.id, it);
  }

  const sequencesByChapter: Record<string, MediaOverlaySequence> = {};
  let totalDuration = 0;

  for (const it of manifestItems) {
    if (!it?.['media-overlay']) continue;
    const smilItem = itemById.get(it['media-overlay']);
    if (!smilItem?.href) continue;

    let smilXml: string | null = null;
    let smilArchivePath = smilItem.href;
    try {
      const candidates = [
        typeof bookCandidate.resolve === 'function' ? bookCandidate.resolve(smilItem.href) : null,
        smilItem.href.startsWith('/') ? smilItem.href : `/${smilItem.href}`,
        smilItem.href,
      ].filter((c): c is string => Boolean(c));

      if (bookCandidate.archive && typeof bookCandidate.archive.getText === 'function') {
        for (const c of candidates) {
          smilXml = await bookCandidate.archive.getText(c);
          if (smilXml) {
            smilArchivePath = c.startsWith('/') ? c.slice(1) : c;
            break;
          }
        }
      }
      if (!smilXml && typeof bookCandidate.load === 'function') {
        const loaded = await bookCandidate.load(smilItem.href, 'text');
        if (typeof loaded === 'string') smilXml = loaded;
      }
    } catch {
      continue;
    }

    if (!smilXml || typeof smilXml !== 'string') continue;

    try {
      const sequence = parseSmilDocument(smilXml, smilArchivePath);
      if (sequence.clips.length > 0) {
        const normHref = it.href ? (it.href.startsWith('/') ? it.href.slice(1) : it.href) : '';
        sequencesByChapter[normHref] = sequence;
        const filename = normHref.split('/').pop();
        if (filename && filename !== normHref) {
          sequencesByChapter[filename] = sequence;
        }
        totalDuration += sequence.totalDuration;
      }
    } catch {
      continue;
    }
  }

  return {
    sequencesByChapter,
    totalDuration,
    hasMediaOverlays: Object.keys(sequencesByChapter).length > 0,
  };
}

/**
 * Resolves an audio clip's archive-relative path to a playable URL.
 */
export async function resolveAudioClipUrl(
  book: unknown,
  audioSrc: string,
): Promise<{ url: string; revoke: () => void } | null> {
  const bookCandidate = book as EpubBookLike | null | undefined;
  if (!bookCandidate) return null;
  try {
    let blob: Blob | null = null;
    if (bookCandidate.archive && typeof bookCandidate.archive.getBlob === 'function') {
      const candidates = [
        audioSrc.startsWith('/') ? audioSrc : `/${audioSrc}`,
        typeof bookCandidate.resolve === 'function' ? bookCandidate.resolve(audioSrc) : null,
        audioSrc,
      ].filter((c): c is string => Boolean(c));
      for (const c of candidates) {
        blob = await bookCandidate.archive.getBlob(c);
        if (blob) break;
      }
    }
    if (!blob && typeof bookCandidate.load === 'function') {
      const data = await bookCandidate.load(audioSrc, 'blob');
      if (data instanceof Blob) {
        blob = data;
      } else if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
        blob = new Blob([data as BlobPart]);
      }
    }

    if (!blob) return null;
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const objectUrl = URL.createObjectURL(blob);
      return {
        url: objectUrl,
        revoke: () => {
          try {
            URL.revokeObjectURL(objectUrl);
          } catch {
            /* no-op */
          }
        },
      };
    }
  } catch {
    /* ignore */
  }
  return null;
}
