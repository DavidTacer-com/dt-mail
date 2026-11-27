import type { INestApplication } from "@nestjs/common";
import { afterEach, describe, expect, it } from "vitest";
import { asPrincipal, createTestApp, headerPrincipal } from "../test-app.test-util.js";

let app: INestApplication | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe("AuthGuard", () => {
  it("answers 401 unauthenticated on a protected route with the real principal source (no sign-in before TASK-007)", async () => {
    const t = await createTestApp();
    app = t.app;
    // Even a request that names a principal the test source would accept is refused by the real source.
    const res = await fetch(`${t.url}/api/v1/sync`, { headers: asPrincipal({ tenantId: "t", userId: "u" }) });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: "unauthenticated", message: "Authentication required" } });
  });

  it("answers 401 before validating input", async () => {
    const t = await createTestApp({ principal: headerPrincipal });
    app = t.app;
    const res = await fetch(`${t.url}/api/v1/sync?limit=0`);
    expect(res.status).toBe(401);
  });

  it("lets public routes through without a principal", async () => {
    const t = await createTestApp();
    app = t.app;
    expect((await fetch(`${t.url}/api/v1/health`)).status).toBe(200);
  });
});
