import { strFromU8, unzipSync } from 'fflate';
import { matchBounded } from './safe-regex';

const CONTAINER_XML_MAX_LEN = 64 * 1024;
const OPF_XML_MAX_LEN = 2 * 1024 * 1024;

/** Result of EPUB file validation including version and errors. */
export interface ValidationResult {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  epubVersion?: string;
}

/**
 * Validate an EPUB file by checking its ZIP structure, mimetype,
 * container.xml, and OPF package metadata.
 *
 * @param data - The EPUB file as an ArrayBuffer
 * @returns A `ValidationResult` with errors/warnings and optional epubVersion
 */
export function validateEpub(data: ArrayBuffer): Promise<ValidationResult> {
  const result: ValidationResult = {
    isValid: true,
    errors: [],
    warnings: [],
  };

  try {
    const bytes = new Uint8Array(data);
    const coreEntries = unzipSync(bytes, {
      filter: (file) => file.name === 'mimetype' || file.name === 'META-INF/container.xml',
    });

    // 1. Check mimetype file
    const mimetypeBytes = Object.hasOwn(coreEntries, 'mimetype')
      ? coreEntries['mimetype']
      : undefined;
    if (!mimetypeBytes) {
      result.errors.push('Missing "mimetype" file.');
      result.isValid = false;
    } else {
      const mimetype = strFromU8(mimetypeBytes).trim();
      if (mimetype !== 'application/epub+zip') {
        result.errors.push(`Invalid mimetype: expected "application/epub+zip", got "${mimetype}".`);
        result.isValid = false;
      }
    }

    // 2. Check META-INF/container.xml
    const containerBytes = Object.hasOwn(coreEntries, 'META-INF/container.xml')
      ? coreEntries['META-INF/container.xml']
      : undefined;
    if (!containerBytes) {
      result.errors.push('Missing "META-INF/container.xml".');
      result.isValid = false;
    } else {
      const containerXml = strFromU8(containerBytes);
      const fullPathMatch = matchBounded(
        /full-path="([^"]+)"/,
        containerXml,
        CONTAINER_XML_MAX_LEN,
      );

      if (!fullPathMatch) {
        result.errors.push('Could not find rootfile path in "META-INF/container.xml".');
        result.isValid = false;
      } else {
        const opfPath = fullPathMatch[1] as string;
        const opfEntries = unzipSync(bytes, {
          filter: (file) => file.name === opfPath,
        });
        const opfBytes = Object.hasOwn(opfEntries, opfPath) ? opfEntries[opfPath] : undefined;

        if (!opfBytes) {
          result.errors.push(`OPF file not found at path: ${opfPath}`);
          result.isValid = false;
        } else {
          const opfXml = strFromU8(opfBytes);

          // Basic version check
          const versionMatch = matchBounded(
            /<package[^>]+version="([^"]+)"/,
            opfXml,
            OPF_XML_MAX_LEN,
          );
          if (versionMatch) {
            result.epubVersion = versionMatch[1];
            if (!result.epubVersion?.startsWith('3.')) {
              result.warnings.push(
                `EPUB version is ${result.epubVersion}. Only EPUB 3.x is officially supported.`,
              );
            }
          } else {
            result.warnings.push('Could not determine EPUB version from OPF file.');
          }

          // Check for NAV/NCX
          if (!opfXml.includes('properties="nav"') && !opfXml.includes('id="nav"')) {
            const hasNcx = opfXml.includes('media-type="application/x-dtbncx+xml"');
            if (!hasNcx) {
              result.warnings.push('No NAV or NCX table of contents found.');
            }
          }
        }
      }
    }
  } catch (err) {
    result.isValid = false;
    result.errors.push(`Failed to parse EPUB archive: ${(err as Error).message}`);
  }

  return Promise.resolve(result);
}
