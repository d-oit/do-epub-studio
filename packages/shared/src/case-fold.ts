/**
 * Locale-independent title key for glossary/reference lookup (issue #1603).
 *
 * Both sides of the comparison — the query and the stored title — are run
 * through this routine. It never touches the original display text.
 *
 * SQLite's `lower()` folds only ASCII, so `lower(title)` cannot match
 * 'Überblick' with 'überblick' or 'École' with 'école'; the normalized key
 * keeps that matching in application code where Unicode case mapping applies.
 */

/**
 * NFC-composes and lowercases `value`. NFC first, so composed and decomposed
 * accent spellings of the same title produce the same key. `toLowerCase()`
 * carries no locale argument: the result must not depend on the server's or
 * client's host locale.
 *
 * Known limits of Unicode case conversion, documented rather than worked
 * around: no locale-specific mappings (Turkish dotless i, Lithuanian), and
 * characters that expand to several code points (`ß`, `ﬁ`) do not fold —
 * those titles only match a query spelled with the same character.
 */
export function normalizeTitleKey(value: string | null | undefined): string {
  if (!value) return '';
  return value.normalize('NFC').toLowerCase();
}
