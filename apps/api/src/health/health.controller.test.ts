import "reflect-metadata";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppModule } from "../app.module.js";
import { API_PREFIX } from "../prefix.js";

describe("GET /api/v1/health", () => {
  let app: INestApplication;
  let baseUrl: string;

  beforeAll(async () => {
    process.env.DT_GIT_SHA = "0123456789abcdef0123456789abcdef01234567";
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix(API_PREFIX);
    await app.listen(0, "127.0.0.1");
    baseUrl = await app.getUrl();
  });

  afterAll(async () => {
    delete process.env.DT_GIT_SHA;
    await app.close();
  });

  it("answers 200 with the health shape, the image SHA and no caching", async () => {
    const res = await fetch(`${baseUrl}/api/v1/health`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      status: "ok",
      service: "api",
      sha: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(Number.isNaN(Date.parse(String(body.startedAt)))).toBe(false);
  });

  it("is only under the /api/v1 prefix", async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(404);
  });
});
