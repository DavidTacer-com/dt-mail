import StarterKit from "@tiptap/starter-kit";
import { Extension, Node } from "@tiptap/core";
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
  // Ctrl/Cmd+Enter sends (the composer handles it); the line break stays on Shift+Enter only.
  Extension.create({ name: "sendShortcut", priority: 1000, addKeyboardShortcuts: () => ({ "Mod-Enter": () => true }) }),
];
