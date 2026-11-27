import { describe, expect, it } from "vitest";
import { publicTheme } from "../auth/auth.controller.js";

describe("publicTheme", () => {
  it("keeps https or same-host logo URLs and safe CSS token values only", () => {
    expect(publicTheme({ logoUrl: "https://a.example/l.svg", tokens: { "color-primary": "#123456", "radius-md": "8px", "shadow-1": "0 1px 2px rgba(0,0,0,0.2)" } })).toEqual({
      logoUrl: "https://a.example/l.svg",
      tokens: { "color-primary": "#123456", "radius-md": "8px", "shadow-1": "0 1px 2px rgba(0,0,0,0.2)" },
    });
    for (const logoUrl of ["http://a.example/l.svg", "javascript:alert(1)", "//evil.example/l.svg", "/\\evil.example/l.svg", "https://a.example/\"onload", "data:image/svg+xml,<svg>", "https://a/x);}*{display:none", "https://u:p@a.example/l.svg", "/a b.svg", 5]) {
      expect(publicTheme({ logoUrl }).logoUrl, String(logoUrl)).toBeNull();
    }
    expect(publicTheme({ logoUrl: "/brand/logo.svg" }).logoUrl).toBe("/brand/logo.svg");
    expect(publicTheme({ logoUrl: "https://A.example/l.svg" }).logoUrl).toBe("https://a.example/l.svg");
    expect(publicTheme({ tokens: { a: "rgb(1,2,3)", b: "a(", c: "a)(", d: "calc(100% - (2px))" } }).tokens).toEqual({ a: "rgb(1,2,3)", d: "calc(100% - (2px))" });
    const bad = publicTheme({ tokens: { "Bad": "x", "x;y": "x", ok: "red; x: url(y)", "bg": "url(https://e.example)", "f": "expression(alert(1))", "q": "'quoted'", "n": 5, "empty": "" } });
    expect(bad.tokens).toEqual({});
    for (const theme of [null, [], "x", { tokens: [] }, { tokens: "x" }]) expect(publicTheme(theme)).toEqual({ logoUrl: null, tokens: {} });
  });
});
