import { PLAIN_ADDRESS } from "../drafts/drafts.dto.js";

// The mailto: URI of List-Unsubscribe (RFC 2369, RFC 6068), read for the unsubscribe mail (TASK-061, ADR-080). Only the
// first address and the `subject` and `body` fields are used; every other field (cc, bcc, in-reply-to, further `to`) is
// ignored, so a sender's header can never add recipients or headers to the user's mail.

export const MAILTO_SUBJECT_MAX = 200;
export const MAILTO_BODY_MAX = 1000;
const DEFAULT_TEXT = "unsubscribe";

export interface UnsubscribeMail {
  address: string;
  subject: string;
  body: string;
}

function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** One line, no controls, at most `max` characters; empty → null. */
function line(value: string | null, max: number): string | null {
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
  const v = value?.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ").trim().slice(0, max);
  return v ? v : null;
}

/** The unsubscribe mail of a `mailto:` URI, or null when it names no plain address. */
export function parseUnsubscribeMailto(uri: string): UnsubscribeMail | null {
  if (!/^mailto:/i.test(uri)) return null;
  const rest = uri.slice("mailto:".length);
  const q = rest.indexOf("?");
  const first = decode((q < 0 ? rest : rest.slice(0, q)).split(",")[0] ?? "")?.trim().toLowerCase();
  if (!first || first.length > 254 || !PLAIN_ADDRESS.test(first)) return null;
  let subject: string | null = null;
  let body: string | null = null;
  if (q >= 0) {
    for (const pair of rest.slice(q + 1).split("&")) {
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq).toLowerCase();
      const value = decode(pair.slice(eq + 1));
      if (name === "subject" && subject === null) subject = line(value, MAILTO_SUBJECT_MAX);
      else if (name === "body" && body === null) body = line(value, MAILTO_BODY_MAX);
    }
  }
  return { address: first, subject: subject ?? DEFAULT_TEXT, body: body ?? DEFAULT_TEXT };
}
