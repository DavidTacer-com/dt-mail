import { adaptBackground, adaptBorder, adaptText, contrast, css, type DarkTarget, MIN_CONTRAST, over, parseColour, placeholderInk, type Rgba } from "./mail-colours";

/**
 * The walk over the frame document (TASK-016c, ADR-036). Runs in the parent (the frame has no scripts, ADR-028): reads
 * every element's computed colours first, works out the new ones in document order (each element's text against the
 * new background actually behind it), then writes them as inline `!important` declarations. Reading everything before
 * writing keeps it to one style recalculation.
 */

const SIDES = ["top", "right", "bottom", "left"] as const;
/** Elements whose pixels are their own: never recoloured. */
const MEDIA = new Set(["IMG", "PICTURE", "VIDEO", "CANVAS", "SVG"]);

/** Marks a document whose colours were adapted (tests and `MailFrame` look for it). */
export const ADAPTED_ATTR = "data-dt-adapted";

export interface Adapted {
  /** The opaque background behind each image after adaptation (for `imageBacking`). */
  behind: WeakMap<Element, Rgba>;
}

export function adaptMailDocument(root: HTMLElement, target: DarkTarget): Adapted {
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const base = parseColour(win.getComputedStyle(doc.body).backgroundColor) ?? target.surface;
  const behind = new WeakMap<Element, Rgba>();
  const els = [root, ...root.querySelectorAll<HTMLElement>("*")];

  // 1. Read.
  const read = els.map((el) => {
    const cs = win.getComputedStyle(el);
    return {
      el,
      bg: cs.backgroundColor,
      image: cs.backgroundImage !== "none",
      color: cs.color,
      borders: SIDES.map((s) =>
        cs.getPropertyValue(`border-${s}-style`) !== "none" && parseFloat(cs.getPropertyValue(`border-${s}-width`)) > 0
          ? cs.getPropertyValue(`border-${s}-color`)
          : null,
      ),
    };
  });

  // 2. Work out, parents before children.
  const effective = new Map<Element, Rgba>();
  /** The ground behind each element in the mail as sent (before adaptation). */
  const sent = new Map<Element, Rgba>();
  const white = { r: 255, g: 255, b: 255, a: 1 };
  const writes: Array<[HTMLElement, string, string]> = [];
  for (const { el, bg, image, color, borders } of read) {
    const parent = el === root ? null : el.parentElement;
    const under = (parent && effective.get(parent)) ?? base;
    const sentUnder = (parent && sent.get(parent)) ?? white;
    let here = under;
    let sentHere = sentUnder;
    // A blocked image's placeholder is drawn by our own CSS in the frame's ink (TASK-016d): never recoloured.
    const media = MEDIA.has(el.tagName.toUpperCase()) || !!el.closest(".dt-ph");
    const own = parseColour(bg);
    if (own && own.a > 0) {
      sentHere = over(own, sentUnder);
      if (image || media) here = over(own, under); // a background image keeps its own ground
      else {
        const next = adaptBackground(own, target);
        writes.push([el, "background-color", css(next)]);
        here = over(next, under);
      }
    }
    effective.set(el, here);
    sent.set(el, sentHere);
    if (media) {
      behind.set(el, here);
      continue;
    }
    const fg = parseColour(color);
    if (fg) {
      // Written on every element: an element's own colour (inline, `<font color>`, links) must never survive.
      // Text on a ground that was kept as sent (a button's fill) keeps its own colour when it was readable there.
      const kept = css(here) === css(sentHere) && contrast(over(fg, sentHere), sentHere) >= MIN_CONTRAST;
      writes.push([el, "color", kept ? css(fg) : css(adaptText(fg, here, target))]);
    }
    // Borders keep their shape in the dark (TASK-016d, ADR-039): a card's light grey frame becomes our `line`, as in
    // Outlook, also when the card's white ground merged with the page (ADR-036 hid that frame; the Owner wants it).
    borders.forEach((value, i) => {
      const b = value === null ? null : parseColour(value);
      if (b && b.a > 0) writes.push([el, `border-${SIDES[i]}-color`, css(adaptBorder(b, target))]);
    });
  }

  // 3. Write.
  for (const [el, prop, value] of writes) el.style.setProperty(prop, value, "important");
  root.setAttribute(ADAPTED_ATTR, "");
  return { behind };
}

/**
 * True when an image would all but vanish on the background behind it: it has transparent pixels and its visible
 * pixels are too close to that background (a dark logo on a transparent ground, now on a dark surface). Reads a small
 * copy of the image on a canvas; images are same-origin (our proxy) or data: URLs, anything else is left alone.
 */
export function imageNeedsBacking(img: HTMLImageElement, behind: Rgba): boolean {
  if (!img.complete || !img.naturalWidth) return false;
  try {
    const scale = Math.min(1, 64 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return false;
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    let clear = 0;
    let n = 0;
    let [r, g, b] = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3]! < 200) {
        clear++;
        continue;
      }
      n++;
      r += data[i]!;
      g += data[i + 1]!;
      b += data[i + 2]!;
    }
    if (!n || clear / (w * h) < 0.1) return false; // opaque images carry their own ground
    return contrast({ r: r / n, g: g / n, b: b / n, a: 1 }, behind) < 3;
  } catch {
    return false; // a tainted or undecodable image: leave it as it is
  }
}

/** The opaque colour behind `el`: its nearest painted ancestor up to `root` (composited), else `fallback`. */
function groundOf(el: Element | null, root: HTMLElement, fallback: Rgba | null, win: Window): Rgba | null {
  const layers: Rgba[] = [];
  for (let at = el; at; at = at === root ? root.ownerDocument.body : at.parentElement) {
    const c = parseColour(win.getComputedStyle(at).backgroundColor);
    if (c && c.a > 0) {
      layers.push(c);
      if (c.a >= 1) break;
    }
    if (at === root.ownerDocument.body) break;
  }
  const opaque = layers.at(-1)?.a === 1 ? layers.pop()! : fallback;
  return opaque ? layers.reduceRight((acc, c) => over(c, acc), opaque) : null;
}

/**
 * A block that shows as a box of its own (its background differs visibly from what is behind it) and whose text starts
 * right at its edge gets inner padding (TASK-016c: some mails put text flush against a coloured box). `frameBox` makes
 * the whole body such a box (light paper inside the dark app). Only wide blocks count: a highlighted word is not a box.
 */
export function padFlushBlocks(root: HTMLElement, frameBox: boolean, outside: Rgba): void {
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const width = root.getBoundingClientRect().width;
  const flush = (el: HTMLElement) => {
    const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: (n) => (n.textContent?.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) });
    const text = walker.nextNode();
    if (!text) return false;
    const range = doc.createRange();
    range.selectNodeContents(text);
    const box = el.getBoundingClientRect();
    const first = range.getBoundingClientRect();
    return first.left - box.left < 6;
  };
  const pads: HTMLElement[] = [];
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    if (MEDIA.has(el.tagName.toUpperCase())) continue;
    const cs = win.getComputedStyle(el);
    const bg = parseColour(cs.backgroundColor);
    if (!bg || bg.a < 0.5 || cs.display.startsWith("inline")) continue;
    if (parseFloat(cs.paddingLeft) >= 4 || el.getBoundingClientRect().width < width * 0.5) continue;
    const ground = groundOf(el.parentElement, root, outside, win) ?? outside;
    if (contrast(over(bg, ground), ground) < 1.02) continue; // any box the eye can tell apart
    if (flush(el)) pads.push(el);
  }
  const pad = (list: HTMLElement[]) => {
    // Read every box's own padding before the first write: one style recalculation, however many boxes a mail has.
    const tops = list.map((el) => {
      const cs = win.getComputedStyle(el);
      return [parseFloat(cs.paddingTop) < 4, parseFloat(cs.paddingBottom) < 4] as const;
    });
    list.forEach((el, i) => {
      el.style.setProperty("padding-left", "16px", "important");
      el.style.setProperty("padding-right", "16px", "important");
      if (tops[i]![0]) el.style.setProperty("padding-top", "12px", "important");
      if (tops[i]![1]) el.style.setProperty("padding-bottom", "12px", "important");
    });
  };
  pad(pads);
  // The body itself only after the mail's own boxes: padded inside their own ground, they need no second band.
  if (frameBox && flush(root)) pad([root]);
}

/**
 * No text ever stands one letter per line (TASK-016d): a box narrower than about one character whose own text wraps
 * into a tall column is either hidden on purpose (2 px or less: not drawn) or squeezed by its layout (it is given the
 * width its text needs and words stay whole). Reads every box before the first write.
 */
export function unstackNarrowText(root: HTMLElement): void {
  const win = root.ownerDocument.defaultView!;
  const found: Array<[HTMLElement, boolean]> = [];
  for (const el of [root, ...root.querySelectorAll<HTMLElement>("*")]) {
    if (MEDIA.has(el.tagName.toUpperCase())) continue;
    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent ?? "").join("").trim();
    if (text.length < 3) continue;
    const box = el.getBoundingClientRect();
    const cs = win.getComputedStyle(el);
    const size = parseFloat(cs.fontSize) || 16;
    const line = parseFloat(cs.lineHeight) || size * 1.3;
    if (box.width < size * 1.5 && box.height > line * 2.5) found.push([el, box.width <= 2]);
  }
  for (const [el, gone] of found) {
    if (gone) el.style.setProperty("display", "none", "important");
    else {
      // The box takes the width its text needs (a block the full width, a cell or inline-block its content's).
      el.style.setProperty("width", "auto", "important");
      el.style.setProperty("max-width", "none", "important");
      el.style.setProperty("overflow-wrap", "normal", "important");
      el.style.setProperty("word-break", "normal", "important");
    }
  }
}

/**
 * A blocked image's placeholder outline (TASK-016d) that lies on the border of a box around it (a product image flush
 * with its card) takes that border's colour, so the two lines are one line of one colour, not a darker stroke where they
 * overlap. Reads every box before the first write.
 */
export function matchPlaceholderOutlines(root: HTMLElement): void {
  const win = root.ownerDocument.defaultView!;
  const writes: Array<[HTMLElement, string]> = [];
  for (const box of root.querySelectorAll<HTMLElement>(".dt-ph")) {
    const r = box.getBoundingClientRect();
    for (let at = box.parentElement; at && at !== root; at = at.parentElement) {
      const cs = win.getComputedStyle(at);
      const a = at.getBoundingClientRect();
      const touches = (["top", "left", "right"] as const).find((side) => {
        if (cs.getPropertyValue(`border-${side}-style`) === "none" || !(parseFloat(cs.getPropertyValue(`border-${side}-width`)) > 0)) return false;
        const w = parseFloat(cs.getPropertyValue(`border-${side}-width`));
        const inner = side === "top" ? a.top + w : side === "left" ? a.left + w : a.right - w;
        const edge = side === "top" ? r.top : side === "left" ? r.left : r.right;
        return Math.abs(edge - inner) <= 1.5;
      });
      if (touches) {
        const colour = parseColour(cs.getPropertyValue(`border-${touches}-color`));
        if (colour && colour.a >= 1) writes.push([box, css(colour)]);
        break;
      }
    }
  }
  for (const [box, colour] of writes) box.style.setProperty("outline-color", colour, "important");
}

/**
 * A blocked image's placeholder (TASK-016d) takes its alt text and outline colours from the ground actually behind it
 * (TASK-016f): the nearest ancestor with a background colour, composited, else `fallback` (the frame's own background).
 * A logo box on a mail's black header band gets light text, on a brand colour whichever side reads, in either theme.
 * Runs after the colour walk (which never recolours placeholders) and before `matchPlaceholderOutlines`. A gradient
 * cannot reach the frame (the sanitiser keeps `background` only as a colour), so its fallback colour is the ground.
 */
export function colourPlaceholders(root: HTMLElement, fallback: Rgba): void {
  const win = root.ownerDocument.defaultView!;
  const writes: Array<[HTMLElement, string, string]> = [];
  for (const box of root.querySelectorAll<HTMLElement>(".dt-ph")) {
    const ground = groundOf(box.parentElement, root, fallback, win) ?? fallback;
    const { text, outline } = placeholderInk(ground);
    writes.push([box, "outline-color", css(outline)]);
    const label = box.querySelector<HTMLElement>(":scope > span");
    if (label) writes.push([label, "color", css(text)]);
  }
  for (const [el, prop, value] of writes) el.style.setProperty(prop, value, "important");
}

/**
 * The covers that hide a side-scrolling table's edge shadows (`.dt-scroll`, TASK-016b) are painted in the ground
 * actually behind the table (TASK-016f), not the frame's background: on a mail's own white page inside our paper they
 * would otherwise show as two pale bands at the edges of a full-width pane.
 */
export function coverScrollEdges(root: HTMLElement, fallback: Rgba): void {
  const win = root.ownerDocument.defaultView!;
  const writes = [...root.querySelectorAll<HTMLElement>(".dt-scroll")].map((box) => [box, css(groundOf(box.parentElement, root, fallback, win) ?? fallback)] as const);
  for (const [box, colour] of writes) box.style.setProperty("--dt-cover", colour);
}
