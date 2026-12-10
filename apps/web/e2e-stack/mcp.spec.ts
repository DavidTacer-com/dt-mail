import { createRequire } from "node:module";
import { expect, test } from "@playwright/test";
import { mailEnv } from "@dt-mail/test-mail";

/**
 * TASK-042: the whole MCP connect path against the real local stack, as an AI client does it. The official MCP client
 * library (the api's pinned dev dependency, loaded from there so the web app gets no new dependency) starts at
 * `/api/mcp`, gets the 401 challenge, discovers the protected resource and authorization server documents through
 * `/.well-known/*` (served by the web container behind the one-origin proxy, as Caddy routes them in prod), registers
 * itself (DCR), sends the browser to the consent page, where the user signs in and allows it, exchanges the code with
 * PKCE, and calls a read tool. Synthetic fixture mail only.
 */

// `@modelcontextprotocol/client` 2.4.0 is approved for apps/api only; resolve it from there.
const fromApi = createRequire(new URL("../../api/package.json", import.meta.url));

interface ToolResult {
  isError?: boolean;
  structuredContent?: unknown;
}
interface McpClient {
  connect(transport: unknown): Promise<void>;
  listTools(): Promise<{ tools: { name: string }[] }>;
  callTool(p: { name: string; arguments: Record<string, unknown> }): Promise<ToolResult>;
  close(): Promise<void>;
}
interface Transport {
  finishAuth(params: URLSearchParams): Promise<void>;
}
interface ClientLib {
  Client: new (info: { name: string; version: string }) => McpClient;
  StreamableHTTPClientTransport: new (url: URL, opts: { authProvider: unknown }) => Transport;
}
const lib = fromApi("@modelcontextprotocol/client") as ClientLib;

const ALICE = "alice@dt-mail.test";
const ORIGIN = "http://localhost:3200";
const CALLBACK = "http://127.0.0.1:47123/callback";
/** Each run registers its own client name, so runs do not depend on each other's leftovers. */
const NAME = `Stack E2E client ${Date.now().toString(36)}`;

/** An in-memory OAuth client as a desktop AI app keeps it; `redirectToAuthorization` hands the URL to the browser. */
function provider(name = NAME) {
  const store: { client?: unknown; tokens?: unknown; verifier?: string; authUrl?: URL } = {};
  return {
    store,
    get redirectUrl() {
      return CALLBACK;
    },
    get clientMetadata() {
      return { client_name: name, redirect_uris: [CALLBACK], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" };
    },
    clientInformation: () => store.client,
    saveClientInformation: (c: unknown) => void (store.client = c),
    tokens: () => store.tokens,
    saveTokens: (t: unknown) => void (store.tokens = t),
    redirectToAuthorization: (url: URL) => void (store.authUrl = url),
    saveCodeVerifier: (v: string) => void (store.verifier = v),
    codeVerifier: () => store.verifier ?? "",
  };
}

test("an MCP client discovers DT Mail, the user consents in the browser, and the client reads mail", async ({ page }) => {
  const auth = provider();
  const mcpUrl = new URL(`${ORIGIN}/api/mcp`);

  // 1. Unauthenticated connect: 401 → discovery via /.well-known on the web container → DCR → authorization URL.
  const first = new lib.StreamableHTTPClientTransport(mcpUrl, { authProvider: auth });
  const refused = await new lib.Client({ name: "stack-e2e", version: "1" }).connect(first).then(
    () => null,
    (e: unknown) => e,
  );
  expect(refused, "the first connect needs authorization").not.toBeNull();
  expect(auth.store.authUrl, String(refused)).toBeDefined();
  expect(auth.store.authUrl?.toString()).toMatch(/^http:\/\/localhost:3200\/api\/v1\/oauth\/authorize\?/);
  expect(auth.store.client).toBeTruthy();

  // 2. The browser follows it: sign-in first, back to the consent page, "Dovoli".
  let callback: URL | null = null;
  await page.route("http://127.0.0.1:47123/**", (route) => {
    callback = new URL(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<p>back in the client</p>" });
  });
  await page.goto(auth.store.authUrl!.toString());
  await page.waitForURL(/\/sign-in\?next=/);
  await page.getByLabel("E-naslov").fill(ALICE);
  await page.getByLabel("Geslo").fill(mailEnv.password);
  await page.getByRole("button", { name: "Prijavi se" }).click();
  await page.waitForURL(/\/oauth\/consent\?r=/);
  await expect(page.getByRole("heading", { name: `${NAME} želi dostop do vašega računa DT Mail` })).toBeVisible();
  await expect(page.getByTestId("consent-host")).toHaveText("127.0.0.1:47123");
  await expect(page.getByTestId("consent-loopback")).toBeVisible();
  await page.getByTestId("consent-allow").click();
  await expect.poll(() => callback?.searchParams.get("code") ?? null).not.toBeNull();
  expect(callback!.searchParams.get("iss")).toBe(ORIGIN);

  // 3. Code + PKCE verifier → tokens; then the client lists tools and reads mail.
  await first.finishAuth(callback!.searchParams);
  const client = new lib.Client({ name: "stack-e2e", version: "1" });
  await client.connect(new lib.StreamableHTTPClientTransport(mcpUrl, { authProvider: auth }));
  try {
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toEqual(expect.arrayContaining(["search_mail", "get_thread", "create_draft"]));
    const boxes = await client.callTool({ name: "list_mailboxes", arguments: {} });
    expect(boxes.isError).toBeFalsy();
    expect((boxes.structuredContent as { mailboxes: { address: string }[] }).mailboxes.map((m) => m.address)).toContain(ALICE);
    const inbox = await client.callTool({ name: "list_threads", arguments: { folder: "inbox", limit: 5 } });
    expect(inbox.isError).toBeFalsy();
  } finally {
    await client.close();
  }

  // 4. The grant is listed in Settings → Povezane aplikacije.
  await page.goto("/mail/inbox");
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Povezane aplikacije" });
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByTestId("connected-app").filter({ hasText: NAME })).toBeVisible();
});

/** Messages Mailpit captured with this subject. */
async function mailpit(subject: string): Promise<{ ID: string; To: { Address: string }[] }[]> {
  const res = await fetch(`${mailEnv.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`);
  return ((await res.json()) as { messages: { ID: string; To: { Address: string }[] }[] }).messages;
}

test("TASK-042c: with the send right ticked and sending turned on, an app's send waits in DT Mail, then Mailpit receives it", async ({ page }) => {
  const name = `Stack E2E sender ${Date.now().toString(36)}`;
  const auth = provider(name);
  const mcpUrl = new URL(`${ORIGIN}/api/mcp`);
  const first = new lib.StreamableHTTPClientTransport(mcpUrl, { authProvider: auth });
  await new lib.Client({ name: "stack-e2e", version: "1" }).connect(first).catch(() => undefined);
  expect(auth.store.authUrl).toBeDefined();

  let callback: URL | null = null;
  await page.route("http://127.0.0.1:47123/**", (route) => {
    callback = new URL(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<p>back in the client</p>" });
  });
  await page.goto(auth.store.authUrl!.toString());
  await page.waitForURL(/\/sign-in\?next=/);
  await page.getByLabel("E-naslov").fill(ALICE);
  await page.getByLabel("Geslo").fill(mailEnv.password);
  await page.getByRole("button", { name: "Prijavi se" }).click();
  await page.waitForURL(/\/oauth\/consent\?r=/);
  // Offered, unticked, with the warning; the user ticks it.
  const send = page.getByRole("checkbox", { name: "pošiljala e-pošto v vašem imenu" });
  await expect(send).not.toBeChecked();
  await expect(page.getByTestId("consent-send-warning")).toBeVisible();
  await send.check();
  await page.getByTestId("consent-allow").click();
  await expect.poll(() => callback?.searchParams.get("code") ?? null).not.toBeNull();
  await first.finishAuth(callback!.searchParams);

  const client = new lib.Client({ name: "stack-e2e", version: "1" });
  await client.connect(new lib.StreamableHTTPClientTransport(mcpUrl, { authProvider: auth }));
  try {
    expect((await client.listTools()).tools.map((t) => t.name)).toContain("send_draft");
    const subject = `App send ${Date.now().toString(36)}`;
    const made = await client.callTool({ name: "create_draft", arguments: { to: ["bob@dt-mail.test"], subject, body: "Sent by a connected app in the stack test." } });
    expect(made.isError).toBeFalsy();
    const draftId = (made.structuredContent as { draftId: string }).draftId;

    // The account switch is off: refused.
    const refused = await client.callTool({ name: "send_draft", arguments: { draftId } });
    expect(refused.isError).toBe(true);

    // The user turns it on in Settings → Povezane aplikacije.
    await page.goto("/mail/inbox");
    await page.getByRole("button", { name: "Nastavitve" }).click();
    const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Povezane aplikacije" });
    await section.scrollIntoViewIfNeeded();
    await section.getByRole("checkbox", { name: "Dovoli povezanim aplikacijam pošiljanje" }).check();
    await expect(section.getByTestId("connected-app").filter({ hasText: name })).toContainText("pošiljala e-pošto v vašem imenu");
    await page.keyboard.press("Escape");

    const sent = await client.callTool({ name: "send_draft", arguments: { draftId } });
    expect(sent.isError).toBeFalsy();
    expect(sent.structuredContent).toMatchObject({ status: "scheduled", sent: false, undoSeconds: 5 });
    // DT Mail shows it with Razveljavi while it waits; nothing has left yet.
    const notice = page.getByRole("region", { name: "Pošiljanja povezanih aplikacij" });
    await expect(notice.getByTestId("app-send")).toContainText(`${name} bo poslal: ${subject}`);
    await expect(notice.getByRole("button", { name: "Razveljavi" })).toBeVisible();
    expect(await mailpit(subject)).toHaveLength(0);
    // After the window the worker sends it through SMTP into Mailpit, and the notice goes.
    await expect.poll(async () => (await mailpit(subject)).length, { timeout: 45_000 }).toBe(1);
    expect((await mailpit(subject))[0]!.To.map((t) => t.Address)).toEqual(["bob@dt-mail.test"]);
    await expect(notice).toHaveCount(0, { timeout: 15_000 });
  } finally {
    await client.close();
  }
});
