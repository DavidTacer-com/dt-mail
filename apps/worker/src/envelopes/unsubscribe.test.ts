import { describe, expect, it } from "vitest";
import { envelopeRow } from "./parse.js";
import { MAX_UNSUBSCRIBE_URI, parseListUnsubscribe } from "./unsubscribe.js";

describe("parseListUnsubscribe (TASK-061)", () => {
  const ONE_CLICK = ["List-Unsubscribe=One-Click"];

  it("takes the first https and the first mailto URI; one-click only with the exact Post value", () => {
    expect(parseListUnsubscribe(["<mailto:leave@list.test?subject=unsubscribe>, <https://list.test/u/abc?x=1>"], ONE_CLICK)).toEqual({
      url: "https://list.test/u/abc?x=1",
      mailto: "mailto:leave@list.test?subject=unsubscribe",
      oneClick: true,
    });
    expect(parseListUnsubscribe(["<https://a.test/1>", "<https://b.test/2>, <mailto:x@a.test>"], [" list-unsubscribe=one-click "]).url).toBe("https://a.test/1");
    expect(parseListUnsubscribe(["<https://a.test/1>"], []).oneClick).toBe(false);
    expect(parseListUnsubscribe(["<https://a.test/1>"], ["List-Unsubscribe=Yes"]).oneClick).toBe(false);
    expect(parseListUnsubscribe(["<https://a.test/1>"], [...ONE_CLICK, ...ONE_CLICK]).oneClick).toBe(false);
    // One-click without an https URI is nothing to POST to.
    expect(parseListUnsubscribe(["<mailto:x@a.test>"], ONE_CLICK)).toEqual({ url: null, mailto: "mailto:x@a.test", oneClick: false });
  });

  it("never keeps http, other schemes, credentials, controls or overlong URIs; folding whitespace is removed", () => {
    for (const bad of ["<http://a.test/u>", "<javascript:alert(1)>", "<ftp://a.test/u>", "<https://user:pw@a.test/u>", "<https://a.test/\u0000x>", `<https://a.test/${"a".repeat(MAX_UNSUBSCRIBE_URI)}>`, "https://bare.test/u", "<>"]) {
      expect(parseListUnsubscribe([bad], ONE_CLICK), bad).toEqual({ url: null, mailto: null, oneClick: false });
    }
    expect(parseListUnsubscribe(["<https://a.test/very\r\n long>"], []).url).toBe("https://a.test/verylong");
    expect(parseListUnsubscribe([], [])).toEqual({ url: null, mailto: null, oneClick: false });
  });

  it("is read from the envelope fetch's header block", () => {
    const headers = Buffer.from("List-Unsubscribe: <https://list.test/u>,\r\n <mailto:u@list.test>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n\r\n");
    const row = envelopeRow({ uid: 1, seq: 1, envelope: {}, headers } as never);
    expect(row.unsubscribe).toEqual({ url: "https://list.test/u", mailto: "mailto:u@list.test", oneClick: true });
  });
});
