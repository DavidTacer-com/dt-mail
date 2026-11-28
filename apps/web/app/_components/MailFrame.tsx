"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { hasOwnColours, MAIL_ROOT_ID, mailLook, mailSrcdoc, prepareMailHtml } from "../_lib/mail-frame";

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
 * pane is the only scroller), in the app's colours unless the mail brings its own (then on light paper).
 */
export function MailFrame({ html, title }: { html: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(0);
  const theme = useAppTheme();
  const links = useMemo(() => prepareMailHtml(html), [html]);
  const own = useMemo(() => hasOwnColours(links), [links]);
  const srcDoc = useMemo(() => {
    const vars = getComputedStyle(document.documentElement);
    const look = mailLook(own, theme, { surface: vars.getPropertyValue("--dt-color-surface"), ink: vars.getPropertyValue("--dt-color-ink") });
    return mailSrcdoc(links, window.location.origin, look);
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
  }, [srcDoc]);

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      data-look={own ? "paper" : "theme"}
      style={{ height: height || 120 }}
      className="block w-full max-w-full border-0"
    />
  );
}
