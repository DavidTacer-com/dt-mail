import { describe, expect, it } from "vitest";
import { createTestApp } from "./test-app.test-util.js";

type Operation = { responses: Record<string, { content?: Record<string, { schema?: { $ref?: string } }> }> };

describe("OpenAPI document", () => {
  it("is served and every operation declares a 2xx response and the error schema", async () => {
    const { app, url } = await createTestApp();
    try {
      const res = await fetch(`${url}/api/v1/openapi.json`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const doc = (await res.json()) as { info: { title: string }; paths: Record<string, Record<string, Operation>> };
      expect(doc.info.title).toBe("DT Mail API");
      const operations = Object.entries(doc.paths).flatMap(([path, methods]) => Object.entries(methods).map(([m, op]) => ({ id: `${m} ${path}`, op })));
      expect(operations.length).toBeGreaterThan(0);
      for (const { id, op } of operations) {
        const codes = Object.keys(op.responses);
        expect(codes.some((c) => c.startsWith("2")), `${id} has no 2xx response`).toBe(true);
        const refs = Object.values(op.responses).map((r) => r.content?.["application/json"]?.schema?.$ref);
        expect(refs, `${id} has no error schema`).toContain("#/components/schemas/ApiErrorDto");
      }
    } finally {
      await app.close();
    }
  });
});
