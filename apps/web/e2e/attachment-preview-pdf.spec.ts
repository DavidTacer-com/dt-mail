import { expect, test } from "@playwright/test";
import { mockApi } from "./mock-api";

// TASK-053: the PDF preview really shows in the browser's viewer. The default headless shell has no PDF viewer; the
// full Chromium build (installed with it by `playwright install chromium`) does, so this file runs on it.
test.use({ channel: "chromium" });

test("the PDF is visible in the browser's viewer, framed without a sandbox attribute, under the response's CSP sandbox", async ({ page, isMobile }) => {
  test.skip(isMobile, "one viewer check is enough; the phone layout is covered in attachment-preview.spec.ts");
  const api = await mockApi(page);
  await page.goto(`/mail/inbox?thread=${api.threads.threads[4]!.id}`);
  await page.getByRole("button", { name: "Predogled Ponudba_v2.pdf" }).click();
  const frame = page.locator("dialog[data-attachment-preview] iframe");
  await expect(frame).toBeVisible();
  expect(await frame.getAttribute("sandbox")).toBeNull();
  // Chromium's viewer runs as its own extension frame inside the framed document; it is only there when the PDF shows
  // (a sandboxed frame or a refused type shows an error page instead).
  await expect.poll(() => page.frames().some((f) => f.url().startsWith("chrome-extension://")), { timeout: 10_000 }).toBe(true);
});
