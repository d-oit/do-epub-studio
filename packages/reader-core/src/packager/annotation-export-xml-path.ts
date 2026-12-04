/**
 * Archive-path resolution for EPUB annotation export.
 *
 * Kept out of `annotation-export-xml.ts` (ADR-278 shrink-only ratchet): path
 * normalization/resolution is a cohesive concern; the main module re-exports
 * these helpers so its public API is unchanged.
 */

export function normalizeArchivePath(reference: string, baseDirectory = ''): string | null {
  if (
    reference.length === 0 ||
    reference.startsWith('/') ||
    reference.startsWith('\\') ||
    reference.includes('\\') ||
    reference.includes('?') ||
    reference.includes('#')
  ) {
    return null;
  }

  const segments = baseDirectory ? baseDirectory.split('/') : [];
  for (const encodedSegment of reference.split('/')) {
    if (encodedSegment.length === 0) return null;
    let segment: string;
    try {
      segment = decodeURIComponent(encodedSegment);
    } catch {
      return null;
    }
    if (
      segment.length === 0 ||
      segment.includes('/') ||
      segment.includes('\\') ||
      segment.includes('\0') ||
      segment.includes(':') ||
      segment.includes('?') ||
      segment.includes('#')
    ) {
      return null;
    }
    if (segment === '.') continue;
    if (segment === '..') {
      if (segments.length === 0) return null;
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length > 0 ? segments.join('/') : null;
}

function directoryName(path: string): string {
  const separator = path.lastIndexOf('/');
  return separator < 0 ? '' : path.slice(0, separator);
}

export function resolvePackageHref(href: string, packagePath: string): string | null {
  return normalizeArchivePath(href, directoryName(packagePath));
}

export function relativeArchiveHref(fromPath: string, targetPath: string): string {
  const fromDirectory = directoryName(fromPath).split('/').filter(Boolean);
  const target = targetPath.split('/');
  let common = 0;
  while (
    common < fromDirectory.length &&
    common < target.length - 1 &&
    fromDirectory[common] === target[common]
  ) {
    common += 1;
  }
  const relative = [...fromDirectory.slice(common).map(() => '..'), ...target.slice(common)];
  return relative
    .map((segment) => (segment === '..' ? segment : encodeURIComponent(segment)))
    .join('/');
}
