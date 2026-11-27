import { describe, expect, it } from "vitest";
import { ipKey } from "./rate-limit.js";
import { cookieValues, csrfMatches, csrfTokenOf } from "./tokens.js";

describe("ipKey", () => {
  it("keeps IPv4, unwraps IPv4-mapped IPv6, groups IPv6 by /64", () => {
    expect(ipKey("203.0.113.7")).toBe("203.0.113.7");
    expect(ipKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(ipKey("2001:db8:abcd:12::1")).toBe("2001:db8:abcd:12::/64");
    expect(ipKey("2001:0db8:abcd:0012:ffff:ffff:ffff:ffff")).toBe("2001:db8:abcd:12::/64");
    expect(ipKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(ipKey("::1")).toBe("0:0:0:0::/64");
    expect(ipKey("unknown")).toBe("unknown");
  });
});

describe("cookies and CSRF", () => {
  it("cookieValues returns every value of the name, in order", () => {
    expect(cookieValues("a=1; __Host-dt_session=x; b=2; __Host-dt_session=y", "__Host-dt_session")).toEqual(["x", "y"]);
    expect(cookieValues(undefined, "a")).toEqual([]);
    expect(cookieValues("xa=1", "a")).toEqual([]);
  });
  it("CSRF token matches only its session", () => {
    expect(csrfMatches("s1", csrfTokenOf("s1"))).toBe(true);
    expect(csrfMatches("s1", csrfTokenOf("s2"))).toBe(false);
    expect(csrfMatches("s1", undefined)).toBe(false);
    expect(csrfMatches("s1", [csrfTokenOf("s1")])).toBe(false);
  });
});
