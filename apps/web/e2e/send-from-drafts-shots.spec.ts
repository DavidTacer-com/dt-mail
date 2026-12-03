import { test } from "@playwright/test";
import { mockApi } from "./mock-api";

/**
 * Proof screenshots for TASK-047 (run with `SHOTS_DIR=<dir> SHOTS_PREFIX=before|after`); skipped otherwise. Synthetic fixture
 * data only. A new-message draft is opened in Osnutki and sent; the shot is the page behind the toasts once it went out.
 */
test.skip(!process.env.SHOTS_DIR, "set SHOTS_DIR to write proof screenshots");

for (const scheme of ["light", "dark"] as const) {
  test(`send from Osnutki ${scheme}`, async ({ page, isMobile }, info) => {
    await page.addInitScript((s) => localStorage.setItem("dt.theme", s), scheme);
    await page.clock.install();
    const api = await mockApi(page);
    await page.setViewportSize(isMobile ? { width: 412, height: 780 } : { width: 1280, height: 720 });
    const draft = api.drafts.create({
      mailboxId: api.threads.threads[0]!.mailboxId, to: [{ name: null, address: "ana@primer.si" }], cc: [], bcc: [], subject: "Osnutek za sestanek",
      html: "<p>Pozdravljeni</p>", text: "Pozdravljeni", attachmentIds: [], replyToMessageId: null, forwardOfMessageId: null,
    });
    const thread = api.threads.addDraftThread(draft, Date.now() + 60_000);
    await page.goto("/mail/drafts");
    await page.locator(`li[data-thread-id="${thread.id}"]`).getByRole("link").click();
    await page.getByRole("button", { name: "Nadaljuj z urejanjem" }).click();
    await page.getByRole("button", { name: "Pošlji" }).click();
    await page.getByText("Sporočilo bo poslano.").first().waitFor();
    api.skew += 12_000;
    await page.clock.fastForward(12_000);
    await page.getByText("Sporočilo je poslano.").first().waitFor();
    // Before the fix the refetch of the vanished conversation answers 404 a moment later (the red error); give it time.
    await page.getByText(/Pogovora ni bilo mogoče najti|Pogovor ni več na voljo/).first().waitFor({ timeout: 4000 }).catch(() => undefined);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(400);
    const base = `${process.env.SHOTS_DIR}/${process.env.SHOTS_PREFIX ?? "shot"}-${isMobile ? "phone" : "desktop"}-${scheme}`;
    await page.screenshot({ path: `${base}-sent-from-drafts.png` });
    info.annotations.push({ type: "shot", description: base });
  });
}
