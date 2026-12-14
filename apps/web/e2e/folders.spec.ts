import { expect, test as base, type Page } from "@playwright/test";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/**
 * TASK-067: the user's own folders under the mailbox in the sidebar ("Moje mape"), "Nova mapa", a folder's "⋯" (Nova
 * podmapa, Preimenuj, Izbriši mapo), the folder page, "Premakni v" with "Ustvari novo mapo" from the selection bar and
 * the open conversation, the refusals the api explains, and the rule form's "Ustvari novo mapo". Desktop and phone.
 */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("console", (m) => m.type() === "error" && !/Blocked script execution in 'about:srcdoc'|status of 409|status of 503/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const MAILBOX = "00000000-0000-4000-8000-000000000101";
const rows = (page: Page) => page.getByRole("list", { name: "Prejeto", exact: true }).getByRole("listitem");
const dialog = (page: Page) => page.getByTestId("folder-dialog");

/** The sidebar: in the page on desktop, in the drawer on a phone (opened first). */
async function sidebar(page: Page) {
  // The drawer below the md breakpoint (768 px), as the shell.
  if ((page.viewportSize()?.width ?? 1440) < 768) {
    const drawer = page.getByRole("dialog", { name: "Meni" });
    if (!(await drawer.isVisible())) await page.getByRole("button", { name: "Meni" }).click();
    return drawer;
  }
  return page.locator("aside");
}
const myFolders = async (page: Page) => (await sidebar(page)).getByRole("navigation", { name: "Moje mape" });

async function createFolder(page: Page, name: string) {
  await (await myFolders(page)).getByRole("button", { name: "Nova mapa" }).click();
  await expect(dialog(page)).toBeVisible();
  await dialog(page).getByLabel("Ime mape").fill(name);
  await dialog(page).getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog(page)).toBeHidden();
}

async function folderMenu(page: Page, name: string) {
  const nav = await myFolders(page);
  await nav.getByRole("button", { name: `Možnosti mape ${name}` }).click();
  return nav;
}

test("create, nest, rename and delete a folder in one mailbox; role folders are never listed", async ({ page, api }) => {
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  await expect(rows(page).first()).toBeVisible();
  await createFolder(page, "  Računi ");
  await expect(page.getByRole("status")).toContainText("Mapa »Računi« je ustvarjena.");
  expect(api.folderWrites.at(-1)).toMatchObject({ method: "POST", body: { mailboxId: MAILBOX, name: "  Računi " }, csrf: "fixture-csrf-token" });
  let nav = await myFolders(page);
  await expect(nav.getByRole("link", { name: "Računi" })).toBeVisible();
  // Only user folders: the role folders are the views above.
  await expect(nav.getByRole("link")).toHaveCount(1);

  await folderMenu(page, "Računi");
  await nav.getByRole("button", { name: "Nova podmapa" }).click();
  await expect(dialog(page).getByRole("heading")).toHaveText("Nova podmapa v mapi Računi");
  await dialog(page).getByLabel("Ime mape").fill("2026");
  await dialog(page).getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog(page)).toBeHidden();
  nav = await myFolders(page);
  await expect(nav.getByRole("link")).toHaveText(["Računi", "2026"]);
  expect(api.folderWrites.at(-1)).toMatchObject({ method: "POST", body: { parentId: expect.any(String) } });

  await folderMenu(page, "Računi");
  await nav.getByRole("button", { name: "Preimenuj" }).click();
  await expect(dialog(page).getByLabel("Ime mape")).toHaveValue("Računi");
  await dialog(page).getByLabel("Ime mape").fill("Plačano");
  await dialog(page).getByRole("button", { name: "Shrani" }).click();
  await expect(dialog(page)).toBeHidden();
  nav = await myFolders(page);
  await expect(nav.getByRole("link")).toHaveText(["Plačano", "2026"]);

  // A parent with a subfolder is refused by the api: the toast says why, nothing changes.
  await folderMenu(page, "Plačano");
  await nav.getByRole("button", { name: "Izbriši mapo" }).click();
  await page.getByRole("alertdialog", { name: "Izbrišem mapo »Plačano«?" }).getByRole("button", { name: "Izbriši mapo" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "ima podmape" })).toBeVisible();
  nav = await myFolders(page);
  await expect(nav.getByRole("link")).toHaveText(["Plačano", "2026"]);

  await folderMenu(page, "2026");
  await nav.getByRole("button", { name: "Izbriši mapo" }).click();
  await page.getByRole("alertdialog", { name: "Izbrišem mapo »2026«?" }).getByRole("button", { name: "Izbriši mapo" }).click();
  await expect(page.getByRole("status")).toContainText("Mapa »2026« je izbrisana.");
  nav = await myFolders(page);
  await expect(nav.getByRole("link")).toHaveText(["Plačano"]);
});

test("names are checked before sending; the server's answer is shown in the dialog", async ({ page, api }) => {
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  await createFolder(page, "Projekti");
  await (await myFolders(page)).getByRole("button", { name: "Nova mapa" }).click();
  const before = api.folderWrites.length;
  await dialog(page).getByLabel("Ime mape").fill("a/b");
  await dialog(page).getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("ne sme vsebovati znaka »/«");
  expect(api.folderWrites).toHaveLength(before);
  await dialog(page).getByLabel("Ime mape").fill("PROJEKTI");
  await dialog(page).getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog(page).getByRole("alert")).toHaveText("Mapa s tem imenom že obstaja.");
  await expect(dialog(page).getByLabel("Ime mape")).toBeFocused();
  await dialog(page).getByRole("button", { name: "Prekliči" }).click();
  await expect(dialog(page)).toBeHidden();
});

test.describe("unreachable server", () => {
  test.use({ mockOptions: { folderUnavailable: true } });
  test("503 says the mail server cannot be reached; the dialog stays open", async ({ page }) => {
    await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
    await (await myFolders(page)).getByRole("button", { name: "Nova mapa" }).click();
    await dialog(page).getByLabel("Ime mape").fill("Kasneje");
    await dialog(page).getByRole("button", { name: "Ustvari" }).click();
    await expect(dialog(page).getByRole("alert")).toContainText("Strežnika za pošto trenutno ni mogoče doseči");
  });
});

test("All inboxes: Nova mapa asks for the mailbox; the folder shows under that mailbox's address", async ({ page }) => {
  await page.goto("/mail/inbox");
  await (await myFolders(page)).getByRole("button", { name: "Nova mapa" }).click();
  await dialog(page).getByTestId("folder-mailbox").selectOption({ label: "eva@zgled-studio.si" });
  await dialog(page).getByLabel("Ime mape").fill("Evine");
  await dialog(page).getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect((await myFolders(page)).getByRole("list", { name: "eva@zgled-studio.si" }).getByRole("link", { name: "Evine" })).toBeVisible();
});

test("Premakni v from the selection: Ustvari novo mapo makes it and moves there; the folder page lists it; a non-empty folder is not deleted", async ({ page, api }) => {
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  const id = (await rows(page).first().getAttribute("data-thread-id"))!;
  const row = page.locator(`li[data-thread-id="${id}"]`);
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar", { name: "Dejanja", exact: true }).getByRole("button", { name: "Premakni v" }).click();
  const picker = page.getByTestId("move-dialog");
  await expect(picker).toBeVisible();
  await expect(picker).toContainText("Ta nabiralnik še nima svojih map.");
  await picker.getByRole("button", { name: "Ustvari novo mapo" }).click();
  await dialog(page).getByLabel("Ime mape").fill("Stranke");
  await dialog(page).getByRole("button", { name: "Ustvari" }).click();
  await expect(page.getByRole("status")).toContainText("Premaknjeno v »Stranke«.");
  await expect(row).toHaveCount(0);
  expect(api.actions.at(-1)).toMatchObject({ action: "move", threadIds: [id] });

  await (await myFolders(page)).getByRole("link", { name: "Stranke" }).click();
  await expect(page).toHaveURL(/\/mail\/folder\?mailbox=.*&folder=/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Stranke");
  await expect(page.locator(`li[data-thread-id="${id}"]`)).toBeVisible();

  // Not empty: refused, with "Odpri mapo".
  const nav = await folderMenu(page, "Stranke");
  await nav.getByRole("button", { name: "Izbriši mapo" }).click();
  await page.getByRole("alertdialog", { name: "Izbrišem mapo »Stranke«?" }).getByRole("button", { name: "Izbriši mapo" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "ni prazna" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Odpri mapo" })).toBeVisible();
});

test("the open conversation moves into an existing folder from its toolbar", async ({ page, api }) => {
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  await createFolder(page, "Arhiv projektov");
  const id = (await rows(page).first().getAttribute("data-thread-id"))!;
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}&thread=${id}`);
  const reader = page.getByRole("region", { name: "Pogovor" });
  await reader.getByRole("button", { name: "Premakni v" }).click();
  await page.getByTestId("move-dialog").getByRole("button", { name: "Arhiv projektov" }).click();
  await expect(page.getByRole("status")).toContainText("Premaknjeno v »Arhiv projektov«.");
  expect(api.actions.at(-1)).toMatchObject({ action: "move", threadIds: [id] });
});

test("the rule form's Ustvari novo mapo creates the folder and selects it", async ({ page }) => {
  await page.goto(`/mail/inbox?mailbox=${MAILBOX}`);
  await expect(rows(page).first()).toBeVisible();
  if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
  await page.getByRole("button", { name: "Nastavitve" }).click();
  const section = page.getByRole("dialog", { name: "Nastavitve" }).getByRole("region", { name: "Pravila" });
  await section.getByRole("button", { name: "Novo pravilo" }).click();
  const form = section.getByTestId("rule-form");
  await form.getByTestId("rule-mailbox").selectOption(MAILBOX);
  await form.getByTestId("rule-move").selectOption("folder");
  await form.getByTestId("rule-folder").selectOption({ label: "Ustvari novo mapo …" });
  await dialog(page).getByLabel("Ime mape").fill("Računi");
  await dialog(page).getByRole("button", { name: "Ustvari" }).click();
  await expect(dialog(page)).toBeHidden();
  await expect(form.getByTestId("rule-folder").locator("option:checked")).toHaveText("Računi");
});
