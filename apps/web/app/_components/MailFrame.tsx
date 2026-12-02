"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ADAPTED_ATTR, adaptMailDocument, type Adapted, colourPlaceholders, coverScrollEdges, imageNeedsBacking, matchPlaceholderOutlines, padFlushBlocks, unstackNarrowText } from "../_lib/mail-adapt";
import { parseColour } from "../_lib/mail-colours";
import { appFontFaces, fitScale, MAIL_ROOT_ID, mailLook, mailSrcdoc, prepareMailHtml } from "../_lib/mail-frame";
import { useAppTheme } from "../_lib/use-app-theme";

/**
 * Upper bound for the frame height: hostile or pathological mail cannot make a huge page. Only above it does the frame
 * scroll inside (TASK-016b).
 */
export const MAX_HEIGHT = 20_000;

/**
 * How long the frame may stay hidden waiting for its document. Then a theme or paper document is shown as it is (and
 * still prepared when it arrives); an adapted one falls back to the original on paper instead of raw colours on dark.
 */
const REVEAL_TIMEOUT_MS = 3000;
/** Polling for the document stops after this (a frame that never loads). */
const GIVE_UP_MS = 30_000;

/**
 * Every srcdoc gets its own generation number on `<html data-dt-gen>`: the effect prepares only the document of its
 * own generation, whatever order React's effect and the browser's srcdoc navigation run in (TASK-016c review).
 */
let generation = 0;
/** Adaptation results per document, so a re-run of the effect on the same document keeps the image backing. */
const adaptedDocs = new WeakMap<Document, Adapted>();

/**
 * Sanitised message HTML in a sandboxed iframe (ADR-028). `allow-same-origin` only so the parent can size the frame to
 * its content and adapt its colours; no `allow-scripts`, no `allow-forms`, no top navigation; links are forced to a new
 * tab without opener or referrer (`normalizeLinks`); outermost tables scroll sideways by themselves (`prepareMailHtml`).
 * The frame is part of the message, not a widget (TASK-016b, ADR-034): no border, as tall as its content (the thread
 * pane is the only scroller), as wide as the reading pane (TASK-016f). Mail without colours follows the app theme; mail with its
 * own colours is adapted to the dark theme (TASK-016c, ADR-036) unless `original` asks for its own colours on light
 * paper (as in the light theme). The frame stays hidden until its document is prepared, so the unadapted version never
 * flashes. `onColours` reports whether the mail sets colours (the header shows the toggle then).
 */
export function MailFrame({
  html,
  title,
  original = false,
  onColours,
  ownImages = false,
}: {
  html: string;
  title: string;
  original?: boolean;
  onColours?: (own: boolean) => void;
  /** The user's own HTML (a signature, TASK-041b): its https images load directly instead of through the proxy. */
  ownImages?: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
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
  const base = useMemo(
    () => mailSrcdoc(links, window.location.origin, look, appFontFaces(document.styleSheets, window.location.origin), ownImages),
    [links, look, ownImages],
  );
  const { srcDoc, gen } = useMemo(() => {
    const n = String(++generation);
    return { srcDoc: base.replace("<html>", `<html data-dt-gen="${n}">`), gen: n };
  }, [base]);
  // After a failed adaptation the toggle has nothing to switch: the header hides it.
  const failed = failedFor === links;
  useEffect(() => onColours?.(own && !failed), [own, failed, onColours]);

  // Hide before paint whenever a new document is coming; the effect below shows it once it is prepared.
  useLayoutEffect(() => {
    if (frame.current) frame.current.style.visibility = "hidden";
  }, [srcDoc]);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let disposed = false;
    let observer: ResizeObserver | null = null;
    let doc: Document | null = null;
    let adapted: Adapted | null | undefined = null;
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
      if (disposed) return;
      const root = el.contentDocument?.getElementById(MAIL_ROOT_ID);
      if (!root) return;
      if (own) {
        // A fixed-width layout (newsletters are usually 600 px tables) is scaled to the message column, as mail apps do;
        // only below MIN_FIT does it scroll sideways inside its own box.
        root.style.zoom = "1";
        const natural = Math.max(root.scrollWidth, ...[...root.querySelectorAll<HTMLElement>(".dt-scroll")].map((b) => b.scrollWidth));
        const scale = fitScale(natural, root.clientWidth);
        if (scale !== 1) root.style.zoom = String(scale);
        // Alt text of blocked images keeps its 12 px on screen (TASK-016f): read by the placeholder CSS.
        root.style.setProperty("--dt-unzoom", String(1 / scale));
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
      const d = root.ownerDocument;
      doc = d;
      if (look.mode === "adapted") {
        adapted = adaptedDocs.get(d);
        if (!adapted && !root.hasAttribute(ADAPTED_ATTR)) {
          try {
            const line = parseColour(getComputedStyle(document.documentElement).getPropertyValue("--dt-color-line").trim());
            adapted = adaptMailDocument(root, { surface, ink: parseColour(look.ink)!, ...(line ? { line } : {}) });
            adaptedDocs.set(d, adapted);
          } catch {
            setFailedFor(links); // rebuilds as the original on paper; this document stays hidden
            return;
          }
        }
      }
      try {
        unstackNarrowText(root);
        colourPlaceholders(root, surface);
        coverScrollEdges(root, surface);
        matchPlaceholderOutlines(root);
        for (const img of d.images) backing(img);
        // Light paper inside the dark app shows as a box of its own; elsewhere only the mail's own boxes can.
        padFlushBlocks(root, look.mode === "paper" && theme === "dark", surface);
        // Image loads do not bubble; a capturing listener catches each one (the observer usually does already).
        d.addEventListener("load", onLoad, true);
        observer = new ResizeObserver(measure);
        observer.observe(root);
        measure();
        void d.fonts?.ready.then(measure);
      } finally {
        reveal(); // colours are right at this point; padding or sizing trouble must not leave the body hidden
      }
    };
    const started = performance.now();
    let timedOut = false;
    const tick = () => {
      if (disposed) return;
      const current = el.contentDocument;
      const ours = current && current.documentElement?.dataset.dtGen === gen && current.readyState !== "loading";
      const root = ours ? current.getElementById(MAIL_ROOT_ID) : null;
      if (root) return prepare(root);
      const waited = performance.now() - started;
      if (!timedOut && waited > REVEAL_TIMEOUT_MS) {
        timedOut = true;
        // Never raw sender colours on the dark surface: an adapted body that is late becomes the original on paper.
        if (look.mode === "adapted") return setFailedFor(links);
        reveal();
      }
      if (waited < GIVE_UP_MS) raf = requestAnimationFrame(tick);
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
      disposed = true;
      cancelAnimationFrame(raf);
      el.removeEventListener("load", onFrameLoad);
      doc?.removeEventListener("load", onLoad, true);
      observer?.disconnect();
    };
  }, [srcDoc, gen, own, look, links, theme]);

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      data-look={look.mode}
      style={{ height: height || 120 }}
      className="block w-full border-0"
    />
  );
}
