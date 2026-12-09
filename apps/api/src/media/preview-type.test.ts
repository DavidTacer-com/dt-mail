import { describe, expect, it } from "vitest";
import { decodeText, declaredPreviewKind, expectedKind, PREVIEW_MAX_SIZE, servedType, sniffMedia } from "./preview-type.js";

// Synthetic headers only: just enough bytes for each signature.
const bytes = (...parts: (string | number[])[]) => Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p))));
const ftyp = (major: string, ...compatible: string[]) => {
  const body = bytes("ftyp", major, [0, 0, 0, 0], ...compatible);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length + 4);
  return Buffer.concat([size, body, Buffer.alloc(32)]);
};
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0, 0, 0, 13], "IHDR");
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0], [0, 16], "JFIF");
const BMP = Buffer.concat([bytes("BM", [0, 0, 0, 0, 0, 0, 0, 0, 54, 0, 0, 0, 40, 0, 0, 0]), Buffer.alloc(32)]);
const MP3 = bytes([0xff, 0xfb, 0x90, 0x64], Buffer.alloc(16).toString("latin1"));

describe("sniffMedia", () => {
  it.each([
    ["%PDF-1.7\n", "application/pdf"],
    [PNG, "image/png"],
    [JPEG, "image/jpeg"],
    ["GIF89a....", "image/gif"],
    ["GIF87a....", "image/gif"],
    [bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "), "image/webp"],
    [bytes("RIFF", [0, 0, 0, 0], "WAVEfmt "), "audio/wav"],
    [BMP, "image/bmp"],
    [ftyp("avif", "mif1"), "image/avif"],
    [ftyp("heic", "mif1"), "image/heic"],
    [ftyp("M4A ", "isom"), "audio/mp4"],
    [ftyp("qt  "), "video/quicktime"],
    [ftyp("isom", "iso2", "avc1"), "video/mp4"],
    [ftyp("XXXX", "mp42"), "video/mp4"],
    [bytes([0x1a, 0x45, 0xdf, 0xa3]), "video/webm"],
    ["OggS\0\x02", "audio/ogg"],
    ["ID3\x04\0\0\0\0\0\0", "audio/mpeg"],
    [MP3, "audio/mpeg"],
  ])("%#: recognises %s", (head, type) => {
    expect(sniffMedia(typeof head === "string" ? bytes(head) : head)).toBe(type);
  });

  it.each([
    ["<html><body>x</body></html>"],
    ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'],
    ['<?xml version="1.0"?><svg/>'],
    ["  %PDF-1.4 not at the start"],
    ["BM but no DIB header"],
    [bytes([0xff, 0xfb, 0xf0, 0x64])], // MPEG frame with the reserved bitrate 15
    ["plain text"],
    [""],
  ])("%#: refuses anything else", (head) => {
    expect(sniffMedia(typeof head === "string" ? bytes(head) : head)).toBeNull();
  });
});

describe("expectedKind / declaredPreviewKind", () => {
  it("takes the kind from the declared type, never HTML, SVG, XML or office files", () => {
    expect(expectedKind("application/pdf", "x.pdf")).toBe("pdf");
    expect(expectedKind("image/png", null)).toBe("image");
    expect(expectedKind("text/csv", "a.csv")).toBe("text");
    expect(expectedKind("audio/mpeg", "a.mp3")).toBe("audio");
    expect(expectedKind("video/quicktime", "a.mov")).toBe("video");
    for (const mime of ["text/html", "image/svg+xml", "application/xml", "text/xml", "application/xhtml+xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "application/zip", "message/rfc822", "application/x-msdownload", "text/calendar"]) {
      expect(expectedKind(mime, "x.pdf")).toBeNull();
    }
  });

  it("uses the file name only when the declared type is generic", () => {
    expect(expectedKind("application/octet-stream", "Report.PDF")).toBe("pdf");
    expect(expectedKind("application/octet-stream", "photo.jpeg")).toBe("image");
    expect(expectedKind("application/octet-stream", "page.html")).toBeNull();
    expect(expectedKind("application/octet-stream", "image.svg")).toBeNull();
    expect(expectedKind("application/octet-stream", null)).toBeNull();
    expect(expectedKind("application/zip", "x.pdf")).toBeNull();
    expect(expectedKind("text/html", "x.png")).toBeNull();
  });

  it("is null over the kind's size cap (exact boundary)", () => {
    expect(declaredPreviewKind("application/pdf", null, PREVIEW_MAX_SIZE.pdf)).toBe("pdf");
    expect(declaredPreviewKind("application/pdf", null, PREVIEW_MAX_SIZE.pdf + 1)).toBeNull();
    expect(declaredPreviewKind("image/png", null, PREVIEW_MAX_SIZE.image + 1)).toBeNull();
    expect(declaredPreviewKind("text/plain", null, 5_000_000_000)).toBe("text"); // text reads only the start
    expect(declaredPreviewKind("application/pdf", null, 0)).toBe("pdf");
  });
});

describe("servedType", () => {
  it("serves the sniffed type, not the declared one", () => {
    expect(servedType("image", JPEG)).toBe("image/jpeg"); // declared image/png, really a JPEG
    expect(servedType("pdf", bytes("%PDF-1.4\n"))).toBe("application/pdf");
  });

  it("refuses bytes of another kind: HTML as an image, a PNG as a PDF, a PDF as an image", () => {
    expect(servedType("image", bytes("<html><script>alert(1)</script></html>"))).toBeNull();
    expect(servedType("image", bytes('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(servedType("pdf", PNG)).toBeNull();
    expect(servedType("image", bytes("%PDF-1.4"))).toBeNull();
    expect(servedType("audio", PNG)).toBeNull();
  });

  it("refuses a polyglot: a PDF header with HTML or SVG in the head, or markup before the header", () => {
    expect(servedType("pdf", bytes("%PDF-1.4\n%<html><body><script>alert(1)</script>"))).toBeNull();
    expect(servedType("pdf", bytes('%PDF-1.4\n1 0 obj <svg onload="alert(1)">'))).toBeNull();
    expect(servedType("pdf", bytes("<!DOCTYPE html><html>\n%PDF-1.4"))).toBeNull();
    expect(servedType("image", Buffer.concat([PNG, bytes("<script>alert(1)</script>")]))).toBeNull();
    // XMP metadata in a JPEG is markup too, but nothing a browser runs.
    expect(servedType("image", Buffer.concat([JPEG, bytes('<?xpacket begin=""?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF/></x:xmpmeta>')]))).toBe("image/jpeg");
  });

  it("audio and video share containers", () => {
    expect(servedType("audio", ftyp("isom", "mp42"))).toBe("audio/mp4");
    expect(servedType("audio", bytes([0x1a, 0x45, 0xdf, 0xa3]))).toBe("audio/webm");
    expect(servedType("video", ftyp("M4A "))).toBe("video/mp4");
    expect(servedType("video", bytes("OggS\0"))).toBe("video/ogg");
    expect(servedType("video", MP3)).toBeNull();
  });

  it("text: no binary signature, no control bytes; markup is fine (shown escaped)", () => {
    expect(servedType("text", bytes("a,b,c\r\n1,2,3\n\tx\f"))).toBe("text/plain; charset=utf-8");
    expect(servedType("text", bytes("<html><script>alert(1)</script></html>"))).toBe("text/plain; charset=utf-8");
    expect(servedType("text", bytes("abc\0def"))).toBeNull();
    expect(servedType("text", bytes("abc\x01"))).toBeNull();
    expect(servedType("text", bytes("%PDF-1.4"))).toBeNull();
    expect(servedType("text", PNG)).toBeNull();
    expect(servedType("text", bytes([0xff, 0xfe], "a\0b\0"))).toBe("text/plain; charset=utf-8"); // UTF-16LE with BOM
  });
});

describe("decodeText", () => {
  it("BOM, then the declared charset, then UTF-8, then windows-1250", () => {
    expect(decodeText(Buffer.from("﻿čšž", "utf8"), "iso-8859-1", false)).toBe("čšž");
    expect(decodeText(bytes([0xe8, 0x9a, 0x9e]), "windows-1250", false)).toBe("čšž");
    expect(decodeText(bytes([0xe8]), "iso-8859-2", false)).toBe("č");
    expect(decodeText(Buffer.from("čšž", "utf8"), null, false)).toBe("čšž");
    expect(decodeText(bytes([0xe8, 0x61, 0x9a]), null, false)).toBe("čaš"); // not UTF-8 → windows-1250
    expect(decodeText(Buffer.from("čšž", "utf8"), "no-such-charset", false)).toBe("čšž");
    expect(decodeText(bytes([0xff, 0xfe], "a\0b\0"), null, false)).toBe("ab");
  });

  it("drops a character cut at the cap, not the whole text", () => {
    const cut = Buffer.from("abcč", "utf8").subarray(0, 4); // "č" is 2 bytes; only its first one is here
    expect(decodeText(cut, "utf-8", true)).toBe("abc");
    expect(decodeText(cut, null, true)).toBe("abc");
  });
});
