import { BadRequestException, Body, Controller, ForbiddenException, HttpException, NotFoundException, Post, ServiceUnavailableException, type INestApplication } from "@nestjs/common";
import { ApiProperty } from "@nestjs/swagger";
import { IsInt, IsString, Max, Min, ValidateNested } from "class-validator";
import { Type } from "class-transformer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Public } from "../auth/principal.js";
import { createTestApp } from "../test-app.test-util.js";
import { toErrorBody } from "./error.filter.js";
import { ApiException } from "./errors.js";
import { chooseRequestId } from "./request-id.js";

const RID = "11111111-2222-4333-8444-555555555555";

describe("toErrorBody", () => {
  it.each([
    [new BadRequestException("x"), 400, "validation_failed"],
    [new HttpException("x", 401), 401, "unauthenticated"],
    [new ForbiddenException(), 403, "forbidden"],
    [new NotFoundException(), 404, "not_found"],
    [new HttpException("x", 405), 404, "not_found"],
    [new HttpException("x", 409), 409, "conflict"],
    [new HttpException("x", 429), 429, "rate_limited"],
    [new HttpException("x", 418), 400, "validation_failed"],
    [new ServiceUnavailableException("db down at 10.0.0.1"), 503, "unavailable"],
    [new ApiException("idempotency_key_reuse", "reused"), 422, "idempotency_key_reuse"],
  ])("maps %s to %i %s", (exception, status, code) => {
    const out = toErrorBody(exception, RID);
    expect(out.status).toBe(status);
    expect(out.body.error).toMatchObject({ code, requestId: RID });
  });

  it("hides the message of unknown errors and 5xx", () => {
    for (const e of [new Error("password=hunter2"), "boom", new HttpException("secret detail", 502)]) {
      expect(toErrorBody(e, RID)).toEqual({ status: 500, body: { error: { code: "internal", message: "Internal error", requestId: RID } } });
    }
    expect(toErrorBody(new ServiceUnavailableException("db down at 10.0.0.1"), RID).body.error.message).toBe("Service unavailable");
  });

  it("keeps details of an ApiException", () => {
    const out = toErrorBody(new ApiException("validation_failed", "bad", [{ field: "a", issue: "b" }]), RID);
    expect(out.body.error.details).toEqual([{ field: "a", issue: "b" }]);
  });
});

describe("chooseRequestId", () => {
  it("accepts a UUID, otherwise creates one", () => {
    expect(chooseRequestId(RID.toUpperCase())).toBe(RID);
    for (const bad of [undefined, "", "not-a-uuid", `${RID}x`, "<script>"]) {
      const id = chooseRequestId(bad);
      expect(id).not.toBe(bad);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});

class Inner {
  @ApiProperty({ type: Number }) @IsInt() @Min(1) @Max(10) n!: number;
}
class ProbeBody {
  @ApiProperty({ type: String }) @IsString() name!: string;
  @ApiProperty({ type: () => Inner }) @ValidateNested() @Type(() => Inner) inner!: Inner;
}
@Public()
@Controller("probe")
class ProbeController {
  @Post()
  create(@Body() body: ProbeBody): { name: string } {
    return { name: body.name };
  }
}

describe("validation and error responses over HTTP", () => {
  let app: INestApplication;
  let url: string;
  beforeAll(async () => {
    ({ app, url } = await createTestApp({ controllers: [ProbeController] }));
  });
  afterAll(async () => {
    await app.close();
  });
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(`${url}/api/v1/probe`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });

  it("accepts a valid body", async () => {
    const res = await post({ name: "a", inner: { n: 10 } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ name: "a" });
  });

  it("rejects unknown properties with details and the request id", async () => {
    const res = await post({ name: "a", inner: { n: 1 }, admin: true }, { "x-request-id": RID });
    expect(res.status).toBe(400);
    expect(res.headers.get("x-request-id")).toBe(RID);
    expect(await res.json()).toEqual({
      error: { code: "validation_failed", message: "Request validation failed", requestId: RID, details: [{ field: "admin", issue: "unknown_property" }] },
    });
  });

  it("reports nested and boundary violations by field", async () => {
    const res = await post({ name: 5, inner: { n: 11 } });
    const body = (await res.json()) as { error: { details: unknown[] } };
    expect(body.error.details).toEqual([
      { field: "name", issue: "is_string" },
      { field: "inner.n", issue: "max" },
    ]);
    const zero = (await (await post({ name: "a", inner: { n: 0 } })).json()) as { error: { details: unknown[] } };
    expect(zero.error.details).toEqual([{ field: "inner.n", issue: "min" }]);
  });

  it("answers malformed JSON with validation_failed, a fixed message and a fresh request id", async () => {
    const res = await fetch(`${url}/api/v1/probe`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"secretMarker": [1,}' });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain("secretMarker");
    const body = JSON.parse(text) as { error: { code: string; message: string; requestId: string } };
    expect(body.error).toMatchObject({ code: "validation_failed", message: "Malformed request" });
    expect(body.error.requestId).toBe(res.headers.get("x-request-id"));
  });
});
