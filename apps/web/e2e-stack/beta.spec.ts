import { SIGNATURE_TABLE } from "@dt-mail/mail-html/fixtures";
import { expect, test as base, type Page } from "@playwright/test";
import { connectImap, mailEnv } from "@dt-mail/test-mail";

/**
 * Beta flows against the real local stack (TASK-032): the browser talks to the built api through the one-origin proxy,
 * the worker syncs the local Dovecot and sends through its submission port into Mailpit. Synthetic fixture mail only.
 * Each run uses its own subjects, so runs do not depend on each other's leftovers.
 */
const ALICE = "alice@dt-mail.test";
const BOB = "bob@dt-mail.test";
const run = Date.now().toString(36);

// Every test fails on a page error, a console error, an api answer ≥ 500 or a request to a remote image host.
const test = base.extend<{ errors: string[] }>({
  errors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => errors.push(String(e)));
      page.on("console", (m) => m.type() === "error" && !/Failed to load resource|Blocked script execution in 'about:srcdoc'/.test(m.text()) && errors.push(m.text()));
      // The console line of a failed request says little: server errors and any request to a remote image host fail
      // the test themselves (images must only load through our proxy, and only after "Prikaži slike").
      page.on("response", (r) => new URL(r.url()).pathname.startsWith("/api/") && r.status() >= 500 && errors.push(`${r.status()} ${new URL(r.url()).pathname}`));
      page.context().on("request", (r) => new URL(r.url()).hostname === "images.example.com" && errors.push(`remote image requested: ${r.url()}`));
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

async function signIn(page: Page) {
  await page.goto("/mail/inbox");
  await page.waitForURL(/\/sign-in/);
  await page.getByLabel("E-naslov").fill(ALICE);
  await page.getByLabel("Geslo").fill(mailEnv.password);
  await page.getByRole("button", { name: "Prijavi se" }).click();
  await page.waitForURL(/\/mail\/inbox/);
}

/** The toast regions (the composer has its own small status line). */
const toast = (page: Page) => page.locator('[role="status"][aria-live], [role="alert"]').filter({ hasText: /\S/ });
const list = (page: Page) => page.getByRole("list", { name: "Prejeto" });

/**
 * The list after the worker synced (it takes the mailbox within ~20 s of the first sign-in): reload until it shows.
 * Reloads, so it does not depend on live updates; the realtime test below checks those without any reload.
 */
async function waitForThread(page: Page, subject: string, timeout = 60_000) {
  await expect(async () => {
    await page.reload();
    await expect(list(page).getByRole("link").filter({ hasText: subject }).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout });
}

/** System flags of the newest message with this subject in an IMAP folder, read by a second client. */
async function imapFlags(user: string, folder: string, subject: string): Promise<string[] | null> {
  const client = await connectImap(user);
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      const uids = (await client.search({ subject }, { uid: true })) || [];
      const uid = uids.at(-1);
      if (!uid) return null;
      const msg = await client.fetchOne(String(uid), { flags: true }, { uid: true });
      // System flags only: Dovecot adds keywords of its own ($HasNoAttachment).
      return msg ? [...(msg.flags ?? [])].filter((f) => f.startsWith("\\")).sort() : null;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}

async function appendToInbox(user: string, raw: string) {
  const client = await connectImap(user);
  try {
    await client.append("INBOX", raw, []);
  } finally {
    await client.logout();
  }
}

/** Sets system flags on the newest message with this subject, as another client would. */
async function imapAddFlags(user: string, folder: string, subject: string, flags: string[]) {
  const client = await connectImap(user);
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      const uid = ((await client.search({ subject }, { uid: true })) || []).at(-1);
      if (!uid) throw new Error("message not found");
      await client.messageFlagsAdd(String(uid), flags, { uid: true });
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}

/** The inbox's unread count in the list header ("5 neprebranih"; absent at 0). */
async function unreadInHeader(page: Page): Promise<number> {
  const text = (await page.getByRole("region", { name: "Prejeto" }).getByText(/^\d+ neprebran/).first().textContent({ timeout: 500 }).catch(() => null)) ?? "";
  return Number(/^(\d+)/.exec(text)?.[1] ?? 0);
}

/** Messages Mailpit captured with this subject (the SMTP submission of the worker ends there). */
async function mailpit(subject: string): Promise<{ ID: string; Subject: string; To: { Address: string }[] }[]> {
  const res = await fetch(`${mailEnv.mailpitUrl}/api/v1/search?query=${encodeURIComponent(`subject:"${subject}"`)}`);
  const body = (await res.json()) as { messages?: { ID: string; Subject: string; To: { Address: string }[] }[] };
  return body.messages ?? [];
}

test("sign in, the inbox shows the seeded threads", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Room booking for Thursday");
  for (const s of ["Welcome to the test mailbox", "Weekly notes", "Order list", "Čestitke ob šestici"])
    await expect(list(page).getByRole("link").filter({ hasText: s }).first()).toBeVisible();
});

test("a new HTML message from a second client is synced; it opens sandboxed with remote images blocked", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Room booking for Thursday");
  const subject = `Remote image ${run}`;
  // A second client delivers a message with a remote image; the worker's IDLE sync stores it, a reload lists it.
  await appendToInbox(
    ALICE,
    [
      `From: Bob <${BOB}>`,
      `To: ${ALICE}`,
      `Subject: ${subject}`,
      `Message-ID: <remote-${run}@dt-mail.test>`,
      `Date: ${new Date().toUTCString()}`,
      "MIME-Version: 1.0",
      'Content-Type: text/html; charset="utf-8"',
      "",
      `<p>Hello <b>Alice</b></p><img src="https://images.example.com/track-${run}.png" alt="tracker"><script>window.parent.hacked=1</script>`,
    ].join("\r\n"),
  );
  await waitForThread(page, subject);
  await list(page).getByRole("link").filter({ hasText: subject }).first().click();
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader.getByRole("heading", { level: 2 })).toHaveText(subject);
  const frame = reader.locator("iframe");
  await expect(frame).toHaveAttribute("sandbox", "allow-same-origin allow-popups allow-popups-to-escape-sandbox");
  await expect(frame.contentFrame().getByText("Hello")).toBeVisible();
  await expect(reader.getByText("Zunanje slike so skrite")).toBeVisible();
  // Blocked: the remote image is not in the frame's document at all.
  expect(await frame.contentFrame().locator('img[src*="images.example.com"]').count()).toBe(0);
  expect(await page.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
});

test("realtime: mail from a second client, a read on the server and an archive in another tab reach the open tab without a reload", async ({ page, context }) => {
  await signIn(page);
  await waitForThread(page, "Room booking for Thursday");
  const live = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/v1/sync/events" && r.status() === 200);
  await page.reload(); // the last reload of this test: from here on the tab only listens
  await live;
  const navigations: string[] = [];
  page.on("framenavigated", (f) => f === page.mainFrame() && navigations.push(f.url()));
  const before = await unreadInHeader(page);

  const subject = `Live ${run}`;
  const sent = Date.now();
  await appendToInbox(ALICE, [`From: Bob <${BOB}>`, `To: ${ALICE}`, `Subject: ${subject}`, `Message-ID: <live-${run}@dt-mail.test>`, `Date: ${new Date().toUTCString()}`, "", "Arrives by itself."].join("\r\n"));
  const row = list(page).getByRole("listitem").filter({ hasText: subject });
  await expect(row).toHaveCount(1, { timeout: 15_000 });
  // Measured for the feedback (the target is about 2 s from the IMAP server to the tab).
  process.stdout.write(`realtime: new message listed ${Date.now() - sent} ms after the APPEND\n`);
  await expect.poll(() => unreadInHeader(page), { timeout: 15_000 }).toBe(before + 1);

  // Read on the server by another client: the count follows.
  await imapAddFlags(ALICE, "INBOX", subject, ["\\Seen"]);
  await expect.poll(() => unreadInHeader(page), { timeout: 15_000 }).toBe(before);

  // Archived in a second tab: gone from the first one.
  const other = await context.newPage();
  await other.goto("/mail/inbox");
  const otherRow = list(other).getByRole("listitem").filter({ hasText: subject });
  await otherRow.getByRole("checkbox").check();
  await other.getByRole("toolbar").getByRole("button", { name: "Arhiviraj" }).click();
  await expect(toast(other)).toContainText("Arhivirano.");
  await expect(row).toHaveCount(0, { timeout: 10_000 });
  await other.close();
  expect(navigations).toEqual([]);
});

test("star and mark unread show on the IMAP server through a second client", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Order list");
  const row = list(page).getByRole("listitem").filter({ hasText: "Welcome to the test mailbox" }).first();
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Dodaj zvezdico" }).click();
  await expect(toast(page)).toContainText("Zvezdica dodana.");
  await expect.poll(() => imapFlags(ALICE, "INBOX", "Welcome to the test mailbox"), { timeout: 60_000 }).toContain("\\Flagged");

  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Označi kot neprebrano" }).click();
  // Starred and no longer read; a missing message (null) fails too.
  await expect.poll(() => imapFlags(ALICE, "INBOX", "Welcome to the test mailbox"), { timeout: 60_000 }).toEqual(["\\Flagged"]);

  // Put the fixture back (the next steps and runs expect it read and unstarred).
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Označi kot prebrano" }).click();
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Odstrani zvezdico" }).click();
  await expect.poll(() => imapFlags(ALICE, "INBOX", "Welcome to the test mailbox"), { timeout: 60_000 }).toEqual(["\\Seen"]);
});

test("archive moves the message on the IMAP server; undo by the server's token moves it back", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Order list");
  const where = async () => ({ inbox: await imapFlags(ALICE, "INBOX", "Order list"), archive: await imapFlags(ALICE, "Archive", "Order list") });
  const row = list(page).getByRole("listitem").filter({ hasText: "Order list" }).first();
  await row.getByRole("checkbox").check();
  await page.getByRole("toolbar").getByRole("button", { name: "Arhiviraj" }).click();
  await expect(toast(page)).toContainText("Arhivirano.");
  await expect(list(page).getByRole("listitem").filter({ hasText: "Order list" })).toHaveCount(0);
  // A second client sees it in Archive and no longer in INBOX (unread kept: no \Seen).
  await expect.poll(where, { timeout: 60_000 }).toEqual({ inbox: null, archive: [] });

  await toast(page).getByRole("button", { name: "Razveljavi" }).click();
  await expect(toast(page)).toContainText("Razveljavljeno.");
  await expect(list(page).getByRole("listitem").filter({ hasText: "Order list" })).toHaveCount(1);
  await expect.poll(where, { timeout: 60_000 }).toEqual({ inbox: [], archive: null });
});

test("reply: Mailpit receives it, threaded, and the Sent copy appears", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Room booking for Thursday");
  await list(page).getByRole("link").filter({ hasText: "Room booking for Thursday" }).first().click();
  const reader = page.getByRole("region", { name: "Pogovor" });
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  const reply = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });
  const subject = `Re: Room booking for Thursday ${run}`;
  await reply.getByRole("textbox", { name: "Zadeva" }).fill(subject);
  await reply.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("Thursday works for me.");
  await reply.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });

  await expect.poll(async () => (await mailpit(subject)).length, { timeout: 30_000 }).toBe(1);
  const [captured] = await mailpit(subject);
  expect(captured!.To.map((t) => t.Address)).toEqual([BOB]);
  const raw = await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}/raw`)).text();
  expect(raw).toMatch(/^In-Reply-To: <thread-3\.alice@dt-mail\.test>/m);
  expect(raw).toContain("Thursday works for me.");
  await expect.poll(() => imapFlags(ALICE, "Sent", subject), { timeout: 60_000 }).toContain("\\Seen");
});

test("a reply opened and closed, or kept as a draft, leaves the thread's place and preview in Prejeto (TASK-018f)", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Weekly notes");
  // Weekly notes (day 3) sits between Order list (day 4) and the welcome message (day 2); other tests only add newer mail.
  const order = async () => {
    const texts = await list(page).getByRole("link").allInnerTexts();
    const at = (s: string) => texts.findIndex((x) => x.includes(s));
    return { above: at("Order list") < at("Weekly notes"), below: at("Weekly notes") < at("Welcome to the test mailbox"), top: at("Weekly notes") === 0 };
  };
  const row = () => list(page).getByRole("link").filter({ hasText: "Weekly notes" }).first();
  expect(await order()).toEqual({ above: true, below: true, top: false });
  // The row's time and preview line (senders and count do change: the thread holds the draft, as in Gmail).
  const shown = async () => ({ time: await row().locator("time").innerText(), preview: (await row().innerText()).trim().split("\n").at(-1) });
  const before = await shown();
  const reader = page.getByRole("region", { name: "Pogovor" });
  const reply = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });

  // Opened and closed without writing: no draft anywhere.
  await row().click();
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  await expect(reply.getByRole("textbox", { name: "Besedilo sporočila" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(reply).toHaveCount(0);
  const draftCopy = () => imapFlags(ALICE, "Drafts", "Re: Weekly notes").catch(() => null); // no Drafts folder yet: none
  expect(await draftCopy()).toBeNull();

  // Written and kept as a draft: the \Draft copy syncs back into the thread, which stays where its mail is.
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  await page.keyboard.type(`Osnutek ${run}`);
  await reply.getByRole("button", { name: "Shrani in zapri" }).click();
  await expect(toast(page)).toContainText("Osnutek je shranjen.");
  await expect.poll(draftCopy, { timeout: 60_000 }).toContain("\\Draft");
  // Until the sync stored the copy in the thread (the api counts it as the thread's draft).
  const drafts = async () => {
    const r = await page.request.get("/api/v1/threads?view=inbox&limit=100");
    const items = ((await r.json()) as { items: { subject: string | null; draftCount: number }[] }).items;
    return items.find((i) => i.subject === "Weekly notes")?.draftCount;
  };
  await expect.poll(drafts, { timeout: 60_000 }).toBe(1);
  await page.goto("/mail/inbox");
  await expect(row()).toBeVisible();
  expect(await order()).toEqual({ above: true, below: true, top: false });
  expect(await shown()).toEqual(before);

  // Leave nothing for later runs: discard the draft from the conversation.
  await row().click();
  await reader.getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
  await reply.getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expect(toast(page)).toContainText("Osnutek je zavržen.");
  await expect.poll(draftCopy, { timeout: 60_000 }).toBeNull();
});

test("forward with attachments: fetched by the worker over IMAP, one removed, Mailpit gets the other with the forwarded header (TASK-018d)", async ({ page }) => {
  const subject = `Forward plan ${run}`;
  // Synthetic original with two real attachments; their bytes must arrive unchanged.
  const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.from(Array.from({ length: 2048 }, (_, i) => (i * 37) % 256))]);
  const csv = Buffer.from("ime;znesek\nčrt;12,50\n", "utf8");
  const b64 = (b: Buffer) => b.toString("base64").replace(/.{76}/g, "$&\r\n");
  await appendToInbox(
    ALICE,
    [`From: Bor Kos <${BOB}>`, `To: ${ALICE}`, `Subject: ${subject}`, `Message-ID: <fwd-${run}@dt-mail.test>`, `Date: ${new Date().toUTCString()}`, "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b1"', "",
      "--b1", "Content-Type: text/plain; charset=utf-8", "", "The plan is attached.", "",
      "--b1", 'Content-Type: application/pdf; name="plan.pdf"', 'Content-Disposition: attachment; filename="plan.pdf"', "Content-Transfer-Encoding: base64", "", b64(pdf), "",
      "--b1", 'Content-Type: text/csv; name="sums.csv"', 'Content-Disposition: attachment; filename="sums.csv"', "Content-Transfer-Encoding: base64", "", b64(csv), "",
      "--b1--", ""].join("\r\n"),
  );
  await signIn(page);
  await waitForThread(page, subject);
  await list(page).getByRole("link").filter({ hasText: subject }).first().click();
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader.getByText("The plan is attached.")).toBeVisible({ timeout: 30_000 });
  await reader.getByRole("button", { name: "Posreduj" }).click();
  const c = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });
  await expect(c.getByRole("textbox", { name: "Zadeva" })).toHaveValue(`Fwd: ${subject}`);
  await expect(c.getByRole("combobox", { name: "Za", exact: true })).toBeFocused();
  const chips = c.getByRole("list", { name: "Priponke" }).getByRole("listitem");
  await expect(chips).toHaveCount(2);
  // The worker fetches the parts over IMAP; the chips turn ready (size instead of "pripravljam …").
  await expect(c.getByText("Pripravljam priponke …")).toHaveCount(0, { timeout: 60_000 });
  await expect(chips.filter({ hasText: "pripravljam" })).toHaveCount(0);
  await c.getByRole("button", { name: "Odstrani prilogo sums.csv" }).click();
  await c.getByRole("combobox", { name: "Za", exact: true }).fill(`${BOB},`);
  await c.getByRole("button", { name: "Pošlji", exact: true }).click();
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });

  await expect.poll(async () => (await mailpit(`Fwd: ${subject}`)).length, { timeout: 30_000 }).toBe(1);
  const [captured] = await mailpit(`Fwd: ${subject}`);
  const detail = (await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}`)).json()) as { Text: string; Attachments: { PartID: string; FileName: string; ContentType: string }[] };
  expect(detail.Attachments.map((a) => [a.FileName, a.ContentType])).toEqual([["plan.pdf", "application/pdf"]]);
  const part = Buffer.from(await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}/part/${detail.Attachments[0]!.PartID}`)).arrayBuffer());
  expect(part.equals(pdf)).toBe(true);
  expect(detail.Text).toContain("---------- Posredovano sporočilo ----------");
  expect(detail.Text).toContain(`Od: Bor Kos <${BOB}>`);
  expect(detail.Text).toContain("The plan is attached.");
  const raw = await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}/raw`)).text();
  expect(raw).not.toMatch(/^In-Reply-To:/m);
});

test("a send undone within the window never reaches Mailpit; the reopened draft sent again does", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Order list");
  await page.getByRole("button", { name: "Novo sporočilo" }).click();
  const c = page.getByRole("dialog").last();
  const subject = `Undo me ${run}`;
  await c.getByRole("combobox", { name: "Za", exact: true }).fill(`${BOB},`);
  await c.getByRole("textbox", { name: "Zadeva" }).fill(subject);
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("This must not go out.");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await page.getByRole("button", { name: "Razveljavi pošiljanje" }).click();
  await expect(toast(page)).toContainText("Pošiljanje je preklicano.");
  await expect(page.getByRole("dialog").last().getByRole("textbox", { name: "Zadeva" })).toHaveValue(subject);
  // Well past the 10 s window and the worker's job tick: still nothing captured.
  await page.waitForTimeout(15_000);
  expect(await mailpit(subject)).toEqual([]);
  // Proof that the pipeline was alive all along: the same draft, sent again and not undone, does arrive.
  await page.getByRole("dialog").last().getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });
  await expect.poll(async () => (await mailpit(subject)).length, { timeout: 30_000 }).toBe(1);
});

test("a 503 on the send (the api scheduled it, the answer was lost) is retried with the same key: Mailpit gets one message (TASK-018c)", async ({ page, errors }) => {
  await signIn(page);
  await waitForThread(page, "Order list");
  // The first send request reaches the api, but the browser gets a 503 instead of the answer (a proxy during a deploy).
  const sends: { key: string | null; status: number }[] = [];
  await page.route("**/api/v1/drafts/*/send", async (route) => {
    const response = await route.fetch();
    const key = route.request().headers()["idempotency-key"] ?? null;
    if (sends.length === 0) {
      sends.push({ key, status: 503 });
      return route.fulfill({ status: 503, contentType: "text/plain", body: "Service Unavailable" });
    }
    sends.push({ key, status: response.status() });
    return route.fulfill({ response });
  });
  await page.getByRole("button", { name: "Novo sporočilo" }).click();
  const c = page.getByRole("dialog").last();
  const subject = `Retried once ${run}`;
  await c.getByRole("combobox", { name: "Za", exact: true }).fill(`${BOB},`);
  await c.getByRole("textbox", { name: "Zadeva" }).fill(subject);
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("Sent once, even after a lost answer.");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo bo poslano.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(sends).toEqual([{ key: expect.any(String), status: 503 }, { key: sends[0]!.key, status: 201 }]);
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });
  await expect.poll(async () => (await mailpit(subject)).length, { timeout: 30_000 }).toBe(1);
  // Well past the worker's next ticks: still exactly one.
  await page.waitForTimeout(10_000);
  expect(await mailpit(subject)).toHaveLength(1);
  // The deliberate 503 is the only server error of this test.
  expect(errors.splice(0)).toEqual([expect.stringMatching(/^503 \/api\/v1\/drafts\/[0-9a-f-]{36}\/send$/)]);
});

test("sender name from the mailbox menu: the sent message's From is `Name <address>`, RFC 2047-encoded (TASK-037)", async ({ page, isMobile }) => {
  test.skip(isMobile, "the desktop switcher is enough; the dialog is covered on mobile by the mock suite");
  await signIn(page);
  await waitForThread(page, "Order list");
  const name = "Alica Šimić";
  const switcher = page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await switcher.getByRole("link", { name: new RegExp(`^${ALICE.replace(/\./g, "\\.")}`) }).hover();
  await switcher.getByRole("button", { name: `Možnosti: ${ALICE}`, exact: true }).click();
  await switcher.getByRole("button", { name: "Ime pošiljatelja" }).click();
  const dialog = page.getByRole("dialog", { name: "Ime pošiljatelja" });
  await dialog.getByRole("textbox", { name: "Ime" }).fill(name);
  await dialog.getByRole("button", { name: "Shrani ime" }).click();
  await expect(dialog).toBeHidden();
  await expect(toast(page)).toContainText(`Ime pošiljatelja za ${ALICE} je shranjeno.`);

  await page.getByRole("button", { name: "Novo sporočilo" }).click();
  const c = page.getByRole("dialog").last();
  await expect(c.getByText(`${name} <${ALICE}>`)).toBeVisible(); // Od with one mailbox: name and address
  const subject = `Sender name ${run}`;
  await c.getByRole("combobox", { name: "Za", exact: true }).fill(`${BOB},`);
  await c.getByRole("textbox", { name: "Zadeva" }).fill(subject);
  await c.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("From a named sender.");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });

  await expect.poll(async () => (await mailpit(subject)).length, { timeout: 30_000 }).toBe(1);
  const [captured] = await mailpit(subject);
  const detail = (await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}`)).json()) as { From: { Name: string; Address: string } };
  expect(detail.From).toEqual({ Name: name, Address: ALICE });
  const raw = await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}/raw`)).text();
  expect(raw).toMatch(new RegExp(`^From: =\\?UTF-8\\?[QB]\\?.+\\?= <${ALICE.replace(/\./g, "\\.")}>\\r?$`, "im"));
});

test("signature from the mailbox menu: Mailpit gets it below the text in the HTML and the text/plain part (TASK-041)", async ({ page, isMobile }) => {
  test.skip(isMobile, "the desktop switcher is enough; the dialog is covered on mobile by the mock suite");
  // The signature's image address must not reach a network from the test browser: a 1×1 PNG stands in.
  await page.route("https://zgled.example/**", (route) => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") }));
  await signIn(page);
  await waitForThread(page, "Order list");
  const switcher = page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await switcher.getByRole("link", { name: new RegExp(`^${ALICE.replace(/\./g, "\\.")}`) }).hover();
  await switcher.getByRole("button", { name: `Možnosti: ${ALICE}`, exact: true }).click();
  await switcher.getByRole("button", { name: "Podpis" }).click();
  const dialog = page.getByRole("dialog", { name: "Podpis" });
  const editor = dialog.getByRole("textbox", { name: "Besedilo podpisa" });
  await editor.click();
  await page.keyboard.type("Alica Zgled");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Zgled d.o.o. ");
  await dialog.getByRole("button", { name: "Povezava" }).click();
  await dialog.getByRole("textbox", { name: "Naslov povezave" }).fill("https://zgled.example/podjetje");
  await dialog.getByRole("textbox", { name: "Naslov povezave" }).press("Enter");
  await dialog.getByRole("button", { name: "Slika" }).click();
  await dialog.getByRole("textbox", { name: "Naslov slike" }).fill("https://zgled.example/logo.png");
  await dialog.getByRole("textbox", { name: "Opis slike" }).fill("Logo Zgled");
  await dialog.getByRole("button", { name: "Vstavi" }).click();
  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog).toBeHidden();
  await expect(toast(page)).toContainText(`Podpis za ${ALICE} je shranjen.`);

  await page.getByRole("button", { name: "Novo sporočilo" }).click();
  const c = page.getByRole("dialog").last();
  const body = c.getByRole("textbox", { name: "Besedilo sporočila" });
  await expect(body).toContainText("Alica Zgled"); // inserted below the empty first line
  const subject = `Signature ${run}`;
  await c.getByRole("combobox", { name: "Za", exact: true }).fill(`${BOB},`);
  await c.getByRole("textbox", { name: "Zadeva" }).fill(subject);
  await body.locator("p").first().click();
  await page.keyboard.type("Message with a signature.");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });

  await expect.poll(async () => (await mailpit(subject)).length, { timeout: 30_000 }).toBe(1);
  const [captured] = await mailpit(subject);
  const detail = (await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}`)).json()) as { HTML: string; Text: string };
  // HTML: the text, then the signature with its link and https image as stored (cleaned by the api).
  expect(detail.HTML).toMatch(/Message with a signature\.[\s\S]*Alica Zgled<br\s*\/?>Zgled d\.o\.o\. <a [^>]*href="https:\/\/zgled\.example\/podjetje"[^>]*>https:\/\/zgled\.example\/podjetje<\/a>/);
  const img = /<img [^>]*>/.exec(detail.HTML)?.[0] ?? "";
  expect(img).toContain('src="https://zgled.example/logo.png"');
  expect(img).toContain('alt="Logo Zgled"');
  // text/plain: the readable version below the text.
  expect(detail.Text.replace(/\r\n/g, "\n")).toContain("Message with a signature.\n\nAlica Zgled\nZgled d.o.o. https://zgled.example/podjetje[Logo Zgled]");
});

test("HTML signature from the code field: Mailpit gets the styled table intact in HTML and readable in text/plain (TASK-041b)", async ({ page, isMobile }) => {
  test.skip(isMobile, "the desktop switcher is enough; the dialog is covered on mobile by the mock suite");
  // The signature's https images must not reach a network from the test browser: a 1×1 PNG stands in.
  await page.route("https://cdn.primer.example/**", (route) => route.fulfill({ contentType: "image/png", body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") }));
  await signIn(page);
  await waitForThread(page, "Order list");
  const switcher = page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await switcher.getByRole("link", { name: new RegExp(`^${ALICE.replace(/\./g, "\\.")}`) }).hover();
  await switcher.getByRole("button", { name: `Možnosti: ${ALICE}`, exact: true }).click();
  await switcher.getByRole("button", { name: "Podpis" }).click();
  const dialog = page.getByRole("dialog", { name: "Podpis" });
  await dialog.getByRole("radio", { name: "HTML koda" }).check();
  // A generator's table signature, plus what must go: a script and an event handler.
  await dialog.getByRole("textbox", { name: "HTML koda podpisa" }).fill(SIGNATURE_TABLE.replace("<table ", '<table onclick="steal()" ') + "<script>alert(1)</script>");
  await expect(dialog.frameLocator('iframe[title="Predogled podpisa"]').getByText("Vodja prodaje")).toBeVisible();
  await expect(dialog.locator("[data-signature-removed]")).toContainText("<script>");
  await dialog.getByRole("button", { name: "Shrani podpis" }).click();
  await expect(dialog).toBeHidden();
  await expect(toast(page)).toContainText(`Podpis za ${ALICE} je shranjen.`);

  await page.getByRole("button", { name: "Novo sporočilo" }).click();
  const c = page.getByRole("dialog").last();
  const body = c.getByRole("textbox", { name: "Besedilo sporočila" });
  await expect(c.frameLocator('iframe[title="Podpis (HTML)"]').getByText("Vodja prodaje")).toBeVisible();
  const subject = `HTML signature ${run}`;
  await c.getByRole("combobox", { name: "Za", exact: true }).fill(`${BOB},`);
  await c.getByRole("textbox", { name: "Zadeva" }).fill(subject);
  await body.locator("p").first().click();
  await page.keyboard.type("Message with an HTML signature.");
  await c.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });

  await expect.poll(async () => (await mailpit(subject)).length, { timeout: 30_000 }).toBe(1);
  const [captured] = await mailpit(subject);
  const detail = (await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}`)).json()) as { HTML: string; Text: string };
  // HTML: the text, then the signature's marked block with its tables, cell attributes, inline styles, images and links.
  expect(detail.HTML).toMatch(/Message with an HTML signature\.[\s\S]*<div data-dt-signature="html"><table cellpadding="0" cellspacing="0" border="0" style="[^"]*font-family:Arial, sans-serif">/);
  for (const kept of [
    '<td width="96" valign="top" style="padding-right:16px;border-right:2px solid #1d6f5f">',
    'src="https://cdn.primer.example/sig/logo.png"',
    '<h3 style="margin:0px;font-size:18px;color:rgb(29, 42, 51)">',
    'href="tel:+38610000000"',
    'href="mailto:ana.zgled@primer.example"',
    '<p style="margin:12px 0 0;font-size:11px;color:#6b7177;max-width:480px">To sporočilo je namenjeno samo naslovniku.</p>',
  ])
    expect(detail.HTML).toContain(kept);
  expect(detail.HTML).not.toMatch(/<script|onclick|class="sig-table"/);
  // text/plain: readable, below the text.
  const text = detail.Text.replace(/\r\n/g, "\n");
  expect(text).toContain("Message with an HTML signature.\n\n[Primer d.o.o.] Ana Zgled\nVodja prodaje");
  expect(text).toContain("[T] +386 1 000 00 00 <+38610000000>");
  expect(text).toContain("[W] www.primer.example <https://www.primer.example/>");
  expect(text).not.toMatch(/<td|<table|style=/);
});

// Last: it gives alice's account a second mailbox (the stack starts from empty volumes on every run).
test("bob's mailbox added as a second mailbox: All inboxes shows both, a reply from bob's thread is sent from bob", async ({ page }) => {
  await signIn(page);
  await waitForThread(page, "Room booking for Thursday");
  // A message only bob has, from a second client.
  const subject = `For bob only ${run}`;
  await appendToInbox(
    BOB,
    [`From: Carol <carol@dt-mail.test>`, `To: ${BOB}`, `Subject: ${subject}`, `Message-ID: <bob-only-${run}@dt-mail.test>`, `Date: ${new Date().toUTCString()}`, "", "Hello Bob."].join("\r\n"),
  );

  const switcher = page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await switcher.getByRole("button", { name: "Dodaj nabiralnik" }).click();
  const dialog = page.getByRole("dialog", { name: "Dodaj nabiralnik" });
  await dialog.getByLabel("E-naslov").fill(BOB);
  await dialog.getByLabel("Geslo nabiralnika").fill(mailEnv.password);
  await dialog.getByRole("button", { name: "Dodaj", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });
  await expect(switcher.getByRole("link", { name: new RegExp(`^${BOB.replace(/\./g, "\\.")}`) })).toBeVisible();

  // All inboxes: alice's threads and, once the worker synced bob's inbox, bob's message with bob's mailbox cue.
  await waitForThread(page, subject, 90_000);
  const row = list(page).getByRole("listitem").filter({ hasText: subject }).first();
  await expect(row.getByText(`Nabiralnik ${BOB}`)).toBeAttached();
  await expect(list(page).getByRole("listitem").filter({ hasText: "Room booking for Thursday" }).filter({ has: page.getByText(`Nabiralnik ${ALICE}`) }).first()).toBeVisible();

  await row.getByRole("link").click();
  const reader = page.getByRole("region", { name: "Pogovor" });
  await expect(reader).toContainText(`V nabiralniku ${BOB}`);
  await reader.getByRole("button", { name: "Odgovori", exact: true }).click();
  const reply = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });
  await expect(reply.getByRole("combobox", { name: "Od" }).locator("option:checked")).toContainText(BOB);
  await reply.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type("Hi Carol, Bob here.");
  await reply.getByRole("button", { name: "Pošlji" }).click();
  await expect(toast(page)).toContainText("Sporočilo je poslano.", { timeout: 60_000 });

  const replySubject = `Re: ${subject}`;
  await expect.poll(async () => (await mailpit(replySubject)).length, { timeout: 30_000 }).toBe(1);
  const [captured] = await mailpit(replySubject);
  const raw = await (await fetch(`${mailEnv.mailpitUrl}/api/v1/message/${captured!.ID}/raw`)).text();
  expect(raw).toMatch(new RegExp(`^From: .*<?${BOB.replace(/\./g, "\\.")}>?`, "m"));
  expect(captured!.To.map((t) => t.Address)).toEqual(["carol@dt-mail.test"]);
  // Bob's Sent folder has it, alice's does not.
  await expect.poll(() => imapFlags(BOB, "Sent", replySubject), { timeout: 60_000 }).toContain("\\Seen");
  expect(await imapFlags(ALICE, "Sent", replySubject)).toBeNull();
});

// After bob's: a third mailbox, freshly created on a server that makes role folders only on demand (only INBOX exists).
// Delete must work at once and the worker creates Trash on the server (ADR-044; Owner on prod, 2026-11-29).
test("a further mailbox with only INBOX: hover Delete works, and Trash appears on the server with the message", async ({ page, isMobile }) => {
  test.skip(isMobile, "hover actions are desktop only");
  const fresh = `fresh-${run}@inboxonly.dt-mail.test`;
  const subject = `Fresh mailbox ${run}`;
  await appendToInbox(
    fresh,
    [`From: Carol <carol@dt-mail.test>`, `To: ${fresh}`, `Subject: ${subject}`, `Message-ID: <fresh-${run}@dt-mail.test>`, `Date: ${new Date().toUTCString()}`, "", "Hello."].join("\r\n"),
  );
  const serverFolders = async () => {
    const client = await connectImap(fresh);
    try {
      return (await client.list()).map((f) => f.path).sort();
    } finally {
      await client.logout();
    }
  };
  expect(await serverFolders()).toEqual(["INBOX"]);

  await signIn(page);
  const switcher = page.locator("aside").getByRole("navigation", { name: "Nabiralniki" });
  await switcher.getByRole("button", { name: "Dodaj nabiralnik" }).click();
  const dialog = page.getByRole("dialog", { name: "Dodaj nabiralnik" });
  await dialog.getByLabel("E-naslov").fill(fresh);
  await dialog.getByLabel("Geslo nabiralnika").fill(mailEnv.password);
  await dialog.getByRole("button", { name: "Dodaj", exact: true }).click();
  await expect(dialog).toBeHidden({ timeout: 30_000 });

  await waitForThread(page, subject, 90_000);
  const row = list(page).getByRole("listitem").filter({ hasText: subject }).first();
  await row.hover();
  await row.getByRole("button", { name: `Izbriši: ${subject}`, exact: true }).click();
  await expect(toast(page)).toContainText("Premaknjeno v smetnjak.");
  await expect(toast(page)).not.toContainText("Dejanje ni uspelo.");
  await expect(list(page).getByRole("listitem").filter({ hasText: subject })).toHaveCount(0);
  // A second client sees Trash created on the server, holding the message, and INBOX without it.
  await expect.poll(serverFolders, { timeout: 60_000 }).toEqual(["INBOX", "Trash"]);
  await expect.poll(async () => ({ inbox: await imapFlags(fresh, "INBOX", subject), trash: await imapFlags(fresh, "Trash", subject) }), { timeout: 60_000 }).toEqual({ inbox: null, trash: [] });
});

/** Messages in an IMAP folder whose body contains `text`, as a second client finds them. */
async function imapBodyCount(user: string, folder: string, text: string): Promise<number> {
  const client = await connectImap(user);
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      return ((await client.search({ body: text }, { uid: true })) || []).length;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}

test("discard a reply draft from Osnutki (TASK-018h): the IMAP Drafts copy goes, the INBOX message stays", async ({ page, isMobile }) => {
  test.skip(isMobile, "hover actions are desktop only");
  await signIn(page);
  await waitForThread(page, "Weekly notes");
  await list(page).getByRole("link").filter({ hasText: "Weekly notes" }).first().click();
  await page.getByRole("region", { name: "Pogovor" }).getByRole("button", { name: "Odgovori", exact: true }).click();
  const reply = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Besedilo sporočila" }) });
  const marker = `discard-${run}`;
  await reply.getByRole("textbox", { name: "Besedilo sporočila" }).click({ position: { x: 24, y: 16 } });
  await page.keyboard.type(`Draft ${marker}`);
  await reply.getByRole("button", { name: "Shrani in zapri" }).click();
  // The worker appends the draft to Drafts (after the autosave pause) and the sync lists it in Osnutki. All inboxes may
  // list bob's "Weekly notes" (his mailbox was added above) first: the draft is in that thread's mailbox.
  let owner = "";
  await expect
    .poll(async () => {
      for (const user of [ALICE, BOB]) if ((await imapBodyCount(user, "Drafts", marker)) === 1) owner = user;
      return owner;
    }, { timeout: 60_000 })
    .not.toBe("");
  const drafts = page.getByRole("list", { name: "Osnutki" });
  await page.goto("/mail/drafts");
  await expect(async () => {
    await page.reload();
    await expect(drafts.getByRole("listitem").filter({ hasText: "Weekly notes" }).first()).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });

  const row = drafts.getByRole("listitem").filter({ hasText: "Weekly notes" }).first();
  await row.hover();
  await row.getByRole("button", { name: /^Zavrzi osnutek: / }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Zavrzi osnutek" }).click();
  await expect(toast(page)).toContainText("Osnutek zavržen.");
  await expect(drafts.getByRole("listitem").filter({ hasText: "Weekly notes" })).toHaveCount(0);

  // On the server: the draft is gone from Drafts; the received message is still in INBOX and nothing reached Trash.
  await expect.poll(() => imapBodyCount(owner, "Drafts", marker), { timeout: 60_000 }).toBe(0);
  expect(await imapFlags(owner, "INBOX", "Weekly notes")).not.toBeNull();
  expect(await imapFlags(owner, "Trash", "Weekly notes")).toBeNull();
  // After the sync caught up, a reload shows it neither back in Osnutki nor gone from Prejeto.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Osnutki" })).toBeVisible();
  await expect(drafts.getByRole("listitem").filter({ hasText: "Weekly notes" })).toHaveCount(0);
  await page.goto("/mail/inbox");
  await waitForThread(page, "Weekly notes");
});

/** Messages in an IMAP folder without `\Seen`, read by a second client. */
async function imapUnseen(user: string, folder: string): Promise<number> {
  const client = await connectImap(user);
  try {
    const lock = await client.getMailboxLock(folder);
    try {
      return ((await client.search({ seen: false }, { uid: true })) || []).length;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}

test("“Označi vse kot prebrano” over 60 new unread messages in All inboxes: every INBOX message is \\Seen on the server (TASK-045)", async ({ page }) => {
  await signIn(page);
  // More than a page of unread conversations (the list loads 50), so the confirm shows the count.
  const client = await connectImap(ALICE);
  try {
    for (let i = 0; i < 60; i++)
      await client.append(
        "INBOX",
        [`From: Bob <${BOB}>`, `To: ${ALICE}`, `Subject: Bulk ${run} ${i}`, `Message-ID: <bulk-${run}-${i}@dt-mail.test>`, `Date: ${new Date(Date.now() - i * 1000).toUTCString()}`, "", `Synthetic message ${i}.`].join("\r\n"),
        [],
      );
  } finally {
    await client.logout();
  }
  expect(await imapUnseen(ALICE, "INBOX")).toBeGreaterThanOrEqual(60);
  await waitForThread(page, `Bulk ${run} 0`);
  // The newest is listed; wait until the sync stored all 60 (the count the confirm shows covers them).
  await expect(async () => {
    await page.reload();
    await page.locator("[data-list-toolbar]").getByRole("button", { name: "Več dejanj za seznam" }).click();
    await page.getByRole("button", { name: "Označi vse kot prebrano" }).click();
    const title = (await page.getByRole("alertdialog").getByRole("heading").textContent({ timeout: 3_000 })) ?? "";
    const n = Number(/Označiti (\d+)/.exec(title)?.[1] ?? 0);
    if (n < 60) await page.getByRole("alertdialog").getByRole("button", { name: "Prekliči" }).click();
    expect(n).toBeGreaterThanOrEqual(60);
  }).toPass({ timeout: 60_000 });
  await page.getByRole("alertdialog").getByRole("button", { name: "Označi kot prebrano" }).click();
  await expect(toast(page)).toContainText(/pogovorov je označenih kot prebranih\. Razveljavitev ni mogoča\./);
  await expect(list(page).locator("li[data-unread]")).toHaveCount(0);
  // The worker's flag write-back: the server shows every message of both INBOXes read.
  await expect.poll(async () => (await imapUnseen(ALICE, "INBOX")) + (await imapUnseen(BOB, "INBOX")), { timeout: 60_000 }).toBe(0);
  // After the sync caught up, a reload still shows nothing unread.
  await page.reload();
  await expect(list(page).getByRole("link").first()).toBeVisible();
  await expect(list(page).locator("li[data-unread]")).toHaveCount(0);
});
