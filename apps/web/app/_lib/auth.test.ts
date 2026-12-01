import { describe, expect, it } from "vitest";
import { safeNext } from "./auth";

describe("safeNext", () => {
  it("keeps app paths and rejects everything else", () => {
    expect(safeNext("/mail/sent")).toBe("/mail/sent");
    for (const bad of [null, "", "https://evil.test", "//evil.test", "/mail/../x", "/sign-in", "/mail/inbox?x=1", "/mail/bogus"]) {
      expect(safeNext(bad)).toBe("/mail/inbox");
    }
  });

  it("keeps the consent page of an authorization request, and nothing that only looks like it", () => {
    const r = "a".repeat(43);
    expect(safeNext(`/oauth/consent?r=${r}`)).toBe(`/oauth/consent?r=${r}`);
    for (const bad of [`/oauth/consent?r=${r}&x=1`, `/oauth/consent?r=${r.slice(1)}`, `//evil.test/oauth/consent?r=${r}`, `/oauth/consent?r=${r}#x`, "/oauth/consent"]) {
      expect(safeNext(bad)).toBe("/mail/inbox");
    }
  });
});
