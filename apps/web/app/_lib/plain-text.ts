import type { Node as PmNode } from "@tiptap/pm/model";
import { signatureText } from "@dt-mail/mail-html/signature-shared";

/**
 * The text/plain part of a message, from the editor's document (TASK-041). Exactly TipTap's `getText({ blockSeparator })`
 * (the separator before every block but the first, a line break as a new line), plus what the HTML part shows but plain text would lose:
 * a link whose text is not its address keeps the address after it (`splet <https://…>`, a `mailto:` without the
 * scheme), an image its alt text in brackets (`[Logo]`, nothing without alt), an HTML signature block its text by
 * `signatureText` (TASK-041b). The api builds a forward's signature text
 * with the same rules (`signatureText`, @dt-mail/mail-html).
 * A reply's quoted history (TASK-068) is written as mail clients do: its attribution line, then the quoted message with
 * "> " before every line (">" alone on an empty one); a quote inside it gets one ">" more.
 */
export function plainText(doc: PmNode, blockSeparator = "\n\n", quoting = false): string {
  let text = "";
  let link: { href: string; text: string } | null = null;
  const closeLink = () => {
    if (!link) return;
    const bare = link.href.replace(/^mailto:/i, "");
    const label = link.text.trim();
    // The address itself as the text (with or without a closing slash, which the browser adds to a bare host): nothing.
    if (link.href && ![link.href, bare].some((a) => sameAddress(a, label))) text += ` <${bare}>`;
    link = null;
  };
  doc.descendants((node, pos) => {
    const href = node.isText ? (node.marks.find((m) => m.type.name === "link")?.attrs.href as string | undefined) : undefined;
    if (link && href !== link.href) closeLink();
    if (node.isBlock) {
      closeLink();
      // TipTap's rule: every block but the first one in the document starts with the separator (lists and quotes too).
      if (pos > 0) text += blockSeparator;
      if (node.type.name === "quotedHistory") {
        text += quotedText(node, blockSeparator);
        return false;
      }
      if (quoting && node.type.name === "blockquote") {
        text += quote(plainText(node, blockSeparator, true));
        return false;
      }
    }
    if (node.isText) {
      text += node.text ?? "";
      if (href) link = link ? { href, text: link.text + (node.text ?? "") } : { href, text: node.text ?? "" };
    } else if (node.isLeaf) text += leaf(node);
    return true;
  });
  closeLink();
  return text;
}

/** "> " before every line, ">" alone on an empty one. */
const quote = (text: string) => text.split("\n").map((l) => (l ? `> ${l}` : ">")).join("\n");

/** The quoted history: the attribution as it is, the quoted message prefixed; anything else in it as plain text. */
function quotedText(node: PmNode, blockSeparator: string): string {
  const parts: string[] = [];
  node.forEach((child) => {
    if (child.type.name === "blockquote") parts.push(quote(plainText(child, blockSeparator, true)));
    else parts.push(plainText(child, blockSeparator));
  });
  return parts.join("\n");
}

const sameAddress = (a: string, b: string) => a.replace(/\/$/, "") === b.replace(/\/$/, "");

function leaf(node: PmNode): string {
  if (node.type.name === "hardBreak") return "\n";
  // An HTML signature block (TASK-041b): its readable text, by the api's rules (`signatureText`).
  if (node.type.name === "htmlSignature") return signatureText(String(node.attrs.html ?? ""));
  if (node.type.name === "image") {
    const alt = String(node.attrs.alt ?? "").trim();
    return alt ? `[${alt}]` : "";
  }
  return "";
}
