import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * TASK-042-1: the consent page for an AI client and Settings → Povezane aplikacije, with a mocked api. The client's
 * redirect target is a stand-in page; nothing leaves the browser.
 */
const R = "Q".repeat(43);
const CONSENT = `/oauth/consent?r=${R}`;
const REQUEST = {
  clientName: "Claude",
  kind: "dcr",
  clientRegisteredAt: "2026-11-02T10:00:00.000Z",
  redirectHost: "claude.ai",
  loopbackOnly: false,
  scopes: ["mail.read", "drafts.write"],
  mailboxCount: 2,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

async function mockOauth(page: Page, request: Record<string, unknown> | null = REQUEST) {
  const decisions: { approve: boolean; scopes?: string[]; csrf: string | null }[] = [];
  await page.route(`**/api/v1/oauth/requests/${R}`, (route) =>
    request ? route.fulfill({ json: request }) : route.fulfill({ status: 404, json: { error: { code: "not_found", message: "x", requestId: "00000000-0000-4000-8000-000000000000" } } }),
  );
  await page.route(`**/api/v1/oauth/requests/${R}/decision`, (route) => {
    const body = route.request().postDataJSON() as { approve: boolean; scopes?: string[] };
    decisions.push({ ...body, csrf: route.request().headers()["x-csrf-token"] ?? null });
    const q = body.approve ? "code=c0de&state=s&iss=x" : "error=access_denied&state=s&iss=x";
    return route.fulfill({ json: { redirectTo: `https://claude.ai/api/mcp/auth_callback?${q}` } });
  });
  await page.route("https://claude.ai/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>back in the client</title><p>client</p>" }));
  return decisions;
}

test("a signed-out visitor signs in first and comes back to the same request", async ({ page }) => {
  await mockApi(page, { signedIn: false });
  await mockOauth(page);
  await page.goto(CONSENT);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await page.getByLabel("E-naslov").fill("ana@example.com");
  await page.getByLabel("Geslo", { exact: true }).fill("pravilno-geslo");
  await page.getByRole("button", { name: "Prijavi se" }).click();
  await expect(page).toHaveURL(CONSENT);
  await expect(page.getByRole("heading", { name: "Claude želi dostop do vašega računa DT Mail" })).toBeVisible();
});

test("shows who asks and where the browser returns; Zavrni has focus and Enter denies", async ({ page }) => {
  await mockApi(page);
  const decisions = await mockOauth(page);
  await page.goto(CONSENT);
  await expect(page.getByRole("heading", { name: "Claude želi dostop do vašega računa DT Mail" })).toBeVisible();
  await expect(page.getByText("Ni preverjeno", { exact: true })).toBeVisible();
  await expect(page.getByTestId("consent-host")).toHaveText("claude.ai");
  await expect(page.getByText(/Aplikacija je bila prvič registrirana 2\. november 2026\./)).toBeVisible();
  await expect(page.getByText("Dostop do vseh vaših nabiralnikov (2).")).toBeVisible();
  await expect(page.getByTestId("consent-loopback")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: /brala vašo pošto/ })).toBeDisabled();
  await expect(page.getByTestId("consent-deny")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/claude\.ai\/api\/mcp\/auth_callback\?error=access_denied/);
  expect(decisions).toEqual([{ approve: false, csrf: expect.any(String) }]);
});

test("allow with a narrowed scope sends only what stays ticked", async ({ page }) => {
  await mockApi(page);
  const decisions = await mockOauth(page);
  await page.goto(CONSENT);
  await page.getByRole("checkbox", { name: /pripravljala osnutke/ }).uncheck();
  await page.getByTestId("consent-allow").click();
  await expect(page).toHaveURL(/auth_callback\?code=c0de/);
  expect(decisions).toEqual([{ approve: true, scopes: ["mail.read"], csrf: expect.any(String) }]);
});

test("Escape denies; a loopback client gets a warning", async ({ page }) => {
  await mockApi(page);
  const decisions = await mockOauth(page, { ...REQUEST, clientName: null, redirectHost: "127.0.0.1:53111", loopbackOnly: true });
  await page.goto(CONSENT);
  await expect(page.getByRole("heading", { name: "Neznana aplikacija želi dostop do vašega računa DT Mail" })).toBeVisible();
  await expect(page.getByTestId("consent-loopback")).toHaveText("Ta aplikacija teče na vašem računalniku. Dovolite le, če ste jo pravkar sami zagnali.");
  await page.keyboard.press("Escape");
  await expect.poll(() => decisions.length).toBe(1);
  expect(decisions[0]!.approve).toBe(false);
});

test("an expired request says so and offers no buttons", async ({ page }) => {
  await mockApi(page);
  await mockOauth(page, null);
  await page.goto(CONSENT);
  await expect(page.getByTestId("consent-expired")).toHaveText("Zahteva je potekla ali ni veljavna. Povezovanje začnite znova v aplikaciji.");
  await expect(page.getByTestId("consent-allow")).toHaveCount(0);
});

test("the consent page cannot be framed", async ({ page }) => {
  await mockApi(page);
  await mockOauth(page);
  const res = await page.goto(CONSENT);
  expect(res?.headers()["content-security-policy"]).toBe("frame-ancestors 'none'");
});

test("Settings lists connected apps with the connector URL, and revoking asks first", async ({ page }) => {
  await mockApi(page);
  const apps = [{ id: "00000000-0000-4000-8000-0000000000c1", clientName: "Claude", redirectHost: "claude.ai", scopes: ["mail.read", "drafts.write"], createdAt: "2026-11-30T10:00:00.000Z", lastUsedAt: null }];
  const deletes: string[] = [];
  await page.route("**/api/v1/connected-apps", (route) => route.fulfill({ json: { items: apps, connectorUrl: "https://dtmail.example/api/mcp" } }));
  await page.route("**/api/v1/connected-apps/*", (route) => {
    deletes.push(new URL(route.request().url()).pathname.split("/").pop()!);
    apps.splice(0, 1);
    return route.fulfill({ status: 204 });
  });
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Povezane aplikacije" });
  await section.scrollIntoViewIfNeeded();
  await expect(section.getByTestId("connector-url")).toHaveText("https://dtmail.example/api/mcp");
  const row = section.getByTestId("connected-app");
  await expect(row).toContainText("Claude");
  await expect(row).toContainText("claude.ai");
  await expect(row).toContainText("še ni bilo uporabljeno");
  await row.getByRole("button", { name: "Prekliči dostop" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Prekliči dostop za Claude?");
  await confirm.getByRole("button", { name: "Prekliči dostop" }).click();
  await expect(section.getByTestId("apps-empty")).toBeVisible();
  expect(deletes).toEqual(["00000000-0000-4000-8000-0000000000c1"]);
});
