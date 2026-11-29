// Search query language (TASK-020, ADR-042): words, "quoted phrases", -negation and Gmail-style operators. Pure: no
// database, no clock. Every condition applies to one message; a thread matches when one of its messages matches all.

export const SEARCH_FOLDERS = ["inbox", "sent", "drafts", "archive", "trash", "spam"] as const;
export type SearchFolder = (typeof SEARCH_FOLDERS)[number];

/** Which part of the message a text term matches: anywhere, or one weight of the search document. */
export type TextField = "any" | "subject" | "from" | "to";

export type SearchTerm =
  | { kind: "text"; field: TextField; value: string; phrase: boolean; prefix: boolean; negated: boolean }
  | { kind: "has_attachment"; negated: boolean }
  | { kind: "unread"; negated: boolean }
  | { kind: "starred"; negated: boolean }
  | { kind: "in"; folder: SearchFolder; negated: boolean }
  | { kind: "before"; date: string; negated: boolean }
  | { kind: "after"; date: string; negated: boolean };

/** Terms beyond this many are ignored (a bound on query cost; the api also caps `q` at 500 characters). */
export const MAX_TERMS = 30;

const FIELD_OPS: Record<string, TextField> = { from: "from", to: "to", subject: "subject" };
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in YYYY-MM-DD form. */
export function isIsoDate(value: string): boolean {
  const m = DATE.exec(value);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(y, mo - 1, d));
  return y >= 1970 && date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

interface Token {
  raw: string;
  negated: boolean;
  /** Operator name (lower case) when the token is `name:value`. */
  op: string | null;
  value: string;
  quoted: boolean;
}

/** Splits a query into tokens: `-` negates, `"…"` quotes (also after `op:`), an unclosed quote runs to the end. */
function tokenize(q: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const readQuoted = () => {
    const end = q.indexOf('"', i + 1);
    const value = q.slice(i + 1, end === -1 ? q.length : end);
    i = end === -1 ? q.length : end + 1;
    return value;
  };
  while (i < q.length) {
    while (i < q.length && /\s/.test(q[i]!)) i++;
    if (i >= q.length) break;
    const start = i;
    let negated = false;
    if (q[i] === "-" && i + 1 < q.length && !/\s/.test(q[i + 1]!)) {
      negated = true;
      i++;
    }
    if (q[i] === '"') {
      const value = readQuoted();
      tokens.push({ raw: q.slice(start, i), negated, op: null, value, quoted: true });
      continue;
    }
    let word = "";
    while (i < q.length && !/\s/.test(q[i]!) && q[i] !== '"') word += q[i++];
    const colon = word.indexOf(":");
    if (colon > 0) {
      const op = word.slice(0, colon).toLowerCase();
      let value = word.slice(colon + 1);
      let quoted = false;
      if (value === "" && q[i] === '"') {
        value = readQuoted();
        quoted = true;
      }
      tokens.push({ raw: q.slice(start, i), negated, op, value, quoted });
      continue;
    }
    // A quote inside a word ends it; the quote starts the next token.
    if (word) tokens.push({ raw: q.slice(start, i), negated, op: null, value: word, quoted: false });
  }
  return tokens;
}

const text = (field: TextField, value: string, quoted: boolean, negated: boolean): SearchTerm => ({ kind: "text", field, value, phrase: quoted, prefix: false, negated });

/**
 * Parses a search query. Operators (case-insensitive names): `from:`, `to:` (To, Cc and Bcc), `subject:` (a value may be
 * quoted), `has:attachment`, `is:unread`, `is:starred`, `in:inbox|sent|drafts|archive|trash|spam`, `before:` and
 * `after:` with a YYYY-MM-DD date (`after:` includes that day, `before:` excludes it). `-` negates a word, phrase or
 * operator. Anything else, including an unknown operator or value, is text. An operator without a value is ignored
 * (it is being typed). The last term, when it is a bare word or an unquoted field value and not negated, matches as a
 * prefix (search as you type).
 */
export function parseSearchQuery(q: string): SearchTerm[] {
  const tokens = tokenize(q);
  const madeBy = new Map<SearchTerm, Token>();
  const terms: SearchTerm[] = [];
  const push = (term: SearchTerm, token: Token) => {
    madeBy.set(term, token);
    terms.push(term);
  };
  for (const t of tokens) {
    if (terms.length >= MAX_TERMS) return terms;
    if (t.op === null) {
      if (t.value.trim()) push(text("any", t.value, t.quoted, t.negated), t);
      continue;
    }
    const value = t.value;
    const lower = value.toLowerCase();
    const field = FIELD_OPS[t.op];
    if (field) {
      if (value.trim()) push(text(field, value, t.quoted, t.negated), t);
      continue;
    }
    if (value === "" && (t.op === "has" || t.op === "is" || t.op === "in" || t.op === "before" || t.op === "after")) continue;
    if (t.op === "has" && lower === "attachment") push({ kind: "has_attachment", negated: t.negated }, t);
    else if (t.op === "is" && lower === "unread") push({ kind: "unread", negated: t.negated }, t);
    else if (t.op === "is" && lower === "starred") push({ kind: "starred", negated: t.negated }, t);
    else if (t.op === "in" && (SEARCH_FOLDERS as readonly string[]).includes(lower)) push({ kind: "in", folder: lower as SearchFolder, negated: t.negated }, t);
    else if ((t.op === "before" || t.op === "after") && isIsoDate(value)) push({ kind: t.op, date: value, negated: t.negated }, t);
    else push(text("any", t.negated ? t.raw.slice(1) : t.raw, t.quoted, t.negated), t);
  }
  // Only when the query's final token made the last term ("ana from:" is not typing "ana" any more).
  const last = terms.at(-1);
  if (last?.kind === "text" && !last.phrase && !last.negated && madeBy.get(last) === tokens.at(-1)) last.prefix = true;
  return terms;
}

const WEIGHT: Record<TextField, string> = { any: "", subject: "A", from: "B", to: "C" };

/** A literal for `to_tsquery`: quoted, with `'` doubled and `\` escaped, so no input can change the query's syntax. */
export const tsLiteral = (value: string) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;

/**
 * The text terms as `to_tsquery('dt_search', …)` input (AND of all terms), or null when there are none. Each value is a
 * quoted literal that PostgreSQL's parser splits into lexemes (several lexemes = a phrase, `<->`); `:*` marks the prefix
 * term and the weight label limits `subject:`/`from:`/`to:` to their part of the document.
 */
export function toTsQuery(terms: readonly SearchTerm[]): string | null {
  const parts: string[] = [];
  for (const t of terms) {
    if (t.kind !== "text") continue;
    const label = `${t.prefix ? "*" : ""}${WEIGHT[t.field]}`;
    parts.push(`${t.negated ? "!" : ""}${tsLiteral(t.value)}${label ? `:${label}` : ""}`);
  }
  return parts.length ? parts.join(" & ") : null;
}

/**
 * The instant a calendar day starts in an IANA time zone (`after:`/`before:` boundaries), DST-safe: the zone's offset is
 * read at the first guess and again at the result.
 */
export function startOfDay(date: string, timeZone: string): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const utc = Date.UTC(y, m - 1, d);
  const first = utc - offsetMs(utc, timeZone);
  return new Date(utc - offsetMs(first, timeZone));
}

/** Offset of a time zone from UTC at an instant, in ms (positive east of Greenwich). */
function offsetMs(at: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return local - Math.floor(at / 1000) * 1000;
}

/** A time zone name `Intl` knows (the client's, for date operators). */
export function isTimeZone(value: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(value)) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
