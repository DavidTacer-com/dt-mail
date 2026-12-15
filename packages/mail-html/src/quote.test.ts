import { describe, expect, it } from "vitest";
import { isForwardSubject, splitQuotedHtml, splitQuotedText } from "./quote.js";
import { sanitizeMailHtml } from "./sanitize.js";

/** Synthetic mail of each client (TASK-068): made-up people and text, the markup each client writes. */
const received = (raw: string) => sanitizeMailHtml(raw).html;
const head = (raw: string) => splitQuotedHtml(received(raw))?.head ?? null;
const text = (h: string | null) => (h === null ? null : h.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim());

const GMAIL = `<div dir="ltr">Sounds good, see you then.<br clear="all"><div><br></div><span class="gmail_signature_prefix">-- </span><br><div dir="ltr" class="gmail_signature">Bor Primer</div></div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">On Mon, Dec 14, 2026 at 10:00 AM Ana Zgled &lt;ana@example.com&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><div dir="ltr">Shall we meet on Tuesday?</div></blockquote></div>`;

const OUTLOOK_DESKTOP = `<html><body lang="SL" link="#0563C1"><div class="WordSection1"><p class="MsoNormal">Hvala, velja.<o:p></o:p></p><p class="MsoNormal"><o:p>&nbsp;</o:p></p><div><div style="border:none;border-top:solid #E1E1E1 1.0pt;padding:3.0pt 0cm 0cm 0cm"><p class="MsoNormal"><b><span lang="EN-US">From:</span></b><span lang="EN-US"> Ana Zgled &lt;ana@example.com&gt; <br><b>Sent:</b> Monday, December 14, 2026 10:00 AM<br><b>To:</b> Bor Primer &lt;bor@example.com&gt;<br><b>Subject:</b> Sestanek<o:p></o:p></span></p></div></div><p class="MsoNormal"><o:p>&nbsp;</o:p></p><p class="MsoNormal">Se dobiva v torek?<o:p></o:p></p></div></body></html>`;

const OUTLOOK_WEB = `<div style="font-family: Aptos, sans-serif; font-size: 12pt;">Velja, torek ob 10h.</div><div id="appendonsend"></div><hr style="display:inline-block;width:98%" tabindex="-1"><div id="divRplyFwdMsg" dir="ltr"><font face="Calibri, sans-serif" style="font-size:11pt"><b>Od:</b> Ana Zgled &lt;ana@example.com&gt;<br><b>Poslano:</b> ponedeljek, 14. december 2026 10:00<br><b>Za:</b> Bor Primer &lt;bor@example.com&gt;<br><b>Zadeva:</b> Sestanek</font><div>&nbsp;</div></div><div><div dir="ltr">Se dobiva v torek?</div></div>`;

const APPLE = `<html><head><meta http-equiv="content-type" content="text/html; charset=utf-8"></head><body dir="auto">Torek je super.<br id="lineBreakAtBeginningOfSignature"><div dir="ltr">Poslano z mojega iPhona</div><div dir="ltr"><br><blockquote type="cite">On 14 Dec 2026, at 10:00, Ana Zgled &lt;ana@example.com&gt; wrote:<br><br></blockquote></div><blockquote type="cite"><div dir="ltr">Se dobiva v torek?</div></blockquote></body></html>`;

const THUNDERBIRD = `<html><body><p>Ja, v torek.</p><div class="moz-cite-prefix">On 14. 12. 26 10:00, Ana Zgled wrote:<br></div><blockquote type="cite" cite="mid:abc@example.com"><p>Se dobiva v torek?</p></blockquote></body></html>`;

describe("splitQuotedHtml (TASK-068)", () => {
  it("Gmail: hides the gmail_quote block, keeps the reply and the signature", () => {
    const h = head(GMAIL);
    expect(text(h)).toBe("Sounds good, see you then. -- Bor Primer");
    expect(h).not.toContain("Tuesday");
    expect(h).not.toContain("wrote:");
  });

  it("Outlook desktop: hides the From/Sent header block and everything after it", () => {
    expect(text(head(OUTLOOK_DESKTOP))).toBe("Hvala, velja.");
  });

  it("Outlook on the web: hides the rule, the divRplyFwdMsg header and the quoted message", () => {
    const h = head(OUTLOOK_WEB);
    expect(text(h)).toBe("Velja, torek ob 10h.");
    expect(h).not.toContain("<hr");
  });

  it("Outlook on the web, stored before the markers (no id): recognised by its header text", () => {
    const old = received(OUTLOOK_WEB).replace(/ data-dt-quote="[^"]*"/g, "");
    expect(text(splitQuotedHtml(old)?.head ?? null)).toBe("Velja, torek ob 10h.");
  });

  it("Apple Mail: both cite blockquotes (the attribution has one of its own) are hidden", () => {
    expect(text(head(APPLE))).toBe("Torek je super. Poslano z mojega iPhona");
  });

  it("Thunderbird: the moz-cite-prefix attribution goes with the quote", () => {
    expect(text(head(THUNDERBIRD))).toBe("Ja, v torek.");
  });

  it("an unmarked trailing blockquote after an attribution line (a body stored before the markers)", () => {
    const html = "<p>Prav.</p><p>Dne 14. 12. 2026 ob 10:00 je Ana napisal:</p><blockquote><p>Kdaj?</p></blockquote>";
    expect(text(splitQuotedHtml(html)?.head ?? null)).toBe("Prav.");
  });

  it("a wrapped attribution in text split by <br> goes with the quote", () => {
    const html = "<div>Ok.<br><br>On Mon, Dec 14, 2026 at 10:00 AM Ana Zgled &lt;ana@<br>example.com&gt; wrote:<br><blockquote><div>Kdaj?</div></blockquote></div>";
    expect(text(splitQuotedHtml(html)?.head ?? null)).toBe("Ok.");
  });

  it("a message that is only a quote is shown whole", () => {
    const only = `<div class="gmail_quote"><div class="gmail_attr">On Mon, Ana wrote:<br></div><blockquote class="gmail_quote">Se dobiva?</blockquote></div>`;
    expect(head(only)).toBeNull();
    expect(head(`<div><br></div><blockquote type="cite">Se dobiva?</blockquote>`)).toBeNull();
  });

  it("never hides text written after a quote (inline replies, a footer)", () => {
    const inline = `<p>Odgovori spodaj.</p><blockquote type="cite">Torek?</blockquote><p>Ja, torek.</p><blockquote type="cite">Ob 10h?</blockquote><p>Raje ob 11h.</p>`;
    expect(head(inline)).toBeNull();
    // The last quoted part alone is trailing only when nothing follows it.
    const lastTrailing = `<p>Odgovori spodaj.</p><blockquote type="cite">Torek?</blockquote><p>Ja, torek.</p><blockquote type="cite">Ob 10h?</blockquote>`;
    expect(text(head(lastTrailing))).toBe("Odgovori spodaj. Torek? Ja, torek.");
  });

  it("an image the sender put before the quote counts as their content", () => {
    const html = `<div><img src="cid:slika@x" alt="Slika"></div><div class="gmail_quote"><blockquote class="gmail_quote">Pošlji sliko.</blockquote></div>`;
    expect(head(html)).toContain("<img");
  });

  it("a forward keeps its forwarded message (Gmail's marker text, or a forward subject)", () => {
    const fwd = `<div>FYI</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Ana &lt;ana@example.com&gt;<br>Date: Mon, Dec 14, 2026<br>Subject: Sestanek<br>To: Bor<br></div><br><div>Se dobiva v torek?</div></div>`;
    expect(head(fwd)).toBeNull();
    expect(splitQuotedHtml(received(OUTLOOK_DESKTOP), { forward: true })).toBeNull();
    expect(isForwardSubject("FW: Sestanek")).toBe(true);
    expect(isForwardSubject("Fwd: Sestanek")).toBe(true);
    expect(isForwardSubject("Re: Fwd: Sestanek")).toBe(true);
    expect(isForwardSubject("Re: Sestanek")).toBe(false);
    expect(isForwardSubject("Info: Sestanek")).toBe(false);
  });

  it("plain mail without a quote, and a blockquote used as formatting, are left alone", () => {
    expect(head("<p>Živjo, kako si?</p>")).toBeNull();
    expect(head("<p>Kot pravi pregovor:</p><blockquote>Kdor prej pride, prej melje.</blockquote><p>Lep dan!</p>")).toBeNull();
    expect(splitQuotedHtml("")).toBeNull();
  });

  it("hidden content (a preheader) is not the sender's visible text", () => {
    const html = `<div style="display:none">Predogled</div><div class="gmail_quote"><blockquote class="gmail_quote">Kdaj?</blockquote></div>`;
    expect(head(html)).toBeNull();
  });

  it("the sanitiser marks quotes on received mail and drops classes and forged markers", () => {
    const out = received(`<div class="gmail_quote x"><div class="gmail_attr">On … wrote:</div><blockquote class="gmail_quote" data-dt-quote="header">a</blockquote></div><blockquote type="cite">b</blockquote><div id="divRplyFwdMsg">c</div><p data-dt-quote="quote" class="gmail_quote">d</p>`);
    expect(out).toBe('<div data-dt-quote="quote"><div data-dt-quote="attr">On … wrote:</div><blockquote data-dt-quote="quote">a</blockquote></div><blockquote data-dt-quote="quote">b</blockquote><div data-dt-quote="header">c</div><p>d</p>');
  });

  it("the user's own HTML keeps Gmail's quote structure exactly (what the recipients' clients collapse)", () => {
    const own = `<p>Velja.</p><div class="gmail_quote"><div class="gmail_attr">On Mon, Ana wrote:<br></div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex;border-left:1px #ccc solid;padding-left:1ex"><p>Kdaj?</p></blockquote></div>`;
    expect(sanitizeMailHtml(own, { remoteImages: "keep" }).html).toBe(own.replace("<br>", "<br />"));
    expect(sanitizeMailHtml('<div class="evil gmail_quote" data-dt-quote="quote">x</div>', { remoteImages: "keep" }).html).toBe('<div class="gmail_quote">x</div>');
  });
});

describe("splitQuotedText (TASK-068)", () => {
  it("an attribution line and a > run to the end", () => {
    const t = "Velja, torek.\n\nBor\n\nOn Mon, Dec 14, 2026 at 10:00 AM Ana Zgled <ana@example.com> wrote:\n> Se dobiva v torek?\n>\n> Ana\n";
    expect(splitQuotedText(t)?.head).toBe("Velja, torek.\n\nBor");
  });

  it("an attribution wrapped over two lines", () => {
    const t = "Ok.\n\nOn Mon, Dec 14, 2026 at 10:00 AM Ana Zgled <ana@\nexample.com> wrote:\n\n> Kdaj?\n";
    expect(splitQuotedText(t)?.head).toBe("Ok.");
  });

  it("a trailing > run without attribution", () => {
    expect(splitQuotedText("Ja.\n> Kdaj?\n> Ana")?.head).toBe("Ja.");
  });

  it("Outlook's header block (with its rule) and the Original Message line", () => {
    const outlook = "Hvala.\n\n________________________________\nFrom: Ana Zgled <ana@example.com>\nSent: Monday, December 14, 2026 10:00 AM\nTo: Bor Primer\nSubject: Sestanek\n\nSe dobiva v torek?";
    expect(splitQuotedText(outlook)?.head).toBe("Hvala.");
    expect(splitQuotedText("Ok.\n-----Original Message-----\nFrom: Ana\nKdaj?")?.head).toBe("Ok.");
  });

  it("never hides inline replies between quoted lines; a message that is only a quote is shown whole", () => {
    expect(splitQuotedText("> Torek?\nJa.\n> Ob 10h?\nRaje 11h.")).toBeNull();
    expect(splitQuotedText("On Mon, Ana wrote:\n> Torek?")).toBeNull();
    expect(splitQuotedText("> Torek?\n> Ob 10h?")).toBeNull();
    expect(splitQuotedText("Brez citata.")).toBeNull();
  });

  it("a forward keeps everything", () => {
    expect(splitQuotedText("FYI\n\n---------- Forwarded message ---------\nFrom: Ana\nDate: Mon\nSubject: x\nTo: Bor\n\nVsebina")).toBeNull();
    expect(splitQuotedText("FYI\n\nFrom: Ana\nSent: Mon\nTo: Bor\n\nVsebina", { forward: true })).toBeNull();
  });
});
