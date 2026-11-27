import { describe, expect, it } from "vitest";
import { createApiClient, isApiError } from "./index.js";

describe("createApiClient", () => {
  it("calls baseUrl + path with the given headers through the given fetch", async () => {
    const seen: Request[] = [];
    const fakeFetch = async (input: Request) => {
      seen.push(input);
      return new Response(JSON.stringify({ status: "ok", service: "api", sha: "x", startedAt: "2026-11-27T00:00:00.000Z" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    const client = createApiClient({ baseUrl: "https://api.example.test/", fetch: fakeFetch, headers: { "x-test": "1" } });
    const { data } = await client.GET("/api/v1/health");
    expect(data?.status).toBe("ok");
    expect(seen[0]?.url).toBe("https://api.example.test/api/v1/health");
    expect(seen[0]?.headers.get("x-test")).toBe("1");
  });
});

describe("isApiError", () => {
  it("recognises only the error format", () => {
    expect(isApiError({ error: { code: "not_found", message: "m", requestId: "r" } })).toBe(true);
    for (const v of [null, "x", {}, { error: "x" }, { error: { code: "x" } }, { status: "ok" }]) expect(isApiError(v)).toBe(false);
  });
});
