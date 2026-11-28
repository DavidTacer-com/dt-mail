"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ADAPTED_ATTR, adaptMailDocument, type Adapted, imageNeedsBacking, padFlushBlocks } from "../_lib/mail-adapt";
import { parseColour } from "../_lib/mail-colours";
import { appFontFaces, fitScale, MAIL_ROOT_ID, mailLook, mailSrcdoc, prepareMailHtml } from "../_lib/mail-frame";
import { useAppTheme } from "../_lib/use-app-theme";

/**
 * Upper bound for the frame height: hostile or pathological mail cannot make a huge page. Only above it does the frame
 * scroll inside (TASK-016b).
 */
export const MAX_HEIGHT = 20_000;

/** How long the frame may stay hidden waiting for its document before it is shown as it is. */
const REVEAL_TIMEOUT_MS = 3000;

/**
 * Sanitised message HTML in a sandboxed iframe (ADR-028). `allow-same-origin` only so the parent can size the frame to
 * its content and adapt its colours; no `allow-scripts`, no `allow-forms`, no top navigation; links are forced to a new
 * tab without opener or referrer (`normalizeLinks`); outermost tables scroll sideways by themselves (`prepareMailHtml`).
 * The frame is part of the message, not a widget (TASK-016b, ADR-034): no border, as tall as its content (the thread
 * pane is the only scroller), in the message's 560 px column. Mail without colours follows the app theme; mail with its
 * own colours is adapted to the dark theme (TASK-016c, ADR-035) unless `original` asks for its own colours on light
 * paper (as in the light theme). The frame stays hidden until its document is prepared, so the unadapted version never
 * flashes. `onColours` reports whether the mail sets colours (the header shows the toggle then).
 */
export function MailFrame({
  html,
  title,
  original = false,
  onColours,
}: {
  html: string;
  title: string;
  original?: boolean;
  onColours?: (own: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const shown = useRef<string | null>(null);
  const [height, setHeight] = useState(0);
  const theme = useAppTheme();
  const { html: links, ownColours: own } = useMemo(() => prepareMailHtml(html), [html]);
  // An adaptation that threw falls back to the original colours on paper (never dark text on a dark surface).
  const [failedFor, setFailedFor] = useState<string | null>(null);
  const look = useMemo(() => {
    const vars = getComputedStyle(document.documentElement);
    const current = { surface: vars.getPropertyValue("--dt-color-surface"), ink: vars.getPropertyValue("--dt-color-ink") };
    return mailLook(own, theme, current, original || failedFor === links);
  }, [own, theme, original, failedFor, links]);
  const srcDoc = useMemo(
    () => mailSrcdoc(links, window.location.origin, look, appFontFaces(document.styleSheets, window.location.origin)),
    [links, look],
  );
  useEffect(() => onColours?.(own), [own, onColours]);

  // Hide before paint whenever a new document is coming; the effect below shows it once it is prepared.
  useLayoutEffect(() => {
    if (frame.current) frame.current.style.visibility = "hidden";
  }, [srcDoc]);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    // A new srcdoc commits asynchronously: until then the frame still holds the document being replaced, which is
    // never prepared or shown again. Same srcdoc (the effect re-ran): the current document is the right one.
    const stale = shown.current !== null && shown.current !== srcDoc ? el.contentDocument : null;
    shown.current = srcDoc;
    let observer: ResizeObserver | null = null;
    let doc: Document | null = null;
    let adapted: Adapted | null = null;
    let raf = 0;
    const reveal = () => (el.style.visibility = "");
    const surface = parseColour(look.background)!;
    const backing = (img: HTMLImageElement) => {
      if (!adapted || img.style.backgroundColor) return;
      if (imageNeedsBacking(img, adapted.behind.get(img) ?? surface)) {
        // A soft light tile with room around the logo, not a sticker cut to its edges.
        img.style.setProperty("background-color", look.ink, "important");
        img.style.setProperty("padding", "6px", "important");
        img.style.setProperty("border-radius", "4px", "important");
      }
    };
    const onLoad = (e: Event) => {
      const t = e.target as Element | null;
      if (t?.tagName === "IMG") backing(t as HTMLImageElement);
      measure();
    };
    // Measure our wrapper, not the document (which never gets smaller than the frame): the frame grows and shrinks
    // with the content, also when images load late, "show images" swaps the body or the width changes.
    const measure = () => {
      const root = el.contentDocument?.getElementById(MAIL_ROOT_ID);
      if (!root) return;
      if (own) {
        // A fixed-width layout (newsletters are usually 600 px tables) is scaled to the message column, as mail apps do;
        // only below MIN_FIT does it scroll sideways inside its own box.
        root.style.zoom = "1";
        const natural = Math.max(root.scrollWidth, ...[...root.querySelectorAll<HTMLElement>(".dt-scroll")].map((b) => b.scrollWidth));
        const scale = fitScale(natural, root.clientWidth);
        if (scale !== 1) root.style.zoom = String(scale);
      }
      // A mail's own fixed `height` or negative margins can make the wrapper's box smaller than what it holds: grow
      // the box to its scroll height (in the wrapper's own, unscaled units) so nothing is cut off, then measure.
      root.style.minHeight = "";
      if (root.scrollHeight > root.clientHeight + 1) root.style.minHeight = `${root.scrollHeight}px`;
      const content = Math.ceil(root.getBoundingClientRect().height);
      setHeight(Math.min(MAX_HEIGHT, content));
      // Scroll inside only for content beyond the cap; otherwise nothing in the frame scrolls vertically.
      root.ownerDocument.documentElement.style.overflowY = content > MAX_HEIGHT ? "auto" : "hidden";
    };
    // Colours, padding and size, once per document, before it is shown.
    const prepare = (root: HTMLElement) => {
      doc = root.ownerDocument;
      if (look.mode === "adapted" && !root.hasAttribute(ADAPTED_ATTR)) {
        try {
          const line = parseColour(getComputedStyle(document.documentElement).getPropertyValue("--dt-color-line").trim());
          adapted = adaptMailDocument(root, { surface, ink: parseColour(look.ink)!, ...(line ? { line } : {}) });
        } catch {
          setFailedFor(links); // rebuilds as the original on paper
          return;
        }
        for (const img of doc.images) backing(img);
      }
      // Light paper inside the dark app shows as a box of its own; elsewhere only the mail's own boxes can.
      padFlushBlocks(root, look.mode === "paper" && theme === "dark", surface);
      // Image loads do not bubble; a capturing listener catches each one (the observer usually does already).
      doc.addEventListener("load", onLoad, true);
      observer = new ResizeObserver(measure);
      observer.observe(root);
      measure();
      void doc.fonts?.ready.then(measure);
      reveal();
    };
    const started = performance.now();
    const tick = () => {
      const current = el.contentDocument;
      const root = current && current !== stale && current.readyState !== "loading" ? current.getElementById(MAIL_ROOT_ID) : null;
      if (root) return prepare(root);
      if (performance.now() - started > REVEAL_TIMEOUT_MS) return reveal();
      raf = requestAnimationFrame(tick);
    };
    // The frame's load (after images and fonts) can change the content's size in ways the observer does not see (a
    // mail's fixed `height` keeps the wrapper's box while the text in it grows): measure again then.
    const onFrameLoad = () => {
      if (doc) return measure();
      cancelAnimationFrame(raf);
      tick();
    };
    el.addEventListener("load", onFrameLoad);
    tick(); // the document may already be there
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("load", onFrameLoad);
      doc?.removeEventListener("load", onLoad, true);
      observer?.disconnect();
    };
  }, [srcDoc, own, look, links, theme]);

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      data-look={look.mode}
      style={{ height: height || 120 }}
      className="block w-full max-w-[560px] border-0"
    />
  );
}
