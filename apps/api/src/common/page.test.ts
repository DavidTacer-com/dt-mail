import { Controller, Get, Query } from "@nestjs/common";
import { ApiProperty } from "@nestjs/swagger";
import type { INestApplication } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Public } from "../auth/principal.js";
import { createTestApp } from "../test-app.test-util.js";
import { cursorField, decodeCursor } from "./cursor.js";
import { ApiErrors } from "./errors.js";
import { ApiPage, PageQueryDto, toPage } from "./page.js";

class ItemDto {
  @ApiProperty({ type: Number }) n!: number;
}

@Public()
@Controller("test-page")
class PageProbeController {
  @Get()
  @ApiPage(ItemDto)
  @ApiErrors("validation_failed")
  list(@Query() query: PageQueryDto) {
    return { limit: query.limit, cursor: query.cursor ?? null };
  }
}

let app: INestApplication;
let url: string;
beforeAll(async () => {
  ({ app, url } = await createTestApp({ controllers: [PageProbeController] }));
});
afterAll(async () => {
  await app.close();
});

const get = async (qs: string) => {
  const res = await fetch(`${url}/api/v1/test-page${qs}`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

describe("PageQueryDto", () => {
  it("defaults limit to 50 and accepts 1 and 100", async () => {
    expect(await get("")).toEqual({ status: 200, body: { limit: 50, cursor: null } });
    expect((await get("?limit=1")).body).toMatchObject({ limit: 1 });
    expect((await get("?limit=100")).body).toMatchObject({ limit: 100 });
  });

  it("rejects limit 0, 101 and non-integers with details", async () => {
    for (const [qs, issue] of [
      ["?limit=0", "min"],
      ["?limit=101", "max"],
      ["?limit=1.5", "is_int"],
    ] as const) {
      const res = await get(qs);
      expect(res.status, qs).toBe(400);
      expect(res.body, qs).toMatchObject({ error: { code: "validation_failed", details: [{ field: "limit", issue }] } });
    }
  });

  it("accepts a 512-character cursor and rejects 513", async () => {
    expect((await get(`?cursor=${"a".repeat(512)}`)).status).toBe(200);
    expect(await get(`?cursor=${"a".repeat(513)}`)).toMatchObject({
      status: 400,
      body: { error: { details: [{ field: "cursor", issue: "max_length" }] } },
    });
  });

  it("is declared as { items, nextCursor } in the document", async () => {
    const doc = (await (await fetch(`${url}/api/v1/openapi.json`)).json()) as {
      paths: Record<string, { get: { responses: Record<string, { content: { "application/json": { schema: unknown } } }> } }>;
    };
    expect(doc.paths["/api/v1/test-page"]!.get.responses["200"]!.content["application/json"].schema).toEqual({
      type: "object",
      required: ["items", "nextCursor"],
      properties: { items: { type: "array", items: { $ref: "#/components/schemas/ItemDto" } }, nextCursor: { type: "string", nullable: true } },
    });
  });
});

describe("toPage", () => {
  const rows = (count: number) => Array.from({ length: count }, (_, i) => ({ id: String(i + 1) }));
  const page = (count: number, limit: number) => toPage(rows(count), limit, (r) => ({ seq: r.id }), (r) => r.id);

  it("has a next cursor only when the extra row was fetched", () => {
    expect(page(0, 3)).toEqual({ items: [], nextCursor: null });
    expect(page(2, 3)).toEqual({ items: ["1", "2"], nextCursor: null });
    expect(page(3, 3)).toEqual({ items: ["1", "2", "3"], nextCursor: null });
    const more = page(4, 3);
    expect(more.items).toEqual(["1", "2", "3"]);
    expect(decodeCursor(more.nextCursor!, { seq: cursorField.bigint })).toEqual({ seq: "3" });
  });
});
