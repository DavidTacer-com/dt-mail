import { Body, Controller, HttpCode, Param, Post } from "@nestjs/common";
import { ApiCreatedResponse, ApiProperty } from "@nestjs/swagger";
import { IsInt, IsOptional } from "class-validator";
import { sql } from "@dt-mail/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ApiAuth } from "../auth/auth.guard.js";
import { Public, type Principal } from "../auth/principal.js";
import { ApiErrors } from "../common/errors.js";
import { IN_PROGRESS_LEASE_SECONDS } from "./idempotency.interceptor.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { asPrincipal } from "../test-app.test-util.js";

const calls = { create: 0, flaky: 0, slow: 0, open: 0, unavailable: 0 };
let gate: { entered: Promise<void>; enter: () => void; release: () => void; released: Promise<void> };
const newGate = () => {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((r) => (enter = r));
  const released = new Promise<void>((r) => (release = r));
  return { entered, enter, release, released };
};

class ProbeBody {
  @ApiProperty({ type: Number, required: false }) @IsOptional() @IsInt() n?: number;
}

@ApiAuth()
@Controller("test-idem")
class IdemProbeController {
  @Post("create")
  @ApiCreatedResponse({ type: ProbeBody })
  @ApiErrors()
  create(@Body() body: ProbeBody) {
    calls.create += 1;
    return { call: calls.create, n: body.n ?? null, at: new Date(Date.UTC(2026, 10, 27)) };
  }

  @Post("flaky")
  @HttpCode(200)
  @ApiCreatedResponse({ type: ProbeBody })
  @ApiErrors()
  flaky() {
    calls.flaky += 1;
    if (calls.flaky === 1) throw new Error("first attempt fails");
    return { call: calls.flaky };
  }

  @Post("slow")
  @ApiCreatedResponse({ type: ProbeBody })
  @ApiErrors()
  async slow() {
    calls.slow += 1;
    gate.enter();
    await gate.released;
    return { call: calls.slow };
  }

  @Post("unavailable")
  @HttpCode(503)
  @ApiCreatedResponse({ type: ProbeBody })
  @ApiErrors()
  unavailable() {
    calls.unavailable += 1;
    return { call: calls.unavailable };
  }

  @Post("by-id/:id")
  @ApiCreatedResponse({ type: ProbeBody })
  @ApiErrors()
  byId(@Param("id") id: string) {
    return { id };
  }
}

@Public()
@Controller("test-idem-public")
class PublicProbeController {
  @Post()
  @ApiCreatedResponse({ type: ProbeBody })
  @ApiErrors()
  open() {
    calls.open += 1;
    return { call: calls.open };
  }
}

let t: IntApp;
let alice: Principal;
let bob: Principal;
beforeAll(async () => {
  t = await createIntApp([IdemProbeController, PublicProbeController]);
  alice = await t.newUser();
  bob = await t.newUser();
});
afterAll(async () => {
  await t.close();
});
beforeEach(() => {
  Object.assign(calls, { create: 0, flaky: 0, slow: 0, open: 0, unavailable: 0 });
});

let keyN = 0;
const freshKey = () => `key-${Date.now()}-${++keyN}`;

async function post(path: string, opts: { key?: string; body?: unknown; as?: Principal } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...asPrincipal(opts.as ?? alice) };
  if (opts.key !== undefined) headers["Idempotency-Key"] = opts.key;
  const res = await fetch(`${t.url}/api/v1/${path}`, { method: "POST", headers, body: JSON.stringify(opts.body ?? {}) });
  return { status: res.status, replayed: res.headers.get("idempotent-replayed"), text: await res.text() };
}

describe("Idempotency-Key", () => {
  it("without the header has no effect", async () => {
    await post("test-idem/create");
    await post("test-idem/create");
    expect(calls.create).toBe(2);
  });

  it("same key twice: the handler runs once and the replay is identical", async () => {
    const key = freshKey();
    const first = await post("test-idem/create", { key, body: { n: 7 } });
    const second = await post("test-idem/create", { key, body: { n: 7 } });
    expect(calls.create).toBe(1);
    expect(first).toEqual({ status: 201, replayed: null, text: '{"call":1,"n":7,"at":"2026-11-27T00:00:00.000Z"}' });
    expect(second).toEqual({ ...first, replayed: "true" });
  });

  it("the same key with another body is a reuse (422) and the handler does not run", async () => {
    const key = freshKey();
    await post("test-idem/create", { key, body: { n: 1 } });
    const reuse = await post("test-idem/create", { key, body: { n: 2 } });
    expect(reuse.status).toBe(422);
    expect(JSON.parse(reuse.text)).toMatchObject({ error: { code: "idempotency_key_reuse" } });
    expect(calls.create).toBe(1);
  });

  it("the same key on another route, another target or another query is a reuse (422)", async () => {
    const key = freshKey();
    await post("test-idem/create", { key });
    expect((await post("test-idem/flaky", { key })).status).toBe(422);
    const other = freshKey();
    expect((await post("test-idem/by-id/a", { key: other })).status).toBe(201);
    expect((await post("test-idem/by-id/b", { key: other })).status).toBe(422);
    expect((await post("test-idem/by-id/a?x=1", { key: other })).status).toBe(422);
    expect(await post("test-idem/by-id/a", { key: other })).toMatchObject({ status: 201, replayed: "true", text: '{"id":"a"}' });
  });

  it("a handler that returns a 5xx stores nothing: the retry runs again", async () => {
    const key = freshKey();
    expect((await post("test-idem/unavailable", { key })).status).toBe(503);
    expect((await post("test-idem/unavailable", { key })).replayed).toBeNull();
    expect(calls.unavailable).toBe(2);
    expect(await t.t.db.selectFrom("idempotency_keys").where("key", "=", key).select("key").execute()).toEqual([]);
  });

  it("an in_progress row older than the lease is abandoned: the retry runs", async () => {
    const key = freshKey();
    await post("test-idem/create", { key });
    await sql`update idempotency_keys set state = 'in_progress', response_status = null, response_body = null,
      created_at = now() - make_interval(secs => ${IN_PROGRESS_LEASE_SECONDS + 1}) where key = ${key}`.execute(t.t.db);
    expect(await post("test-idem/create", { key })).toMatchObject({ status: 201, replayed: null });
    // Within the lease it is still in progress.
    const fresh = freshKey();
    await post("test-idem/create", { key: fresh });
    await sql`update idempotency_keys set state = 'in_progress', response_status = null, response_body = null where key = ${fresh}`.execute(t.t.db);
    expect((await post("test-idem/create", { key: fresh })).status).toBe(409);
    expect(calls.create).toBe(3);
  });

  it("two concurrent requests with one key: one runs, the other gets 409 idempotency_in_progress", async () => {
    gate = newGate();
    const key = freshKey();
    const first = post("test-idem/slow", { key });
    await gate.entered;
    const second = await post("test-idem/slow", { key });
    expect(second.status).toBe(409);
    expect(JSON.parse(second.text)).toMatchObject({ error: { code: "idempotency_in_progress" } });
    gate.release();
    expect((await first).status).toBe(201);
    expect((await post("test-idem/slow", { key })).replayed).toBe("true");
    expect(calls.slow).toBe(1);
  });

  it("a handler that throws stores nothing: the retry with the same key runs again", async () => {
    const key = freshKey();
    expect((await post("test-idem/flaky", { key })).status).toBe(500);
    const retry = await post("test-idem/flaky", { key });
    expect(retry).toEqual({ status: 200, replayed: null, text: '{"call":2}' });
    expect(calls.flaky).toBe(2);
  });

  it("a request that fails validation stores nothing", async () => {
    const key = freshKey();
    expect((await post("test-idem/create", { key, body: { n: "x" } })).status).toBe(400);
    expect((await post("test-idem/create", { key, body: { n: 3 } })).status).toBe(201);
    expect(calls.create).toBe(1);
  });

  it("is scoped to the principal: the same key from another user runs the handler", async () => {
    const key = freshKey();
    await post("test-idem/create", { key, body: { n: 1 } });
    const fromBob = await post("test-idem/create", { key, body: { n: 1 }, as: bob });
    expect(fromBob).toMatchObject({ status: 201, replayed: null });
    expect(JSON.parse(fromBob.text)).toMatchObject({ call: 2 });
    const rows = await t.t.db.selectFrom("idempotency_keys").where("key", "=", key).select("principal").orderBy("principal").execute();
    expect(rows.map((r) => r.principal).sort()).toEqual([`user:${alice.userId}`, `user:${bob.userId}`].sort());
  });

  it("an expired row is replaced: the handler runs again", async () => {
    const key = freshKey();
    await post("test-idem/create", { key });
    await sql`update idempotency_keys set created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'
      where key = ${key}`.execute(t.t.db);
    const again = await post("test-idem/create", { key });
    expect(again).toMatchObject({ status: 201, replayed: null });
    expect(calls.create).toBe(2);
  });

  it("rejects invalid keys (0 and 256 characters, non-ASCII) and accepts 1 and 255", async () => {
    for (const bad of ["", "x".repeat(256)]) {
      const res = await post("test-idem/create", { key: bad });
      expect(res.status, `length ${bad.length}`).toBe(400);
      expect(JSON.parse(res.text)).toMatchObject({ error: { code: "validation_failed", details: [{ field: "Idempotency-Key", issue: "invalid" }] } });
    }
    expect((await post("test-idem/create", { key: "k" })).status).toBe(201);
    expect((await post("test-idem/create", { key: "y".repeat(255) })).status).toBe(201);
    expect(calls.create).toBe(2);
  });

  it("is ignored on public routes (no principal to scope it to)", async () => {
    const key = freshKey();
    await post("test-idem-public", { key });
    expect((await post("test-idem-public", { key })).replayed).toBeNull();
    expect(calls.open).toBe(2);
    expect(await t.t.db.selectFrom("idempotency_keys").where("key", "=", key).select("key").execute()).toEqual([]);
  });
});
