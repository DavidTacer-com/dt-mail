import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockState } from "./mock-api";

/**
 * TASK-060 (ADR-079): rules in Settings → Pravila (create, validate, on/off, order, delete), "Ustvari pravilo iz tega
 * sporočila", and the Owner's request: after Spam the toast offers "Blokiraj pošiljatelja"; "Ni vsiljena pošta" on a
 * blocked sender's mail offers "Odblokiraj". The api is mocked statefully here. Synthetic addresses only.
 */

interface Store {
  rules: Record<string, unknown>[];
  blocked: { id: string; kind: string; value: string; createdAt: string }[];
  calls: string[];
  bodies: unknown[];
}

const test = base.extend<{ api: MockState; store: Store; errors: string[] }>({
  api: [async ({ page }, use) => use(await mockApi(page)), { auto: true }],
  store: [
    async ({ page, api }, use) => {
      void api;
      const store: Store = { rules: [], blocked: [], calls: [], bodies: [] };
      let n = 0;
      const id = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;
      await page.route("**/api/v1/rules**", async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        store.calls.push(`${req.method()} ${path.replace(/[0-9a-f-]{36}/, ":id")}`);
        const body = req.postDataJSON() as Record<string, unknown> | null;
        if (body) store.bodies.push(body);
        if (req.method() === "GET") return route.fulfill({ json: { items: store.rules } });
        if (req.method() === "POST") {
          const { applyToExisting, ...input } = body!;
          const rule = { ...input, id: id(), position: store.rules.length, folderMissing: false, createdAt: "2026-12-13T10:00:00.000Z", updatedAt: "2026-12-13T10:00:00.000Z" };
          store.rules.push(rule);
          return route.fulfill({ status: 201, json: { ...rule, queued: applyToExisting ? 3 : 0 } });
        }
        if (path.endsWith("/order")) {
          const ids = (body as { ids: string[] }).ids;
          store.rules = ids.map((i, position) => ({ ...store.rules.find((r) => r.id === i)!, position }));
          return route.fulfill({ json: { items: store.rules } });
        }
        const rid = path.split("/").pop();
        if (req.method() === "DELETE") {
          store.rules = store.rules.filter((r) => r.id !== rid);
          return route.fulfill({ status: 204, body: "" });
        }
        const i = store.rules.findIndex((r) => r.id === rid);
        store.rules[i] = { ...store.rules[i], ...body };
        return route.fulfill({ json: store.rules[i] });
      });
      await page.route("**/api/v1/blocked-senders**", async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        store.calls.push(`${req.method()} ${path.replace(/[0-9a-f-]{36}/, ":id")}`);
        if (req.method() === "GET") return route.fulfill({ json: { items: store.blocked } });
        if (req.method() === "POST") {
          const b = req.postDataJSON() as { address: string };
          const entry = { id: id(), kind: "address", value: b.address.toLowerCase(), createdAt: "2026-12-13T10:00:00.000Z" };
          store.blocked.unshift(entry);
          return route.fulfill({ json: entry });
        }
        store.blocked = store.blocked.filter((b) => b.id !== path.split("/").pop());
        return route.fulfill({ status: 204, body: "" });
      });
      await use(store);
    },
    { auto: true },
  ],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const rows = (page: Page) => page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem");

async function openRules(page: Page) {
  await page.goto("/mail/inbox");
  await expect(rows(page).first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Pravila" });
  await section.scrollIntoViewIfNeeded();
  return section;
}

test("Spam offers Blokiraj pošiljatelja for the one sender; Ni vsiljena pošta on a blocked sender offers Odblokiraj", async ({ page, api, store }) => {
  const thread = api.threads.threads.find((th) => th.participants.filter((p) => !p.isSelf).length === 1)!;
  const sender = thread.participants.find((p) => !p.isSelf)!.address.toLowerCase();
  await page.goto("/mail/inbox");
  const row = page.locator(`li[data-thread-id="${thread.id}"]`);
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Vsiljena pošta" }).click();
  await expect(row).toHaveCount(0);
  const toast = page.getByRole("status");
  await expect(toast).toContainText("Premaknjeno med vsiljeno pošto.");
  await toast.getByRole("button", { name: "Blokiraj pošiljatelja" }).click();
  await expect(page.getByRole("status")).toContainText(`${sender} je blokiran`);
  expect(store.blocked.map((b) => b.value)).toEqual([sender]);

  await page.goto("/mail/junk");
  const junkRow = page.locator(`li[data-thread-id="${thread.id}"]`);
  await junkRow.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Ni vsiljena pošta" }).click();
  await page.getByRole("status").getByRole("button", { name: "Odblokiraj" }).click();
  await expect(page.getByRole("status")).toContainText(`${sender} ni več blokiran`);
  expect(store.blocked).toEqual([]);
  expect(store.calls.filter((c) => !c.startsWith("GET"))).toEqual(["POST /api/v1/blocked-senders", "DELETE /api/v1/blocked-senders/:id"]);
});

test("Settings → Pravila: the form checks conditions and actions, creates, switches off, reorders and deletes", async ({ page, store }) => {
  const section = await openRules(page);
  await expect(section.getByTestId("rules-empty")).toBeVisible();
  await section.getByTestId("rule-new").click();
  await section.getByTestId("rule-save").click();
  await expect(section.getByRole("alert")).toHaveText("Izpolnite vsaj en pogoj.");
  await section.getByTestId("rule-from").fill("  @shop.example.test ");
  await section.getByTestId("rule-save").click();
  await expect(section.getByRole("alert")).toHaveText("Izberite vsaj eno dejanje.");
  await section.getByTestId("rule-move").selectOption("archive");
  await section.getByTestId("rule-markRead").check();
  await section.getByTestId("rule-applyToExisting").check();
  await section.getByTestId("rule-save").click();
  await expect(section.getByTestId("rule")).toHaveCount(1);
  await expect(section.getByTestId("rule")).toContainText("pošiljatelj vsebuje »@shop.example.test« → arhiviraj, označi kot prebrano");
  await expect(section.getByRole("status")).toContainText("že v Prejeto");
  expect(store.bodies[0]).toEqual({
    mailboxId: null,
    enabled: true,
    conditions: { from: "@shop.example.test", to: null, subject: null, hasAttachment: false },
    actions: { markRead: true, star: false, moveTo: "archive", folderId: null },
    applyToExisting: true,
  });

  await section.getByTestId("rule-new").click();
  await section.getByTestId("rule-subject").fill("Račun");
  await section.getByTestId("rule-star").check();
  await section.getByTestId("rule-save").click();
  await expect(section.getByTestId("rule")).toHaveCount(2);

  await section.getByTestId("rule").first().getByRole("checkbox", { name: "Pravilo vklopljeno" }).uncheck();
  await expect.poll(() => store.rules[0]?.enabled).toBe(false);
  await section.getByTestId("rule").nth(1).getByRole("button", { name: "Premakni gor" }).click();
  await expect(section.getByTestId("rule").first()).toContainText("zadeva vsebuje »Račun«");
  await section.getByTestId("rule").first().getByRole("button", { name: "Izbriši" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Izbriši" }).click();
  await expect(section.getByTestId("rule")).toHaveCount(1);
  expect(store.calls.filter((c) => !c.startsWith("GET"))).toEqual(["POST /api/v1/rules", "POST /api/v1/rules", "PUT /api/v1/rules/:id", "PUT /api/v1/rules/order", "DELETE /api/v1/rules/:id"]);
});

test("Ustvari pravilo iz tega sporočila opens the form with the sender and the conversation's mailbox; blocked senders list and unblock", async ({ page, api, store }) => {
  store.blocked.push({ id: "00000000-0000-4000-8000-0000000000b1", kind: "domain", value: "spam.example.test", createdAt: "2026-12-13T10:00:00.000Z" });
  const thread = api.threads.threads.find((th) => th.participants.some((p) => !p.isSelf))!;
  await page.goto(`/mail/inbox?thread=${thread.id}`);
  const reader = page.getByRole("region", { name: "Pogovor" });
  await reader.getByRole("button", { name: /^Več dejanj: / }).last().click();
  await reader.getByTestId("rule-from-message").click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Pravila" });
  const form = section.getByTestId("rule-form");
  await expect(form).toBeVisible();
  await expect(form.getByTestId("rule-from")).not.toHaveValue("");
  await expect(form.getByTestId("rule-mailbox")).toHaveValue(thread.mailboxId);
  await expect(form.getByTestId("rule-move")).toHaveValue("archive");

  await expect(section.getByTestId("blocked-sender")).toHaveText(/celotna domena spam\.example\.test/);
  await section.getByTestId("blocked-sender").getByRole("button", { name: "Odblokiraj" }).click();
  await expect(section.getByTestId("blocked-empty")).toBeVisible();
  expect(store.blocked).toEqual([]);
});
