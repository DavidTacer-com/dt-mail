// What an attachment preview may show (TASK-053, ADR-074). Pure: unit-tested without IMAP.
//
// The declared type (from the mail) only says which kind to expect; the bytes must prove it. The type the api serves
// comes from the sniffed bytes, never from the mail. HTML, SVG, XML and anything else a browser could run are never a
// preview kind, so they can only ever be downloaded.

export const PREVIEW_KINDS = ["pdf", "image", "text", "audio", "video"] as const;
export type PreviewKind = (typeof PREVIEW_KINDS)[number];

/** Largest encoded size (bytes, as the server reports it) a preview is served for; text reads only `TEXT_PREVIEW_BYTES`. */
export const PREVIEW_MAX_SIZE: Record<PreviewKind, number> = {
  pdf: 30 * 1024 * 1024,
  image: 20 * 1024 * 1024,
  text: Number.POSITIVE_INFINITY,
  audio: 50 * 1024 * 1024,
  video: 100 * 1024 * 1024,
};

/** A text preview shows at most this many bytes of the file (the start). */
export const TEXT_PREVIEW_BYTES = 1024 * 1024;

/** How many bytes are read before the type is decided. */
export const SNIFF_BYTES = 4096;

const DECLARED: Record<string, PreviewKind> = {
  "application/pdf": "pdf",
  "application/x-pdf": "pdf",
  "image/jpeg": "image",
  "image/pjpeg": "image",
  "image/jpg": "image",
  "image/png": "image",
  "image/x-png": "image",
  "image/gif": "image",
  "image/webp": "image",
  "image/avif": "image",
  "image/bmp": "image",
  "image/x-bmp": "image",
  "image/x-ms-bmp": "image",
  "image/heic": "image",
  "image/heif": "image",
  "text/plain": "text",
  "text/csv": "text",
  "text/x-csv": "text",
  "application/csv": "text",
  "text/tab-separated-values": "text",
  "text/markdown": "text",
  "text/x-markdown": "text",
  "text/x-log": "text",
  "application/json": "text",
  "application/x-ndjson": "text",
  "audio/mpeg": "audio",
  "audio/mp3": "audio",
  "audio/mp4": "audio",
  "audio/m4a": "audio",
  "audio/x-m4a": "audio",
  "audio/ogg": "audio",
  "audio/wav": "audio",
  "audio/x-wav": "audio",
  "audio/wave": "audio",
  "audio/vnd.wave": "audio",
  "video/mp4": "video",
  "video/x-m4v": "video",
  "video/quicktime": "video",
  "video/webm": "video",
};

/** Types mail programs use when they do not know better; only then does the file extension give a hint. */
const GENERIC = new Set(["application/octet-stream", "binary/octet-stream", "application/x-download", "application/force-download", "application/unknown"]);

const BY_EXTENSION: Record<string, PreviewKind> = {
  pdf: "pdf",
  jpg: "image",
  jpeg: "image",
  png: "image",
  gif: "image",
  webp: "image",
  avif: "image",
  bmp: "image",
  heic: "image",
  heif: "image",
  txt: "text",
  text: "text",
  csv: "text",
  tsv: "text",
  log: "text",
  md: "text",
  markdown: "text",
  json: "text",
  mp3: "audio",
  m4a: "audio",
  ogg: "audio",
  oga: "audio",
  wav: "audio",
  mp4: "video",
  m4v: "video",
  mov: "video",
  webm: "video",
};

/**
 * The kind the declared type (lower case, no parameters) promises; the file name counts only when the declared type is
 * generic. The bytes still decide at fetch time (`servedType`).
 */
export function expectedKind(mime: string, filename: string | null): PreviewKind | null {
  const kind = DECLARED[mime] ?? null;
  if (kind || !GENERIC.has(mime) || !filename) return kind;
  const ext = /\.([a-z0-9]{1,10})$/i.exec(filename.trim())?.[1]?.toLowerCase();
  return ext ? (BY_EXTENSION[ext] ?? null) : null;
}

/** The kind a client may offer a preview for: `expectedKind` within the kind's size cap. null: download only. */
export function declaredPreviewKind(mime: string, filename: string | null, size: number): PreviewKind | null {
  const kind = expectedKind(mime, filename);
  return kind && size <= PREVIEW_MAX_SIZE[kind] ? kind : null;
}

const ascii = (b: Buffer, at: number, s: string) => b.length >= at + s.length && b.toString("latin1", at, at + s.length) === s;

/** ISO base media (MP4, MOV, M4A, AVIF, HEIC): the major brand of a leading `ftyp` box, or null. */
function ftypBrand(b: Buffer): string | null {
  if (b.length < 12 || !ascii(b, 4, "ftyp")) return null;
  const size = b.readUInt32BE(0);
  if (size < 16 && size !== 0) return null;
  return b.toString("latin1", 8, 12);
}

/** Compatible brands of the `ftyp` box (inside the head). */
function ftypCompatible(b: Buffer): string[] {
  const size = Math.min(b.readUInt32BE(0) || b.length, b.length, 256);
  const out: string[] = [];
  for (let at = 16; at + 4 <= size; at += 4) out.push(b.toString("latin1", at, at + 4));
  return out;
}

/** An MPEG audio frame header (MPEG 1/2/2.5, layer I–III, valid bitrate and sample-rate index). */
function mpegFrame(b: Buffer, at = 0): boolean {
  if (b.length < at + 4 || b[at] !== 0xff || (b[at + 1]! & 0xe0) !== 0xe0) return false;
  const version = (b[at + 1]! >> 3) & 3;
  const layer = (b[at + 1]! >> 1) & 3;
  const bitrate = b[at + 2]! >> 4;
  const rate = (b[at + 2]! >> 2) & 3;
  return version !== 1 && layer !== 0 && bitrate !== 0 && bitrate !== 15 && rate !== 3;
}

/** The type the bytes are, among the types a preview can show, or null. Only the start of the file is looked at. */
export function sniffMedia(b: Buffer): string | null {
  if (ascii(b, 0, "%PDF-")) return "application/pdf";
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (ascii(b, 0, "GIF87a") || ascii(b, 0, "GIF89a")) return "image/gif";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return "image/webp";
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE")) return "audio/wav";
  // BMP: "BM", then the pixel offset lies after the 14-byte file header and a known DIB header size.
  if (ascii(b, 0, "BM") && b.length >= 18 && [12, 40, 52, 56, 64, 108, 124].includes(b.readUInt32LE(14))) return "image/bmp";
  if (ascii(b, 0, "OggS")) return "audio/ogg";
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "video/webm";
  if (ascii(b, 0, "ID3") || mpegFrame(b)) return "audio/mpeg";
  const brand = ftypBrand(b);
  if (brand) {
    const brands = [brand, ...ftypCompatible(b)];
    if (brand === "avif" || brand === "avis") return "image/avif";
    if (["heic", "heix", "heim", "heis", "mif1", "msf1"].includes(brand)) return "image/heic";
    if (brand === "M4A " || brand === "M4B ") return "audio/mp4";
    if (brand === "qt  ") return "video/quicktime";
    if (brands.some((x) => ["isom", "iso2", "iso4", "iso5", "iso6", "mp41", "mp42", "avc1", "M4V ", "dash", "mmp4", "MSNV", "f4v "].includes(x))) return "video/mp4";
  }
  return null;
}

/** Markup a browser could run, anywhere in the sniffed head of a binary file: such a file is never shown. */
const ACTIVE_MARKUP = /<(?:script|html|svg|!doctype|iframe|object|embed|body|head|meta|xml-stylesheet|\?xml-stylesheet)[\s>/]/i;

/** UTF-8/16 byte-order mark: the encoding it names. */
export function bomEncoding(b: Buffer): "utf-8" | "utf-16le" | "utf-16be" | null {
  if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return "utf-8";
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return "utf-16le";
  if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) return "utf-16be";
  return null;
}

/** Text: no binary signature and no NUL byte in the head (unless a UTF-16 byte-order mark says so). */
function looksLikeText(head: Buffer): boolean {
  // The byte-order mark first: FF FE (UTF-16LE) is also a valid MPEG audio frame sync.
  const bom = bomEncoding(head);
  if (bom === "utf-16le" || bom === "utf-16be") return true;
  if (sniffMedia(head)) return false;
  // Other control characters than tab, LF, FF, CR and ESC mark a binary file (WHATWG MIME sniffing's binary bytes).
  for (const c of head) if (c <= 0x08 || c === 0x0b || (c >= 0x0e && c <= 0x1a) || (c >= 0x1c && c <= 0x1f)) return false;
  return true;
}

const SNIFFED_KIND: Record<string, PreviewKind> = {
  "application/pdf": "pdf",
  "image/png": "image",
  "image/jpeg": "image",
  "image/gif": "image",
  "image/webp": "image",
  "image/bmp": "image",
  "image/avif": "image",
  "image/heic": "image",
  "audio/mpeg": "audio",
  "audio/mp4": "audio",
  "audio/ogg": "audio",
  "audio/wav": "audio",
  "video/mp4": "video",
  "video/quicktime": "video",
  "video/webm": "video",
};

/**
 * The type to serve a preview with, or null when the bytes do not prove the expected kind. Audio and video share
 * containers: a declared audio file in an MP4 or WebM container is served as audio, a video file in Ogg as video.
 */
export function servedType(kind: PreviewKind, head: Buffer): string | null {
  if (kind === "text") return looksLikeText(head) ? "text/plain; charset=utf-8" : null;
  const sniffed = sniffMedia(head);
  if (!sniffed || ACTIVE_MARKUP.test(head.toString("latin1"))) return null;
  const found = SNIFFED_KIND[sniffed]!;
  if (found === kind) return sniffed;
  if (kind === "audio" && sniffed === "video/mp4") return "audio/mp4";
  if (kind === "audio" && sniffed === "video/webm") return "audio/webm";
  if (kind === "video" && sniffed === "audio/mp4") return "video/mp4";
  if (kind === "video" && sniffed === "audio/ogg") return "video/ogg";
  return null;
}

/**
 * The text of a text preview as UTF-8: a byte-order mark first, then the part's declared charset, then UTF-8, then
 * windows-1250 (legacy Central European files, the product's main audience). `truncated`: the input was cut at the
 * byte cap, so an incomplete character at the end is dropped.
 */
export function decodeText(bytes: Buffer, charset: string | null, truncated: boolean): string {
  const bom = bomEncoding(bytes);
  const label = bom ?? (charset ? charset.trim().toLowerCase() : null);
  const tryDecode = (enc: string, fatal: boolean): string | null => {
    let d: InstanceType<typeof TextDecoder>;
    try {
      d = new TextDecoder(enc, { fatal });
    } catch {
      return null; // unknown label
    }
    let b = bytes;
    // Cut at the cap: drop up to 3 trailing bytes of a character that did not fit.
    for (let drop = 0; drop <= (truncated ? 3 : 0); drop++) {
      try {
        return d.decode(b);
      } catch {
        b = bytes.subarray(0, bytes.length - drop - 1);
      }
    }
    return null;
  };
  if (label) {
    const text = tryDecode(label, label === "utf-8" || label === "utf8");
    if (text !== null) return text;
  }
  return tryDecode("utf-8", true) ?? tryDecode("windows-1250", false) ?? bytes.toString("latin1");
}
