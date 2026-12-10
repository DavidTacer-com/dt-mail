import { expect, test, type Page } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * TASK-042c (ADR-076): sending by a connected AI app, with a mocked api. The consent page offers "pošiljala e-pošto v vašem
 * imenu" unticked with a warning; Settings has the account switch (off) and, per app, "Odvzemi pravico pošiljanja"; the
 * mail view shows an app's waiting send with "Razveljavi".
 */
const R = "S".repeat(43);
const REQUEST = {
  clientName: "Claude",
  kind: "dcr",
  clientRegisteredAt: "2026-11-02T10:00:00.000Z",
  redirectHost: "claude.ai",
  loopbackOnly: false,
  scopes: ["mail.read", "drafts.write", "settings.signature", "mail.send"],
  mailboxCount: 1,
  expiresAt: "2099-01-01T00:00:00.000Z",
};
const APP = "00000000-0000-4000-8000-0000000000c1";

async function consent(page: Page) {
  const decisions: { approve: boolean; scopes?: string[] }[] = [];
  await page.route(`**/api/v1/oauth/requests/${R}`, (route) => route.fulfill({ json: REQUEST }));
  await page.route(`**/api/v1/oauth/requests/${R}/decision`, (route) => {
    decisions.push(route.request().postDataJSON() as { approve: boolean; scopes?: string[] });
    return route.fulfill({ json: { redirectTo: "https://claude.ai/api/mcp/auth_callback?code=c0de&state=s&iss=x" } });
  });
  await page.route("https://claude.ai/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>back</title><p>client</p>" }));
  return decisions;
}

async function openSettings(page: Page) {
  await page.goto("/mail/inbox");
  await expect(page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem").first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Povezane aplikacije" });
  await section.scrollIntoViewIfNeeded();
  return section;
}

test("consent offers sending unticked with a warning; Dovoli without ticking leaves it out", async ({ page }) => {
  await mockApi(page);
  const decisions = await consent(page);
  await page.goto(`/oauth/consent?r=${R}`);
  const send = page.getByRole("checkbox", { name: "pošiljala e-pošto v vašem imenu" });
  await expect(send).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: /pripravljala osnutke/ })).toBeChecked();
  await expect(page.getByTestId("consent-send-warning")).toContainText("Aplikacija bo lahko v vašem imenu pošiljala e-pošto");
  await page.getByTestId("consent-allow").click();
  await expect(page).toHaveURL(/claude\.ai\/api\/mcp\/auth_callback\?code=/);
  expect(decisions).toEqual([{ approve: true, scopes: ["mail.read", "drafts.write", "settings.signature"] }]);
});

test("consent grants sending only when the user ticks it", async ({ page }) => {
  await mockApi(page);
  const decisions = await consent(page);
  await page.goto(`/oauth/consent?r=${R}`);
  await page.getByRole("checkbox", { name: "pošiljala e-pošto v vašem imenu" }).check();
  await page.getByTestId("consent-allow").click();
  await expect(page).toHaveURL(/claude\.ai/);
  expect(decisions).toEqual([{ approve: true, scopes: ["mail.read", "drafts.write", "settings.signature", "mail.send"] }]);
});

test("Settings: the account switch is off by default and saves; an app's send right can be removed alone", async ({ page }) => {
  await mockApi(page);
  const state = { sendEnabled: false, scopes: ["mail.read", "drafts.write", "mail.send"] };
  const calls: string[] = [];
  await page.route("**/api/v1/connected-apps", (route) =>
    route.fulfill({ json: { items: [{ id: APP, clientName: "Claude", redirectHost: "claude.ai", scopes: state.scopes, createdAt: "2026-12-01T10:00:00.000Z", lastUsedAt: null }], connectorUrl: "https://dtmail.example/api/mcp", sendEnabled: state.sendEnabled } }),
  );
  await page.route("**/api/v1/connected-apps/send", (route) => {
    const body = route.request().postDataJSON() as { enabled: boolean };
    calls.push(`${route.request().method()} send ${body.enabled}`);
    state.sendEnabled = body.enabled;
    return route.fulfill({ status: 204 });
  });
  await page.route(`**/api/v1/connected-apps/${APP}/scopes/*`, (route) => {
    calls.push(`${route.request().method()} ${new URL(route.request().url()).pathname.split("/").pop()}`);
    state.scopes = state.scopes.filter((s) => s !== "mail.send");
    return route.fulfill({ status: 204 });
  });
  const section = await openSettings(page);
  const toggle = section.getByRole("checkbox", { name: "Dovoli povezanim aplikacijam pošiljanje" });
  await expect(toggle).not.toBeChecked();
  const row = section.getByTestId("connected-app");
  await expect(row).toContainText("pošiljala e-pošto v vašem imenu (pošiljanje je izklopljeno v nastavitvi zgoraj)");
  await toggle.check();
  await expect(toggle).toBeChecked();
  await expect(row).not.toContainText("izklopljeno v nastavitvi");
  await row.getByRole("button", { name: "Odvzemi pravico pošiljanja" }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toContainText("Odvzamem pravico pošiljanja za Claude?");
  await confirm.getByRole("button", { name: "Odvzemi pravico pošiljanja" }).click();
  await expect(row.getByRole("button", { name: "Odvzemi pravico pošiljanja" })).toHaveCount(0);
  await expect(row).not.toContainText("pošiljala e-pošto");
  await expect(row.getByRole("button", { name: "Prekliči dostop" })).toBeVisible();
  expect(calls).toEqual(["PUT send true", "DELETE mail.send"]);
});

test("an app's waiting send shows in the app with new recipients; Razveljavi cancels it", async ({ page }) => {
  await mockApi(page);
  const outboxId = "00000000-0000-4000-8000-0000000000e1";
  let items = [
    { outboxId, draftId: "00000000-0000-4000-8000-0000000000d1", grantId: APP, clientName: "Claude", subject: "Kosilo v petek", recipients: 1, newRecipients: ["friend@example.test"], sendAt: new Date(Date.now() + 60_000).toISOString() },
  ];
  const cancels: string[] = [];
  await page.route("**/api/v1/connected-apps/sends", (route) => route.fulfill({ json: { items } }));
  await page.route(`**/api/v1/outbox/${outboxId}`, (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    cancels.push(outboxId);
    items = [];
    return route.fulfill({ status: 204 });
  });
  await page.goto("/mail/inbox");
  const notice = page.getByRole("region", { name: "Pošiljanja povezanih aplikacij" });
  const row = notice.getByTestId("app-send");
  await expect(row).toContainText("Claude bo poslal: Kosilo v petek");
  await expect(row).toContainText(/čez (60|59|58|57) s/);
  await expect(row.getByTestId("app-send-new")).toHaveText("Novi prejemniki: friend@example.test");
  await row.getByRole("button", { name: "Razveljavi" }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByText("Pošiljanje je preklicano. Sporočilo je med osnutki.")).toBeVisible();
  expect(cancels).toEqual([outboxId]);
});

/** Proof screenshots for docs/tasks/TASK-042c (run with SCREENSHOTS=1); skipped otherwise, like screenshots.spec.ts. */
test.describe("screenshots", () => {
  test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to write proof screenshots");
  for (const scheme of ["light", "dark"] as const) {
    test(`consent with the send right ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page);
      await consent(page);
      await page.goto(`/oauth/consent?r=${R}`);
      await page.getByTestId("consent-send-warning").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `../../docs/tasks/TASK-042c/${info.project.name}-${scheme}-consent.png`, fullPage: true });
    });
    test(`waiting app send ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page);
      const items = [{ outboxId: "00000000-0000-4000-8000-0000000000e1", draftId: "00000000-0000-4000-8000-0000000000d1", grantId: APP, clientName: "Claude", subject: "Kosilo v petek", recipients: 1, newRecipients: ["friend@example.test"], sendAt: new Date(Date.now() + 60_000).toISOString() }];
      await page.route("**/api/v1/connected-apps/sends", (route) => route.fulfill({ json: { items } }));
      await page.goto("/mail/inbox");
      await page.getByTestId("app-send").waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `../../docs/tasks/TASK-042c/${info.project.name}-${scheme}-notice.png` });
    });
  }
});
