import { strFromU8, unzipSync } from 'fflate';
import { assessAccessibility } from '@do-epub-studio/reader-core/accessibility';
import { buildAccessibilityAdvisory } from '@do-epub-studio/reader-core/packager';
import type { AuthorPublication } from '@do-epub-studio/shared';

export interface AdvisoryWarning {
  code: string;
  message: string;
}

export interface AccessibilityAdvisoryResult {
  warnings: AdvisoryWarning[];
  certification: 'declared' | 'not-certified';
}

const MAX_ADVISORY_WARNINGS = 50;
const CONTENT_OPF_PATH = 'OEBPS/content.opf';

/**
 * Pre-publish accessibility advisory for a compiled authoring revision
 * (GOAP-1025; issue #1543). Runs the machine-checkable EPUB Accessibility
 * assessor against the exact packaged OPF plus content-side advisory checks
 * (missing alt text, heading skips). Advisory only — never blocks a publish,
 * never asserts certification beyond the declared-claim verdict.
 */
export function compileAccessibilityAdvisory(
  publication: AuthorPublication,
  epubBuffer: Uint8Array,
): AccessibilityAdvisoryResult {
  const warnings: AdvisoryWarning[] = [];
  let certification: AccessibilityAdvisoryResult['certification'] = 'not-certified';

  try {
    const entries = unzipSync(epubBuffer);
    const opfEntry = entries[CONTENT_OPF_PATH];
    if (opfEntry) {
      const opfXml = strFromU8(opfEntry);
      const assessment = assessAccessibility({ opfXml }, { timeoutMs: 2_000 });
      for (const finding of assessment.findings) {
        if (finding.severity === 'info') continue;
        warnings.push({ code: `a11y.${finding.code}`, message: finding.message });
      }
      certification = assessment.certification;
    }
  } catch {
    // The archive already passed validateArchive; a malformed-OPF read must
    // never fail publishing. Advisory degrades to content-side checks only.
  }

  warnings.push(...buildAccessibilityAdvisory(publication).warnings);

  const deduped = new Map<string, AdvisoryWarning>();
  for (const warning of warnings) {
    const key = `${warning.code}\u0000${warning.message}`;
    if (!deduped.has(key)) deduped.set(key, warning);
    if (deduped.size >= MAX_ADVISORY_WARNINGS) break;
  }

  return { warnings: [...deduped.values()], certification };
}
