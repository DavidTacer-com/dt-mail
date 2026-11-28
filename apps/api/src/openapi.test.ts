import { Body, Controller, Post } from "@nestjs/common";
import { ApiCreatedResponse, ApiProperty } from "@nestjs/swagger";
import { describe, expect, it } from "vitest";
import { ApiAuth } from "./auth/auth.guard.js";
import { Public } from "./auth/principal.js";
import { ApiErrors } from "./common/errors.js";
import { createTestApp } from "./test-app.test-util.js";

type Operation = {
  responses: Record<string, { content?: Record<string, { schema?: { $ref?: string } }> }>;
  security?: Record<string, string[]>[];
  parameters?: { name: string; in: string }[];
};
type Doc = { info: { title: string }; paths: Record<string, Record<string, Operation>> };

/** Operations that need no principal (@Public()). Every other operation must declare its security. */
const PUBLIC_OPERATIONS = ["get /api/v1/health", "post /api/v1/auth/sign-in", "post /api/v1/auth/token", "post /api/v1/auth/refresh", "get /api/v1/img/{token}", "get /api/v1/attachments/{id}/content"];

class ProbeDto {
  @ApiProperty({ type: String }) name!: string;
}

@Public()
@Controller("test-public-mutation")
class PublicMutationProbeController {
  @Post()
  @ApiCreatedResponse({ type: ProbeDto })
  @ApiErrors()
  create(@Body() body: ProbeDto) {
    return body;
  }
}

@ApiAuth()
@Controller("test-mutation")
class MutationProbeController {
  @Post()
  @ApiCreatedResponse({ type: ProbeDto })
  @ApiErrors()
  create(@Body() body: ProbeDto) {
    return body;
  }
}

describe("OpenAPI document", () => {
  it("is served and every operation declares a 2xx response and the error schema", async () => {
    const { app, url } = await createTestApp();
    try {
      const res = await fetch(`${url}/api/v1/openapi.json`);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      const doc = (await res.json()) as Doc;
      expect(doc.info.title).toBe("DT Mail API");
      const operations = Object.entries(doc.paths).flatMap(([path, methods]) => Object.entries(methods).map(([m, op]) => ({ id: `${m} ${path}`, op })));
      expect(operations.length).toBeGreaterThan(0);
      for (const { id, op } of operations) {
        const codes = Object.keys(op.responses);
        expect(codes.some((c) => c.startsWith("2")), `${id} has no 2xx response`).toBe(true);
        const refs = Object.values(op.responses).map((r) => r.content?.["application/json"]?.schema?.$ref);
        expect(refs, `${id} has no error schema`).toContain("#/components/schemas/ApiErrorDto");
        if (!PUBLIC_OPERATIONS.includes(id)) expect(op.security, `${id} declares no security`).toEqual([{ cookie: [] }, { bearer: [] }]);
      }
      expect(operations.map((o) => o.id)).toContain("get /api/v1/sync");
    } finally {
      await app.close();
    }
  });

  it("declares Idempotency-Key and its errors on every authenticated mutating operation", async () => {
    const { app, url } = await createTestApp({ controllers: [MutationProbeController, PublicMutationProbeController] });
    try {
      const doc = (await (await fetch(`${url}/api/v1/openapi.json`)).json()) as Doc;
      const op = doc.paths["/api/v1/test-mutation"]!.post!;
      expect(op.parameters).toContainEqual(expect.objectContaining({ name: "Idempotency-Key", in: "header" }));
      expect(Object.keys(op.responses)).toEqual(expect.arrayContaining(["201", "400", "409", "422"]));
      // Public operations ignore the header, so the document does not promise it.
      const open = doc.paths["/api/v1/test-public-mutation"]!.post!;
      expect(open.parameters?.map((p) => p.name) ?? []).not.toContain("Idempotency-Key");
      expect(Object.keys(open.responses)).not.toContain("422");
      expect(doc.paths["/api/v1/sync"]!.get!.parameters?.map((p) => p.name)).not.toContain("Idempotency-Key");
    } finally {
      await app.close();
    }
  });
});
