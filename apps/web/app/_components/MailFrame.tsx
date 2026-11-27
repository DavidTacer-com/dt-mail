"use client";
import { useEffect, useRef, useState } from "react";
import { mailSrcdoc } from "../_lib/mail-frame";

/**
 * Sanitised message HTML in a sandboxed iframe (ADR-028): `allow-same-origin` only so the parent can size the frame
 * to its content; no `allow-scripts`, no `allow-forms`, no top navigation; links open in a new tab without referrer.
 */
export function MailFrame({ html, title }: { html: string; title: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);

  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    let observer: ResizeObserver | null = null;
    const measure = () => {
      const doc = el.contentDocument;
      if (doc?.documentElement) setHeight(Math.ceil(doc.documentElement.scrollHeight));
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
  }, [html]);

  return (
    <iframe
      ref={frame}
      title={title}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={mailSrcdoc(html, window.location.origin)}
      style={{ height }}
      className="block w-full rounded-control border-0 bg-[#FBF9F4]"
    />
  );
}
