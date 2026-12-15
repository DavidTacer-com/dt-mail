import StarterKit from "@tiptap/starter-kit";
import { Extension, Node } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { SIGNATURE_ATTR } from "@dt-mail/mail-html/signature-shared";
import { GMAIL_QUOTE_STYLE } from "@dt-mail/mail-html/quote";
import { imageSource, safeLink } from "./compose";

/**
 * Images by `https:` address only (TASK-041: a signature's logo), inline, with alt text and a size. Anything else (`data:`,
 * `http:`, the blocked `data-dt-src` of a quoted mail) is not an image the editor takes. Own node rather than another
 * package: the editor needs nothing of `@tiptap/extension-image` beyond this.
 */
const MailImage = Node.create({
  name: "image",
  inline: true,
  group: "inline",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    src: { default: null },
    alt: { default: null },
    width: { default: null, parseHTML: (el) => (/^\d{1,4}$/.test(el.getAttribute("width") ?? "") ? el.getAttribute("width") : null) },
    height: { default: null, parseHTML: (el) => (/^\d{1,4}$/.test(el.getAttribute("height") ?? "") ? el.getAttribute("height") : null) },
  }),
  parseHTML: () => [{ tag: "img[src]", getAttrs: (el) => (imageSource(el.getAttribute("src") ?? "") ? null : false) }],
  renderHTML: ({ HTMLAttributes }) => ["img", HTMLAttributes],
});

/** Elements no signature block may hold, whatever HTML it came with (a forged draft or a bug elsewhere). */
const UNSAFE = "script,style,iframe,frame,object,embed,link,meta,base,form,input,button,textarea,select,svg,math,template,noscript";

/**
 * The marked block of an HTML signature (`signatureBlock`), as a DOM element of an inert document: the api cleaned the
 * HTML already (ADR-070); here, nothing that runs or submits is let through again, so serialising the editor (getHTML)
 * can never carry it into the draft.
 */
export function signatureElement(html: string): HTMLElement {
  const doc = document.implementation.createHTMLDocument("");
  const block = doc.createElement("div");
  block.setAttribute(SIGNATURE_ATTR, "html");
  block.innerHTML = html;
  for (const el of block.querySelectorAll(UNSAFE)) el.remove();
  for (const el of block.querySelectorAll("*"))
    for (const a of [...el.attributes]) if (/^on/i.test(a.name) || /^\s*(javascript|vbscript|data):/i.test(a.value) || a.name === SIGNATURE_ATTR) el.removeAttribute(a.name);
  return block;
}

/** Pasted HTML without the signature marker: a paste never becomes a signature block (its HTML is not cleaned as one). */
export const unmarkPasted = (html: string) => html.replace(new RegExp(SIGNATURE_ATTR, "gi"), "data-dt-pasted");

/**
 * An HTML signature (TASK-041b, ADR-070): one non-editable block that keeps the signature's own HTML (tables, inline
 * styles) as an attribute instead of re-parsing it into the editor's paragraphs, which would lose its layout. Delete
 * removes it as a whole; the composer swaps it on "Od" like a simple signature. Serialised as the marked block, so the
 * draft, the sent message and a reopened draft carry it unchanged. The composer's view shows it in a sandboxed frame
 * (`HtmlSignatureView`); here it has no view, for the editor's schema in tests and the plain-text rules.
 * Pasted HTML never becomes such a block: the marker is taken out of what is pasted.
 */
export const HtmlSignature = Node.create({
  name: "htmlSignature",
  group: "block",
  atom: true,
  selectable: true,
  draggable: false,
  addAttributes: () => ({
    html: { default: "", parseHTML: (el) => el.innerHTML, renderHTML: () => ({}) },
  }),
  parseHTML: () => [{ tag: `div[${SIGNATURE_ATTR}="html"]`, priority: 100 }],
  renderHTML: ({ node }) => (typeof document === "undefined" ? ["div", { [SIGNATURE_ATTR]: "html" }] : signatureElement(String(node.attrs.html ?? ""))),
  addProseMirrorPlugins: () => [
    new Plugin({ props: { transformPastedHTML: unmarkPasted } }),
  ],
});

/**
 * A reply's quoted history (TASK-068), in the structure Gmail sends and Gmail, Apple Mail and Outlook collapse:
 * `<div class="gmail_quote"><div class="gmail_attr">On …, X wrote:</div><blockquote class="gmail_quote" style="…">…`.
 * The composer's view (`QuotedHistoryView`) shows it collapsed behind "⋯" (also in a reopened draft); the HTML, the
 * draft and the sent message always carry all of it. The api keeps exactly these two classes (ADR-025 amendment).
 */
export const QuotedHistory = Node.create({
  name: "quotedHistory",
  group: "block",
  content: "block+",
  defining: true,
  isolating: true,
  parseHTML: () => [{ tag: "div.gmail_quote", priority: 100 }],
  renderHTML: () => ["div", { class: "gmail_quote" }, 0],
});

/** The attribution line of a quote ("On …, X wrote:"), Gmail's `gmail_attr`. */
export const QuoteAttribution = Node.create({
  name: "quoteAttribution",
  group: "block",
  content: "inline*",
  defining: true,
  parseHTML: () => [{ tag: "div.gmail_attr", priority: 100 }],
  renderHTML: () => ["div", { class: "gmail_attr" }, 0],
});

/** A blockquote keeps Gmail's class and rule when it had them (the quote of a reply); any other stays plain. */
const GmailBlockquote = Extension.create({
  name: "gmailBlockquote",
  addGlobalAttributes: () => [
    {
      types: ["blockquote"],
      attributes: {
        gmailQuote: {
          default: false,
          parseHTML: (el) => el.classList.contains("gmail_quote"),
          renderHTML: (attrs) => (attrs.gmailQuote ? { class: "gmail_quote", style: GMAIL_QUOTE_STYLE } : {}),
        },
      },
    },
  ],
});

/**
 * The message body (TipTap, Owner-approved 2026-11-27). Mail formatting only: bold, italic, underline, lists, quote,
 * links, https images; no headings, code or rules. The api sanitises the HTML again before it is stored (ADR-025).
 */
export const mailExtensions = [
  StarterKit.configure({
    heading: false,
    code: false,
    codeBlock: false,
    horizontalRule: false,
    strike: false,
    link: { openOnClick: false, autolink: true, defaultProtocol: "https", protocols: ["mailto"], isAllowedUri: (url) => safeLink(url) !== null },
  }),
  MailImage,
  HtmlSignature,
  QuotedHistory,
  QuoteAttribution,
  GmailBlockquote,
  // Ctrl/Cmd+Enter sends (the composer handles it); the line break stays on Shift+Enter only.
  Extension.create({ name: "sendShortcut", priority: 1000, addKeyboardShortcuts: () => ({ "Mod-Enter": () => true }) }),
];
