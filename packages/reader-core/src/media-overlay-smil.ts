import { checkDeadline, matchBounded, testBounded } from '@do-epub-studio/shared';
import type { MediaOverlayClip } from './epub-types';

/** Maximum allowed SMIL document size in bytes (1 MiB) */
export const MAX_SMIL_BYTES = 1024 * 1024;

/** Maximum allowed clips per sequence to prevent resource exhaustion */
export const MAX_CLIPS_PER_SEQUENCE = 5_000;

/** Maximum allowed duration for a single clip in seconds (4 hours) */
export const MAX_CLIP_DURATION_SECONDS = 14_400;

const MAX_PATH_LENGTH = 2048;
const MAX_CLOCK_LENGTH = 64;
const MAX_XML_ATTRS_LENGTH = 4096;
const MAX_PAR_BODY_LENGTH = 8192;

const SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]{0,63}:/;
const DRIVE_RE = /^[a-zA-Z]:/;
const TIMECOUNT_RE = /^([0-9]{1,16}(?:\.[0-9]{1,16})?)[ \t]{0,8}(ms|s|min|h)?$/i;
const SEQ_TAG_RE = /<seq\b([^>]{0,4096})>/i;
const ID_ATTR_RE = /\bid=["']([^"']{1,512})["']/i;
const TEXTREF_ATTR_RE = /\b(?:epub:)?textref=["']([^"']{1,2048})["']/i;
const TEXT_SRC_RE = /<text\b[^>]{0,2048}\bsrc=["']([^"']{1,2048})["'][^>]{0,1024}\/?>/i;
const AUDIO_TAG_RE = /<audio\b([^>]{1,4096})\/?>/i;
const SRC_ATTR_RE = /\bsrc=["']([^"']{1,2048})["']/i;
const CLIP_BEGIN_RE = /\bclipBegin=["']([^"']{1,64})["']/i;
const CLIP_END_RE = /\bclipEnd=["']([^"']{1,64})["']/i;

export class MediaOverlayError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MediaOverlayError';
  }
}

/**
 * Normalizes a path relative to a base directory inside the publication archive.
 * Rejects absolute URLs, protocols, Windows drive letters, and traversal escaping the root.
 */
export function normalizePublicationPath(baseDir: string, relativePath: string): string {
  const trimmed = relativePath.trim();
  if (!trimmed) throw new MediaOverlayError('Empty resource path');
  if (trimmed.length > MAX_PATH_LENGTH) {
    throw new MediaOverlayError(`Resource path exceeds maximum length (${MAX_PATH_LENGTH})`);
  }
  if (testBounded(SCHEME_RE, trimmed, MAX_PATH_LENGTH) || trimmed.startsWith('//')) {
    throw new MediaOverlayError(`Remote resources are forbidden: ${trimmed}`);
  }
  if (testBounded(DRIVE_RE, trimmed, MAX_PATH_LENGTH)) {
    throw new MediaOverlayError(`Absolute drive paths are forbidden: ${trimmed}`);
  }
  const hashIdx = trimmed.indexOf('#');
  const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const fragmentPart = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';
  const combined = pathPart.startsWith('/')
    ? pathPart.split('/').filter(Boolean)
    : [
        ...(baseDir ? baseDir.split('/').filter(Boolean) : []),
        ...pathPart.split('/').filter(Boolean),
      ];
  const resolved: string[] = [];
  for (const seg of combined) {
    if (seg === '.' || !seg) continue;
    if (seg === '..') {
      if (resolved.length === 0) {
        throw new MediaOverlayError(`Path traverses above archive root: ${relativePath}`);
      }
      resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  const normalized = resolved.join('/');
  return fragmentPart ? `${normalized}${fragmentPart}` : normalized;
}

/**
 * Parses SMIL 3.0 / EPUB 3 Clock Values into seconds.
 * Supports full clock ("01:02:03.456"), partial clock ("02:03.456"),
 * and timecount with units ("10s", "250ms", "1.5min", "2h", "10").
 */
export function parseSmilClock(value: string | null | undefined): number {
  if (!value) return 0;
  const trimmed = value.trim();
  if (!trimmed) return 0;
  if (trimmed.length > MAX_CLOCK_LENGTH) {
    throw new MediaOverlayError(`Clock value exceeds maximum length (${MAX_CLOCK_LENGTH})`);
  }
  if (trimmed.startsWith('-')) {
    throw new MediaOverlayError(`Negative clock value forbidden: ${value}`);
  }
  if (trimmed.includes(':')) {
    const parts = trimmed.split(':');
    if (parts.length === 3) {
      const [h, m, s] = [Number(parts[0]), Number(parts[1]), Number(parts[2])];
      if (isNaN(h) || isNaN(m) || isNaN(s) || h < 0 || m < 0 || m >= 60 || s < 0 || s >= 60) {
        throw new MediaOverlayError(`Invalid full clock value: ${value}`);
      }
      return h * 3600 + m * 60 + s;
    } else if (parts.length === 2) {
      const [m, s] = [Number(parts[0]), Number(parts[1])];
      if (isNaN(m) || isNaN(s) || m < 0 || s < 0 || s >= 60) {
        throw new MediaOverlayError(`Invalid partial clock value: ${value}`);
      }
      return m * 60 + s;
    }
    throw new MediaOverlayError(`Malformed clock value: ${value}`);
  }
  const match = matchBounded(TIMECOUNT_RE, trimmed, MAX_CLOCK_LENGTH);
  if (!match || !match[1]) throw new MediaOverlayError(`Malformed timecount clock value: ${value}`);
  const count = parseFloat(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  const multiplier = unit === 'ms' ? 0.001 : unit === 'min' ? 60 : unit === 'h' ? 3600 : 1;
  const seconds = count * multiplier;
  if (!isFinite(seconds) || seconds < 0) {
    throw new MediaOverlayError(`Invalid computed clock seconds: ${value}`);
  }
  return seconds;
}

export function createSmilClip(
  smilDir: string,
  parId: string | undefined,
  rawTextSrc: string,
  rawAudioSrc: string,
  rawBegin: string | null | undefined,
  rawEnd: string | null | undefined,
  maxDuration: number,
): MediaOverlayClip {
  const textHref = normalizePublicationPath(smilDir, rawTextSrc);
  const audioSrc = normalizePublicationPath(smilDir, rawAudioSrc);
  const hashIdx = textHref.indexOf('#');
  const elementId = hashIdx >= 0 ? textHref.slice(hashIdx + 1) : undefined;
  const clipBegin = parseSmilClock(rawBegin);
  const clipEnd = rawEnd ? parseSmilClock(rawEnd) : clipBegin;

  if (clipEnd < clipBegin) {
    throw new MediaOverlayError(
      `clipEnd (${clipEnd}) cannot be less than clipBegin (${clipBegin})`,
    );
  }
  const duration = Math.round((clipEnd - clipBegin) * 1_000_000) / 1_000_000;
  if (duration > maxDuration) {
    throw new MediaOverlayError(
      `Clip duration (${duration}s) exceeds maximum allowed (${maxDuration}s)`,
    );
  }

  return { id: parId, textHref, elementId, audioSrc, clipBegin, clipEnd, duration };
}

export function injectEpubNamespaceLinear(xml: string): string {
  const lower = xml.toLowerCase();
  const smilIdx = lower.indexOf('<smil');
  if (smilIdx < 0) return xml;
  const gtIdx = lower.indexOf('>', smilIdx + 5);
  if (gtIdx < 0) return xml;
  return `${xml.slice(0, gtIdx)} xmlns:epub="http://www.idpf.org/2007/ops"${xml.slice(gtIdx)}`;
}

export function parseSmilHeadlessFallback(
  smilXml: string,
  smilDir: string,
  maxClips: number,
  maxDuration: number,
  deadline: number,
  timeoutMs: number,
  traceId?: string,
): { seqId?: string; textRef?: string; clips: MediaOverlayClip[] } {
  checkDeadline(deadline, 'smil-parse', timeoutMs, traceId);
  let seqId: string | undefined;
  let textRef: string | undefined;
  const clips: MediaOverlayClip[] = [];

  const seqMatch = matchBounded(SEQ_TAG_RE, smilXml, MAX_SMIL_BYTES);
  if (seqMatch?.[1]) {
    const attrs = seqMatch[1];
    seqId = matchBounded(ID_ATTR_RE, attrs, MAX_XML_ATTRS_LENGTH)?.[1];
    const rawRef = matchBounded(TEXTREF_ATTR_RE, attrs, MAX_XML_ATTRS_LENGTH)?.[1];
    if (rawRef) textRef = normalizePublicationPath(smilDir, rawRef);
  }

  // Linear <par> scanner avoids polynomial backtracking on unclosed tags.
  const lower = smilXml.toLowerCase();
  let pos = 0;
  let iter = 0;
  while (pos < lower.length) {
    if ((iter++ & 63) === 0) checkDeadline(deadline, 'smil-parse', timeoutMs, traceId);
    const startIdx = lower.indexOf('<par', pos);
    if (startIdx < 0) break;
    const nextChar = lower[startIdx + 4];
    if (nextChar !== undefined && nextChar !== '>' && nextChar.trim() !== '') {
      pos = startIdx + 4;
      continue;
    }
    const openEnd = lower.indexOf('>', startIdx + 4);
    if (openEnd < 0) break;
    const closeIdx = lower.indexOf('</par>', openEnd + 1);
    if (closeIdx < 0) break;
    pos = closeIdx + 6;
    if (clips.length >= maxClips) {
      throw new MediaOverlayError(`Clip count exceeds maximum allowed (${maxClips})`);
    }
    const parAttrs = smilXml.slice(startIdx + 4, openEnd);
    const parBody = smilXml.slice(openEnd + 1, closeIdx);
    if (!parAttrs || !parBody) continue;
    const idMatch = matchBounded(ID_ATTR_RE, parAttrs, MAX_XML_ATTRS_LENGTH);
    const textMatch = matchBounded(TEXT_SRC_RE, parBody, MAX_PAR_BODY_LENGTH);
    const audioMatch = matchBounded(AUDIO_TAG_RE, parBody, MAX_PAR_BODY_LENGTH);
    if (!textMatch?.[1] || !audioMatch?.[1]) continue;

    const audioAttrs = audioMatch[1];
    const srcMatch = matchBounded(SRC_ATTR_RE, audioAttrs, MAX_XML_ATTRS_LENGTH);
    if (!srcMatch?.[1]) continue;

    clips.push(
      createSmilClip(
        smilDir,
        idMatch?.[1],
        textMatch[1],
        srcMatch[1],
        matchBounded(CLIP_BEGIN_RE, audioAttrs, MAX_XML_ATTRS_LENGTH)?.[1] ?? null,
        matchBounded(CLIP_END_RE, audioAttrs, MAX_XML_ATTRS_LENGTH)?.[1] ?? null,
        maxDuration,
      ),
    );
  }

  return { seqId, textRef, clips };
}
