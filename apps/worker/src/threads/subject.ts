/** Longest stored subject key in UTF-8 bytes (indexed; a btree entry must stay below 2704 bytes). */
export const MAX_SUBJECT_BYTES = 500;

const PREFIX_WORDS = "re|fwd?|aw|wg|odg|odp|ynt|sv|vs|tr|rif|antw|réf|enc";

/**
 * Subject for thread matching: reply/forward prefixes in common languages (Re, Fwd, AW, WG, Odg, Odp, Ynt, SV, VS, TR,
 * RIF, Antw, with counters such as `Re[2]:`) and leading `[list]` tags removed, repeatedly; lower case; whitespace
 * collapsed; at most 500 UTF-8 bytes.
 */
export function normalizeSubject(subject: string | null | undefined): string {
  let s = (subject ?? "").replace(/\s+/g, " ").trim();
  const prefix = new RegExp(`^(?:(?:${PREFIX_WORDS})\\s*(?:\\[\\d+\\]|\\(\\d+\\))?\\s*[:：]|\\[[^\\]]{1,40}\\])\\s*`, "i");
  for (let i = 0; i < 20 && prefix.test(s); i++) s = s.replace(prefix, "");
  s = s.toLowerCase();
  if (Buffer.byteLength(s, "utf8") > MAX_SUBJECT_BYTES) {
    s = Buffer.from(s, "utf8").subarray(0, MAX_SUBJECT_BYTES).toString("utf8").replace(/\ufffd+$/, "");
  }
  return s;
}

/** The subject says it is a reply or forward (`Re:`, `Fwd:`, … possibly after `[list]` tags). */
export function isReplySubject(subject: string | null | undefined): boolean {
  return new RegExp(`^(?:\\[[^\\]]{1,40}\\]\\s*)*(?:${PREFIX_WORDS})\\s*(?:\\[\\d+\\]|\\(\\d+\\))?\\s*[:：]`, "i").test(
    (subject ?? "").trim(),
  );
}
