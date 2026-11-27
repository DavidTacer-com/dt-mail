import { describe, expect, it } from "vitest";
import { ApiException } from "./errors.js";
import { cursorField, decodeCursor, encodeCursor } from "./cursor.js";

const SHAPE = { seq: cursorField.bigint } as const;
const b64 = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");

function rejects(cursor: string, shape: Parameters<typeof decodeCursor>[1] = SHAPE) {
  try {
    decodeCursor(cursor, shape);
  } catch (error) {
    expect(error).toBeInstanceOf(ApiException);
    expect((error as ApiException).code).toBe("validation_failed");
    expect((error as ApiException).details).toEqual([{ field: "cursor", issue: "invalid" }]);
    return;
  }
  throw new Error(`cursor ${cursor} was accepted`);
}

describe("cursor codec", () => {
  it("round-trips a position", () => {
    const cursor = encodeCursor({ seq: "9007199254740993" });
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(cursor, SHAPE)).toEqual({ seq: "9007199254740993" });
    const multi = { at: "2026-11-27T10:00:00.000Z", id: "0b4f7c1e-8d3a-4c55-9a1e-2f6b7d8e9a01" };
    expect(decodeCursor(encodeCursor(multi), { at: cursorField.timestamp, id: cursorField.uuid })).toEqual(multi);
  });

  it("rejects input that is not base64url, not JSON or not an object", () => {
    rejects("");
    rejects("eyJ2IjoxLCJzZXEiOiIxIn0="); // padding is not base64url
    rejects("a+b/");
    rejects(b64("not json"));
    rejects(b64([1]));
    rejects(b64("null"));
  });

  it("rejects a wrong version or a wrong shape", () => {
    rejects(b64({ v: 2, seq: "1" }));
    rejects(b64({ seq: "1" }));
    rejects(b64({ v: "1", seq: "1" }));
    rejects(b64({ v: 1 }));
    rejects(b64({ v: 1, seq: "1", extra: 1 }));
    rejects(b64({ v: 1, other: "1" }));
    rejects(b64({ v: 1, seq: 1 }));
    rejects(b64({ v: 1, seq: "-1" }));
    rejects(b64({ v: 1, seq: "01" }));
    rejects(b64({ v: 1, seq: "1".repeat(20) }));
    rejects(b64({ v: 1, seq: "9223372036854775808" })); // int8 max + 1 (would be a 500 in SQL)
    expect(decodeCursor(b64({ v: 1, seq: "9223372036854775807" }), SHAPE)).toEqual({ seq: "9223372036854775807" });
    rejects(b64({ v: 1, toString: "1" }), { toString: cursorField.bigint, seq: cursorField.bigint });
    rejects(b64({ v: 1, at: "2026-13-45T10:00:00.000Z" }), { at: cursorField.timestamp });
    rejects(b64({ v: 1, id: "not-a-uuid" }), { id: cursorField.uuid });
  });

  it("accepts 512 characters and rejects 513", () => {
    const at512 = b64({ v: 1, seq: "1", pad: "x".repeat(358) });
    expect(at512).toHaveLength(512);
    expect(decodeCursor(at512, { seq: cursorField.bigint, pad: (v) => typeof v === "string" })).toMatchObject({ seq: "1" });
    rejects(`${at512}A`, { seq: cursorField.bigint, pad: (v) => typeof v === "string" });
  });
});
