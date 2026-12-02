export { packageEpub3, collectRequiredAuthorAssetIds } from './packager';
export type { PackagedAsset, PackagerOptions } from './packager';
export { accessibilityMetaXml, landmarksNavXml } from './accessibility-metadata';
export { buildAccessibilityAdvisory } from './accessibility-advisory';
export type { AccessibilityAdvisory, AccessibilityAdvisoryWarning } from './accessibility-advisory';
export { buildZip, crc32 } from './zip';
export type { ZipEntry } from './zip';
export { escapeXml, sanitizeChapterXhtml } from './serializer';
export {
  exportAnnotationsToEpub,
  EpubAnnotationExportError,
  EPUB_ANNOTATION_EXPORT_LIMITS,
} from './annotation-export';
export type { EpubExportAnnotation, EpubAnnotationExportErrorCode } from './annotation-export';
