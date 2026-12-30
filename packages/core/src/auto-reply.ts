import { isAutomatedAddress } from "./contacts.js";

/**
 * Automatic replies ("out of office", TASK-083, ADR-091). Pure rules shared by the worker (who gets a reply), the api
 * (what a user may save) and the web (the same limits in the form). RFC 3834 is the reference: never answer automatic
 * or bulk mail, answer each sender at most once per period, mark the answer `Auto-Submitted: auto-replied`.
 */

/** One reply per sender and mailbox within this many days (Gmail's vacation responder uses 4). */
export const AUTO_REPLY_INTERVAL_DAYS = 4;
/** At most this many automatic replies per mailbox and day: a flood of new mail must not turn into a flood of replies. */
export const AUTO_REPLY_DAILY_MAX = 200;
/** Mail older than this when it is synced (worker catching up) gets no reply: the sender has long moved on. */
export const AUTO_REPLY_MAX_AGE_DAYS = 2;
export const AUTO_REPLY_SUBJECT_MAX = 200;
export const AUTO_REPLY_BODY_MAX = 10_000;

/** Headers the worker reads per new message to decide whether it may be answered (lower case). */
export const AUTO_REPLY_HEADERS = ["auto-submitted", "precedence", "list-id", "x-auto-response-suppress", "x-autoreply", "x-autorespond", "feedback-id"] as const;

/** Subjects of automatic answers: never answer another out-of-office (two responders would answer each other). */
export const AUTO_REPLY_SUBJECT = /^\s*(auto(matic)?[ -]?(reply|response|antwort)|out of (the )?office|abwesenheit|odsoten|odsotnost|samodejni odgovor|réponse automatique)\b/i;

/**
 * True when the headers say the message must not be answered automatically (RFC 3834 §2, and the conventions of the
 * big senders): `Auto-Submitted` other than `no`, `Precedence: bulk|list|junk|auto_reply`, a mailing list (`List-Id`;
 * List-Unsubscribe is checked by the caller), `X-Auto-Response-Suppress: OOF|AutoReply|All` (Exchange), an `X-Autoreply`
 * / `X-Autorespond` marker or a `Feedback-ID` (bulk senders). `headers`: values by lower-case name.
 */
export function autoReplySuppressedByHeaders(headers: ReadonlyMap<string, readonly string[]>): boolean {
  const values = (name: string) => (headers.get(name) ?? []).map((v) => v.trim().toLowerCase());
  if (values("auto-submitted").some((v) => v && !/^no\b/.test(v))) return true;
  if (values("precedence").some((v) => /^(bulk|list|junk|auto_reply)\b/.test(v))) return true;
  if (values("list-id").some((v) => v.length > 0)) return true;
  if (values("x-auto-response-suppress").some((v) => /\b(oof|autoreply|all)\b/.test(v))) return true;
  if (values("x-autoreply").some((v) => v.length > 0) || values("x-autorespond").some((v) => v.length > 0)) return true;
  if (values("feedback-id").some((v) => v.length > 0)) return true;
  return false;
}

export type AutoReplySkipReason = "no_sender" | "self" | "automated_sender" | "automatic_subject";

/**
 * Why a new message gets no automatic reply from its envelope, or null. `sender`: the first From address; `own`: the
 * user's addresses, lower case. Header checks, rules, age and the per-sender interval are applied by the worker.
 */
export function autoReplySkipReason(sender: string | null | undefined, subject: string | null, own: ReadonlySet<string>): AutoReplySkipReason | null {
  const address = sender?.trim().toLowerCase() ?? "";
  if (!address.includes("@")) return "no_sender";
  if (own.has(address)) return "self";
  if (isAutomatedAddress(address)) return "automated_sender";
  if (subject && AUTO_REPLY_SUBJECT.test(subject)) return "automatic_subject";
  return null;
}

/** The reply's subject: the user's own, or "Re: <original subject>" when they left it empty (single line, capped). */
export function autoReplySubject(own: string | null | undefined, original: string | null): string {
  const clean = (s: string) => s.replace(/[\r\n\t]+/g, " ").trim();
  const mine = clean(own ?? "");
  if (mine) return mine.slice(0, AUTO_REPLY_SUBJECT_MAX);
  const orig = clean(original ?? "");
  const re = /^re:/i.test(orig) ? orig : `Re: ${orig}`.trim();
  return re.slice(0, 998);
}

/** Whether a reply window (either end may be open) holds `now`. */
export function autoReplyWindowOpen(startsAt: Date | null, endsAt: Date | null, now: Date): boolean {
  return (startsAt === null || startsAt.getTime() <= now.getTime()) && (endsAt === null || now.getTime() < endsAt.getTime());
}
