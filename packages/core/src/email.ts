/**
 * Normalises an email address for comparison and storage.
 *
 * - Surrounding whitespace is removed.
 * - The domain part is lower-cased; the local part keeps its case
 *   (RFC 5321 allows case-sensitive local parts).
 * - Returns `null` unless the input has exactly one `@` with a non-empty
 *   local part and a non-empty domain part.
 */
export function normalizeEmailAddress(input: string): string | null {
  const trimmed = input.trim();
  const parts = trimmed.split("@");
  if (parts.length !== 2) return null;
  const [local, domain] = parts as [string, string];
  if (local.length === 0 || domain.length === 0) return null;
  return `${local}@${domain.toLowerCase()}`;
}
