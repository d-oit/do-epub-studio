import type { Context } from 'hono';
import { apiError } from '../lib/api-error';
import { EpubAnnotationExportError } from '@do-epub-studio/reader-core/packager';
import { EpubAnnotationExportFailure } from '../lib/epub-annotation-export';

/**
 * Map EPUB export failures to the app-standard inline error envelope. Returns
 * `null` when the error is not a known export failure (the caller rethrows).
 */
export function epubExportErrorResponse(c: Context, error: unknown): Response | null {
  if (error instanceof EpubAnnotationExportError) {
    switch (error.code) {
      case 'SOURCE_TOO_LARGE':
        return apiError(
          c,
          413,
          'EXPORT_SOURCE_TOO_LARGE',
          'The EPUB source exceeds the export size limit.',
        );
      case 'ANNOTATIONS_TOO_LARGE':
        return apiError(
          c,
          413,
          'EXPORT_ANNOTATIONS_TOO_LARGE',
          'The annotations exceed the EPUB export limits.',
        );
      case 'OUTPUT_TOO_LARGE':
        return apiError(
          c,
          413,
          'EXPORT_OUTPUT_TOO_LARGE',
          'The generated EPUB exceeds the export size limit.',
        );
      case 'SIGNATURES_UNSUPPORTED':
        return apiError(
          c,
          422,
          'EXPORT_UNSUPPORTED_SIGNATURE',
          'Signed EPUB sources cannot be re-exported.',
        );
      case 'ENCRYPTION_UNSUPPORTED':
        return apiError(
          c,
          422,
          'EXPORT_UNSUPPORTED_ENCRYPTION',
          'Encrypted EPUB sources cannot be re-exported.',
        );
      default:
        return apiError(
          c,
          422,
          'EXPORT_SOURCE_INVALID',
          'The EPUB source or annotations are not safe to export.',
        );
    }
  }
  if (!(error instanceof EpubAnnotationExportFailure)) return null;

  switch (error.code) {
    case 'SOURCE_NOT_FOUND':
      return apiError(c, 404, 'NOT_FOUND', 'No EPUB revision is available for this book.');
    case 'SOURCE_UNAVAILABLE':
      return apiError(
        c,
        409,
        'EXPORT_SOURCE_UNAVAILABLE',
        'The EPUB source is not available for export.',
      );
    case 'EPUBCHECK_UNAVAILABLE':
      return apiError(
        c,
        503,
        'EXPORT_VALIDATION_UNAVAILABLE',
        'EPUB validation is temporarily unavailable.',
      );
    case 'EPUBCHECK_TIMEOUT':
      return apiError(
        c,
        504,
        'EXPORT_VALIDATION_TIMEOUT',
        'EPUB validation did not finish in time.',
      );
    case 'EPUBCHECK_INVALID_RESPONSE':
      return apiError(
        c,
        502,
        'EXPORT_VALIDATION_INVALID',
        'EPUB validation could not verify the exported file.',
      );
    case 'EPUBCHECK_INTEGRITY_ERROR':
      return apiError(
        c,
        502,
        'EXPORT_VALIDATION_MISMATCH',
        'EPUB validation verified different bytes.',
      );
    case 'EPUBCHECK_SAFETY_REJECTED':
      return apiError(
        c,
        422,
        'EXPORT_OUTPUT_UNSAFE',
        'The generated EPUB failed archive safety validation.',
      );
    case 'EPUBCHECK_CONFORMANCE_FAILED':
      return apiError(
        c,
        422,
        'EXPORT_VALIDATION_FAILED',
        'The generated EPUB did not pass EPUBCheck validation.',
      );
  }
  return null;
}
