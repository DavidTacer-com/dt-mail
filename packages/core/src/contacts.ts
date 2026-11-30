// Recipient suggestions (TASK-039, ADR-052): the pieces that must be the same in the worker (what is stored), the api
// (what is matched and ranked) and the tests. Pure functions, no database.

/**
 * Local parts of addresses nobody writes to: no-reply, bounce and notification senders and newsletters. The ONE list
 * (TASK-039): `isAutomatedAddress` is the only reader. The api applies it to the matching rows in code, not in SQL (a
 * 30-way regex costs 25 µs a row in PostgreSQL, 210 ms for a big address book).
 * A local part matches when it IS one of these or STARTS with one followed by `.`, `_`, `-` or `+`
 * (`no-reply+3f2a`, `notifications-abc`), so `news@` is automated and `newsroom@` is not.
 */
export const AUTOMATED_LOCAL_PARTS = [
  "noreply",
  "no-reply",
  "no_reply",
  "no.reply",
  "donotreply",
  "do-not-reply",
  "do_not_reply",
  "do.not.reply",
  "dontreply",
  "dont-reply",
  "mailer-daemon",
  "mailerdaemon",
  "postmaster",
  "bounce",
  "bounces",
  "notification",
  "notifications",
  "notify",
  "alert",
  "alerts",
  "newsletter",
  "newsletters",
  "news",
  "marketing",
  "mailer",
  "autoreply",
  "auto-reply",
  "automated",
  "daemon",
  "unsubscribe",
] as const;

const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const AUTOMATED_LOCAL_PART_SOURCE = `^(${AUTOMATED_LOCAL_PARTS.map(escapeRegex).join("|")})([._+-].*)?$`;
const AUTOMATED = new RegExp(AUTOMATED_LOCAL_PART_SOURCE);
/** A very long hex run in a local part is a VERP / bounce token (`bounce-3f9a…@lists.example.test`). */
const TOKEN_LOCAL = /[0-9a-f]{20,}/;

/** True for an address that is obviously not a person (see `AUTOMATED_LOCAL_PARTS`); the address's case does not matter. */
export function isAutomatedAddress(address: string): boolean {
  const at = address.lastIndexOf("@");
  const local = (at > 0 ? address.slice(0, at) : address).toLowerCase();
  return AUTOMATED.test(local) || TOKEN_LOCAL.test(local);
}

const FOLD: Record<string, string> = { đ: "d", ł: "l", ø: "o", æ: "ae", œ: "oe", ß: "ss", ð: "d", þ: "th", ħ: "h", ı: "i" };

/**
 * Matching key of a name or query: lower case, accents removed ("Žan" → "zan", "Đuro" → "duro"), every run of
 * punctuation or white space one space ("Novak, Ana-Marija" → "novak ana marija"). Letters of every script stay.
 * The worker stores it, the api matches it: both sides use this one function.
 */
export function contactKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[đłøæœßðþħı]/g, (c) => FOLD[c] ?? c)
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Days after which a contact's activity counts half (recency decay of the ranking). */
export const CONTACT_HALF_LIFE_DAYS = 90;
/** The decay never goes below this: a person written to often long ago still beats a stranger who wrote once. */
export const CONTACT_MIN_DECAY = 0.02;

export interface ContactStats {
  sentCount: number;
  receivedCount: number;
  lastSentAt: Date | null;
  lastSeenAt: Date | null;
}

export interface ContactRank {
  /** 0 = the user has sent to this address (a reply is a send); 1 = only received from it. */
  tier: 0 | 1;
  score: number;
}

/**
 * Ranking: people the user sent to first (tier 0, count × decay of the last send), then people who only wrote to the
 * user (tier 1, received count × decay of the last mail). decay = 0.5 ^ (days since / 90), at least 0.02.
 */
export function rankContact(c: ContactStats, now: Date): ContactRank {
  const tier = c.sentCount > 0 ? 0 : 1;
  const count = tier === 0 ? c.sentCount : c.receivedCount;
  const at = tier === 0 ? c.lastSentAt : c.lastSeenAt;
  const days = at ? Math.max(0, (now.getTime() - at.getTime()) / 86_400_000) : Infinity;
  const decay = Number.isFinite(days) ? Math.max(CONTACT_MIN_DECAY, 0.5 ** (days / CONTACT_HALF_LIFE_DAYS)) : CONTACT_MIN_DECAY;
  return { tier, score: count * decay };
}

/** Order of suggestions: tier, then score (higher first), then address (stable). */
export function compareContacts(a: { rank: ContactRank; address: string }, b: { rank: ContactRank; address: string }): number {
  return a.rank.tier - b.rank.tier || b.rank.score - a.rank.score || (a.address < b.address ? -1 : a.address > b.address ? 1 : 0);
}
