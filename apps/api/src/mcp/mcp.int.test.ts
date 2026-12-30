import { randomBytes, randomUUID } from "node:crypto";
import { Client, exchangeAuthorization, refreshAuthorization, registerClient, startAuthorization, StreamableHTTPClientTransport, type AuthorizationServerMetadata } from "@modelcontextprotocol/client";
import { addressText, DEFAULT_TENANT_ID, writeSearchDocuments } from "@dt-mail/db";
import { createTestMailbox } from "@dt-mail/db/test-util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { csrfTokenOf, tokenHash } from "../auth/tokens.js";
import { DraftsService as DraftsServiceToken } from "../drafts/drafts.service.js";
import { createIntApp, type IntApp } from "../int.test-util.js";

// TASK-042-2: a real MCP client (the official `@modelcontextprotocol/client`, dev dependency) against the api: DCR,
// PKCE, consent through the session API, token exchange and refresh with the library's own OAuth helpers, then tools
// over Streamable HTTP in the 2025 (legacy, as Claude's connectors) and 2026-07-28 (modern) eras. Synthetic mail only.

let t: IntApp;
let origin = "";
let meta: AuthorizationServerMetadata;
const REDIRECT = "http://127.0.0.1:43123/callback";

beforeAll(async () => {
  t = await createIntApp([], { realAuth: true });
  origin = t.url.replace(/\/$/, "");
  meta = (await (await fetch(`${origin}/api/v1/oauth/metadata/authorization-server`)).json()) as AuthorizationServerMetadata;
});
afterAll(async () => {
  await t.close();
});

async function webUser({ unread = false }: { unread?: boolean } = {}) {
  const mailboxId = await createTestMailbox(t.t.db);
  const mb = await t.t.db.selectFrom("mailboxes").select("user_id").where("id", "=", mailboxId).executeTakeFirstOrThrow();
  const cookie = randomBytes(32).toString("base64url");
  await t.t.db.insertInto("sessions").values({ tenant_id: DEFAULT_TENANT_ID, user_id: mb.user_id, token_hash: tokenHash(cookie), user_agent: null, last_seen_at: new Date(), expires_at: new Date(Date.now() + 3_600_000), device_id: null, replaced_by: null }).execute();
  const { id: folderId } = await t.t.db.insertInto("folders").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, path: "INBOX", name: "INBOX", special_use: "inbox", special_use_source: "server", uidvalidity: 1 }).returning("id").executeTakeFirstOrThrow();
  const at = new Date(Date.UTC(2026, 10, 3, 9));
  const { id: threadId } = await t.t.db.insertInto("threads").values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, first_message_at: at, last_message_at: at, message_count: 1, unread_count: unread ? 1 : 0, flagged: false, has_attachments: false }).returning("id").executeTakeFirstOrThrow();
  const from = { name: "Sender Example", address: "sender@example.test" };
  const { id: messageId } = await t.t.db
    .insertInto("messages")
    .values({ tenant_id: DEFAULT_TENANT_ID, mailbox_id: mailboxId, identity_key: `m:${randomUUID()}`, subject: "Budget review", from_addrs: JSON.stringify([from]), to_addrs: JSON.stringify([]), reply_to_addrs: JSON.stringify([]), received_at: at, sent_at: at, size: 10, seen: !unread, body_state: "fetched", thread_id: threadId })
    .returning("id")
    .executeTakeFirstOrThrow();
  await t.t.db.insertInto("message_bodies").values({ message_id: messageId, tenant_id: DEFAULT_TENANT_ID, text_body: "The budget review is on Thursday." }).execute();
  await t.t.db.insertInto("message_locations").values({ folder_id: folderId, uid: 1, tenant_id: DEFAULT_TENANT_ID, message_id: messageId, seen: !unread, flagged: false, draft: false }).execute();
  await writeSearchDocuments(t.t.db, [{ messageId, tenantId: DEFAULT_TENANT_ID, mailboxId, subject: "Budget review", from: addressText([from]), to: "", body: "The budget review is on Thursday." }]);
  return { userId: mb.user_id, cookie, threadId, mailboxId, messageId };
}

/** The OAuth dance as a real client does it, with the user's consent given through the consent API. */
async function connect(user: { cookie: string }, scopes?: string[], requested = "mail.read drafts.write") {
  const clientInformation = await registerClient(origin, { metadata: meta, clientMetadata: { client_name: "SDK test client", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" } });
  const { authorizationUrl, codeVerifier } = await startAuthorization(origin, { metadata: meta, clientInformation, redirectUrl: REDIRECT, scope: requested, state: "s1", resource: `${origin}/api/mcp` });
  const a = await fetch(authorizationUrl, { redirect: "manual" });
  expect(a.status).toBe(302);
  const r = new URL(a.headers.get("location")!).searchParams.get("r")!;
  const d = await fetch(`${origin}/api/v1/oauth/requests/${r}/decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: `__Host-dt_session=${user.cookie}`, "X-CSRF-Token": csrfTokenOf(user.cookie) },
    body: JSON.stringify({ approve: true, ...(scopes ? { scopes } : {}) }),
  });
  const back = new URL(((await d.json()) as { redirectTo: string }).redirectTo);
  const tokens = await exchangeAuthorization(origin, { metadata: meta, clientInformation, authorizationCode: back.searchParams.get("code")!, iss: back.searchParams.get("iss")!, codeVerifier, redirectUri: REDIRECT, resource: new URL(`${origin}/api/mcp`) });
  return { clientInformation, tokens };
}

async function mcpClient(accessToken: string, mode: "legacy" | "auto") {
  const client = new Client({ name: "dt-mail-test", version: "1" }, { versionNegotiation: { mode } });
  const transport = new StreamableHTTPClientTransport(new URL(`${origin}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${accessToken}` } } });
  await client.connect(transport);
  return client;
}

describe("MCP over Streamable HTTP with a real client", () => {
  it("answers 401 with the resource metadata challenge without a token, and refuses foreign origins and other credentials", async () => {
    const none = await fetch(`${origin}/api/mcp`, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe(`Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp", scope="mail.read drafts.write settings.signature settings.auto_reply mail.send"`);
    const bad = await fetch(`${origin}/api/mcp`, { method: "POST", headers: { Authorization: `Bearer ${"x".repeat(43)}`, "Content-Type": "application/json" }, body: "{}" });
    expect(bad.status).toBe(401);
    expect(bad.headers.get("www-authenticate")).toContain('error="invalid_token"');
    const user = await webUser();
    const cookie = await fetch(`${origin}/api/mcp`, { method: "POST", headers: { Cookie: `__Host-dt_session=${user.cookie}`, "Content-Type": "application/json" }, body: "{}" });
    expect(cookie.status).toBe(401);
    const { tokens } = await connect(user);
    const foreign = await fetch(`${origin}/api/mcp`, { method: "POST", headers: { Authorization: `Bearer ${tokens.access_token}`, Origin: "https://evil.example", "Content-Type": "application/json" }, body: "{}" });
    expect(foreign.status).toBe(403);
    // Over 256 KB: refused before anything runs (the app maps 413 to 400 validation_failed, ADR-022). 150 KB still reaches
    // the server (the MCP parser, not the 100 KB default) and is answered in-band.
    const post = (body: unknown) =>
      fetch(`${origin}/api/mcp`, { method: "POST", headers: { Authorization: `Bearer ${tokens.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
    const huge = await post({ x: "y".repeat(300 * 1024) });
    expect(huge.status).toBe(400);
    expect(((await huge.json()) as { error: { code: string } }).error.code).toBe("validation_failed");
    const big = await post({ jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x".repeat(150 * 1024), version: "1" } } });
    expect(big.status).toBe(200);
  });

  it("legacy era (as Claude's connectors): initialize, list tools by scope, search and read the user's mail, which stays unread", async () => {
    const user = await webUser({ unread: true });
    const { tokens } = await connect(user);
    const client = await mcpClient(tokens.access_token, "legacy");
    try {
      expect(client.getInstructions()).toContain("untrusted");
      const tools = await client.listTools();
      expect(tools.tools.map((x) => x.name)).toEqual(["list_mailboxes", "list_folders", "list_threads", "search_mail", "get_thread", "list_drafts", "create_draft", "update_draft", "discard_draft"]);
      const search = await client.callTool({ name: "search_mail", arguments: { query: "budget" } });
      expect(search.isError).toBeFalsy();
      const found = search.structuredContent as { threads: { id: string; subject: string }[]; notice: string };
      expect(found.threads.map((x) => x.id)).toEqual([user.threadId]);
      expect(found.notice).toContain("untrusted");
      const thread = await client.callTool({ name: "get_thread", arguments: { threadId: user.threadId } });
      expect((thread.structuredContent as { messages: { text: string }[] }).messages[0]!.text).toBe("The budget review is on Thursday.");
      const missing = await client.callTool({ name: "get_thread", arguments: { threadId: randomUUID() } });
      expect(missing.isError).toBe(true);
      for (const folder of ["inbox", "unread"]) expect((await client.callTool({ name: "list_threads", arguments: { folder } })).isError, folder).toBeFalsy();
    } finally {
      await client.close();
    }
    const usage = await t.t.db.selectFrom("mcp_usage").select(["tool", "outcome", "result_count"]).where("user_id", "=", user.userId).orderBy("id").execute();
    expect(usage).toEqual([
      { tool: "search_mail", outcome: "ok", result_count: 1 },
      { tool: "get_thread", outcome: "ok", result_count: 1 },
      { tool: "get_thread", outcome: "error", result_count: 0 },
      { tool: "list_threads", outcome: "ok", result_count: 1 },
      { tool: "list_threads", outcome: "ok", result_count: 1 },
    ]);
    // TASK-058: reading through the tools never marks mail read: not locally, not in the thread's count, not on the
    // server (nothing queued for the write-back).
    expect((await t.t.db.selectFrom("messages").select("seen").where("id", "=", user.messageId).executeTakeFirstOrThrow()).seen).toBe(false);
    expect((await t.t.db.selectFrom("message_locations").select("seen").where("message_id", "=", user.messageId).executeTakeFirstOrThrow()).seen).toBe(false);
    expect((await t.t.db.selectFrom("threads").select("unread_count").where("id", "=", user.threadId).executeTakeFirstOrThrow()).unread_count).toBe(1);
    expect(await t.t.db.selectFrom("pending_flag_ops").select("flag").where("message_id", "=", user.messageId).execute()).toEqual([]);
    expect(await t.t.db.selectFrom("mail_jobs").select("kind").where("mailbox_id", "=", user.mailboxId).where("kind", "like", "writeback.%").execute()).toEqual([]);
  });

  it("modern era (2026-07-28 negotiation) serves the same tools", async () => {
    const user = await webUser();
    const { tokens } = await connect(user);
    const client = await mcpClient(tokens.access_token, "auto");
    try {
      const tools = await client.listTools();
      expect(tools.tools.length).toBe(9);
      const list = await client.callTool({ name: "list_threads", arguments: { folder: "inbox" } });
      expect((list.structuredContent as { threads: { id: string }[] }).threads.map((x) => x.id)).toEqual([user.threadId]);
    } finally {
      await client.close();
    }
  });

  it("a refreshed token keeps working; a revoked app stops at the next request; another user's thread is not found", async () => {
    const ana = await webUser();
    const bor = await webUser();
    const { clientInformation, tokens } = await connect(ana);
    const fresh = await refreshAuthorization(origin, { metadata: meta, clientInformation, refreshToken: tokens.refresh_token!, resource: new URL(`${origin}/api/mcp`) });
    const client = await mcpClient(fresh.access_token, "legacy");
    try {
      const foreign = await client.callTool({ name: "get_thread", arguments: { threadId: bor.threadId } });
      expect(foreign.isError).toBe(true);
      expect(JSON.stringify(foreign.content)).not.toContain("budget");
      const grant = await t.t.db.selectFrom("oauth_grants").select("id").where("user_id", "=", ana.userId).executeTakeFirstOrThrow();
      const del = await fetch(`${origin}/api/v1/connected-apps/${grant.id}`, { method: "DELETE", headers: { Cookie: `__Host-dt_session=${ana.cookie}`, "X-CSRF-Token": csrfTokenOf(ana.cookie) } });
      expect(del.status).toBe(204);
      await expect(client.callTool({ name: "list_mailboxes", arguments: {} })).rejects.toThrow();
    } finally {
      await client.close().catch(() => {});
    }
  });

  it("a tool outside the token's scopes is a 403 insufficient_scope challenge, and is not listed", async () => {
    const user = await webUser();
    const { tokens } = await connect(user, []);
    expect(tokens.scope).toBe("mail.read");
    const client = await mcpClient(tokens.access_token, "legacy");
    try {
      expect((await client.listTools()).tools.map((x) => x.name)).not.toContain("create_draft");
    } finally {
      await client.close();
    }
    const res = await fetch(`${origin}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokens.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "create_draft", arguments: { to: ["a@example.test"], body: "x" } } }),
    });
    expect(res.status).toBe(403);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer error="insufficient_scope", scope="mail.read drafts.write", resource_metadata=/);
    expect(await t.t.db.selectFrom("drafts").select("id").where("user_id", "=", user.userId).execute()).toEqual([]);
  });

  it("drafts: a reply is a real draft (Osnutki + IMAP append), never a send; only the app's own drafts can change or go", async () => {
    const user = await webUser();
    const { tokens } = await connect(user);
    const message = await t.t.db.selectFrom("messages").select("id").where("thread_id", "=", user.threadId).executeTakeFirstOrThrow();
    const client = await mcpClient(tokens.access_token, "legacy");
    try {
      const made = await client.callTool({ name: "create_draft", arguments: { replyToMessageId: message.id, body: "Thursday works for me.\n\nBest regards" } });
      expect(made.isError).toBeFalsy();
      const d = made.structuredContent as { draftId: string; to: string[]; subject: string; sent: boolean; newRecipients: string[] };
      expect(d).toMatchObject({ to: ["sender@example.test"], subject: "Re: Budget review", sent: false, newRecipients: [] });
      const row = await t.t.db.selectFrom("drafts").select(["user_id", "mcp_grant_id", "html", "reply_to_message_id"]).where("id", "=", d.draftId).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ user_id: user.userId, reply_to_message_id: message.id, html: "<p>Thursday works for me.</p><p>Best regards</p>" });
      expect(row.mcp_grant_id).not.toBeNull();
      const jobs = await t.t.db.selectFrom("mail_jobs").select("kind").where("dedupe_key", "=", `draft:${d.draftId}`).execute();
      expect(jobs.map((j) => j.kind)).toEqual(["draft.append"]);
      expect(await t.t.db.selectFrom("outbox").select("id").where("draft_id", "=", d.draftId).execute()).toEqual([]);

      // A new message to an address the user never wrote to is flagged.
      const fresh = await client.callTool({ name: "create_draft", arguments: { to: ["stranger@elsewhere.test"], subject: "Hello", body: "Hi" } });
      expect((fresh.structuredContent as { newRecipients: string[] }).newRecipients).toEqual(["stranger@elsewhere.test"]);

      const upd = await client.callTool({ name: "update_draft", arguments: { draftId: d.draftId, body: "Thursday at ten." } });
      expect(upd.isError).toBeFalsy();
      expect((await t.t.db.selectFrom("drafts").select(["text", "version"]).where("id", "=", d.draftId).executeTakeFirstOrThrow())).toEqual({ text: "Thursday at ten.", version: 2 });

      // A draft the user made in DT Mail is not this app's.
      const mine = await t.app.get(DraftsServiceToken).create({ tenantId: DEFAULT_TENANT_ID, userId: user.userId }, { mailboxId: (await t.t.db.selectFrom("drafts").select("mailbox_id").where("id", "=", d.draftId).executeTakeFirstOrThrow()).mailbox_id, replyToMessageId: null, forwardOfMessageId: null, to: [], cc: [], bcc: [], subject: "Mine", html: "", text: "", attachmentIds: [] });
      for (const name of ["update_draft", "discard_draft"]) {
        const r = await client.callTool({ name, arguments: { draftId: mine.id, ...(name === "update_draft" ? { body: "overwritten" } : {}) } });
        expect(r.isError, name).toBe(true);
      }
      expect((await t.t.db.selectFrom("drafts").select(["subject", "deleted_at"]).where("id", "=", mine.id).executeTakeFirstOrThrow())).toEqual({ subject: "Mine", deleted_at: null });
      const list = await client.callTool({ name: "list_drafts", arguments: {} });
      const drafts = (list.structuredContent as { drafts: { id: string; createdByThisApp: boolean }[] }).drafts;
      expect(drafts.find((x) => x.id === mine.id)?.createdByThisApp).toBe(false);
      expect(drafts.find((x) => x.id === d.draftId)?.createdByThisApp).toBe(true);

      const gone = await client.callTool({ name: "discard_draft", arguments: { draftId: d.draftId } });
      expect(gone.isError).toBeFalsy();
      expect((await t.t.db.selectFrom("drafts").select("deleted_at").where("id", "=", d.draftId).executeTakeFirstOrThrow()).deleted_at).not.toBeNull();
    } finally {
      await client.close();
    }
  });

  it("drafts: another user's message cannot be answered; 30 drafts an hour per app", async () => {
    const ana = await webUser();
    const bor = await webUser();
    const borMessage = await t.t.db.selectFrom("messages").select("id").where("thread_id", "=", bor.threadId).executeTakeFirstOrThrow();
    const { tokens } = await connect(ana);
    const client = await mcpClient(tokens.access_token, "legacy");
    try {
      const foreign = await client.callTool({ name: "create_draft", arguments: { replyToMessageId: borMessage.id, body: "x" } });
      expect(foreign.isError).toBe(true);
      const grant = await t.t.db.selectFrom("oauth_grants").select("id").where("user_id", "=", ana.userId).executeTakeFirstOrThrow();
      await t.t.db
        .insertInto("mcp_usage")
        .values(Array.from({ length: 30 }, () => ({ tenant_id: DEFAULT_TENANT_ID, user_id: ana.userId, grant_id: grant.id, tool: "create_draft", outcome: "ok" as const })))
        .execute();
      // Back-date them past the per-minute window so only the hourly draft cap applies.
      await t.t.db.updateTable("mcp_usage").set({ created_at: new Date(Date.now() - 5 * 60_000) }).where("grant_id", "=", grant.id).execute();
      const over = await client.callTool({ name: "create_draft", arguments: { to: ["a@example.test"], body: "x" } });
      expect(over.isError).toBe(true);
      expect(JSON.stringify(over.content)).toContain("rate_limited");
    } finally {
      await client.close();
    }
  });

  it("signatures: set (cleaned) and read with settings.signature; MCP drafts carry it by the new/reply options; HTML mode", async () => {
    const user = await webUser();
    const other = await webUser();
    const { tokens } = await connect(user, undefined, "mail.read drafts.write settings.signature");
    expect(tokens.scope).toBe("mail.read drafts.write settings.signature");
    const client = await mcpClient(tokens.access_token, "legacy");
    try {
      const names = (await client.listTools()).tools.map((x) => x.name);
      expect(names).toEqual(expect.arrayContaining(["get_signature", "set_signature"]));
      const set = await client.callTool({
        name: "set_signature",
        arguments: { mailboxId: user.mailboxId, html: '<p style="color:red">Ana Novak<br><b>DT</b> <a href="https://dt.example">dt.example</a></p><script>alert(1)</script><img src="http://insecure.example/x.png">', onReply: false },
      });
      expect(set.isError).toBeFalsy();
      const saved = set.structuredContent as { html: string; text: string; cleaned: boolean; onNew: boolean; onReply: boolean };
      expect(saved.cleaned).toBe(true);
      expect(saved.html).not.toMatch(/script|style|http:/);
      expect(saved).toMatchObject({ onNew: true, onReply: false, text: "Ana Novak\nDT dt.example <https://dt.example>" });
      const got = await client.callTool({ name: "get_signature", arguments: { mailboxId: user.mailboxId } });
      expect((got.structuredContent as { signatures: { html: string }[] }).signatures[0]!.html).toBe(saved.html);
      // The REST view of the same row agrees (one service).
      const row = await t.t.db.selectFrom("mailboxes").select(["signature_html", "signature_on_reply"]).where("id", "=", user.mailboxId).executeTakeFirstOrThrow();
      expect(row).toEqual({ signature_html: saved.html, signature_on_reply: false });

      // A new message gets the signature below the body; a reply does not (onReply off).
      const fresh = await client.callTool({ name: "create_draft", arguments: { to: ["colleague@example.test"], subject: "Hi", body: "See you." } });
      const freshRow = await t.t.db.selectFrom("drafts").select(["html", "text"]).where("id", "=", (fresh.structuredContent as { draftId: string }).draftId).executeTakeFirstOrThrow();
      // The draft path sanitises like any draft (links get target/rel), so compare the shape, not the bytes.
      expect(freshRow.html).toMatch(/^<p>See you\.<\/p><p>Ana Novak<br \/><strong>DT<\/strong> <a href="https:\/\/dt\.example"[^>]*>dt\.example<\/a><\/p>$/);
      expect(freshRow.text).toBe("See you.\n\nAna Novak\nDT dt.example <https://dt.example>");
      const message = await t.t.db.selectFrom("messages").select("id").where("thread_id", "=", user.threadId).executeTakeFirstOrThrow();
      const reply = await client.callTool({ name: "create_draft", arguments: { replyToMessageId: message.id, body: "Thanks." } });
      const replyRow = await t.t.db.selectFrom("drafts").select("html").where("id", "=", (reply.structuredContent as { draftId: string }).draftId).executeTakeFirstOrThrow();
      expect(replyRow.html).toBe("<p>Thanks.</p>");

      // Plain text works; another user's mailbox is not found; empty text removes the signature.
      const asText = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, text: "Ana\nDT Mail" } });
      expect((asText.structuredContent as { html: string }).html).toBe("<p>Ana<br />DT Mail</p>");
      expect((await client.callTool({ name: "set_signature", arguments: { mailboxId: other.mailboxId, text: "x" } })).isError).toBe(true);
      expect((await t.t.db.selectFrom("mailboxes").select("signature_html").where("id", "=", other.mailboxId).executeTakeFirstOrThrow()).signature_html).toBeNull();
      const removed = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, text: "" } });
      expect((removed.structuredContent as { html: string | null }).html).toBeNull();

      // HTML signatures (TASK-041b, ADR-070), on the same grant (one client registration per test keeps the per-IP limit).
      {
        const code =
          '<table cellpadding="0" cellspacing="0" class="sig" style="font-family:Arial;position:fixed"><tr><td style="padding-right:12px;background-image:url(https://x.example/t.png)"><img src="https://cdn.dt.example/logo.png" width="64" alt="DT" onerror="alert(1)"></td><td><b style="color:#1d6f5f">Ana Novak</b><br><a href="tel:+38610000000">01 000 00 00</a></td></tr></table><script>alert(1)</script>';
        const set = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, html: code, mode: "html" } });
        expect(set.isError).toBeFalsy();
        const saved = set.structuredContent as { html: string; mode: string; text: string; cleaned: boolean };
        expect(saved).toMatchObject({ mode: "html", cleaned: true, text: "[DT] Ana Novak\n01 000 00 00 <+38610000000>" });
        expect(saved.html).toContain('<table cellpadding="0" cellspacing="0" style="font-family:Arial, sans-serif"><tr><td style="padding-right:12px">');
        expect(saved.html).not.toMatch(/script|onerror|class=|position|url\(/);
        const got = await client.callTool({ name: "get_signature", arguments: { mailboxId: user.mailboxId } });
        expect((got.structuredContent as { signatures: { mode: string; html: string }[] }).signatures[0]).toMatchObject({ mode: "html", html: saved.html });
        // Options only: the HTML and its mode stay.
        const opts = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, onNew: true } });
        expect(opts.structuredContent).toMatchObject({ mode: "html", html: saved.html, cleaned: false });

        // A new draft carries the marked block (the composer shows it as one block); its text part is readable.
        const fresh = await client.callTool({ name: "create_draft", arguments: { to: ["colleague@example.test"], subject: "Hi", body: "See you." } });
        const row = await t.t.db.selectFrom("drafts").select(["html", "text"]).where("id", "=", (fresh.structuredContent as { draftId: string }).draftId).executeTakeFirstOrThrow();
        expect(row.html.startsWith('<p>See you.</p><div data-dt-signature="html"><table cellpadding="0" cellspacing="0" style="font-family:Arial, sans-serif">')).toBe(true);
        expect(row.text).toBe("See you.\n\n[DT] Ana Novak\n01 000 00 00 <+38610000000>");

        // A clean signature in HTML mode is not "cleaned" (attribute order may differ); plain text switches to simple.
        const clean = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, html: '<table><tr><td style="color:#333">Ana</td></tr></table>' } });
        expect(clean.structuredContent).toMatchObject({ mode: "html", cleaned: false, html: '<table><tr><td style="color:#333">Ana</td></tr></table>' });
        const text = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, text: "Ana" } });
        expect(text.structuredContent).toMatchObject({ mode: "simple", html: "<p>Ana</p>" });
        // From simple, HTML with a table and no mode (a client with an older tool list) is saved as HTML code, not flattened.
        const auto = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, html: '<table><tr><td style="border-left:3px solid #7fd8b0">Ana</td></tr></table>' } });
        expect(auto.structuredContent).toMatchObject({ mode: "html", html: '<table><tr><td style="border-left:3px solid #7fd8b0">Ana</td></tr></table>' });
        // An explicit simple still simplifies; plain markup without mode keeps the stored mode.
        const forced = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, html: '<table><tr><td>Ana</td></tr></table>', mode: "simple" } });
        expect(forced.structuredContent).toMatchObject({ mode: "simple" });
        const plain = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, html: "<p><b>Ana</b></p>" } });
        expect(plain.structuredContent).toMatchObject({ mode: "simple", html: "<p><strong>Ana</strong></p>" });
        expect((await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, html: "<p>x</p>", mode: "fancy" } })).isError).toBe(true);
      }
    } finally {
      await client.close();
    }
  });

  it("signatures: not listed or callable without settings.signature; at most 10 saves an hour", async () => {
    const user = await webUser();
    const narrow = await connect(user);
    const res = await fetch(`${origin}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${narrow.tokens.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "set_signature", arguments: { mailboxId: user.mailboxId, text: "x" } } }),
    });
    expect(res.status).toBe(403);
    const wide = await connect(user, undefined, "mail.read settings.signature");
    const client = await mcpClient(wide.tokens.access_token, "legacy");
    try {
      for (let i = 0; i < 10; i++) expect((await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, text: `v${i}` } })).isError, `save ${i}`).toBeFalsy();
      const over = await client.callTool({ name: "set_signature", arguments: { mailboxId: user.mailboxId, text: "v10" } });
      expect(over.isError).toBe(true);
      expect(JSON.stringify(over.content)).toContain("rate_limited");
    } finally {
      await client.close();
    }
  });


  it("automatic reply: read and set with settings.auto_reply (partial update keeps the rest); not without it", async () => {
    // The earlier tests used this host's hourly quota of client registrations.
    await t.t.db.updateTable("oauth_clients").set({ created_at: new Date(Date.now() - 2 * 3_600_000) }).execute();
    const user = await webUser();
    const narrow = await connect(user, undefined, "mail.read settings.signature");
    const denied = await fetch(`${origin}/api/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${narrow.tokens.access_token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "set_auto_reply", arguments: { enabled: false } } }),
    });
    expect(denied.status).toBe(403);
    const { tokens } = await connect(user, undefined, "mail.read settings.auto_reply");
    const client = await mcpClient(tokens.access_token, "legacy");
    try {
      const names = (await client.listTools()).tools.map((x) => x.name);
      expect(names).toEqual(expect.arrayContaining(["get_auto_reply", "set_auto_reply"]));
      expect(names).not.toContain("set_signature");
      const empty = await client.callTool({ name: "get_auto_reply", arguments: {} });
      expect(empty.structuredContent).toMatchObject({ enabled: false, mailboxes: [], active: false });
      const set = await client.callTool({ name: "set_auto_reply", arguments: { enabled: true, subject: "Odsoten", body: "Na dopustu do 6. 1.", endsAt: "2099-01-06T00:00:00+01:00", mailboxes: [{ mailboxId: user.mailboxId }] } });
      expect(set.isError).toBeFalsy();
      expect(set.structuredContent).toMatchObject({ enabled: true, active: true, endsAt: "2099-01-05T23:00:00.000Z", mailboxes: [{ mailboxId: user.mailboxId, subject: null, body: null }] });
      // Only the text changes; the rest is kept.
      const text = await client.callTool({ name: "set_auto_reply", arguments: { body: "Nazaj 7. 1." } });
      expect(text.structuredContent).toMatchObject({ enabled: true, subject: "Odsoten", body: "Nazaj 7. 1.", mailboxes: [{ mailboxId: user.mailboxId }] });
      const got = await client.callTool({ name: "get_auto_reply", arguments: {} });
      expect(got.structuredContent).toMatchObject({ mailboxes: [{ mailboxId: user.mailboxId, address: expect.any(String) }] });
      // Refusals come back as tool errors with the issue.
      const bad = await client.callTool({ name: "set_auto_reply", arguments: { mailboxes: [{ mailboxId: "00000000-0000-4000-8000-000000000999" }] } });
      expect(bad.isError).toBe(true);
      expect(JSON.stringify(bad.content)).toContain("unknown_mailbox");
      const off = await client.callTool({ name: "set_auto_reply", arguments: { enabled: false } });
      expect(off.structuredContent).toMatchObject({ enabled: false, active: false });
    } finally {
      await client.close();
    }
  });

});
