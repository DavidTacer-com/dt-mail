// List-Unsubscribe (RFC 2369) and List-Unsubscribe-Post (RFC 8058), read by the envelope sync (TASK-061, ADR-080). Only
// what the api may act on is kept: the first https URI (never http or any other scheme) and the first mailto: URI, each
// at most MAX_UNSUBSCRIBE_URI characters. The api still checks both again before it uses them.

export const LIST_UNSUBSCRIBE = "list-unsubscribe";
export const LIST_UNSUBSCRIBE_POST = "list-unsubscribe-post";
export const MAX_UNSUBSCRIBE_URI = 2048;

export interface ListUnsubscribe {
  url: string | null;
  mailto: string | null;
  oneClick: boolean;
}

export const NO_UNSUBSCRIBE: ListUnsubscribe = { url: null, mailto: null, oneClick: false };

function httpsUri(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || !url.hostname) return null;
    const href = url.href;
    return href.length <= MAX_UNSUBSCRIBE_URI ? href : null;
  } catch {
    return null;
  }
}

/** `values`: every List-Unsubscribe field of the message (unfolded); `post`: every List-Unsubscribe-Post field. */
export function parseListUnsubscribe(values: readonly string[], post: readonly string[]): ListUnsubscribe {
  let url: string | null = null;
  let mailto: string | null = null;
  // URIs are in angle brackets, separated by commas; anything outside the brackets is ignored (RFC 2369 §2).
  for (const m of values.join(",").matchAll(/<([^<>]*)>/g)) {
    const uri = m[1]!.replace(/[ \t\r\n]+/g, "");
    // eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
    if (!uri || /[\u0000-\u001f\u007f-\u009f]/.test(uri)) continue;
    if (!url && /^https:/i.test(uri)) url = httpsUri(uri);
    else if (!mailto && /^mailto:/i.test(uri) && uri.length <= MAX_UNSUBSCRIBE_URI) mailto = uri;
  }
  // RFC 8058 §3.1: exactly this key and value; a message with several fields is not one-click.
  const oneClick = url !== null && post.length === 1 && post[0]!.trim().toLowerCase() === "list-unsubscribe=one-click";
  return { url, mailto, oneClick };
}
