import { htmlText } from "@dt-mail/mail-html";

// The forwarded part of a forward draft (TASK-018d, ADR-054): a header block ("---------- Posredovano sporočilo
// ----------", Od, Datum, Zadeva, Za, Kp) and the original, as HTML and as text. Built once by the api when the draft
// is made and stored with it (`drafts.forwarded_html` / `forwarded_text`); the worker appends it to what the user
// wrote when it builds the MIME. Pure, unit-tested.

export interface ForwardAddress {
  name: string | null;
  address: string;
}

export interface ForwardSource {
  from: ForwardAddress[];
  to: ForwardAddress[];
  cc: ForwardAddress[];
  subject: string | null;
  date: Date;
  /** The stored, sanitised body (`message_bodies.html_body`: remote images in `data-dt-src`, `cid:` kept). */
  html: string | null;
  text: string | null;
}

export type ForwardLocale = "sl" | "en";

const LABELS: Record<ForwardLocale, { title: string; from: string; date: string; subject: string; to: string; cc: string; intl: string }> = {
  sl: { title: "---------- Posredovano sporočilo ----------", from: "Od", date: "Datum", subject: "Zadeva", to: "Za", cc: "Kp", intl: "sl-SI" },
  en: { title: "---------- Forwarded message ----------", from: "From", date: "Date", subject: "Subject", to: "To", cc: "Cc", intl: "en-GB" },
};

/** The time zone the header's date is written in when the client names none (the product's home, PRODUCT-SPEC). */
export const DEFAULT_TIME_ZONE = "Europe/Ljubljana";

const SUBJECT_PREFIX = /^\s*((re|odg|aw|sv|fw|fwd|wg|posr|posl\.?)\s*(\[\d+\])?\s*:\s*)+/i;
const FORWARD_PREFIX = /^\s*(fw|fwd|wg|posr|posl\.?)\s*(\[\d+\])?\s*:/i;

/** `Fwd: …` once: an existing Fwd:/FW:/Posl.: stays as it is (never "Fwd: Fwd:"), Re: and the like give way. */
export function forwardSubject(subject: string | null): string {
  const s = (subject ?? "").trim();
  if (FORWARD_PREFIX.test(s)) return s;
  return `Fwd: ${s.replace(SUBJECT_PREFIX, "")}`.trim();
}

/** A valid IANA zone name, else the default (an unknown zone must not fail the forward). */
export function timeZoneOr(zone: string | undefined): string {
  if (!zone) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const addressText = (a: ForwardAddress) => (a.name ? `${a.name} <${a.address}>` : a.address);

export function forwardDate(date: Date, locale: ForwardLocale, timeZone: string): string {
  return new Intl.DateTimeFormat(LABELS[locale].intl, { dateStyle: "full", timeStyle: "short", timeZone }).format(date);
}

/** Header lines in order; Kp only when the original had Cc. */
function headerLines(src: ForwardSource, locale: ForwardLocale, timeZone: string): [string, string][] {
  const l = LABELS[locale];
  const lines: [string, string][] = [
    [l.from, src.from.map(addressText).join(", ")],
    [l.date, forwardDate(src.date, locale, timeZone)],
    [l.subject, src.subject ?? ""],
    [l.to, src.to.map(addressText).join(", ")],
  ];
  if (src.cc.length) lines.push([l.cc, src.cc.map(addressText).join(", ")]);
  return lines;
}

/**
 * The forwarded part as HTML and text. HTML originals keep their sanitised markup inside a plain `div` (visually as
 * received); text originals are escaped with their line breaks kept. The text part carries the original text below
 * the header, as other clients forward (no `>` quoting).
 */
export function forwardedContent(src: ForwardSource, locale: ForwardLocale, timeZone: string): { html: string; text: string } {
  const l = LABELS[locale];
  const lines = headerLines(src, locale, timeZone);
  const header =
    `<div class="dt-forward-header">${escapeHtml(l.title)}<br>` +
    lines.map(([k, v]) => `${escapeHtml(k)}: ${escapeHtml(v)}`).join("<br>") +
    `</div><br>`;
  // An HTML part with nothing visible in it (empty shell, whitespace) must not hide a text part that has the message.
  const useHtml = !!src.html && (htmlText(src.html).text.trim() !== "" || /<img\b/i.test(src.html) || !src.text?.trim());
  const original = useHtml
    ? `<div class="dt-forwarded">${src.html}</div>`
    : `<div class="dt-forwarded" style="white-space: pre-wrap">${escapeHtml(src.text ?? "")}</div>`;
  const bodyText = src.text ?? (src.html ? htmlText(src.html).text.trim() : "");
  const text = [l.title, ...lines.map(([k, v]) => `${k}: ${v}`), "", bodyText].join("\n");
  return { html: `<div class="dt-forward">${header}${original}</div>`, text };
}

/** Content-IDs the HTML refers to with `cid:` (lower case, decoded like `rewriteMailImages` does). */
export function referencedCids(html: string | null): Set<string> {
  const out = new Set<string>();
  if (!html) return out;
  for (const m of html.matchAll(/(?<![-\w])src\s*=\s*["']?\s*cid:([^"'\s>]+)/gi)) {
    let cid = m[1]!;
    try {
      cid = decodeURIComponent(cid);
    } catch {
      // keep it as written
    }
    out.add(cid.replace(/^<|>$/g, "").toLowerCase());
  }
  return out;
}
