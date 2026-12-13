import { describe, expect, it } from "vitest";
import { MAILTO_SUBJECT_MAX, parseUnsubscribeMailto } from "./mailto.js";

describe("parseUnsubscribeMailto (TASK-061)", () => {
  it("takes the first address, subject and body; defaults to 'unsubscribe'", () => {
    expect(parseUnsubscribeMailto("mailto:Leave@List.test?subject=Stop%20please&body=remove%20me")).toEqual({ address: "leave@list.test", subject: "Stop please", body: "remove me" });
    expect(parseUnsubscribeMailto("MAILTO:a@list.test,b@list.test")).toEqual({ address: "a@list.test", subject: "unsubscribe", body: "unsubscribe" });
  });

  it("ignores every other field, so a header cannot add recipients or headers", () => {
    const got = parseUnsubscribeMailto("mailto:a@list.test?cc=victim@x.test&bcc=v2@x.test&to=v3@x.test&in-reply-to=%3Cx%3E&subject=s");
    expect(got).toEqual({ address: "a@list.test", subject: "s", body: "unsubscribe" });
  });

  it("removes line breaks (no header injection) and caps the length", () => {
    expect(parseUnsubscribeMailto("mailto:a@list.test?subject=x%0d%0aBcc:%20v@x.test")!.subject).toBe("x Bcc: v@x.test");
    expect(parseUnsubscribeMailto(`mailto:a@list.test?subject=${"s".repeat(500)}`)!.subject).toHaveLength(MAILTO_SUBJECT_MAX);
  });

  it("refuses anything that is not one plain address", () => {
    for (const bad of ["https://a.test", "mailto:", "mailto:?subject=x", "mailto:not-an-address", "mailto:%22a%0d%0ab%22@x.test", "mailto:a@b", "mailto:%E0%A4%A", "mailto:a%20b@x.test"]) {
      expect(parseUnsubscribeMailto(bad), bad).toBeNull();
    }
  });
});
