import { describe, expect, it } from "vitest";
import { forwardedContent, forwardSubject, referencedCids, timeZoneOr } from "./forward.js";

describe("forwardSubject", () => {
  it.each([
    ["Plan", "Fwd: Plan"],
    ["Re: Plan", "Fwd: Plan"],
    ["RE: Odg: Plan", "Fwd: Plan"],
    ["Fwd: Plan", "Fwd: Plan"],
    ["FW: Plan", "FW: Plan"],
    ["fwd:Plan", "fwd:Plan"],
    ["Posl.: Plan", "Posl.: Plan"],
    ["WG: Plan", "WG: Plan"],
    ["  Plan  ", "Fwd: Plan"],
    ["", "Fwd:"],
  ])("%j → %j", (input, want) => expect(forwardSubject(input)).toBe(want));
  it("null subject", () => expect(forwardSubject(null)).toBe("Fwd:"));
});

describe("forwardedContent", () => {
  const src = {
    from: [{ name: "Ana <x>", address: "ana@fixture.example" }],
    to: [{ name: null, address: "me@fixture.example" }, { name: "Bor", address: "bor@fixture.example" }],
    cc: [],
    subject: "Plan & <b>",
    date: new Date("2026-07-01T10:00:00Z"),
    html: "<p>Hi</p>",
    text: null,
  };
  it("escapes the header values; the HTML original stays as it was; summer time in Ljubljana", () => {
    const out = forwardedContent(src, "sl", "Europe/Ljubljana");
    expect(out.html).toContain("Od: Ana &lt;x&gt; &lt;ana@fixture.example&gt;<br>");
    expect(out.html).toContain("Zadeva: Plan &amp; &lt;b&gt;<br>");
    expect(out.html).toContain("Za: me@fixture.example, Bor &lt;bor@fixture.example&gt;");
    expect(out.html).toMatch(/Datum: sreda, 1\. julij 2026,? (ob )?12:00/);
    expect(out.html).not.toContain("Kp:");
    expect(out.html.endsWith('<div class="dt-forwarded"><p>Hi</p></div></div>')).toBe(true);
    // No stored text: the text part comes from the HTML.
    expect(out.text.split("\n").at(-1)).toBe("Hi");
    expect(out.text.split("\n")[0]).toBe("---------- Posredovano sporočilo ----------");
  });
  it("falls back to the text part when the HTML shows nothing; keeps images-only HTML", () => {
    const empty = forwardedContent({ ...src, html: "<div> </div>", text: "Prosim za potrditev." }, "sl", "UTC");
    expect(empty.html).toContain('style="white-space: pre-wrap">Prosim za potrditev.</div>');
    const img = forwardedContent({ ...src, html: '<p><img data-dt-src="x"></p>', text: "x" }, "sl", "UTC");
    expect(img.html).toContain("<img");
    });
  it("a text original is escaped and keeps its line breaks", () => {
    const out = forwardedContent({ ...src, html: null, text: "a < b\n\nc" }, "en", "UTC");
    expect(out.html).toContain('<div class="dt-forwarded" style="white-space: pre-wrap">a &lt; b\n\nc</div>');
    expect(out.text.endsWith("Subject: Plan & <b>\nTo: me@fixture.example, Bor <bor@fixture.example>\n\na < b\n\nc")).toBe(true);
  });
});

describe("referencedCids / timeZoneOr", () => {
  it("finds cid: sources, case-insensitively, decoded", () => {
    expect([...referencedCids('<img src="cid:Logo@X"><img src=cid:a%40b><img data-dt-src="cid:no">')]).toEqual(["logo@x", "a@b"]);
    expect(referencedCids(null).size).toBe(0);
  });
  it("unknown zones fall back", () => {
    expect(timeZoneOr("Mars/Olympus")).toBe("Europe/Ljubljana");
    expect(timeZoneOr(undefined)).toBe("Europe/Ljubljana");
    expect(timeZoneOr("America/New_York")).toBe("America/New_York");
  });
});
