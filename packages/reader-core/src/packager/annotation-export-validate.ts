import {
  EpubAnnotationExportError,
  EPUB_ANNOTATION_EXPORT_LIMITS,
  utf8ByteLength,
} from './annotation-export-archive';

const MAX_ANNOTATIONS = EPUB_ANNOTATION_EXPORT_LIMITS.maxAnnotations;
const MAX_ANNOTATION_TEXT_BYTES = EPUB_ANNOTATION_EXPORT_LIMITS.maxAnnotationTextBytes;

export interface EpubExportAnnotation {
  id: string;
  type: 'highlight' | 'comment' | 'bookmark';
  body: string;
  selectedText?: string | null;
  note?: string | null;
  label?: string | null;
  chapterRef?: string | null;
  cfi?: string | null;
  revisionId?: string | null;
  anchorStatus?: string | null;
  originalChapterRef?: string | null;
  originalCfi?: string | null;
  originalSelectedText?: string | null;
  parentCommentId?: string | null;
  locatorContext?: string | null;
}

const MAX_BCP47_LANGUAGE_TAG_LENGTH = 255;
const GRANDFATHERED_LANGUAGE_TAGS: Readonly<Record<string, true>> = {
  'art-lojban': true,
  'cel-gaulish': true,
  'en-gb-oed': true,
  'i-ami': true,
  'i-bnn': true,
  'i-default': true,
  'i-enochian': true,
  'i-hak': true,
  'i-klingon': true,
  'i-lux': true,
  'i-mingo': true,
  'i-navajo': true,
  'i-pwn': true,
  'i-tao': true,
  'i-tay': true,
  'i-tsu': true,
  'no-bok': true,
  'no-nyn': true,
  'sgn-be-fr': true,
  'sgn-be-nl': true,
  'sgn-ch-de': true,
  'zh-guoyu': true,
  'zh-hakka': true,
  'zh-min': true,
  'zh-min-nan': true,
  'zh-xiang': true,
};

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiDigit(code: number): boolean {
  return code >= 48 && code <= 57;
}

function isAlphanumericSubtag(value: string, minLength: number, maxLength: number): boolean {
  if (value.length < minLength || value.length > maxLength) return false;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (!isAsciiLetter(code) && !isAsciiDigit(code)) return false;
  }
  return true;
}

function isAlphaSubtag(value: string, minLength: number, maxLength: number): boolean {
  if (value.length < minLength || value.length > maxLength) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!isAsciiLetter(value.charCodeAt(index))) return false;
  }
  return true;
}

function isDigitSubtag(value: string, length: number): boolean {
  if (value.length !== length) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!isAsciiDigit(value.charCodeAt(index))) return false;
  }
  return true;
}

function isVariantSubtag(value: string): boolean {
  return (
    isAlphanumericSubtag(value, 5, 8) ||
    (value.length === 4 && isAsciiDigit(value.charCodeAt(0)) && isAlphanumericSubtag(value, 4, 4))
  );
}

/** Checks BCP 47 structure (RFC 5646), including grandfathered and private-use forms. */
export function isValidLanguageTag(value: string): boolean {
  if (value.length < 2 || value.length > MAX_BCP47_LANGUAGE_TAG_LENGTH) return false;
  if (Object.hasOwn(GRANDFATHERED_LANGUAGE_TAGS, value.toLowerCase())) return true;

  const subtags = value.split('-');
  for (const subtag of subtags) {
    if (!isAlphanumericSubtag(subtag, 1, 8)) return false;
  }
  if (subtags[0]?.toLowerCase() === 'x') return subtags.length > 1;

  const language = subtags[0] as string;
  if (!isAlphaSubtag(language, 2, 8)) return false;
  let index = 1;

  if (language.length <= 3) {
    let extlangCount = 0;
    while (
      extlangCount < 3 &&
      index < subtags.length &&
      isAlphaSubtag(subtags[index] as string, 3, 3)
    ) {
      index += 1;
      extlangCount += 1;
    }
  }

  if (index < subtags.length && isAlphaSubtag(subtags[index] as string, 4, 4)) index += 1;
  if (
    index < subtags.length &&
    (isAlphaSubtag(subtags[index] as string, 2, 2) || isDigitSubtag(subtags[index] as string, 3))
  ) {
    index += 1;
  }

  const variants = new Set<string>();
  while (index < subtags.length && isVariantSubtag(subtags[index] as string)) {
    const variant = (subtags[index] as string).toLowerCase();
    if (variants.has(variant)) return false;
    variants.add(variant);
    index += 1;
  }

  const extensionSingletons = new Set<string>();
  while (index < subtags.length) {
    const singleton = subtags[index] as string;
    const normalizedSingleton = singleton.toLowerCase();
    if (singleton.length !== 1 || normalizedSingleton === 'x') break;
    if (extensionSingletons.has(normalizedSingleton)) return false;
    extensionSingletons.add(normalizedSingleton);
    index += 1;

    const extensionStart = index;
    while (index < subtags.length && isAlphanumericSubtag(subtags[index] as string, 2, 8)) {
      index += 1;
    }
    if (index === extensionStart) return false;
  }

  if (index < subtags.length && (subtags[index] as string).toLowerCase() === 'x') {
    index += 1;
    const privateUseStart = index;
    while (index < subtags.length && isAlphanumericSubtag(subtags[index] as string, 1, 8)) {
      index += 1;
    }
    if (index === privateUseStart) return false;
  }

  return index === subtags.length;
}

function isReadonlyArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

export function validateAnnotations(annotations: readonly EpubExportAnnotation[]): void {
  if (!isReadonlyArray(annotations)) {
    throw new EpubAnnotationExportError(
      'ANNOTATIONS_INVALID',
      'Annotation records must be an array',
    );
  }
  if (annotations.length > MAX_ANNOTATIONS) {
    throw new EpubAnnotationExportError(
      'ANNOTATIONS_TOO_LARGE',
      'Exports support at most 1000 annotations',
    );
  }
  const ids = new Set<string>();
  let textBytes = 0;
  for (const annotation of annotations) {
    if (!annotation || typeof annotation !== 'object') {
      throw new EpubAnnotationExportError(
        'ANNOTATIONS_INVALID',
        'An annotation record is malformed',
      );
    }
    if (
      (annotation.type !== 'highlight' &&
        annotation.type !== 'comment' &&
        annotation.type !== 'bookmark') ||
      typeof annotation.id !== 'string' ||
      annotation.id.length === 0 ||
      annotation.id.length > 128 ||
      typeof annotation.body !== 'string' ||
      ids.has(annotation.id)
    ) {
      throw new EpubAnnotationExportError(
        'ANNOTATIONS_INVALID',
        'An annotation record is malformed',
      );
    }
    for (const value of [
      annotation.revisionId,
      annotation.anchorStatus,
      annotation.parentCommentId,
    ]) {
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new EpubAnnotationExportError(
          'ANNOTATIONS_INVALID',
          'An annotation metadata field is malformed',
        );
      }
    }
    if (
      (annotation.revisionId?.length ?? 0) > 128 ||
      (annotation.anchorStatus?.length ?? 0) > 32 ||
      (annotation.parentCommentId?.length ?? 0) > 128 ||
      (annotation.chapterRef?.length ?? 0) > 2048 ||
      (annotation.originalChapterRef?.length ?? 0) > 2048 ||
      (annotation.cfi?.length ?? 0) > 2048 ||
      (annotation.originalCfi?.length ?? 0) > 2048
    ) {
      throw new EpubAnnotationExportError(
        'ANNOTATIONS_INVALID',
        'An annotation metadata field exceeds its size limit',
      );
    }
    ids.add(annotation.id);
    for (const value of [
      annotation.body,
      annotation.selectedText,
      annotation.note,
      annotation.label,
      annotation.chapterRef,
      annotation.cfi,
      annotation.originalChapterRef,
      annotation.originalCfi,
      annotation.originalSelectedText,
      annotation.locatorContext,
    ]) {
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new EpubAnnotationExportError(
          'ANNOTATIONS_INVALID',
          'An annotation text field is malformed',
        );
      }
      if (typeof value === 'string') textBytes += utf8ByteLength(value);
    }
  }
  if (textBytes > MAX_ANNOTATION_TEXT_BYTES) {
    throw new EpubAnnotationExportError(
      'ANNOTATIONS_TOO_LARGE',
      'Annotation text exceeds the 1 MiB export limit',
    );
  }
}
