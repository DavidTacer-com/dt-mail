import { expect, test, type Page } from "@playwright/test";
import { sanitizeMailHtml } from "@dt-mail/mail-html";
import { NEWSLETTER, NOTIFICATION, PREHEADER_TEXT } from "@dt-mail/mail-html/fixtures";
import { mockApi } from "./mock-api";
import { PLAIN_LONG } from "./mail-bodies";

/**
 * TASK-016d (ADR-039): real-world layouts keep what Outlook keeps. Raw synthetic mail goes through the server's
 * sanitiser, then the app renders it: hidden preheaders stay hidden, no text stands one letter per line, card borders
 * stay (remapped in the dark), blocked images keep their box, and the mail's own font is used (our sans otherwise).
 */

const FRAME = 'iframe[title^="Vsebina sporočila"]';

async function open(page: Page, html: string, marker: string) {
  await mockApi(page, { htmlOverride: html });
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
  await expect(page.frameLocator(FRAME).getByText(marker, { exact: true }).first()).toBeVisible();
  // Prepared (colours, guards) once the frame is shown.
  await expect(page.locator(FRAME)).toHaveCSS("visibility", "visible");
}

/** Facts read from the parent (the frame runs no scripts). */
const facts = (page: Page) =>
  page.evaluate((sel) => {
    const doc = document.querySelector<HTMLIFrameElement>(sel)!.contentDocument!;
    const win = doc.defaultView!;
    const root = doc.getElementById("dt-mail")!;
    const all = [...root.querySelectorAll<HTMLElement>("*")];
    const visible = (el: HTMLElement) => el.getClientRects().length > 0 && win.getComputedStyle(el).visibility !== "hidden";
    const ownText = (el: HTMLElement) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? "").join("").trim();
    const stacked = all
      .filter((el) => visible(el) && ownText(el).length >= 3)
      .filter((el) => {
        const cs = win.getComputedStyle(el);
        const size = parseFloat(cs.fontSize);
        const r = el.getBoundingClientRect();
        return size > 0 && r.width < size * 1.5 && r.height > (parseFloat(cs.lineHeight) || size * 1.3) * 2.5;
      })
      .map((el) => ownText(el));
    const borders = all
      .filter((el) => visible(el) && el.tagName !== "IMG")
      .map((el) => win.getComputedStyle(el))
      .filter((cs) => cs.borderTopStyle === "solid" && parseFloat(cs.borderTopWidth) >= 1 && parseFloat(cs.borderTopLeftRadius) >= 6)
      .map((cs) => cs.borderTopColor);
    // Blocked images are drawn as placeholder boxes; the image itself is never shown (no broken-image icon).
    const brokenIcons = [...doc.querySelectorAll<HTMLElement>("img[data-dt-src]")].filter(visible).length;
    const boxes = [...doc.querySelectorAll<HTMLElement>(".dt-ph")].map((box) => {
      const r = box.getBoundingClientRect();
      return { label: box.getAttribute("aria-label") ?? "", w: r.width, h: r.height, outline: win.getComputedStyle(box).outlineStyle };
    });
    const heading = all.find((el) => ownText(el).startsWith("Vaš profil") || ownText(el) === "Jesenska kolekcija");
    return {
      text: root.textContent ?? "",
      visibleText: root.innerText,
      stacked,
      borders,
      brokenIcons,
      boxes,
      rootFont: win.getComputedStyle(root).fontFamily,
      headingFont: heading ? win.getComputedStyle(heading).fontFamily : "",
      ground: win.getComputedStyle(doc.body).backgroundColor,
    };
  }, FRAME);

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} theme`, () => {
    test.beforeEach(async ({ page }) => page.emulateMedia({ colorScheme: scheme }));

    test("a notification keeps its look: no preheader, card borders, image boxes, its own font", async ({ page }) => {
      await open(page, sanitizeMailHtml(NOTIFICATION).html, "Vaš profil si je ogledalo 4 ljudi");
      const f = await facts(page);
      expect(f.text).not.toContain(PREHEADER_TEXT);
      expect(f.stacked).toEqual([]);
      // Outer card + three person cards (+ the rounded "Poveži" buttons with their blue border).
      expect(f.borders.length).toBeGreaterThanOrEqual(4);
      if (scheme === "dark") expect(f.borders.filter((c) => c === "rgb(224, 223, 220)")).toEqual([]); // remapped, not raw
      expect(f.brokenIcons).toBe(0);
      const logo = f.boxes.find((b) => b.label === "Mreža")!;
      expect(logo.outline).toBe("solid");
      expect(Math.round((logo.w / logo.h) * 10) / 10).toBe(4); // 84 × 21, scaled with the layout on a phone
      const avatars = f.boxes.filter((b) => b.label === "");
      expect(avatars).toHaveLength(3); // the 1 × 1 tracker is not drawn at all
      for (const a of avatars) expect(Math.abs(a.w - a.h) < 1 && a.w > 20).toBe(true);
      expect(f.headingFont).toMatch(/^-apple-system, system-ui, BlinkMacSystemFont, "Segoe UI", Roboto/);
    });

    test("a newsletter keeps its hidden preheaders hidden, its serif heading and its product image boxes", async ({ page }) => {
      await open(page, sanitizeMailHtml(NEWSLETTER).html, "Jesenska kolekcija");
      const f = await facts(page);
      expect(f.text).not.toMatch(/Nova jesenska kolekcija|Skrito besedilo/);
      expect(f.stacked).toEqual([]);
      expect(f.borders.length).toBeGreaterThanOrEqual(3); // outer card + two product cards
      expect(f.headingFont).toBe('Georgia, "Times New Roman", serif');
      const products = f.boxes.filter((b) => /^(Pulover Mehko|Odeja Lan)$/.test(b.label));
      expect(products).toHaveLength(2);
      for (const p of products) expect(Math.abs(p.w / p.h - 260 / 180) < 0.05).toBe(true);
      // A product image flush with its card draws one line in the card border's colour, not a second stroke over it.
      const pairs = await page.evaluate((sel) => {
        const doc = document.querySelector<HTMLIFrameElement>(sel)!.contentDocument!;
        const win = doc.defaultView!;
        return [...doc.querySelectorAll<HTMLElement>(".dt-ph[aria-label^='Pulover'], .dt-ph[aria-label^='Odeja']")].map((b) => [
          win.getComputedStyle(b).outlineColor,
          win.getComputedStyle(b.closest("table")!).borderTopColor,
        ]);
      }, FRAME);
      expect(pairs).toHaveLength(2);
      for (const [outline, border] of pairs) expect(outline).toBe(border);
    });

    test("a body stored by the older sanitiser still hides its preheader remnants", async ({ page }) => {
      // What the old allow-list left of a hidden preheader: overflow, opacity, visibility and mso-hide were removed.
      const stored = `<table><tr><td style="color:transparent;width:0;max-width:0">${PREHEADER_TEXT}</td><td>Vsebina obvestila</td></tr></table>
<div style="font-size:0;line-height:0">Skrito</div><p>Drugi odstavek</p>`;
      await open(page, stored, "Vsebina obvestila");
      const f = await facts(page);
      expect(f.text).not.toContain(PREHEADER_TEXT);
      expect(f.text).not.toContain("Skrito");
      expect(f.stacked).toEqual([]);
    });

    test("no text stands one letter per line in a squeezed column", async ({ page }) => {
      const html = `<div style="width: 4px">Ozek stolpec besedila</div><div style="width: 1px">nevidno</div>
<table><tr><td style="width: 2px">Druga celica</td><td>Vsebina</td></tr></table>`;
      await open(page, html, "Vsebina");
      const f = await facts(page);
      expect(f.stacked).toEqual([]);
      expect(f.visibleText).not.toContain("nevidno");
      expect(f.visibleText).toContain("Ozek");
    });

    test("mail without a font of its own reads in the app's sans, plain text too", async ({ page }) => {
      await open(page, PLAIN_LONG, "Pozdravljeni,");
      const f = await facts(page);
      expect(f.rootFont).toMatch(/^"Source Sans 3", -apple-system/);
      expect(f.rootFont).not.toContain("Literata");
      const loaded = await page.evaluate(
        (sel) => document.querySelector<HTMLIFrameElement>(sel)!.contentDocument!.fonts.check('17px "Source Sans 3"'),
        FRAME,
      );
      expect(loaded).toBe(true);
    });
  });
}
