import { randomBytes } from "node:crypto";
import { Client, exchangeAuthorization, registerClient, startAuthorization, StreamableHTTPClientTransport, type AuthorizationServerMetadata } from "@modelcontextprotocol/client";
import { DEFAULT_TENANT_ID, sql } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { csrfTokenOf, tokenHash } from "../auth/tokens.js";
import { DraftsService } from "../drafts/drafts.service.js";
import { createIntApp, type IntApp } from "../int.test-util.js";
import { APP_SEND_LIMITS, APP_SEND_MAX_RECIPIENTS, appSendUndoSeconds } from "./app-sends.js";

// TASK-042c (ADR-076): a connected app sends only with the opt-in `mail.send` scope AND the account switch, only its own
// drafts, through the outbox with a 60 s undo window, within its own limits; revoking the app, its scope or the switch
// cancels what still waits. A real MCP client against the api; synthetic addresses only, nothing is submitted (no worker).

let t: IntApp;
let origin = "";
let meta: AuthorizationServerMetadata;
const REDIRECT = "http://127.0.0.1:43124/callback";
const ALL = "mail.read drafts.write settings.signature settings.auto_reply mail.send";

beforeAll(async () => {
  t = await createIntApp([], { realAuth: true });
  origin = t.url.replace(/\/$/, "");
  meta = (await (await fetch(`${origin}/api/v1/oauth/metadata/authorization-server`)).json()) as AuthorizationServerMetadata;
});
afterAll(async () => {
  await t.close();
});

interface User {
  userId: string;
  cookie: string;
  mailboxId: string;
  address: string;
}

async function webUser(): Promise<User> {
  const mailboxId = await createTestMailbox(t.t.db);
  const mb = await t.t.db.selectFrom("mailboxes").select(["user_id", "address"]).where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const cookie = randomBytes(32).toString("base64url");
  await t.t.db.insertInto("sessions").values({ tenant_id: DEFAULT_TENANT_ID, user_id: mb.user_id, token_hash: tokenHash(cookie), user_agent: null, last_seen_at: new Date(), expires_at: new Date(Date.now() + 3_600_000), device_id: null, replaced_by: null }).execute();
  return { userId: mb.user_id, cookie, mailboxId, address: mb.address };
}

function api(user: User, method: string, path: string, json?: unknown) {
  return fetch(`${origin}${path}`, {
    method,
    headers: { Cookie: `__Host-dt_session=${user.cookie}`, "X-CSRF-Token": csrfTokenOf(user.cookie), ...(json !== undefined ? { "Content-Type": "application/json" } : {}) },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
}

/** OAuth as a real client; the consent page's decision is sent through the session API with `scopes` (or none). */
const clients = new Map<string, Awaited<ReturnType<typeof registerClient>>>();
async function connect(user: User, scopes: string[] | undefined, requested = ALL, name = "Send test client") {
  // One registration per app name (DCR is limited per IP); each user's consent makes its own grant.
  if (!clients.has(name)) clients.set(name, await registerClient(origin, { metadata: meta, clientMetadata: { client_name: name, redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" } }));
  const clientInformation = clients.get(name)!;
  const { authorizationUrl, codeVerifier } = await startAuthorization(origin, { metadata: meta, clientInformation, redirectUrl: REDIRECT, scope: requested, state: "s", resource: `${origin}/api/mcp` });
  const a = await fetch(authorizationUrl, { redirect: "manual" });
  const r = new URL(a.headers.get("location")!).searchParams.get("r")!;
  const offered = (await (await api(user, "GET", `/api/v1/oauth/requests/${r}`)).json()) as { scopes: string[] };
  const d = await api(user, "POST", `/api/v1/oauth/requests/${r}/decision`, { approve: true, ...(scopes ? { scopes } : {}) });
  const back = new URL(((await d.json()) as { redirectTo: string }).redirectTo);
  const tokens = await exchangeAuthorization(origin, { metadata: meta, clientInformation, authorizationCode: back.searchParams.get("code")!, iss: back.searchParams.get("iss")!, codeVerifier, redirectUri: REDIRECT, resource: new URL(`${origin}/api/mcp`) });
  const grant = await t.t.db.selectFrom("oauth_grants").select(["id", "scopes"]).where("user_id", "=", user.userId).where("revoked_at", "is", null).orderBy("created_at", "desc").executeTakeFirstOrThrow();
  return { tokens, grant, offered: offered.scopes };
}

async function mcp(accessToken: string) {
  const client = new Client({ name: "dt-mail-send-test", version: "1" }, { versionNegotiation: { mode: "legacy" } });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } }));
  return client;
}

type Out = { isError?: boolean; structuredContent?: unknown; content?: unknown };
const text = (r: Out) => JSON.stringify(r.content);

async function draft(client: Client, to: string[] = ["friend@example.test"]): Promise<string> {
  const r = (await client.callTool({ name: "create_draft", arguments: { to, subject: "Lunch on Friday", body: "Shall we meet at noon?" } })) as Out;
  expect(r.isError, text(r)).toBeFalsy();
  return (r.structuredContent as { draftId: string }).draftId;
}

/** A user with a connected app holding mail.send and the account switch on, and an open client. */
async function sendingUser() {
  const user = await webUser();
  const c = await connect(user, ["mail.read", "drafts.write", "mail.send"]);
  expect((await api(user, "PUT", "/api/v1/connected-apps/send", { enabled: true })).status).toBe(204);
  return { user, ...c, client: await mcp(c.tokens.access_token) };
}

const outboxOf = (draftId: string) => t.t.db.selectFrom("outbox").selectAll().where("draft_id", "=", draftId).orderBy("created_at", "desc").executeTakeFirst();

describe("MCP send_draft (ADR-076)", () => {
  it("is offered on consent but never granted unless ticked; without it there is no tool and the call is 403", async () => {
    const user = await webUser();
    const { tokens, grant, offered } = await connect(user, undefined);
    expect(offered).toEqual(["mail.read", "drafts.write", "settings.signature", "settings.auto_reply", "mail.send"]);
    expect(grant.scopes).toEqual(["mail.read", "drafts.write", "settings.signature", "settings.auto_reply"]);
    // Also when the decision lists the other scopes only.
    const narrowed = await connect(user, ["mail.read", "drafts.write"], ALL, "Narrowed app");
    expect(narrowed.grant.scopes).toEqual(["mail.read", "drafts.write"]);
    const client = await mcp(tokens.access_token);
    try {
      expect((await client.listTools()).tools.map((x) => x.name)).not.toContain("send_draft");
    } finally {
      await client.close();
    }
    const call = await fetch(`${origin}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_draft", arguments: { draftId: "00000000-0000-4000-8000-000000000000" } } }),
    });
    expect(call.status).toBe(403);
    expect(call.headers.get("www-authenticate")).toContain('error="insufficient_scope"');
    expect(call.headers.get("www-authenticate")).toContain("mail.send");
  });

  it("with the scope but the account switch off (the default), refuses and queues nothing", async () => {
    const user = await webUser();
    expect(((await (await api(user, "GET", "/api/v1/connected-apps")).json()) as { sendEnabled: boolean }).sendEnabled).toBe(false);
    const { tokens, grant } = await connect(user, ["mail.read", "drafts.write", "mail.send"]);
    expect(grant.scopes).toContain("mail.send");
    const client = await mcp(tokens.access_token);
    try {
      expect((await client.listTools()).tools.map((x) => x.name)).toContain("send_draft");
      const id = await draft(client);
      const r = (await client.callTool({ name: "send_draft", arguments: { draftId: id } })) as Out;
      expect(r.isError).toBe(true);
      expect(text(r)).toContain("forbidden");
      expect(text(r)).toContain("send_off");
      expect(await outboxOf(id)).toBeUndefined();
      const usage = await t.t.db.selectFrom("mcp_usage").select(["outcome", "result_count"]).where("grant_id", "=", grant.id).where("tool", "=", "send_draft").execute();
      expect(usage).toEqual([{ outcome: "forbidden", result_count: 0 }]);
    } finally {
      await client.close();
    }
  });

  it("schedules its own draft with the 60 s window, says scheduled (never sent), and the user sees and cancels it", async () => {
    const { user, grant, client } = await sendingUser();
    try {
      const id = await draft(client);
      const before = Date.now();
      const r = (await client.callTool({ name: "send_draft", arguments: { draftId: id } })) as Out;
      expect(r.isError, text(r)).toBeFalsy();
      const out = r.structuredContent as { status: string; sent: boolean; sendsAt: string; undoSeconds: number; newRecipients: string[]; outboxId: string; note: string };
      expect(out).toMatchObject({ status: "scheduled", sent: false, undoSeconds: 60, newRecipients: ["friend@example.test"] });
      expect(out.note).toContain("NOT sent");
      expect(Date.parse(out.sendsAt) - before).toBeGreaterThan(55_000);
      expect(Date.parse(out.sendsAt) - before).toBeLessThan(65_000);
      const row = await outboxOf(id);
      expect(row).toMatchObject({ id: out.outboxId, state: "scheduled", mcp_grant_id: grant.id, recipients: 1 });
      const job = await t.t.db.selectFrom("mail_jobs").select(["state", "run_after"]).where("dedupe_key", "=", `outbox:${out.outboxId}`).executeTakeFirstOrThrow();
      expect(job.state).toBe("queued");
      expect(job.run_after.getTime()).toBe(new Date(row!.send_at).getTime());
      expect(await t.t.db.selectFrom("push_events").select(["kind", "outbox_id", "message_id"]).where("outbox_id", "=", out.outboxId).execute()).toEqual([{ kind: "app_send", outbox_id: out.outboxId, message_id: null }]);
      const audit = await t.t.db.selectFrom("audit_log").select(["action", "target"]).where("user_id", "=", user.userId).where("action", "like", "mcp.%").execute();
      expect(audit).toContainEqual({ action: "mcp.send_scheduled", target: `outbox:${out.outboxId}` });
      const usage = await t.t.db.selectFrom("mcp_usage").select(["outcome", "result_count"]).where("grant_id", "=", grant.id).where("tool", "=", "send_draft").execute();
      expect(usage).toEqual([{ outcome: "ok", result_count: 1 }]);
      // The draft is frozen meanwhile: the app cannot change it under the user's eyes.
      const change = (await client.callTool({ name: "update_draft", arguments: { draftId: id, body: "Changed" } })) as Out;
      expect(change.isError).toBe(true);

      // The in-app notice: who, what, when, and the new recipient.
      const sends = (await (await api(user, "GET", "/api/v1/connected-apps/sends")).json()) as { items: Record<string, unknown>[] };
      expect(sends.items).toEqual([{ outboxId: out.outboxId, draftId: id, grantId: grant.id, clientName: "Send test client", subject: "Lunch on Friday", recipients: 1, newRecipients: ["friend@example.test"], sendAt: out.sendsAt }]);
      // Razveljavi: the existing undo; the draft is editable again and the notice is gone.
      expect((await api(user, "DELETE", `/api/v1/outbox/${out.outboxId}`)).status).toBe(204);
      expect((await outboxOf(id))!.state).toBe("cancelled");
      expect(((await (await api(user, "GET", "/api/v1/connected-apps/sends")).json()) as { items: unknown[] }).items).toEqual([]);
      const again = (await client.callTool({ name: "update_draft", arguments: { draftId: id, body: "Changed" } })) as Out;
      expect(again.isError, text(again)).toBeFalsy();
    } finally {
      await client.close();
    }
  });

  it("sends only drafts of its own grant: not one made in DT Mail, by another app, or of another user", async () => {
    const { user, client } = await sendingUser();
    // A second app of the same user (another name: connecting the same app again would replace the first grant).
    const other = await connect(user, ["mail.read", "drafts.write", "mail.send"], ALL, "Other app");
    const bob = await sendingUser();
    const otherClient = await mcp(other.tokens.access_token);
    try {
      const otherDraft = await draft(otherClient);
      const made = await t.app.get(DraftsService).create({ tenantId: DEFAULT_TENANT_ID, userId: user.userId }, { mailboxId: user.mailboxId, replyToMessageId: null, forwardOfMessageId: null, to: [{ name: null, address: "friend@example.test" }], cc: [], bcc: [], subject: "Mine", html: "<p>x</p>", text: "x", attachmentIds: [] });
      const bobDraft = await draft(bob.client);
      for (const draftId of [made.id, otherDraft, bobDraft]) {
        const r = (await client.callTool({ name: "send_draft", arguments: { draftId } })) as Out;
        expect(r.isError).toBe(true);
        expect(text(r)).toContain("not_found");
      }
      // Bob's app cannot send Alice's drafts either.
      for (const draftId of [made.id, otherDraft]) expect(text((await bob.client.callTool({ name: "send_draft", arguments: { draftId } })) as Out)).toContain("not_found");
      for (const draftId of [made.id, otherDraft, bobDraft]) expect(await outboxOf(draftId)).toBeUndefined();
    } finally {
      await client.close();
      await otherClient.close();
      await bob.client.close();
    }
  });

  it("limits: recipients, never to the user's own mailboxes, 10 requests an hour per app", async () => {
    const { user, grant, client } = await sendingUser();
    try {
      expect(APP_SEND_MAX_RECIPIENTS).toBe(10);
      const eleven = await draft(client, Array.from({ length: 11 }, (_, i) => `p${i}@example.test`));
      expect(text((await client.callTool({ name: "send_draft", arguments: { draftId: eleven } })) as Out)).toContain("too_many");
      const ten = await draft(client, Array.from({ length: 10 }, (_, i) => `p${i}@example.test`));
      expect(((await client.callTool({ name: "send_draft", arguments: { draftId: ten } })) as Out).isError).toBeFalsy();
      const self = await draft(client, [user.address]);
      expect(text((await client.callTool({ name: "send_draft", arguments: { draftId: self } })) as Out)).toContain("own_mailbox");
      // Fill the hour (the one above counts): 9 more requests of this grant, cancelled ones included.
      const filler = await t.t.db.selectFrom("outbox").select(["mailbox_id", "draft_id"]).where("mcp_grant_id", "=", grant.id).executeTakeFirstOrThrow();
      for (let i = 1; i < APP_SEND_LIMITS[0].requests; i++) {
        await t.t.db.insertInto("outbox").values({ tenant_id: DEFAULT_TENANT_ID, user_id: user.userId, mailbox_id: filler.mailbox_id, draft_id: filler.draft_id, recipients: 1, state: "cancelled", send_at: new Date(), mcp_grant_id: grant.id }).execute();
      }
      const over = await draft(client);
      const r = (await client.callTool({ name: "send_draft", arguments: { draftId: over } })) as Out;
      expect(text(r)).toContain("rate_limited");
      expect(await outboxOf(over)).toBeUndefined();
    } finally {
      await client.close();
    }
  });

  it("revoking the app, removing mail.send or turning the switch off cancels sends still waiting", async () => {
    const a = await sendingUser();
    try {
      // Scope removed: the send waiting is cancelled, the token loses the tool at once, the grant stays.
      const d1 = await draft(a.client);
      await a.client.callTool({ name: "send_draft", arguments: { draftId: d1 } });
      expect((await api(a.user, "DELETE", `/api/v1/connected-apps/${a.grant.id}/scopes/mail.send`)).status).toBe(204);
      expect(await outboxOf(d1)).toMatchObject({ state: "cancelled", last_error_code: "app_scope_removed" });
      expect((await a.client.listTools()).tools.map((x) => x.name)).not.toContain("send_draft");
      expect((await a.client.listTools()).tools.map((x) => x.name)).toContain("create_draft");
      expect((await api(a.user, "DELETE", `/api/v1/connected-apps/${a.grant.id}/scopes/mail.read`)).status).toBe(400);
      expect((await api(a.user, "DELETE", `/api/v1/connected-apps/${a.grant.id}/scopes/mail.send`)).status).toBe(404);
    } finally {
      await a.client.close();
    }

    const b = await sendingUser();
    try {
      const d2 = await draft(b.client);
      await b.client.callTool({ name: "send_draft", arguments: { draftId: d2 } });
      expect((await api(b.user, "PUT", "/api/v1/connected-apps/send", { enabled: false })).status).toBe(204);
      expect(await outboxOf(d2)).toMatchObject({ state: "cancelled", last_error_code: "app_send_off" });
      const job = await t.t.db.selectFrom("mail_jobs").select(["state", "last_error_code"]).where("dedupe_key", "=", `outbox:${(await outboxOf(d2))!.id}`).executeTakeFirstOrThrow();
      expect(job).toEqual({ state: "done", last_error_code: "cancelled" });
      // Back on: a new send waits again, and revoking the app cancels it.
      await api(b.user, "PUT", "/api/v1/connected-apps/send", { enabled: true });
      const d3 = await draft(b.client);
      await b.client.callTool({ name: "send_draft", arguments: { draftId: d3 } });
      expect((await api(b.user, "DELETE", `/api/v1/connected-apps/${b.grant.id}`)).status).toBe(204);
      expect(await outboxOf(d3)).toMatchObject({ state: "cancelled", last_error_code: "app_revoked" });
      const audit = await t.t.db.selectFrom("audit_log").select("action").where("user_id", "=", b.user.userId).where("action", "=", "mcp.send_cancelled").execute();
      expect(audit).toHaveLength(2);
      // A send already past its window and sending is not touched by the sweep (only `scheduled` rows are).
    } finally {
      await b.client.close();
    }
  });

  it("isolates users: another user cannot see, cancel or change an app's send or permissions", async () => {
    const a = await sendingUser();
    const bob = await webUser();
    try {
      const id = await draft(a.client);
      const r = (await a.client.callTool({ name: "send_draft", arguments: { draftId: id } })) as Out;
      const outboxId = (r.structuredContent as { outboxId: string }).outboxId;
      expect(((await (await api(bob, "GET", "/api/v1/connected-apps/sends")).json()) as { items: unknown[] }).items).toEqual([]);
      expect((await api(bob, "DELETE", `/api/v1/outbox/${outboxId}`)).status).toBe(404);
      expect((await api(bob, "DELETE", `/api/v1/connected-apps/${a.grant.id}/scopes/mail.send`)).status).toBe(404);
      // Bob's switch is his own: turning his off leaves Alice's send waiting.
      await api(bob, "PUT", "/api/v1/connected-apps/send", { enabled: true });
      await api(bob, "PUT", "/api/v1/connected-apps/send", { enabled: false });
      expect((await outboxOf(id))!.state).toBe("scheduled");
      const grant = await t.t.db.selectFrom("oauth_grants").select("scopes").where("id", "=", a.grant.id).executeTakeFirstOrThrow();
      expect(grant.scopes).toContain("mail.send");
      // Clean up: Alice cancels.
      expect((await api(a.user, "DELETE", `/api/v1/outbox/${outboxId}`)).status).toBe(204);
    } finally {
      await a.client.close();
    }
  });

  it("reads the undo window from DT_MCP_SEND_UNDO_SECONDS (1–600, default 60)", () => {
    expect(appSendUndoSeconds({})).toBe(60);
    expect(appSendUndoSeconds({ DT_MCP_SEND_UNDO_SECONDS: "5" })).toBe(5);
    expect(appSendUndoSeconds({ DT_MCP_SEND_UNDO_SECONDS: "600" })).toBe(600);
    for (const bad of ["0", "601", "1.5", "x"]) expect(() => appSendUndoSeconds({ DT_MCP_SEND_UNDO_SECONDS: bad })).toThrow();
  });

  it("keeps mcp_usage to ids and counts", async () => {
    const cols = await sql<{ column_name: string }>`select column_name from information_schema.columns where table_name = 'mcp_usage' order by ordinal_position`.execute(t.t.db);
    expect(cols.rows.map((r) => r.column_name)).toEqual(["id", "tenant_id", "user_id", "grant_id", "tool", "outcome", "result_count", "duration_ms", "created_at"]);
  });
});
