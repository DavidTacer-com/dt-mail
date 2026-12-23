import { expect, test as base, type Locator, type Page } from "@playwright/test";
import { FIXTURE_MAILBOX_PASSWORD } from "../app/_lib/api/fixtures";
import { mockApi, type MockOptions, type MockState } from "./mock-api";

/** TASK-033-2: adding a mailbox (known and manual servers, every error state) and a new password (mocked api). */
const test = base.extend<{ errors: string[]; api: MockState; mockOptions: MockOptions }>({
  mockOptions: [{}, { option: true }],
  api: [async ({ page, mockOptions }, use) => use(await mockApi(page, mockOptions)), { auto: true }],
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      // Failed requests the tests provoke are logged by the browser; everything else fails the test.
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
      page.on("pageerror", (e) => errors.push(String(e)));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

const PRODAJA = "00000000-0000-4000-8000-000000000103";

async function sidebar(page: Page, isMobile: boolean): Promise<Locator> {
  if (isMobile) {
    await page.getByRole("button", { name: "Meni" }).click();
    return page.getByRole("dialog", { name: "Meni" });
  }
  return page.locator("aside");
}
const switcher = (scope: Locator) => scope.getByRole("navigation", { name: "Nabiralniki" });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Dodaj nabiralnik" });
/** The one message shown (under its field, or the dialog's own line for the rest). */
const alert = (page: Page) => dialog(page).getByRole("alert").filter({ hasText: /\S/ });

async function openAdd(page: Page, isMobile: boolean) {
  await page.goto("/mail/inbox");
  await page.getByRole("heading", { level: 1 }).waitFor();
  await switcher(await sidebar(page, isMobile)).getByRole("button", { name: "Dodaj nabiralnik" }).click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByLabel("E-naslov")).toBeFocused();
}
async function fill(page: Page, email: string, password: string) {
  await dialog(page).getByLabel("E-naslov").fill(email);
  await dialog(page).getByLabel("Geslo nabiralnika").fill(password);
}
const submit = (page: Page) => dialog(page).getByRole("button", { name: "Dodaj", exact: true }).click();

test("a mailbox on a known server is added and shows as syncing until its first sync", async ({ page, api, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "ana@primer.si", FIXTURE_MAILBOX_PASSWORD);
  await submit(page);
  await expect(dialog(page)).toBeHidden();
  await expect(page.getByRole("status")).toContainText("Nabiralnik ana@primer.si je dodan. Sinhronizacija poteka.");
  const write = api.mailboxWrites.at(-1)!;
  expect(write).toMatchObject({ method: "POST", body: { email: "ana@primer.si", password: FIXTURE_MAILBOX_PASSWORD }, csrf: "fixture-csrf-token" });
  expect(write.body).not.toHaveProperty("manual");
  expect(write.key).toMatch(/^[0-9a-f-]{36}$/);

  const entry = switcher(await sidebar(page, isMobile)).getByRole("link", { name: /^ana@primer\.si/ });
  await expect(entry).toContainText("Sinhronizacija …");
  // The list is polled while a mailbox syncs: the state clears by itself (fixture: after two reads).
  await expect(entry).not.toContainText("Sinhronizacija …", { timeout: 15_000 });
  // It is a sender now: a new message offers it in From.
  if (isMobile) await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
  await expect(page.getByRole("combobox", { name: "Od" }).getByRole("option", { name: "ana@primer.si" })).toBeAttached();
});

test("an unknown server asks for the server settings, with the domain's hosts suggested", async ({ page, api, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "eva@domena.si", FIXTURE_MAILBOX_PASSWORD);
  await submit(page);
  await expect(dialog(page).getByRole("heading", { name: "Podatki strežnika" })).toBeFocused();
  await expect(dialog(page)).toContainText("Strežnika za domena.si ne poznamo.");
  const imap = dialog(page).getByRole("group", { name: "Dohodna pošta (IMAP)" });
  const smtp = dialog(page).getByRole("group", { name: "Odhodna pošta (SMTP)" });
  await expect(imap.getByLabel("Strežnik")).toHaveValue("imap.domena.si");
  await expect(smtp.getByLabel("Strežnik")).toHaveValue("smtp.domena.si");
  // The usual security follows the port.
  await imap.getByLabel("Vrata").selectOption("143");
  await expect(imap.getByLabel("Varnost")).toHaveValue("starttls");
  await smtp.getByLabel("Vrata").selectOption("587");
  await dialog(page).getByLabel("Uporabniško ime").fill("eva");
  await submit(page);
  await expect(dialog(page)).toBeHidden();
  expect(api.mailboxWrites.at(-1)!.body).toEqual({
    email: "eva@domena.si",
    password: FIXTURE_MAILBOX_PASSWORD,
    manual: { imap: { host: "imap.domena.si", port: 143, tls: "starttls" }, smtp: { host: "smtp.domena.si", port: 587, tls: "starttls" }, username: "eva" },
  });
  await expect(switcher(await sidebar(page, isMobile)).getByRole("link", { name: /^eva@domena\.si/ })).toBeVisible();
});

test("a mailbox at Domenca.com is added with its published settings, no server step (TASK-077)", async ({ page, api, isMobile }) => {
  await openAdd(page, isMobile);
  const provider = dialog(page).getByLabel("Ponudnik e-pošte");
  await expect(provider).toHaveValue("default");
  await expect(provider.locator("option:checked")).toHaveText("DataVallis (privzeto)");
  await fill(page, "info@firma.si", FIXTURE_MAILBOX_PASSWORD);
  await provider.selectOption({ label: "Domenca.com" });
  await submit(page);
  await expect(dialog(page)).toBeHidden();
  expect(api.mailboxWrites.at(-1)!.body).toEqual({
    email: "info@firma.si",
    password: FIXTURE_MAILBOX_PASSWORD,
    manual: { imap: { host: "mail.firma.si", port: 993, tls: "tls" }, smtp: { host: "mail.firma.si", port: 465, tls: "tls" } },
  });
  await expect(switcher(await sidebar(page, isMobile)).getByRole("link", { name: /^info@firma\.si/ })).toBeVisible();
});

test("Domenca.com settings that do not work open the server step to fix them; a DataVallis address says to pick the default", async ({ page, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "info@firma.invalid", FIXTURE_MAILBOX_PASSWORD);
  await dialog(page).getByLabel("Ponudnik e-pošte").selectOption({ label: "Domenca.com" });
  await submit(page);
  await expect(dialog(page)).toContainText("Podatke strežnika smo izpolnili po navodilih ponudnika Domenca.com.");
  const imapHost = dialog(page).getByRole("group", { name: "Dohodna pošta (IMAP)" }).getByLabel("Strežnik");
  await expect(imapHost).toHaveValue("mail.firma.invalid");
  await expect(alert(page)).toHaveText("Tega strežnika ni mogoče najti. Preverite ime.");
  await dialog(page).getByRole("button", { name: "Nazaj" }).click();
  await dialog(page).getByLabel("E-naslov").fill("ana@primer.si");
  await submit(page);
  await expect(alert(page)).toHaveText("Ta naslov je na strežniku DataVallis. Kot ponudnika izberite DataVallis (privzeto).");
  await expect(dialog(page).getByLabel("E-naslov")).toBeFocused();
  await dialog(page).getByLabel("Ponudnik e-pošte").selectOption({ label: "DataVallis (privzeto)" });
  await submit(page);
  await expect(dialog(page)).toBeHidden();
});

test("another provider goes to the server step first, with the domain's hosts suggested (TASK-077)", async ({ page, api, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "eva@domena.si", FIXTURE_MAILBOX_PASSWORD);
  await dialog(page).getByLabel("Ponudnik e-pošte").selectOption({ label: "Drug ponudnik" });
  const writes = api.mailboxWrites.length;
  await dialog(page).getByRole("button", { name: "Naprej" }).click();
  await expect(dialog(page).getByRole("heading", { name: "Podatki strežnika" })).toBeFocused();
  await expect(dialog(page)).toContainText("Vpišite podatke strežnika za domena.si");
  expect(api.mailboxWrites.length).toBe(writes); // nothing sent before the settings
  await expect(dialog(page).getByRole("group", { name: "Dohodna pošta (IMAP)" }).getByLabel("Strežnik")).toHaveValue("imap.domena.si");
  await submit(page);
  await expect(dialog(page)).toBeHidden();
  expect(api.mailboxWrites.at(-1)!.body).toMatchObject({ email: "eva@domena.si", manual: { imap: { host: "imap.domena.si" } } });
});

test("server step errors point at the host; back keeps the address", async ({ page, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "eva@domena.si", FIXTURE_MAILBOX_PASSWORD);
  await submit(page);
  const imapHost = dialog(page).getByRole("group", { name: "Dohodna pošta (IMAP)" }).getByLabel("Strežnik");
  await imapHost.fill("localhost");
  await submit(page);
  await expect(alert(page)).toHaveText("S tem strežnikom se ne moremo povezati.");
  await expect(imapHost).toHaveAttribute("aria-invalid", "true");
  await expect(imapHost).toBeFocused();
  // The message is the field's description, next to it.
  await expect(imapHost).toHaveAccessibleDescription("S tem strežnikom se ne moremo povezati.");
  await expect(imapHost).toHaveAccessibleName("Strežnik"); // the message describes the field, it is not its name
  await imapHost.fill("imap.ne-obstaja.invalid");
  await submit(page);
  await expect(alert(page)).toHaveText("Tega strežnika ni mogoče najti. Preverite ime.");
  await imapHost.fill("10.0.0.1");
  await submit(page);
  await expect(alert(page)).toHaveText("Vpišite ime strežnika, na primer imap.primer.si (ne naslova IP).");
  await imapHost.fill("nedosegljiv.domena.si");
  await submit(page);
  await expect(alert(page)).toHaveText("Strežnik za dohodno pošto (IMAP) ni dosegljiv. Preverite strežnik, vrata in varnost.");
  await dialog(page).getByRole("button", { name: "Nazaj" }).click();
  await expect(dialog(page).getByLabel("E-naslov")).toHaveValue("eva@domena.si");
  await expect(alert(page)).toHaveCount(0);
  // Forward again: the server step keeps what was typed, the password is still in the form, and it can succeed.
  await submit(page);
  await expect(imapHost).toHaveValue("nedosegljiv.domena.si");
  await imapHost.fill("imap.domena.si");
  await submit(page);
  await expect(dialog(page)).toBeHidden();
});

test("a known provider's server or login name on the server step is refused on that field", async ({ page, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "eva@domena.si", FIXTURE_MAILBOX_PASSWORD);
  await submit(page);
  const imapHost = dialog(page).getByRole("group", { name: "Dohodna pošta (IMAP)" }).getByLabel("Strežnik");
  await imapHost.fill("imap.primer.si");
  await submit(page);
  await expect(alert(page)).toHaveText("Ta strežnik je pri ponudniku, ki ga poznamo: naslove pri njem dodajte brez podatkov strežnika.");
  await expect(imapHost).toBeFocused();
  await expect(imapHost).toHaveValue("imap.primer.si"); // nothing reset
  await imapHost.fill("imap.domena.si");
  const username = dialog(page).getByLabel("Uporabniško ime");
  await username.fill("ana@primer.si");
  await submit(page);
  await expect(alert(page)).toHaveText("To uporabniško ime je naslov pri ponudniku, ki ga poznamo. Dodajte ga kot svoj nabiralnik.");
  await expect(username).toBeFocused();
});

test("a wrong password says so without telling whether the address exists; already added is named", async ({ page, api, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "ana@primer.si", "napacno-geslo");
  await submit(page);
  await expect(alert(page)).toHaveText("Prijava v ta nabiralnik ni uspela. Preverite naslov in geslo.");
  const password = dialog(page).getByLabel("Geslo nabiralnika");
  await expect(password).toHaveAttribute("aria-invalid", "true");
  await expect(password).toBeFocused();
  await expect(dialog(page)).toBeVisible();
  // The same request again keeps its Idempotency-Key; a changed one gets a new key.
  await submit(page);
  await expect(alert(page)).toHaveText("Prijava v ta nabiralnik ni uspela. Preverite naslov in geslo.");
  const keys = api.mailboxWrites.map((w) => w.key);
  expect(keys[1]).toBe(keys[0]);

  await fill(page, "eva@zgled-studio.si", FIXTURE_MAILBOX_PASSWORD);
  await submit(page);
  await expect(alert(page)).toHaveText("Ta nabiralnik je že dodan.");
  await expect(dialog(page).getByLabel("E-naslov")).toHaveAttribute("aria-invalid", "true");
});

test("a wrong password found on the server step is fixed there", async ({ page, api, isMobile }) => {
  await openAdd(page, isMobile);
  await fill(page, "eva@domena.si", "napacno-geslo");
  await submit(page); // unknown server first
  await submit(page); // then the server refuses the password
  await expect(alert(page)).toHaveText("Prijava v ta nabiralnik ni uspela. Preverite naslov in geslo.");
  const password = dialog(page).getByLabel("Geslo nabiralnika");
  await expect(password).toBeFocused();
  await password.fill(FIXTURE_MAILBOX_PASSWORD);
  await submit(page);
  await expect(dialog(page)).toBeHidden();
  expect(api.mailboxWrites.at(-1)!.body).toMatchObject({ email: "eva@domena.si", manual: { imap: { host: "imap.domena.si" } } });
  expect(new Set(api.mailboxWrites.map((w) => w.key)).size).toBe(api.mailboxWrites.length); // three different bodies
});

test.describe("rate limited", () => {
  test.use({ mockOptions: { mailboxWriteError: { status: 429, code: "rate_limited", retryAfter: 90 } } });
  test("says when to try again; Escape closes and focus returns", async ({ page, isMobile }) => {
    await openAdd(page, isMobile);
    await fill(page, "ana@primer.si", FIXTURE_MAILBOX_PASSWORD);
    await submit(page);
    await expect(alert(page)).toHaveText("Preveč poskusov. Poskusite znova čez 2 minuti.");
    await page.keyboard.press("Escape");
    await expect(dialog(page)).toBeHidden();
    if (!isMobile) await expect(page.locator("aside").getByRole("button", { name: "Dodaj nabiralnik" })).toBeFocused();
  });
});

test.describe("too many mailboxes", () => {
  test.use({ mockOptions: { mailboxWriteError: { status: 400, code: "validation_failed", details: [{ field: "email", issue: "too_many_mailboxes" }] } } });
  test("says the limit", async ({ page, isMobile }) => {
    await openAdd(page, isMobile);
    await fill(page, "ana@primer.si", FIXTURE_MAILBOX_PASSWORD);
    await submit(page);
    await expect(alert(page)).toHaveText("Dodate lahko največ 30 nabiralnikov.");
  });
});

test.describe("server for the address not found", () => {
  test.use({ mockOptions: { mailboxWriteError: { status: 503, code: "unavailable", details: [{ field: "server", issue: "dns" }] } } });
  test("says so", async ({ page, isMobile }) => {
    await openAdd(page, isMobile);
    await fill(page, "ana@primer.si", FIXTURE_MAILBOX_PASSWORD);
    await submit(page);
    await expect(alert(page)).toHaveText("Strežnika za ta naslov ni bilo mogoče najti.");
  });
});

test.describe("a mailbox whose password the server refused", () => {
  test.use({ mockOptions: { mailboxes: (b) => b.map((m) => (m.id === PRODAJA ? { ...m, syncState: "error" } : m)) } });
  test("gets a new password from the switcher", async ({ page, api, isMobile }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await switcher(await sidebar(page, isMobile)).getByRole("button", { name: "Vnesi novo geslo: prodaja@primer.si" }).click();
    const d = page.getByRole("dialog", { name: "Novo geslo za nabiralnik" });
    await expect(d).toContainText("prodaja@primer.si");
    await expect(d).toContainText("Strežnik je zavrnil shranjeno geslo.");
    // Its cache is still there (TASK-023-3): no purge line, no purge tooltip.
    await expect(d).not.toContainText("je bila njegova kopija pošte izbrisana");
    const password = d.getByLabel("Geslo nabiralnika");
    await expect(password).toBeFocused();
    await password.fill("napacno-geslo");
    await d.getByRole("button", { name: "Shrani geslo" }).click();
    await expect(d.getByRole("alert").filter({ hasText: /\S/ })).toHaveText("Strežnik je zavrnil to geslo. Preverite ga in poskusite znova.");
    await expect(password).toBeFocused();
    await password.fill(FIXTURE_MAILBOX_PASSWORD);
    await d.getByRole("button", { name: "Shrani geslo" }).click();
    await expect(d).toBeHidden();
    await expect(page.getByRole("status")).toContainText("Geslo je shranjeno. Sinhronizacija za prodaja@primer.si se nadaljuje.");
    expect(api.mailboxWrites.at(-1)).toMatchObject({ method: "PATCH", id: PRODAJA, body: { password: FIXTURE_MAILBOX_PASSWORD }, csrf: "fixture-csrf-token" });
    const nav = switcher(await sidebar(page, isMobile));
    await expect(nav.getByText("Potrebno je novo geslo")).toHaveCount(0);
    await expect(nav.getByRole("button", { name: /^Vnesi novo geslo/ })).toHaveCount(0);
  });
});

test.describe("a paused mailbox whose cache was purged after 7 days (TASK-023-3)", () => {
  test.use({ mockOptions: { mailboxes: (b) => b.map((m) => (m.id === PRODAJA ? { ...m, syncState: "error", cachePurged: true } : m)) } });
  test("still asks for a new password and says the mail comes back after it", async ({ page, isMobile }) => {
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    // Its mail is gone, as on the server after the purge: no rows tagged with it in All inboxes.
    await expect(page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").first()).toBeVisible();
    await expect(page.getByRole("list", { name: "Prejeto" }).getByText("prodaja", { exact: true })).toHaveCount(0);
    const nav = switcher(await sidebar(page, isMobile));
    await expect(nav.getByText("Potrebno je novo geslo")).toHaveCount(1);
    const action = nav.getByRole("button", { name: "Vnesi novo geslo: prodaja@primer.si" });
    if (isMobile) expect((await action.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    else {
      // The row says where the mail went before the dialog is opened (tooltip and its description).
      await action.focus();
      await expect(page.getByRole("tooltip")).toHaveText("Kopija pošte je izbrisana iz DT Mail; pošta je še vedno na strežniku.");
      await expect(action).toHaveAccessibleDescription("Kopija pošte je izbrisana iz DT Mail; pošta je še vedno na strežniku.");
    }
    await action.click();
    const d = page.getByRole("dialog", { name: "Novo geslo za nabiralnik" });
    await expect(d).toContainText("Ker nabiralnik več kot 7 dni ni imel veljavnega gesla, je bila njegova kopija pošte izbrisana iz DT Mail. Pošta je še vedno na strežniku in se bo po novem geslu znova prenesla.");
  });
});
