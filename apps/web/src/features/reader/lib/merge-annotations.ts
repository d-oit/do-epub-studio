/**
 * Annotation merge for imports (issue #1619): existing items always win, so
 * re-importing an unchanged export deduplicates and a locally edited item is
 * never silently replaced by the imported copy.
 */
export function mergeById<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  const merged = [...existing];
  const known = new Set(merged.map((item) => item.id));
  for (const item of incoming) {
    if (!known.has(item.id)) {
      merged.push(item);
      known.add(item.id);
    }
  }
  return merged;
}
