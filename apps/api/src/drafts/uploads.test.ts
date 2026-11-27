import { describe, expect, it } from "vitest";
import { cleanFilename, decodeMultipartName } from "./uploads.controller.js";

describe("cleanFilename", () => {
  it("drops paths and control characters, keeps UTF-8, never empty or a dot name", () => {
    expect(cleanFilename("../../etc/poročilo\u0007.pdf")).toBe("poročilo.pdf");
    expect(cleanFilename("C:\\Users\\x\\a\r\nb.txt")).toBe("ab.txt");
    expect(cleanFilename("")).toBe("attachment");
    expect(cleanFilename("..")).toBe("attachment");
    expect(cleanFilename("dir/")).toBe("attachment");
    expect(cleanFilename("x\uD800y")).toBe("x\uFFFDy");
    expect(Array.from(cleanFilename(`${"a".repeat(254)}😀😀`))).toHaveLength(255);
    expect(cleanFilename("invoice\u202Efdp.exe")).toBe("invoicefdp.exe"); // no bidi spoofing
  });

  it("re-decodes raw UTF-8 names only (review round 1)", () => {
    expect(decodeMultipartName(Buffer.from("poročilo.pdf", "utf8").toString("latin1"))).toBe("poročilo.pdf");
    expect(decodeMultipartName("poročilo.pdf")).toBe("poročilo.pdf"); // filename* already decoded by busboy
    expect(decodeMultipartName("café.txt")).toBe("café.txt"); // é alone is no valid UTF-8 sequence: kept
    expect(decodeMultipartName("plain.txt")).toBe("plain.txt");
  });
});
