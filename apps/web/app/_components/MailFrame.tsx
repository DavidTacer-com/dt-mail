"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { mailSrcdoc, normalizeLinks } from "../_lib/mail-frame";

/** Upper bound for the frame height (hostile CSS such as `html { height: 1e6px }` cannot make a huge page). */
const MAX_HEIGHT = 20_000;

/**
 * Sanitised message HTML in a sandboxed iframe (ADR-028). `allow-same-origin` only so the parent can size the frame to
 * its content; no `allow-scripts`, no `allow-forms`, no top navigation; links are forced to a new tab without opener or
 * referrer (`normalizeLinks`).
 */
export function MailFrame({ html, title }: { html: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);
  const srcDoc = useMemo(() => mailSrcdoc(normalizeLinks(html), window.location.origin), [html]);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let observer: ResizeObserver | null = null;
    // Measure the body (not the document, which never gets smaller than the frame), so the frame also shrinks.
    const measure = () => {
      const body = el.contentDocument?.body;
      if (!body) return;
      const style = el.contentWindow?.getComputedStyle(body);
      const margins = style ? parseFloat(style.marginTop) + parseFloat(style.marginBottom) : 0;
      setHeight(Math.min(MAX_HEIGHT, Math.ceil(body.getBoundingClientRect().height + margins)));
    };
    const onLoad = () => {
      measure();
      const body = el.contentDocument?.body;
      if (body) {
        observer = new ResizeObserver(measure);
        observer.observe(body);
      }
    };
    el.addEventListener("load", onLoad);
    return () => {
      el.removeEventListener("load", onLoad);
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
      style={{ height }}
      className="block w-full max-w-[680px] rounded-control border border-line bg-[#FBF9F4]"
    />
  );
}
