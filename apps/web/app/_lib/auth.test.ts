import { describe, expect, it } from "vitest";
import { safeNext } from "./auth";

describe("safeNext", () => {
  it("keeps app paths and rejects everything else", () => {
    expect(safeNext("/mail/sent")).toBe("/mail/sent");
    for (const bad of [null, "", "https://evil.test", "//evil.test", "/mail/../x", "/sign-in", "/mail/inbox?x=1", "/mail/bogus"]) {
      expect(safeNext(bad)).toBe("/mail/inbox");
    }
  });
});
