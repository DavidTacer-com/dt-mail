import { describe, expect, it } from "vitest";
import { healthReport } from "./health.js";

const startedAt = new Date("2026-11-25T12:00:00.000Z");
const sha = "0123456789abcdef0123456789abcdef01234567";

describe("healthReport", () => {
  it("returns the shared shape with the image SHA", () => {
    expect(healthReport("api", sha, startedAt)).toEqual({
      status: "ok",
      service: "api",
      sha,
      startedAt: "2026-11-25T12:00:00.000Z",
    });
  });

  it.each([undefined, "", "   "])("falls back to 'local' when the SHA is %j", (value) => {
    expect(healthReport("worker", value, startedAt).sha).toBe("local");
  });

  it("trims surrounding whitespace from the SHA", () => {
    expect(healthReport("web", ` ${sha}\n`, startedAt).sha).toBe(sha);
  });

  it("adds checks and reports degraded when one fails", () => {
    expect(healthReport("api", "x", startedAt, { db: "ok" })).toMatchObject({ status: "ok", checks: { db: "ok" } });
    expect(healthReport("api", "x", startedAt, { db: "fail" })).toMatchObject({ status: "degraded", checks: { db: "fail" } });
    expect(healthReport("api", "x", startedAt)).not.toHaveProperty("checks");
  });
});
