import { afterEach, describe, expect, it } from "vitest";
import { GET } from "./route";

afterEach(() => {
  delete process.env.DT_GIT_SHA;
});

describe("GET /healthz (web)", () => {
  it("returns the health shape with the image SHA and no caching", async () => {
    process.env.DT_GIT_SHA = "0123456789abcdef0123456789abcdef01234567";
    const res = GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toMatchObject({
      status: "ok",
      service: "web",
      sha: "0123456789abcdef0123456789abcdef01234567",
    });
  });

  it("reports 'local' outside an image", async () => {
    expect(((await GET().json()) as { sha: string }).sha).toBe("local");
  });
});
