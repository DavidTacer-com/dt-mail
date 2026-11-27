// Image types the proxy serves, recognised by their bytes only (TASK-030c). SVG is never served (it can carry script
// and external references); neither is anything else the bytes do not identify. The upstream Content-Type is ignored.

export type ImageMime = "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/bmp" | "image/x-icon" | "image/avif";

const startsWith = (b: Buffer, bytes: number[], offset = 0) => b.length >= offset + bytes.length && bytes.every((x, i) => b[offset + i] === x);
const ascii = (b: Buffer, start: number, end: number) => (b.length >= end ? b.toString("latin1", start, end) : "");

export function sniffImage(b: Buffer): ImageMime | null {
  if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(b, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") return "image/gif";
  if (ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 12) === "WEBP") return "image/webp";
  if (ascii(b, 0, 2) === "BM" && b.length >= 26) return "image/bmp";
  if (startsWith(b, [0x00, 0x00, 0x01, 0x00]) && b.length >= 22) return "image/x-icon";
  if (ascii(b, 4, 8) === "ftyp" && (ascii(b, 8, 12) === "avif" || ascii(b, 8, 12) === "avis")) return "image/avif";
  return null;
}
