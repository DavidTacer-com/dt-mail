import { expect, test, type Page } from "@playwright/test";
import { sanitizeMailHtml } from "@dt-mail/mail-html";
import { BRAND_LOGOS, BRAND_NEWSLETTER } from "@dt-mail/mail-html/fixtures";
import { mockApi } from "./mock-api";

/**
 * TASK-016f: the thread uses the reading pane's full width (HTML body, subject, sender header and image banner share
 * its edges), running text keeps a comfortable measure (29 em) left-aligned, and the alt text of a blocked logo reads at
 * WCAG AA on whatever ground the mail puts behind it, in both themes. Desktop runs at 1280, 1920 and 2560 px.
 */

const FRAME = 'iframe[title^="Vsebina sporočila"]';
const PLAIN = `Pozdravljeni,\n\n${"Na sestanku smo pregledali razpored del za prenovo pisarne in se dogovorili za nove roke. ".repeat(6)}\n\n> ${"Ali lahko pošljete posodobljen tloris do petka? ".repeat(3)}\n\nLep pozdrav,\nMojca`;

async function openFirst(page: Page) {
  await page.goto("/mail/inbox");
  await page.getByRole("list", { name: "Prejeto" }).getByRole("link").first().click();
}

/** Left/right edges of the thread's parts and of the pane's content box (inside its gutters). */
const edges = (page: Page) =>
  page.evaluate((sel) => {
    const pane = document.querySelector('section[aria-label="Pogovor"] .overflow-y-auto') as HTMLElement;
    const cs = getComputedStyle(pane);
    const p = pane.getBoundingClientRect();
    const box = (el: Element | null) => {
      const r = el!.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
    };
    const article = pane.querySelector("article")!;
    const banner = [...pane.querySelectorAll("div")].find((d) => d.textContent?.startsWith("Zunanje slike so skrite"));
    const frame = document.querySelector(sel);
    const text = article.querySelector(".font-ui");
    return {
      content: { left: Math.round(p.left + parseFloat(cs.paddingLeft)), right: Math.round(p.right - parseFloat(cs.paddingRight)) },
      subject: box(pane.querySelector("h2")),
      header: box(article.querySelector("header")),
      frame: frame ? box(frame) : null,
      banner: banner ? box(banner) : null,
      text: text ? { ...box(text), em: parseFloat(getComputedStyle(text).fontSize) } : null,
      pageScroll: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      paneScroll: pane.scrollWidth - pane.clientWidth,
    };
  }, FRAME);

/** Each blocked logo: its alt text's and outline's contrast against the opaque ground behind it, read in the frame. */
const logos = (page: Page) =>
  page.evaluate((sel) => {
    const doc = document.querySelector<HTMLIFrameElement>(sel)!.contentDocument!;
    const win = doc.defaultView!;
    const rgb = (v: string) => (v.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) =>
      [r!, g!, b!].map((x) => ((x /= 255) <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)).reduce((s, x, i) => s + x * [0.2126, 0.7152, 0.0722][i]!, 0);
    const ratio = (a: number[], b: number[]) => {
      const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
      return (x! + 0.05) / (y! + 0.05);
    };
    const ground = (el: Element) => {
      for (let at: Element | null = el.parentElement; at; at = at.parentElement) {
        const c = rgb(win.getComputedStyle(at).backgroundColor);
        if (c.length >= 3 && (c[3] ?? 1) >= 1) return c;
      }
      return [255, 255, 255];
    };
    return [...doc.querySelectorAll<HTMLElement>(".dt-ph[aria-label]")].map((box) => {
      const g = ground(box);
      const label = box.querySelector("span")!;
      return {
        alt: box.getAttribute("aria-label")!,
        ground: `rgb(${g.slice(0, 3).join(", ")})`,
        text: ratio(rgb(win.getComputedStyle(label).color), g),
        outline: ratio(rgb(win.getComputedStyle(box).outlineColor), g),
        visible: box.getBoundingClientRect().width > 0,
        // On-screen size: the computed size times the wrapper's zoom (1 when the layout fits).
        px: parseFloat(win.getComputedStyle(label).fontSize) * parseFloat(doc.getElementById("dt-mail")!.style.zoom || "1"),
      };
    });
  }, FRAME);

const hex = (h: string) => `rgb(${[1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)).join(", ")})`;

for (const scheme of ["light", "dark"] as const) {
  test.describe(`${scheme} theme`, () => {
    test.use({ colorScheme: scheme });

    test("HTML mail uses the pane's full width; subject, header and banner share its edges; the layout stays centred", async ({ page }, info) => {
      await mockApi(page, { htmlOverride: sanitizeMailHtml(BRAND_NEWSLETTER).html });
      const widths = info.project.name === "desktop" ? [1280, 1920, 2560] : [0];
      for (const width of widths) {
        if (width) await page.setViewportSize({ width, height: 1000 });
        await openFirst(page);
        await expect(page.frameLocator(FRAME).getByText("Delajte hitreje na vseh napravah")).toBeVisible();
        await expect(page.locator(FRAME)).toHaveCSS("visibility", "visible");
        const e = await edges(page);
        for (const part of [e.subject, e.header, e.frame!, e.banner!]) expect(Math.abs(part.left - e.content.left), `left edge at ${width}`).toBeLessThanOrEqual(1);
        for (const part of [e.header, e.frame!, e.banner!]) expect(Math.abs(part.right - e.content.right), `right edge at ${width}`).toBeLessThanOrEqual(1);
        expect(e.pageScroll).toBe(0);
        expect(e.paneScroll).toBe(0);
        // "Prikaži slike" follows its sentence, however wide the pane (the notice's ground spans it).
        const gap = await page.evaluate(() => {
          const button = [...document.querySelectorAll("button")].find((b) => b.textContent === "Prikaži slike")!;
          const sentence = button.previousElementSibling!.getBoundingClientRect();
          const b = button.getBoundingClientRect();
          return b.top >= sentence.bottom - 1 ? 0 : b.left - sentence.right; // wrapped below on narrow panes
        });
        expect(gap).toBeLessThanOrEqual(24);
        // The 640 px layout is centred by its own `align="center"` (as in Outlook), unscaled once the pane holds it.
        const layout = await page.evaluate((sel) => {
          const doc = document.querySelector<HTMLIFrameElement>(sel)!.contentDocument!;
          const t = doc.querySelector<HTMLElement>('table[width="640"]')!.getBoundingClientRect();
          const root = doc.getElementById("dt-mail")!;
          return { mid: (t.left + t.right) / 2, width: t.width, frameMid: doc.documentElement.clientWidth / 2, zoom: root.style.zoom || "1" };
        }, FRAME);
        if (e.frame!.width > 660) {
          expect(layout.zoom).toBe("1");
          expect(layout.width).toBe(640);
          expect(Math.abs(layout.mid - layout.frameMid)).toBeLessThanOrEqual(2);
        }
      }
    });

    test("a blocked logo's alt text reads at AA on every ground: black band, brand colours, gradient fallback, white", async ({ page }, info) => {
      // 1280 px: the 640 px layout is scaled into the pane; the alt text must still be 12 px on screen.
      if (info.project.name === "desktop") await page.setViewportSize({ width: 1280, height: 1000 });
      await mockApi(page, { htmlOverride: sanitizeMailHtml(BRAND_NEWSLETTER).html });
      await openFirst(page);
      await expect(page.locator(FRAME)).toHaveCSS("visibility", "visible");
      const found = await logos(page);
      expect(found.map((l) => l.alt).sort()).toEqual(Object.keys(BRAND_LOGOS).sort());
      for (const l of found) {
        expect(l.visible).toBe(true);
        expect(l.text, `${l.alt} on ${l.ground}`).toBeGreaterThanOrEqual(4.5);
        expect(l.outline, `${l.alt} outline on ${l.ground}`).toBeGreaterThanOrEqual(1.5);
        expect(Math.abs(l.px - 12), `${l.alt} on-screen size`).toBeLessThanOrEqual(0.5);
      }
      if (scheme === "light") {
        // Light theme keeps the mail's own colours: each logo's ground is the one the sender painted (an ancestor's for
        // the header logo, the gradient's fallback colour for the gradient band).
        for (const l of found) expect(l.ground, l.alt).toBe(hex(BRAND_LOGOS[l.alt as keyof typeof BRAND_LOGOS]));
        // The scroll covers at the layout's edges take the mail's own white page, not our paper (no pale side bands).
        const cover = await page.evaluate((sel) => {
          const doc = document.querySelector<HTMLIFrameElement>(sel)!.contentDocument!;
          return doc.querySelector<HTMLElement>(".dt-scroll")!.style.getPropertyValue("--dt-cover");
        }, FRAME);
        expect(cover).toBe("rgb(255, 255, 255)");
      }
    });

    test("plain text keeps a comfortable measure, left-aligned with the header", async ({ page }, info) => {
      await mockApi(page, { textOverride: PLAIN });
      const widths = info.project.name === "desktop" ? [1280, 1920, 2560] : [0];
      for (const width of widths) {
        if (width) await page.setViewportSize({ width, height: 1000 });
        await openFirst(page);
        await expect(page.getByRole("region", { name: "Pogovor" }).getByText("Pozdravljeni,", { exact: true })).toBeVisible();
        const e = await edges(page);
        const t = e.text!;
        expect(Math.abs(t.left - e.header.left)).toBeLessThanOrEqual(1);
        expect(Math.abs(e.header.right - e.content.right)).toBeLessThanOrEqual(1);
        // At most 29 em (at most 72 characters, counted in our sans), never wider than the pane.
        expect(t.width).toBeLessThanOrEqual(Math.min(e.content.right - e.content.left, Math.ceil(t.em * 31)));
        if (width >= 1920) expect(t.width).toBeLessThan(e.content.right - e.content.left);
        // Counted, not estimated: the longest rendered line of the plain text (DESIGN.md: at most 72).
        const longest = await page.evaluate(() => {
          const box = document.querySelector('section[aria-label="Pogovor"] article .font-ui')!;
          const lines = new Map<number, string>();
          const walker = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
          const range = document.createRange();
          for (let n = walker.nextNode(); n; n = walker.nextNode())
            for (let i = 0; i < n.textContent!.length; i++) {
              range.setStart(n, i);
              range.setEnd(n, i + 1);
              const top = Math.round(range.getBoundingClientRect().top);
              lines.set(top, (lines.get(top) ?? "") + n.textContent![i]);
            }
          // A wrapped line's trailing space is not part of what the eye reads.
          return [...lines.values()].map((l) => l.trim()).sort((a, b) => b.length - a.length)[0]!;
        });
        expect(longest.length, longest).toBeLessThanOrEqual(72);
        expect(e.pageScroll).toBe(0);
      }
    });
  });
}
