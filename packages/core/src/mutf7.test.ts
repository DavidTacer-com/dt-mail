import { describe, expect, it } from "vitest";
import { decodeMutf7, encodeMutf7, looksMutf7 } from "./mutf7.js";

// Examples from RFC 3501 §5.1.3 and the names Dovecot lists (checked against imapflow's iconv `utf-7-imap`).
describe("modified UTF-7", () => {
  it("encodes and decodes Slovenian, CJK, emoji and the ampersand", () => {
    const cases: [string, string][] = [
      ["Računi", "Ra&AQ0-uni"],
      ["Plačano", "Pla&AQ0-ano"],
      ["Šola & delo", "&AWA-ola &- delo"],
      ["~peter/mail/台北/日本語", "~peter/mail/&U,BTFw-/&ZeVnLIqe-"],
      ["😀", "&2D3eAA-"],
      ["Plain", "Plain"],
    ];
    for (const [plain, wire] of cases) {
      expect(encodeMutf7(plain)).toBe(wire);
      expect(decodeMutf7(wire)).toBe(plain);
    }
  });
  it("leaves names that are not modified UTF-7 alone", () => {
    expect(looksMutf7("Računi")).toBe(false);
    expect(decodeMutf7("Računi")).toBe("Računi");
    expect(decodeMutf7("A & B")).toBe("A & B");
    // An odd number of bytes is not UTF-16: kept as listed.
    expect(decodeMutf7("x&AQ-y")).toBe("x&AQ-y");
  });
});
