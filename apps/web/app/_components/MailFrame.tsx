"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { appFontFaces, fitScale, MAIL_ROOT_ID, mailLook, mailSrcdoc, prepareMailHtml } from "../_lib/mail-frame";

/**
 * Upper bound for the frame height: hostile or pathological mail cannot make a huge page. Only above it does the frame
 * scroll inside (TASK-016b).
 */
export const MAX_HEIGHT = 20_000;

/** The app theme from `<html data-theme>`, kept current (the preference or the system setting can change it). */
function useAppTheme(): "light" | "dark" {
  const read = () => (typeof document !== "undefined" && document.documentElement.dataset.theme === "dark" ? "dark" : "light");
  const [theme, setTheme] = useState<"light" | "dark">(read);
  useEffect(() => {
    const observer = new MutationObserver(() => setTheme(read()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return theme;
}

/**
 * Sanitised message HTML in a sandboxed iframe (ADR-028). `allow-same-origin` only so the parent can size the frame to
 * its content; no `allow-scripts`, no `allow-forms`, no top navigation; links are forced to a new tab without opener or
 * referrer (`normalizeLinks`); outermost tables scroll sideways by themselves (`prepareMailHtml`).
 * The frame is part of the message, not a widget (TASK-016b, ADR-034): no border, as tall as its content (the thread
 * pane is the only scroller), in the message's 560 px column, in the app's colours and type unless the mail brings its
 * own colours (then on light paper, a wider fixed layout scaled to fit).
 */
export function MailFrame({ html, title }: { html: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const theme = useAppTheme();
  const { html: links, ownColours: own } = useMemo(() => prepareMailHtml(html), [html]);
  const srcDoc = useMemo(() => {
    const vars = getComputedStyle(document.documentElement);
    const look = mailLook(own, theme, { surface: vars.getPropertyValue("--dt-color-surface"), ink: vars.getPropertyValue("--dt-color-ink") });
    return mailSrcdoc(links, window.location.origin, look, appFontFaces(document.styleSheets, window.location.origin));
  }, [links, own, theme]);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let observer: ResizeObserver | null = null;
    let doc: Document | null = null;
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
    const attach = () => {
      const root = el.contentDocument?.getElementById(MAIL_ROOT_ID);
      if (!root) return;
      observer?.disconnect();
      doc?.removeEventListener("load", measure, true);
      doc = root.ownerDocument;
      // Image loads do not bubble; a capturing listener catches each one (the observer usually does already).
      doc.addEventListener("load", measure, true);
      observer = new ResizeObserver(measure);
      observer.observe(root);
      measure();
    };
    el.addEventListener("load", attach);
    attach(); // the document may already be there
    return () => {
      el.removeEventListener("load", attach);
      doc?.removeEventListener("load", measure, true);
      observer?.disconnect();
    };
  }, [srcDoc, own]);

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      data-look={own ? "paper" : "theme"}
      style={{ height: height || 120 }}
      className="block w-full max-w-[560px] border-0"
    />
  );
}
