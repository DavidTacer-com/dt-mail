import { expect, test } from "@playwright/test";
import { mockApi } from "./mock-api";
import { manyMailboxes } from "./many-mailboxes";
import { BRAND_NEWSLETTER, NEWSLETTER, NOTIFICATION } from "@dt-mail/mail-html/fixtures";
import { sanitizeMailHtml } from "@dt-mail/mail-html";
import { BRIGHT, FLUSH, newsletter, PLAIN_LONG, RECEIPT, WIDE_TABLE } from "./mail-bodies";

/** Proof screenshots for docs/tasks (run with SCREENSHOTS=1); skipped in CI. */
test.skip(!process.env.SCREENSHOTS, "set SCREENSHOTS=1 to write proof screenshots");

for (const scheme of ["light", "dark"] as const) {
  test(`shell ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-014/${info.project.name}-${scheme}.png` });
    if (info.project.name === "mobile") {
      await page.getByRole("button", { name: "Meni" }).click();
      await page.getByRole("dialog").waitFor();
      await page.screenshot({ path: `../../docs/tasks/TASK-014/${info.project.name}-${scheme}-drawer.png` });
    }
  });

  test(`sign-in ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page, { signedIn: false });
    await page.goto("/sign-in");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-014/${info.project.name}-${scheme}-sign-in.png` });
  });

  test(`composer ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
    await page.getByRole("button", { name: "Odgovori", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Besedilo sporočila" });
    await body.waitFor();
    await page.keyboard.type("Hvala, ponudbo potrjujem. Dobava v treh tednih nam ");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type("ustreza");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.type(".");
    await page.getByRole("combobox", { name: "Za", exact: true }).fill("Tomaž <tomaz@klima-servis>,");
    await page.locator('input[type="file"]').setInputFiles({ name: "Naročilnica 2026-118.pdf", mimeType: "application/pdf", buffer: Buffer.alloc(184_000) });
    await page.getByText(/^Shranjeno ob/).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-018/${info.project.name}-${scheme}-reply.png` });
    if (info.project.name === "desktop") {
      // The reply window (docked since TASK-018e), then a new message in the dock.
      await page.getByRole("dialog", { name: "Odgovor" }).screenshot({ path: `../../docs/tasks/TASK-018/desktop-${scheme}-reply-full.png` });
      await page.getByRole("combobox", { name: "Za", exact: true }).first().fill("");
      await page.getByRole("button", { name: "Odstrani tomaz@klima-servis" }).click();
      await page.getByRole("dialog", { name: "Odgovor" }).getByRole("button", { name: "Shrani in zapri" }).click();
      await page.getByRole("dialog", { name: "Odgovor" }).waitFor({ state: "detached" });
      await page.getByRole("complementary").getByRole("button", { name: "Novo sporočilo" }).click();
      await page.getByRole("dialog").getByRole("combobox", { name: "Za", exact: true }).fill("ana@primer.si,");
      await page.getByRole("dialog").getByRole("textbox", { name: "Zadeva" }).fill("Termin za ogled prostorov");
      await page.getByRole("dialog").getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
      await page.keyboard.type("Pozdravljeni, ali vam ustreza četrtek ob desetih?");
      await page.getByRole("dialog").getByText(/^Shranjeno ob/).first().waitFor();
      await page.screenshot({ path: `../../docs/tasks/TASK-018/desktop-${scheme}-new.png` });
    }
  });

  test(`reply docked ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
    await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).click();
    await page.getByRole("dialog", { name: "Odgovor" }).getByRole("textbox", { name: "Besedilo sporočila" }).waitFor();
    await page.keyboard.type("Hvala, potrjujem.");
    await page.getByText(/^Shranjeno ob/).first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-018e/${info.project.name}-${scheme}-reply.png` });
  });

  test(`send ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await page.clock.install();
    const api = await mockApi(page, { sendRateLimited: 1750 });
    const dir = `../../docs/tasks/TASK-018b/${info.project.name}-${scheme}`;
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
    const c = page.getByRole("dialog").last();
    await c.getByRole("combobox", { name: "Za", exact: true }).fill("ana@primer.si,");
    await c.getByRole("textbox", { name: "Zadeva" }).fill("Termin za ogled prostorov");
    await c.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
    await page.keyboard.type("Pozdravljeni, ali vam ustreza četrtek ob desetih?");
    await c.getByRole("button", { name: "Pošlji" }).click();
    await c.getByRole("alert").waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${dir}-rate-limited.png` });
    api.sendLimited = null;
    api.drafts.sendOutcome = { state: "failed", errorCode: "smtp_rejected" };
    await c.getByRole("button", { name: "Pošlji" }).click();
    await page.getByRole("button", { name: "Razveljavi pošiljanje" }).waitFor();
    await page.screenshot({ path: `${dir}-undo.png` });
    api.skew += 12_000;
    await page.clock.fastForward(12_000);
    await page.getByRole("button", { name: "Odpri osnutek" }).waitFor();
    await page.screenshot({ path: `${dir}-failed.png` });
  });

  // TASK-016b / TASK-016c: message bodies (SHOT_TAG=before|after keeps both sets side by side).
  for (const [kind, html] of [
    ["newsletter", (images: "blocked" | "shown", origin: string) => newsletter(origin, { images })],
    ["plain", PLAIN_LONG],
    ["wide-table", WIDE_TABLE],
    ["receipt", RECEIPT],
    ["flush", FLUSH],
    ["bright", BRIGHT],
  ] as const) {
    test(`body ${kind} ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page, { htmlOverride: html });
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
      const frame = page.frameLocator('iframe[title^="Vsebina sporočila"]');
      await frame.locator("body").getByText(/Pozdravljeni|Pisarna Plus|Hvala za naročilo|Jesenska/).first().waitFor();
      await page.waitForTimeout(400);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `../../docs/tasks/TASK-016c/${info.project.name}-${scheme}-${kind}-${process.env.SHOT_TAG ?? "after"}.png` });
      const toggle = page.getByRole("button", { name: "Prikaži v izvirnih barvah" });
      if (scheme === "dark" && (await toggle.count())) {
        await toggle.click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: `../../docs/tasks/TASK-016c/${info.project.name}-${scheme}-${kind}-original.png` });
        await toggle.click(); // forget the sender again for the next shots
      }
    });
  }

  // TASK-016d: fidelity of real-world layouts (raw synthetic mail through the server's sanitiser, images blocked).
  for (const [kind, raw, marker] of [
    ["notification", NOTIFICATION, "Vaš profil si je ogledalo 4 ljudi"],
    ["newsletter", NEWSLETTER, "Jesenska kolekcija"],
    ["fontless", `<p>Pozdravljeni,</p><p>${"Na sestanku smo pregledali razpored del za prenovo pisarne. ".repeat(4)}</p><p>Lep pozdrav,<br>Mojca</p>`, "Pozdravljeni,"],
  ] as const) {
    test(`fidelity ${kind} ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page, { htmlOverride: sanitizeMailHtml(raw).html });
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
      const frame = page.frameLocator('iframe[title^="Vsebina sporočila"]');
      await frame.locator("body").getByText(marker, { exact: true }).first().waitFor();
      await page.waitForTimeout(400);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `../../docs/tasks/TASK-016d/${info.project.name}-${scheme}-${kind}-${process.env.SHOT_TAG ?? "after"}.png` });
    });
  }

  // TASK-016f: reading pane width (tablet, desktop, wide, very wide; phones in the mobile project) and the contrast of
  // blocked logos' alt text on the bands they sit on. SHOT_TAG=before|after.
  const PLAIN = `Pozdravljeni,\n\n${"Na sestanku smo pregledali razpored del za prenovo pisarne in se dogovorili za nove roke. ".repeat(6)}\n\n> ${"Ali lahko pošljete posodobljen tloris do petka? ".repeat(3)}\n\nLep pozdrav,\nMojca`;
  for (const [kind, options, marker] of [
    ["brand", { htmlOverride: sanitizeMailHtml(BRAND_NEWSLETTER).html }, "Delajte hitreje na vseh napravah"],
    ["plain", { textOverride: PLAIN }, "Pozdravljeni,"],
  ] as const) {
    test(`width ${kind} ${scheme}`, async ({ page }, info) => {
      const sizes = info.project.name === "desktop" ? [834, 1280, 1920, 2560].map((w) => [String(w), w] as const) : [["mobile", 0] as const];
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page, options);
      for (const [name, width] of sizes) {
        if (width) await page.setViewportSize({ width, height: 1000 });
        await page.goto("/mail/inbox");
        await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
        const where = kind === "plain" ? page.getByRole("region", { name: "Pogovor" }) : page.frameLocator('iframe[title^="Vsebina sporočila"]').locator("body");
        await where.getByText(marker, { exact: true }).first().waitFor();
        await page.waitForTimeout(400);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `../../docs/tasks/TASK-016f/${name}-${scheme}-${kind}-${process.env.SHOT_TAG ?? "after"}.png` });
      }
    });
  }

  test(`mailboxes ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page, { mailboxes: (b) => b.map((m, i) => (i === 2 ? { ...m, syncState: "error" } : i === 1 ? { ...m, syncState: "syncing" } : m)) });
    await page.goto("/mail/inbox");
    const list = page.getByRole("list", { name: "Prejeto" });
    await list.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const dir = "../../docs/tasks/TASK-033";
    const openSecond = async () => {
      await list.getByRole("link").nth(1).click();
      await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
    };
    if (info.project.name === "desktop") {
      await openSecond();
      await page.mouse.move(700, 880);
      await page.screenshot({ path: `${dir}/desktop-${scheme}-all-inboxes.png` });
      await page.locator("aside").getByRole("link", { name: /^eva@zgled-studio\.si/ }).click();
      await page.getByRole("region", { name: "Prejeto" }).locator("header").getByText("eva@zgled-studio.si").waitFor();
      await page.mouse.move(700, 880);
      await page.screenshot({ path: `${dir}/desktop-${scheme}-one-mailbox.png` });
    } else {
      await page.screenshot({ path: `${dir}/mobile-${scheme}-all-inboxes.png` });
      await page.getByRole("button", { name: "Meni" }).click();
      const drawer = page.getByRole("dialog");
      await drawer.waitFor();
      await page.screenshot({ path: `${dir}/mobile-${scheme}-drawer.png` });
      await drawer.getByRole("link", { name: /^eva@zgled-studio\.si/ }).click();
      await page.getByRole("region", { name: "Prejeto" }).locator("header").getByText("eva@zgled-studio.si").waitFor();
      await page.screenshot({ path: `${dir}/mobile-${scheme}-one-mailbox.png` });
      await openSecond();
      await page.screenshot({ path: `${dir}/mobile-${scheme}-thread.png` });
    }
  });


  test(`add mailbox ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page, { mailboxes: (b) => b.map((m, i) => (i === 2 ? { ...m, syncState: "error" } : m)) });
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    const dir = "../../docs/tasks/TASK-033";
    const p = info.project.name;
    const side = async () => {
      if (p === "mobile") {
        await page.getByRole("button", { name: "Meni" }).click();
        return page.getByRole("dialog", { name: "Meni" });
      }
      return page.locator("aside");
    };
    await (await side()).getByRole("button", { name: "Dodaj nabiralnik" }).click();
    const d = page.getByRole("dialog", { name: "Dodaj nabiralnik" });
    await d.getByLabel("E-naslov").fill("ana@primer.si");
    await d.getByLabel("Geslo nabiralnika").fill("napacno-geslo");
    await d.getByRole("button", { name: "Dodaj", exact: true }).click();
    await d.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
    await page.screenshot({ path: `${dir}/${p}-${scheme}-add-error.png` });
    await d.getByLabel("E-naslov").fill("eva@domena.si");
    await d.getByRole("button", { name: "Dodaj", exact: true }).click();
    await d.getByRole("heading", { name: "Podatki strežnika" }).waitFor();
    await d.getByRole("group", { name: "Dohodna pošta (IMAP)" }).getByLabel("Strežnik").fill("localhost");
    await d.getByRole("button", { name: "Dodaj", exact: true }).click();
    await d.getByRole("alert").filter({ hasText: /\S/ }).waitFor();
    await page.screenshot({ path: `${dir}/${p}-${scheme}-add-servers.png` });
    await page.keyboard.press("Escape");
    await (await side()).getByRole("button", { name: /^Vnesi novo geslo/ }).click();
    await page.getByRole("dialog", { name: "Novo geslo za nabiralnik" }).waitFor();
    await page.screenshot({ path: `${dir}/${p}-${scheme}-new-password.png` });
  });

  test(`quick actions and unread ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    const dir = `../../docs/tasks/TASK-034/${info.project.name}-${scheme}`;
    if (info.project.name === "desktop") {
      await page.goto("/mail/inbox");
      const row = page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").nth(1);
      await row.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await row.hover();
      await row.getByRole("button", { name: /^Izbriši: / }).hover();
      await page.getByRole("tooltip").waitFor();
      await page.waitForTimeout(200); // past the 80 ms fade-in
      await page.screenshot({ path: `${dir}-hover-delete.png` });
      await page.goto("/mail/unread");
      const list = page.getByRole("list", { name: "Neprebrano" });
      await list.getByRole("link").first().click();
      await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
      await page.mouse.move(700, 880);
      await page.screenshot({ path: `${dir}-unread.png` });
    } else {
      await page.goto("/mail/unread");
      await page.getByRole("list", { name: "Neprebrano" }).waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `${dir}-unread.png` });
      await page.getByRole("button", { name: "Meni" }).click();
      await page.getByRole("dialog").waitFor();
      await page.screenshot({ path: `${dir}-drawer.png` });
    }
  });

  test(`open next after an action ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    const dir = `../../docs/tasks/TASK-035/${info.project.name}-${scheme}`;
    await page.goto("/mail/inbox");
    const list = page.getByRole("list", { name: "Prejeto" });
    await list.getByRole("link").first().click();
    const reader = page.getByRole("region", { name: "Pogovor" });
    await reader.getByRole("button", { name: "Odgovori", exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: `${dir}-before-archive.png` });
    await reader.getByRole("button", { name: "Arhiviraj" }).click();
    await page.getByRole("status").getByText("Arhivirano.").waitFor();
    // Side by side the next conversation is open; on a phone the list is back with the row that took its place.
    if (info.project.name === "desktop") await reader.getByRole("button", { name: "Odgovori", exact: true }).waitFor();
    else await list.waitFor();
    await page.waitForLoadState("networkidle");
    await page.mouse.move(700, 880);
    await page.screenshot({ path: `${dir}-after-archive.png` });
  });

  test(`domain group view ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page, { mailboxes: (b) => manyMailboxes(b) });
    const dir = `../../docs/tasks/TASK-035/${info.project.name}-${scheme}`;
    const desktop = info.project.name === "desktop";
    await page.goto("/mail/inbox?domain=zgled-studio.si");
    const list = page.getByRole("list", { name: "Prejeto" });
    await list.getByRole("listitem").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    if (desktop) {
      await list.getByRole("link").first().click();
      await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
      await page.mouse.move(700, 880);
      await page.screenshot({ path: `${dir}-group-view.png` });
      const nav = page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
      await nav.getByRole("button", { name: "Nabiralniki v primer.si" }).hover();
      await page.getByRole("tooltip").waitFor();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${dir}-group-chevron.png` });
    } else {
      await page.waitForLoadState("networkidle");
      await page.screenshot({ path: `${dir}-group-view.png` });
      await page.getByRole("button", { name: "Meni" }).click();
      const nav = page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" });
      await nav.getByRole("link", { name: /^zgled-studio\.si/ }).scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${dir}-group-drawer.png` });
    }
  });

  test(`mailbox groups ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page, { mailboxes: (b) => manyMailboxes(b).map((m) => (m.address === "racuni@zgled-studio.si" ? { ...m, syncState: "error" as const } : m.address === "ana@vzorec.com" ? { ...m, syncState: "syncing" as const } : m)) });
    const dir = `../../docs/tasks/TASK-033-3/${info.project.name}-${scheme}`;
    const desktop = info.project.name === "desktop";
    await page.goto("/mail/inbox?mailbox=00000000-0000-4000-8000-000000000102");
    await page.getByRole("list", { name: "Prejeto" }).waitFor();
    if (!desktop) {
      await page.getByRole("button", { name: "Meni" }).click();
      await page.getByRole("dialog").waitFor();
    }
    const side = desktop ? page.locator("aside") : page.getByRole("dialog", { name: "Meni" });
    const nav = side.getByRole("navigation", { name: "Nabiralniki" });
    await nav.getByRole("button", { name: /^vzorec\.com/ }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await nav.getByRole("heading").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${dir}-expanded.png` });
    if (desktop) {
      await nav.getByRole("link", { name: /^partners@/ }).hover();
      await page.getByRole("tooltip").waitFor();
      await page.waitForTimeout(200);
      await page.screenshot({ path: `${dir}-tooltip.png` });
    }
    // The current mailbox (eva) inside a collapsed group, and a second group collapsed.
    await nav.getByRole("button", { name: /^zgled-studio\.si/ }).click();
    await nav.getByRole("button", { name: /^test-trgovina\.si/ }).click();
    await page.mouse.move(1, 1);
    await nav.getByRole("heading").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${dir}-collapsed.png` });
  });

  test(`search ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    const dir = `../../docs/tasks/TASK-020/${info.project.name}-${scheme}`;
    const field = page.getByRole("searchbox", { name: "Išči po pošti" }).locator("visible=true");
    await page.goto("/mail/inbox?q=pogodba");
    await page.getByRole("list", { name: "Rezultati iskanja" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${dir}-results.png` });
    await field.fill("zzzneobstaja");
    await field.press("Enter");
    await page.getByText("Ni zadetkov").waitFor();
    await page.screenshot({ path: `${dir}-no-results.png` });
    await field.fill("");
    await field.press("Enter");
    await page.getByText("Kaj iščete?").waitFor();
    await page.screenshot({ path: `${dir}-empty.png` });
  });
}

// TASK-023-1: the confirm dialogs of Delete forever and Empty Trash, and the Trash bar (2× for design review;
// SHOT_DIR overrides the folder).
test.describe("delete forever", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["light", "dark"] as const) {
    test(`delete forever and empty Trash ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page);
      const dir = `${process.env.SHOT_DIR ?? "../../docs/tasks/TASK-023-1"}/${info.project.name}-${scheme}`;
      await page.goto("/mail/trash");
      const list = page.getByRole("list", { name: "Smetnjak" });
      await list.getByRole("listitem").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const rows = list.getByRole("listitem");
      if (info.project.name === "desktop") {
        await rows.nth(1).hover();
        await rows.nth(1).getByRole("button", { name: /^Trajno izbriši: / }).hover();
        await page.getByRole("tooltip").waitFor();
        await page.waitForTimeout(200); // past the 80 ms fade-in
        await page.screenshot({ path: `${dir}-trash-hover.png` });
        await rows.nth(1).getByRole("button", { name: /^Trajno izbriši: / }).click();
      } else {
        await page.screenshot({ path: `${dir}-trash.png` });
        for (const i of [0, 1, 2]) await rows.nth(i).getByRole("checkbox").check();
        await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Trajno izbriši" }).click();
      }
      await page.getByRole("alertdialog").waitFor();
      await page.mouse.move(5, 5);
      await page.screenshot({ path: `${dir}-delete-forever.png` });
      await page.keyboard.press("Escape");
      if (info.project.name === "mobile") await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Počisti izbor" }).click();
      await page.getByRole("button", { name: "Izprazni smetnjak" }).click();
      await page.getByRole("alertdialog").waitFor();
      await page.screenshot({ path: `${dir}-empty-trash.png` });
    });
  }
});

// TASK-023-2: a mailbox row's "⋯" menu (further and primary mailbox) and the remove dialog (2×; SHOT_DIR overrides).
test.describe("remove mailbox", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["light", "dark"] as const) {
    test(`remove mailbox ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page);
      const dir = `${process.env.SHOT_DIR ?? "../../docs/tasks/TASK-023-2"}/${info.project.name}-${scheme}`;
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      const nav = async () => {
        if (info.project.name === "mobile") {
          await page.getByRole("button", { name: "Meni" }).click();
          return page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" });
        }
        return page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
      };
      let n = await nav();
      await n.getByRole("button", { name: "Možnosti: info@zgled-studio.si" }).click();
      await n.getByText(/^Glavnega naslova ni mogoče/).waitFor();
      await page.screenshot({ path: `${dir}-menu-primary.png` });
      await page.keyboard.press("Escape");
      if (info.project.name === "mobile") await page.keyboard.press("Escape"); // the drawer too
      n = await nav();
      await n.getByRole("link", { name: /^eva@zgled-studio\.si/ }).hover();
      await n.getByRole("button", { name: "Možnosti: eva@zgled-studio.si" }).click();
      await n.getByRole("button", { name: "Odstrani nabiralnik" }).waitFor();
      await page.screenshot({ path: `${dir}-menu.png` });
      await n.getByRole("button", { name: "Odstrani nabiralnik" }).click();
      await page.getByRole("alertdialog").waitFor();
      await page.mouse.move(5, 5);
      await page.evaluate(() => Promise.all(document.getAnimations().map((x) => x.finished)));
      await page.waitForTimeout(300); // nothing left in motion (tooltip fade, focus)
      await page.screenshot({ path: `${dir}-dialog.png` });
    });
  }
});

// TASK-023-3: the new-password dialog of a mailbox whose cache was purged after 7 days paused (2×; SHOT_DIR overrides).
test.describe("purged mailbox", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["light", "dark"] as const) {
    test(`purged mailbox ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      const prodaja = "00000000-0000-4000-8000-000000000103";
      await mockApi(page, { mailboxes: (b) => b.map((m) => (m.id === prodaja ? { ...m, syncState: "error" as const, cachePurged: true } : m)) });
      const dir = `${process.env.SHOT_DIR ?? "../../docs/tasks/TASK-023-3"}/${info.project.name}-${scheme}`;
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      if (info.project.name === "mobile") await page.getByRole("button", { name: "Meni" }).click();
      const scope = info.project.name === "mobile" ? page.getByRole("dialog", { name: "Meni" }) : page.locator("aside");
      await page.screenshot({ path: `${dir}-switcher.png` });
      if (info.project.name === "desktop") {
        await scope.getByRole("button", { name: "Vnesi novo geslo: prodaja@primer.si" }).focus();
        await page.getByRole("tooltip").waitFor();
        await page.evaluate(() => Promise.all(document.getAnimations().map((x) => x.finished)));
        await page.waitForTimeout(300); // past the 80 ms fade
        await page.screenshot({ path: `${dir}-tooltip.png` });
      }
      await scope.getByRole("button", { name: "Vnesi novo geslo: prodaja@primer.si" }).click();
      await page.getByRole("dialog", { name: "Novo geslo za nabiralnik" }).waitFor();
      await page.evaluate(() => Promise.all(document.getAnimations().map((x) => x.finished)));
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${dir}-password.png` });
    });
  }
});

// TASK-037: the "⋯" menu with "Ime pošiljatelja", its dialog, and the composer's Od with the name (2×; SHOT_DIR overrides).
test.describe("sender name", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["light", "dark"] as const) {
    test(`sender name ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page);
      const dir = `${process.env.SHOT_DIR ?? "../../docs/tasks/TASK-037"}/${info.project.name}-${scheme}`;
      const settle = async () => {
        await page.mouse.move(5, 5);
        await page.evaluate(() => Promise.all(document.getAnimations().map((x) => x.finished)));
        await page.waitForTimeout(300);
      };
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      if (info.project.name === "mobile") await page.getByRole("button", { name: "Meni" }).click();
      const nav = info.project.name === "mobile" ? page.getByRole("dialog", { name: "Meni" }).getByRole("navigation", { name: "Nabiralniki" }) : page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
      await nav.getByRole("link", { name: /^prodaja@primer\.si/ }).hover();
      await nav.getByRole("button", { name: "Možnosti: prodaja@primer.si" }).click();
      await nav.getByRole("button", { name: "Ime pošiljatelja" }).waitFor();
      await page.waitForTimeout(400); // the drawer scrolls the opened panel into view
      await page.screenshot({ path: `${dir}-menu.png` });
      await nav.getByRole("button", { name: "Ime pošiljatelja" }).click();
      const dialog = page.getByRole("dialog", { name: "Ime pošiljatelja" });
      await dialog.getByRole("textbox", { name: "Ime" }).fill("PetPrep");
      await settle();
      await page.screenshot({ path: `${dir}-dialog.png` });
      await dialog.getByRole("button", { name: "Shrani ime" }).click();
      await dialog.waitFor({ state: "hidden" });
      await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
      const from = page.getByRole("combobox", { name: /^Od/ });
      await from.selectOption({ label: "PetPrep <prodaja@primer.si>" });
      await page.getByRole("textbox", { name: "Zadeva" }).fill("Ponudba za december");
      await settle();
      await page.screenshot({ path: `${dir}-composer.png` });
    });
  }
});

// TASK-018d: Posreduj opens the full composer with the forwarded message and its attachments.
for (const scheme of ["light", "dark"] as const) {
  test(`forward ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    const api = await mockApi(page);
    api.drafts.forwardMs = 60_000; // keep the chips "pripravljam …" for the first shot
    await page.goto("/mail/inbox");
    await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: "Fotografije z odprtja razstave" }).first().click();
    await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Posreduj" }).click();
    const dialog = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });
    await dialog.getByRole("region", { name: "Posredovano sporočilo" }).frameLocator("iframe").getByText("Posredovano sporočilo").first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-018d/${info.project.name}-${scheme}-preparing.png` });
    await dialog.getByRole("button", { name: "Zavrzi osnutek" }).click();
    await page.getByText("Osnutek je zavržen.").waitFor();
    await page.getByText("Osnutek je zavržen.").waitFor({ state: "detached", timeout: 15_000 });
    api.drafts.forwardMs = 0;
    api.drafts.forwardFails.add("Tloris.png");
    await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Posreduj" }).click();
    await dialog.getByText("ni na voljo").waitFor();
    await dialog.getByRole("combobox", { name: "Za", exact: true }).fill("bor@primer.si,");
    if (info.project.name === "desktop") await dialog.getByRole("button", { name: "Povečaj" }).click();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `../../docs/tasks/TASK-018d/${info.project.name}-${scheme}-ready${info.project.name === "desktop" ? "-expanded" : ""}.png` });
  });
}

// TASK-039: the recipient suggestions under Za (2×; SHOT_DIR overrides): the list with the second row highlighted, and
// the same on Kp with a recipient already added.
test.describe("recipient suggestions", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["light", "dark"] as const) {
    test(`recipient suggestions ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page);
      const dir = `${process.env.SHOT_DIR ?? "../../docs/tasks/TASK-039"}/${info.project.name}-${scheme}`;
      const settle = async () => {
        await page.mouse.move(5, 5);
        await page.evaluate(() => Promise.all(document.getAnimations().map((x) => x.finished)));
        await page.waitForTimeout(300);
      };
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("listitem").first().waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.getByRole("button", { name: /^(Novo sporočilo|Novo)$/ }).filter({ visible: true }).first().click();
      const to = page.getByRole("combobox", { name: "Za", exact: true });
      await to.fill("a");
      await page.getByRole("listbox", { name: "Predlogi prejemnikov" }).getByRole("option").first().waitFor();
      await to.press("ArrowDown");
      await to.press("ArrowDown");
      await settle();
      await page.screenshot({ path: `${dir}-list.png` });
      await to.press("ArrowUp");
      await to.press("Enter");
      await to.fill("zan");
      await page.getByRole("listbox", { name: "Predlogi prejemnikov" }).getByRole("option").first().waitFor();
      await settle();
      await page.screenshot({ path: `${dir}-accent.png` });
    });
  }
});

for (const scheme of ["light", "dark"] as const) {
  test(`AI settings ${scheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page, { aiManaged: { used: 240_000, quota: 2_000_000 } });
    await page.goto("/mail/inbox");
    await page.getByRole("heading", { level: 1 }).waitFor();
    if (await page.getByRole("button", { name: "Meni" }).isVisible()) await page.getByRole("button", { name: "Meni" }).click();
    await page.getByRole("button", { name: "Nastavitve" }).click();
    const dialog = page.getByRole("dialog", { name: "Nastavitve" });
    const section = dialog.getByRole("region", { name: "AI pomočnik" });
    await section.scrollIntoViewIfNeeded();
    const shot = async (name: string) => {
      await section.scrollIntoViewIfNeeded();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: `../../docs/tasks/TASK-027/${info.project.name}-${scheme}-${name}.png` });
    };
    await shot("off");
    await section.getByText("Vklopi AI pomočnika", { exact: true }).click();
    await expect(section.getByText("Porabljeno 12 % mesečne kvote")).toBeVisible();
    await shot("managed");
    await section.getByRole("radio", { name: /Lasten ključ/ }).check();
    await section.getByLabel("Anthropic API ključ").fill("sk-ant-fake-valid-0000000000001234");
    await shot("key");
    await section.getByRole("button", { name: "Shrani ključ" }).click();
    await expect(section.getByTestId("ai-key-label")).toBeVisible();
    await shot("saved");
  });
}

// TASK-028: the thread summary panel, the composer's AI panel (draft preview, after insert) and the off state (2×).
test.describe("AI assist", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["light", "dark"] as const) {
    test(`AI assist ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page, { aiOn: true });
      const dir = `${process.env.SHOT_DIR ?? "../../docs/tasks/TASK-028"}/${info.project.name}-${scheme}`;
      const settle = async () => {
        await page.mouse.move(5, 5);
        await page.evaluate(() => Promise.all([document.fonts.ready, ...document.getAnimations().map((x) => x.finished)]));
        await page.waitForTimeout(300);
      };
      await page.goto("/mail/inbox");
      await page.getByRole("list", { name: "Prejeto" }).getByRole("link").filter({ hasText: "Ponudba za prenovo pisarne" }).first().click();
      const reader = page.getByRole("region", { name: "Pogovor" });
      await reader.getByRole("button", { name: "Povzetek" }).click();
      await reader.getByRole("region", { name: "Povzetek pogovora" }).getByRole("button", { name: "Kopiraj" }).waitFor();
      await settle();
      await page.screenshot({ path: `${dir}-summary.png` });
      await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
      const composer = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) }).last();
      await composer.getByRole("button", { name: "AI" }).click();
      const assist = composer.getByTestId("ai-assist");
      await settle();
      await page.screenshot({ path: `${dir}-menu.png` });
      await assist.getByRole("button", { name: "Osnutek odgovora …" }).click();
      await assist.getByRole("textbox", { name: "Kaj naj odgovor pove?" }).fill("potrdi termin, predlagaj torek");
      await settle();
      await page.screenshot({ path: `${dir}-draft-field.png` });
      await assist.getByRole("button", { name: "Napiši osnutek" }).click();
      await assist.getByRole("button", { name: "Vstavi" }).waitFor();
      await settle();
      await page.screenshot({ path: `${dir}-draft-preview.png` });
      await assist.getByRole("button", { name: "Vstavi" }).click();
      await assist.getByRole("button", { name: "Razveljavi" }).waitFor();
      await settle();
      await page.screenshot({ path: `${dir}-inserted.png` });
    });
  }
});

// TASK-029: the assistant panel: empty, waiting, an answer (steps folded, sources, draft, proposal), steps opened,
// confirmed and cancelled proposals, and an error (2×).
test.describe("assistant", () => {
  test.use({ deviceScaleFactor: 2 });
  for (const scheme of ["light", "dark"] as const) {
    test(`assistant ${scheme}`, async ({ page }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockApi(page, { aiOn: true, aiStreamErrors: [{ status: 200, code: "ai_provider_error", stream: true }] });
      const dir = `${process.env.SHOT_DIR ?? "../../docs/tasks/TASK-029"}/${info.project.name}-${scheme}`;
      const settle = async () => {
        await page.mouse.move(5, 5);
        await page.evaluate(() => Promise.all([document.fonts.ready, ...document.getAnimations().filter((x) => x.effect?.getTiming().iterations !== Infinity).map((x) => x.finished)]));
        await page.waitForTimeout(300);
      };
      await page.goto("/mail/inbox");
      await page.getByRole("heading", { level: 1 }).waitFor();
      await page.getByRole("button", { name: "AI pomočnik" }).filter({ visible: true }).click();
      const panel = page.getByRole("dialog", { name: "AI pomočnik" });
      const input = panel.getByRole("textbox", { name: "Vprašanje za pomočnika" });
      await settle();
      await page.screenshot({ path: `${dir}-empty.png` });
      // The first turn fails after one step (the queued stream error).
      await input.fill("Kaj je novega?");
      await input.press("Enter");
      await panel.getByRole("alert").waitFor();
      await settle();
      await page.screenshot({ path: `${dir}-error.png` });
      await panel.getByRole("button", { name: "Nov pogovor" }).click();
      // Waiting for the first event: the request is held until the screenshot is taken.
      let release = () => {};
      const held = new Promise<void>((r) => (release = r));
      await page.route("**/api/v1/ai/assistant", async (route) => {
        await held;
        await route.fallback();
      });
      await input.fill("Kaj mi je Tomaž pisal glede termina? Pripravi odgovor.");
      await input.press("Enter");
      await panel.getByText("Pomočnik razmišlja …").waitFor();
      await settle();
      await page.screenshot({ path: `${dir}-waiting.png` });
      release();
      await panel.getByTestId("assistant-proposal").waitFor();
      await settle();
      await page.screenshot({ path: `${dir}-answer.png` });
      await panel.getByText("Koraki: 4").click();
      await settle();
      await page.screenshot({ path: `${dir}-steps.png` });
      await panel.getByTestId("assistant-proposal").getByRole("button", { name: "Potrdi" }).click();
      await panel.getByTestId("assistant-proposal").getByRole("status").waitFor();
      await panel.getByTestId("assistant-proposal").scrollIntoViewIfNeeded();
      await settle();
      await page.screenshot({ path: `${dir}-confirmed.png` });
      await page.getByRole("status").getByRole("button", { name: "Zapri", exact: true }).click();
      await input.fill("Arhiviraj še obračun za oktober.");
      await input.press("Enter");
      await expect(panel.getByTestId("assistant-proposal")).toHaveCount(2);
      await panel.getByTestId("assistant-proposal").last().getByRole("button", { name: "Prekliči" }).click();
      await panel.getByTestId("assistant-proposal").last().scrollIntoViewIfNeeded();
      await settle();
      await page.screenshot({ path: `${dir}-cancelled.png` });
    });
  }
});

// TASK-045: the header checkbox with the banner, the whole view selected, the confirm, the toast after it.
for (const scheme of ["light", "dark"] as const) {
  test(`select all ${scheme}`, async ({ page }, info) => {
    const dir = `../../docs/tasks/TASK-045/${info.project.name === "mobile" ? "phone" : "desktop"}-${scheme}`;
    await page.emulateMedia({ colorScheme: scheme });
    await mockApi(page);
    await page.goto("/mail/inbox");
    const header = page.locator("[data-list-toolbar]").getByRole("checkbox", { name: "Izberi vse" });
    await header.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: `${dir}-toolbar.png` });
    await header.check();
    await page.getByRole("button", { name: /Izberi vseh 100 pogovorov/ }).waitFor();
    await page.screenshot({ path: `${dir}-page-selected.png` });
    await page.getByRole("button", { name: /Izberi vseh 100 pogovorov/ }).click();
    await page.getByText(/Izbranih je vseh 100/).waitFor();
    if (info.project.name === "desktop") await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Arhiviraj", exact: true }).hover();
    await page.waitForTimeout(200);
    await page.screenshot({ path: `${dir}-all-selected.png` });
    await page.getByRole("toolbar", { name: "Dejanja" }).getByRole("button", { name: "Označi kot prebrano", exact: true }).click();
    await page.getByRole("alertdialog").waitFor();
    await page.screenshot({ path: `${dir}-confirm.png` });
    await page.getByRole("alertdialog").getByRole("button", { name: "Označi kot prebrano" }).click();
    await page.getByText(/Razveljavitev ni mogoča/).waitFor();
    await page.screenshot({ path: `${dir}-done.png` });
    // The list menu.
    await page.locator("[data-list-toolbar]").getByRole("button", { name: "Več dejanj za seznam" }).click();
    await page.locator("[data-list-menu]").waitFor();
    await page.screenshot({ path: `${dir}-menu.png` });
  });
}
