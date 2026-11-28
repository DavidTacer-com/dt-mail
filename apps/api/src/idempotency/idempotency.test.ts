import { describe, expect, it } from "vitest";
import { ApiException } from "../common/errors.js";
import { canonicalJson, parseIdempotencyKey, requestHash } from "./idempotency.interceptor.js";

describe("idempotency helpers", () => {
  it("canonical JSON ignores key order and undefined properties", () => {
    expect(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } })).toBe('{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
    expect(canonicalJson(undefined)).toBe("null");
    expect(requestHash("POST", "/r", "/r", { a: 1, b: 2 }).equals(requestHash("POST", "/r", "/r", { b: 2, a: 1 }))).toBe(true);
    expect(requestHash("POST", "/r", "/r", { a: 1 }).equals(requestHash("PUT", "/r", "/r", { a: 1 }))).toBe(false);
    expect(requestHash("POST", "/r", "/r", { a: 1 }).equals(requestHash("POST", "/s", "/s", { a: 1 }))).toBe(false);
    expect(requestHash("POST", "/r", "/r", { a: 1 }).equals(requestHash("POST", "/r", "/r", { a: "1" }))).toBe(false);
    // Same template, other target or query: another request.
    expect(requestHash("POST", "/t/:id", "/t/a", {}).equals(requestHash("POST", "/t/:id", "/t/b", {}))).toBe(false);
    expect(requestHash("POST", "/t", "/t?x=1", {}).equals(requestHash("POST", "/t", "/t?x=2", {}))).toBe(false);
    // Passwords never enter the stored hash (TASK-007b): equal hashes for different passwords, at any depth.
    expect(requestHash("POST", "/m", "/m", { email: "a", password: "one" }).equals(requestHash("POST", "/m", "/m", { email: "a", password: "two" }))).toBe(true);
    expect(requestHash("POST", "/m", "/m", { x: [{ password: "one" }] }).equals(requestHash("POST", "/m", "/m", { x: [{ password: "two" }] }))).toBe(true);
  });

  it("accepts keys of 1 and 255 printable ASCII characters only", () => {
    expect(parseIdempotencyKey("a")).toBe("a");
    expect(parseIdempotencyKey("~".repeat(255))).toHaveLength(255);
    for (const bad of ["", "x".repeat(256), "tab\tkey", "čšž", ["a", "b"]]) {
      expect(() => parseIdempotencyKey(bad)).toThrow(ApiException);
    }
    try {
      parseIdempotencyKey("");
    } catch (error) {
      expect((error as ApiException).details).toEqual([{ field: "Idempotency-Key", issue: "invalid" }]);
    }
  });
});
