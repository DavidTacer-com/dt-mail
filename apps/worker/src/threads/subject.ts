/**
 * Subject for thread matching: reply/forward prefixes in common languages (Re, Fwd, AW, WG, Odg, SV, VS, TR, RIF, Antw,
 * with counters such as `Re[2]:`) and leading `[list]` tags removed, repeatedly; lower case; whitespace collapsed.
 */
export function normalizeSubject(subject: string | null | undefined): string {
  let s = (subject ?? "").replace(/\s+/g, " ").trim();
  const prefix = /^(?:(?:re|fwd?|aw|wg|odg|sv|vs|tr|rif|antw|réf|enc)\s*(?:\[\d+\]|\(\d+\))?\s*[:：]|\[[^\]]{1,40}\])\s*/i;
  for (let i = 0; i < 20 && prefix.test(s); i++) s = s.replace(prefix, "");
  return s.toLowerCase().slice(0, 1000);
}

