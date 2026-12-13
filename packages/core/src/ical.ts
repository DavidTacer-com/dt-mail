// A small, strict iCalendar (RFC 5545) reader and writer for meeting invitations (TASK-063, ADR-081). Everything it reads
// comes from mail, so it is hostile input: sizes and counts are capped, malformed structure is refused (IcsError), and
// nothing is interpreted beyond content lines, parameters and nested components. Values are kept raw; `unescapeText`
// decodes TEXT values. No dependency: the fixed stack has no iCalendar library.

/** Limits of one calendar object. Over any of them the whole object is refused. */
export const ICS_LIMITS = {
  /** Characters of the decoded object (the api also caps the bytes it downloads). */
  chars: 256 * 1024,
  /** Content lines after unfolding. */
  lines: 10_000,
  /** Characters of one unfolded content line. */
  lineChars: 16 * 1024,
  /** Components in the whole object (VCALENDAR included). */
  components: 200,
  /** Nesting depth (VCALENDAR > VEVENT > VALARM is 3). */
  depth: 4,
  /** Properties of one component. */
  properties: 2_000,
  /** Parameters of one property. */
  params: 20,
} as const;

export class IcsError extends Error {
  override name = "IcsError";
  /** A short kind only, never input text (it can be logged). */
  constructor(readonly kind: string) {
    super(`invalid calendar: ${kind}`);
  }
}

export interface IcsProperty {
  /** Upper-case name, e.g. `DTSTART`. */
  name: string;
  /** Upper-case parameter names; values unquoted and RFC 6868-decoded; a list parameter has several values. */
  params: Record<string, string[]>;
  /** Raw value (TEXT escapes kept; see unescapeText). */
  value: string;
}

export interface IcsComponent {
  /** Upper-case name, e.g. `VEVENT`. */
  name: string;
  properties: IcsProperty[];
  components: IcsComponent[];
}

const NAME = /^[A-Za-z0-9-]{1,100}$/;
// C0 controls other than HTAB, and DEL, are not allowed in content lines (RFC 5545 §3.1).
// eslint-disable-next-line no-control-regex -- control characters are exactly what these refuse
const CONTROL = /[\u0000-\u0008\u000a-\u001f\u007f]/;

/** Unfolds and splits into content lines: CRLF, LF or CR line ends; a line starting with space or tab continues the last. */
function contentLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/\r\n|\n|\r/)) {
    if (raw.startsWith(" ") || raw.startsWith("\t")) {
      if (!out.length) throw new IcsError("fold");
      const joined = out[out.length - 1]! + raw.slice(1);
      if (joined.length > ICS_LIMITS.lineChars) throw new IcsError("line_length");
      out[out.length - 1] = joined;
      continue;
    }
    if (raw.length > ICS_LIMITS.lineChars) throw new IcsError("line_length");
    out.push(raw);
    if (out.length > ICS_LIMITS.lines) throw new IcsError("lines");
  }
  // Empty lines (a trailing newline, blank lines some producers add) carry nothing.
  return out.filter((l) => l.length > 0);
}

/** RFC 6868: ^n newline, ^^ caret, ^' double quote; any other ^ stays. */
function decodeParam(value: string): string {
  return value.replace(/\^([n^'])/g, (_m, c: string) => (c === "n" ? "\n" : c === "^" ? "^" : '"'));
}

/** One content line: name *(";" param) ":" value. Quoted parameter values may hold ; : and ,. */
export function parseContentLine(line: string): IcsProperty {
  if (CONTROL.test(line)) throw new IcsError("control");
  const nameEnd = line.search(/[;:]/);
  if (nameEnd <= 0) throw new IcsError("syntax");
  const name = line.slice(0, nameEnd);
  if (!NAME.test(name)) throw new IcsError("name");
  let i = nameEnd;
  const params: Record<string, string[]> = {};
  let count = 0;
  while (line[i] === ";") {
    i++;
    const eq = line.indexOf("=", i);
    if (eq < 0) throw new IcsError("param");
    const pname = line.slice(i, eq);
    if (!NAME.test(pname)) throw new IcsError("param_name");
    i = eq + 1;
    const values: string[] = [];
    for (;;) {
      if (line[i] === '"') {
        const close = line.indexOf('"', i + 1);
        if (close < 0) throw new IcsError("quote");
        values.push(decodeParam(line.slice(i + 1, close)));
        i = close + 1;
      } else {
        let j = i;
        while (j < line.length && line[j] !== ";" && line[j] !== ":" && line[j] !== ",") {
          if (line[j] === '"') throw new IcsError("quote");
          j++;
        }
        values.push(decodeParam(line.slice(i, j)));
        i = j;
      }
      if (line[i] !== ",") break;
      i++;
      if (values.length >= ICS_LIMITS.params) throw new IcsError("params");
    }
    if (++count > ICS_LIMITS.params) throw new IcsError("params");
    const key = pname.toUpperCase();
    // A repeated parameter is malformed (RFC 5545 §3.2: at most once); refused rather than guessed.
    if (key in params) throw new IcsError("param_repeated");
    params[key] = values;
  }
  if (line[i] !== ":") throw new IcsError("syntax");
  return { name: name.toUpperCase(), params, value: line.slice(i + 1) };
}

/**
 * Parses one iCalendar object (exactly one VCALENDAR; anything after it is refused). Throws IcsError on any structural
 * fault or limit.
 */
export function parseIcs(text: string): IcsComponent {
  if (text.length > ICS_LIMITS.chars) throw new IcsError("size");
  // A UTF-8 byte order mark some producers write.
  const lines = contentLines(text.replace(/^\uFEFF/, ""));
  const stack: IcsComponent[] = [];
  let root: IcsComponent | null = null;
  let components = 0;
  for (const line of lines) {
    if (root) throw new IcsError("trailing");
    const prop = parseContentLine(line);
    if (prop.name === "BEGIN" || prop.name === "END") {
      const kind = prop.value.trim().toUpperCase();
      if (!NAME.test(kind) || Object.keys(prop.params).length) throw new IcsError("component_name");
      if (prop.name === "BEGIN") {
        if (!stack.length && kind !== "VCALENDAR") throw new IcsError("not_calendar");
        if (stack.length >= ICS_LIMITS.depth) throw new IcsError("depth");
        if (++components > ICS_LIMITS.components) throw new IcsError("components");
        const c: IcsComponent = { name: kind, properties: [], components: [] };
        stack[stack.length - 1]?.components.push(c);
        stack.push(c);
      } else {
        const open = stack.pop();
        if (!open || open.name !== kind) throw new IcsError("unbalanced");
        if (!stack.length) root = open;
      }
      continue;
    }
    const current = stack[stack.length - 1];
    if (!current) throw new IcsError("not_calendar");
    if (current.properties.length >= ICS_LIMITS.properties) throw new IcsError("properties");
    current.properties.push(prop);
  }
  if (!root) throw new IcsError(stack.length ? "unbalanced" : "empty");
  return root;
}

/** TEXT value (RFC 5545 §3.3.11): \\ \; \, \n \N decoded; a lone backslash before anything else is kept as is. */
export function unescapeText(value: string): string {
  return value.replace(/\\([\\;,nN])/g, (_m, c: string) => (c === "n" || c === "N" ? "\n" : c));
}

/** Splits a multi-valued TEXT value at unescaped commas (e.g. CATEGORIES); each part unescaped. */
export function splitText(value: string): string[] {
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === "\\" && i + 1 < value.length) {
      cur += c + value[i + 1];
      i++;
    } else if (c === ",") {
      out.push(unescapeText(cur));
      cur = "";
    } else cur += c;
  }
  out.push(unescapeText(cur));
  return out;
}

export const firstProp = (c: IcsComponent, name: string): IcsProperty | undefined => c.properties.find((p) => p.name === name);
export const allProps = (c: IcsComponent, name: string): IcsProperty[] => c.properties.filter((p) => p.name === name);
export const param = (p: IcsProperty, name: string): string | undefined => p.params[name]?.[0];

// --- Writing -------------------------------------------------------------------------------------------------------

/** TEXT value for writing: backslash, semicolon, comma and line breaks escaped; other controls dropped. */
export function escapeText(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex -- controls are dropped
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** A parameter value for writing: quoted when it holds ; : or ,; double quotes and controls cannot be written and are dropped. */
export function paramValue(value: string): string {
  // eslint-disable-next-line no-control-regex -- controls cannot be written
  const clean = value.replace(/["\u0000-\u001f\u007f]/g, "");
  return /[;:,]/.test(clean) ? `"${clean}"` : clean;
}

/** Folds a content line at 75 octets (RFC 5545 §3.1) without splitting a UTF-8 sequence or a surrogate pair. */
export function foldLine(line: string): string {
  const parts: string[] = [];
  let cur = "";
  let octets = 0;
  for (const ch of line) {
    const cp = ch.codePointAt(0)!;
    const n = cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
    // The first line holds 75 octets; continuation lines 74 plus the leading space.
    if (octets + n > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = "";
      octets = 0;
    }
    cur += ch;
    octets += n;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}

export interface IcsWriteProperty {
  name: string;
  params?: [string, string][];
  /** Already in its value type's syntax (escape TEXT with escapeText). */
  value: string;
}

export type IcsWriteNode = IcsWriteProperty | { component: string; children: IcsWriteNode[] };

/** Serialises a component tree with CRLF line ends and folding. Names must be iCalendar names. */
export function serializeIcs(component: string, children: IcsWriteNode[]): string {
  const lines: string[] = [];
  const write = (name: string, nodes: IcsWriteNode[]) => {
    if (!NAME.test(name)) throw new IcsError("name");
    lines.push(`BEGIN:${name}`);
    for (const n of nodes) {
      if ("component" in n) {
        write(n.component, n.children);
        continue;
      }
      if (!NAME.test(n.name)) throw new IcsError("name");
      if (CONTROL.test(n.value)) throw new IcsError("control");
      const ps = (n.params ?? []).map(([k, v]) => {
        if (!NAME.test(k)) throw new IcsError("param_name");
        return `;${k}=${paramValue(v)}`;
      });
      lines.push(foldLine(`${n.name}${ps.join("")}:${n.value}`));
    }
    lines.push(`END:${name}`);
  };
  write(component, children);
  return `${lines.join("\r\n")}\r\n`;
}
