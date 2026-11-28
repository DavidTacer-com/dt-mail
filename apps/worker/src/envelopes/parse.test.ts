import type { FetchMessageObject, MessageStructureObject } from "imapflow";
import { describe, expect, it } from "vitest";
import { cleanText, envelopeRow, hasAttachment, identityKey, MAX_ID_BYTES, normalizeMessageId, parseDraftId, parseReferences, splitHeaders } from "./parse.js";

describe("splitHeaders / parseDraftId (TASK-031-3)", () => {
  const id = "0b9f0e6e-2c47-4c6a-9d8e-3f1a2b3c4d5e";
  it("splits the requested header block into unfolded values per lower-case name", () => {
    const block = `References: <a@h>\r\n <b@h>\r\nX-DT-Draft-Id: ${id.toUpperCase()}\r\nnot a header\r\n\r\n`;
    expect(Object.fromEntries(splitHeaders(block))).toEqual({ references: ["<a@h> <b@h>"], "x-dt-draft-id": [id.toUpperCase()] });
    expect(splitHeaders("")).toEqual(new Map());
  });

  it("takes exactly one valid UUID, lower-cased; garbage, empty, braces or two headers give null", () => {
    expect(parseDraftId([` ${id.toUpperCase()} `])).toBe(id);
    expect(parseDraftId([])).toBeNull();
    for (const v of ["", "draft-1", `{${id}}`, `${id}x`, `${id} ${id}`, "0b9f0e6e2c474c6a9d8e3f1a2b3c4d5e"]) expect(parseDraftId([v]), v).toBeNull();
    expect(parseDraftId([id, id])).toBeNull();
    expect(parseDraftId([id, "0c9f0e6e-2c47-4c6a-9d8e-3f1a2b3c4d5e"])).toBeNull();
  });
});

describe("cleanText", () => {
  it("drops NUL and replaces lone surrogates, keeps valid pairs", () => {
    expect(cleanText("a\u0000b")).toBe("ab");
    expect(cleanText("x\ud800y\udc00z")).toBe("x\ufffdy\ufffdz");
    expect(cleanText("emoji \ud83d\ude00 ok")).toBe("emoji \ud83d\ude00 ok");
    expect(JSON.stringify(cleanText("\ud800"))).toBe('"\ufffd"');
  });
});

describe("normalizeMessageId", () => {
  it.each([
    ["<a.b@host.test>", "a.b@host.test"],
    ["  <x@y>  ", "x@y"],
    ["bare@host.test", "bare@host.test"],
    ["", null],
    [undefined, null],
    ["<>", null],
    ["two words", null],
    // Long ids are returned; envelopeRow hashes them into the key (test below).
    [`<${"a".repeat(999)}@h>`, `${"a".repeat(999)}@h`],
  ])("%j → %j", (input, expected) => {
    expect(normalizeMessageId(input)).toBe(expected);
  });
});

describe("parseReferences", () => {
  it("unfolds, keeps order, drops duplicates and garbage", () => {
    const header = "References: <one@h>\r\n <two@h>\t<one@h>\r\n\t<three@h> junk\r\n\r\n";
    expect(parseReferences(header)).toEqual(["one@h", "two@h", "three@h"]);
  });
  it("is empty without the header", () => {
    expect(parseReferences("\r\n")).toEqual([]);
  });
  it("keeps the newest 100 of a huge chain", () => {
    const ids = Array.from({ length: 150 }, (_, i) => `<r${i}@h>`).join(" ");
    const out = parseReferences(`References: ${ids}`);
    expect(out).toHaveLength(100);
    expect(out[0]).toBe("r50@h");
    expect(out[99]).toBe("r149@h");
  });
});

const leaf = (type: string, extra: Partial<MessageStructureObject> = {}): MessageStructureObject => ({ type, ...extra });

describe("hasAttachment", () => {
  it.each([
    ["plain text", leaf("text/plain"), false],
    ["alternative text + html", leaf("multipart/alternative", { childNodes: [leaf("text/plain"), leaf("text/html")] }), false],
    ["inline image with Content-ID", leaf("multipart/related", { childNodes: [leaf("text/html"), leaf("image/png", { id: "<p@h>", disposition: "inline", dispositionParameters: { filename: "p.png" } })] }), false],
    ["CSV attachment", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("text/csv", { disposition: "attachment", parameters: { name: "o.csv" } })] }), true],
    ["named text part without disposition", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("text/plain", { parameters: { name: "notes.txt" } })] }), true],
    ["PDF without disposition", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("application/pdf")] }), true],
    ["forwarded message", leaf("multipart/mixed", { childNodes: [leaf("text/plain"), leaf("message/rfc822")] }), true],
    ["S/MIME signature only", leaf("multipart/signed", { childNodes: [leaf("text/plain"), leaf("application/pkcs7-signature", { parameters: { name: "smime.p7s" } })] }), false],
    ["OpenPGP signature only", leaf("multipart/signed", { childNodes: [leaf("text/plain"), leaf("application/pgp-signature")] }), false],
    ["no structure", undefined, false],
  ])("%s → %s", (_label, node, expected) => {
    expect(hasAttachment(node)).toBe(expected);
  });
});

describe("identityKey", () => {
  const from = [{ name: "", address: "a@h" }];
  it("uses the Message-ID", () => {
    expect(identityKey("x@h", null, from, "s", 10)).toBe("m:x@h");
  });
  it("falls back to a stable hash of date, sender, subject and size", () => {
    const d = new Date("2026-11-01T10:00:00Z");
    const k = identityKey(null, d, from, "s", 10);
    expect(k).toMatch(/^h:[0-9a-f]{64}$/);
    expect(identityKey(null, d, from, "s", 10)).toBe(k);
    expect(identityKey(null, d, from, "s", 11)).not.toBe(k);
  });
});

describe("envelopeRow", () => {
  const base: FetchMessageObject = {
    seq: 1,
    uid: 42,
    modseq: 7n,
    size: 1234,
    flags: new Set(["\\Seen", "\\Answered", "$Forwarded", "\\Recent"]),
    internalDate: new Date("2026-11-02T08:00:00Z"),
    envelope: {
      date: new Date("2026-11-02T07:59:00Z"),
      subject: "Hello",
      messageId: "<m1@h>",
      inReplyTo: "<m0@h>",
      from: [{ name: "Ana", address: "Ana@H.test" }],
      to: [{ address: "b@h.test" }],
    },
    headers: Buffer.from("References: <m-1@h> <m0@h>\r\n\r\n"),
  };

  it("References and X-DT-Draft-Id from one header block, either order", () => {
    const id = "0b9f0e6e-2c47-4c6a-9d8e-3f1a2b3c4d5e";
    const row = envelopeRow({ ...base, headers: Buffer.from(`X-DT-Draft-Id: ${id}\r\nReferences: <m-1@h>\r\n\t<m0@h>\r\n\r\n`) });
    expect(row).toMatchObject({ references: ["m-1@h", "m0@h"], draftId: id });
    expect(envelopeRow(base).draftId).toBeNull();
  });

  it("maps envelope, flags and keywords", () => {
    expect(envelopeRow(base)).toMatchObject({
      uid: 42,
      modseq: "7",
      identityKey: "m:m1@h",
      inReplyTo: "m0@h",
      references: ["m-1@h", "m0@h"],
      subject: "Hello",
      from: [{ name: "Ana", address: "ana@h.test" }],
      to: [{ name: "", address: "b@h.test" }],
      cc: [],
      seen: true,
      answered: true,
      flagged: false,
      draft: false,
      keywords: ["$Forwarded"],
      size: 1234,
    });
  });

  it("an id too long to index is hashed into the key and not stored; strings are cleaned; size is clamped", () => {
    const longId = `${"漢".repeat(200)}@h`; // 602 bytes in UTF-8, 202 UTF-16 units
    expect(Buffer.byteLength(longId)).toBeGreaterThan(MAX_ID_BYTES);
    const row = envelopeRow({
      ...base,
      size: 5_000_000_000,
      envelope: { ...base.envelope, messageId: `<${longId}>`, inReplyTo: `<${longId}>`, subject: "a\u0000b", from: [{ name: "N\u0000\ud800", address: "x@h" }] },
    });
    expect(row.identityKey).toMatch(/^m#[0-9a-f]{64}$/);
    expect(envelopeRow({ ...base, envelope: { ...base.envelope, messageId: `<${longId}>` } }).identityKey).toBe(row.identityKey);
    expect(row).toMatchObject({ messageIdHdr: null, inReplyTo: null, subject: "ab", from: [{ name: "N\ufffd", address: "x@h" }], size: 2_147_483_647 });
  });

  it("without Message-ID and Date the INTERNALDATE goes into the hash", () => {
    const a = envelopeRow({ seq: 1, uid: 1, size: 9, internalDate: new Date("2026-01-01T00:00:00Z"), envelope: { subject: "Alert" } });
    const b = envelopeRow({ seq: 2, uid: 2, size: 9, internalDate: new Date("2026-01-02T00:00:00Z"), envelope: { subject: "Alert" } });
    expect(a.identityKey).not.toBe(b.identityKey);
  });

  it("survives a message without envelope data or dates", () => {
    const row = envelopeRow({ seq: 1, uid: 1, envelope: { date: "not a date" } });
    expect(row).toMatchObject({ subject: null, sentAt: null, receivedAt: new Date(0), size: 0, modseq: null });
    expect(row.identityKey).toMatch(/^h:/);
  });
});
