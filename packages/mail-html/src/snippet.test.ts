import { describe, expect, it } from "vitest";
import { buildSnippet, htmlText, looksLikeHtml, SNIPPET_LENGTH, messageText } from "./snippet.js";
import { sanitizeMailHtml } from "./sanitize.js";

// Synthetic fixtures only (DEVELOPMENT-RULES §17): invented senders, example.test domains, no real mail.

const newsletter = (preheaderStyle: string) => `<!doctype html><html><head><title>Digest</title>
<style>.heading-large { margin: 0 }</style></head><body>
<div style="${preheaderStyle}">Five new tools this week and one long read.&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table><tr><td><a href="https://link.example.test/click?u=1&amp;t=abc"><img src="https://img.example.test/logo.png" alt="Sample Studio"></a></td></tr>
<tr><td><h2 class="heading-large" style="margin: 0; font-family: Arial">Weekly digest</h2>
<p>Hello reader, here is what happened.</p></td></tr></table></body></html>`;

describe("buildSnippet: preheader first", () => {
  it.each([
    ["display:none", "display:none;font-size:1px;color:#fff"],
    ["max-height:0", "max-height: 0px; overflow: hidden"],
    ["opacity:0", "opacity:0;color:transparent;height:0;width:0"],
    ["mso-hide", "mso-hide:all;visibility:hidden"],
    ["font-size:0 !important", "font-size: 0 !important; line-height: 0"],
  ])("uses the hidden preheader (%s), without its padding", (_, style) => {
    expect(buildSnippet({ html: newsletter(style) })).toBe("Five new tools this week and one long read.");
  });

  it("uses the preheader of sanitised (stored) HTML, which keeps display:none", () => {
    const stored = sanitizeMailHtml(newsletter("display:none")).html;
    expect(buildSnippet({ html: stored })).toBe("Five new tools this week and one long read.");
  });

  it("ignores a hidden block far down the body (not a preheader) and leaves it out of the text", () => {
    const html = `<p>${"Visible words come first here. ".repeat(10)}</p><div style="display:none">mobile copy</div><p>End.</p>`;
    const s = buildSnippet({ html })!;
    expect(s.startsWith("Visible words come first here.")).toBe(true);
    expect(s).not.toContain("mobile copy");
  });

  it("an empty preheader (padding only) falls through to the visible text", () => {
    const html = `<div style="display:none">&zwnj;&nbsp;&#847;&zwnj;</div><p>Next steps based on the new position.</p>`;
    expect(buildSnippet({ html })).toBe("Next steps based on the new position.");
  });

  it("prefers the HTML preheader over the text/plain part", () => {
    expect(buildSnippet({ text: "Plain version ( https://link.example.test/x )", html: newsletter("display:none") })).toBe(
      "Five new tools this week and one long read.",
    );
  });
});

describe("buildSnippet: never markup", () => {
  it("reads a text/plain part that contains HTML as HTML", () => {
    const text = `<section> <h2 class="heading-large" style="margin: 0; font-family: Arial">Account update</h2><p>Next steps based on the new position.</p></section>`;
    expect(looksLikeHtml(text)).toBe(true);
    expect(buildSnippet({ text })).toBe("Account update Next steps based on the new position.");
  });

  it("drops a tag cut off at the end of a plain text", () => {
    const s = buildSnippet({ text: 'Short note <h2 class="heading-large" style="margin: 0; font-f' })!;
    expect(s).toBe("Short note");
  });

  it("never returns a tag, entity soup or style content", () => {
    const s = buildSnippet({ html: newsletter("color:red") })!;
    expect(s).not.toMatch(/<[a-z/!]/i);
    expect(s).not.toContain("heading-large");
    expect(s).not.toContain("&zwnj;");
    expect(s).not.toContain("Digest</title>");
  });

  it("decodes entities", () => {
    expect(buildSnippet({ html: "<p>Fish &amp; chips &lt;3 &quot;today&quot;</p>" })).toBe('Fish & chips <3 "today"');
  });

  it("keeps a plain text that only mentions a bracket", () => {
    expect(looksLikeHtml("If a < b and c > d, then <b> alone is not HTML")).toBe(false);
    expect(buildSnippet({ text: "If a < b and c > d, done." })).toBe("If a < b and c > d, done.");
  });
});

describe("buildSnippet: noise", () => {
  it("drops tracking URLs in parentheses, bare URLs and separator lines", () => {
    const text = [
      "Sample Studio Hub ( https://link.example.test/click?upn=AbC123-xyz&u=9 )",
      "-----",
      "Weekly Digest: five new tools",
      "Read online: https://www.example.test/digest/42?utm_source=mail",
      "==========",
      "<https://link.example.test/a> [https://link.example.test/b] www.example.test/c",
      "* * *",
      "Thanks for reading.",
    ].join("\n");
    expect(buildSnippet({ text })).toBe("Sample Studio Hub Weekly Digest: five new tools Read online: Thanks for reading.");
  });

  it("drops a leading copy of the sender's name", () => {
    const text = "Sample Studio\nWeekly Digest: five new tools and one long read";
    expect(buildSnippet({ text, fromName: "Sample Studio" })).toBe("Weekly Digest: five new tools and one long read");
    // Not when it is part of a longer word, or when little would be left.
    expect(buildSnippet({ text: "Sample Studios rock and roll forever", fromName: "Sample Studio" })).toBe("Sample Studios rock and roll forever");
    expect(buildSnippet({ text: "Sample Studio says hi", fromName: "Sample Studio" })).toBe("Sample Studio says hi");
    expect(buildSnippet({ text: "Hello there, a long enough line", fromName: "" })).toBe("Hello there, a long enough line");
  });

  it("drops link URLs and image alt text from HTML, keeping the link text", () => {
    const html = `<p>Hi <a href="https://t.example.test/track?id=1">click here</a> <img src="https://t.example.test/p.gif" alt="ALT"></p><p>https://t.example.test/raw</p>`;
    expect(buildSnippet({ html })).toBe("Hi click here");
  });

  it("collapses whitespace across blocks and table cells", () => {
    expect(buildSnippet({ html: "<table><tr><td>One</td><td>Two</td></tr></table><div>Three<br>Four</div>" })).toBe("One Two Three Four");
  });
});

describe("buildSnippet: replies", () => {
  it("text: quoted lines, attribution, signature and Outlook separators", () => {
    expect(buildSnippet({ text: "Hi Ana,\n\n  thanks!\nOn Mon, 2 Nov 2026 Bob wrote:\n> old text\n-- \nBob\nPhone" })).toBe("Hi Ana, thanks!");
    expect(buildSnippet({ text: "> only quoted" })).toBeNull();
    expect(buildSnippet({ text: "Odgovor.\nV pon., 2. nov. 2026 je oseba Ana <a@h> napisal(a):\n> star" })).toBe("Odgovor.");
    expect(buildSnippet({ text: "Reply\n-----Original Message-----\nFrom: x" })).toBe("Reply");
    expect(buildSnippet({ text: "Reply\n________________________________\nFrom: x" })).toBe("Reply");
    expect(buildSnippet({ text: "Reply here\nFrom: Sample Person\nSent: Monday\nTo: someone" })).toBe("Reply here");
  });

  it("html: blockquote, Gmail quote and signature, Outlook reply header", () => {
    expect(buildSnippet({ html: `<div>New text</div><div class="gmail_quote"><div class="gmail_attr">On Mon wrote:</div><blockquote>old</blockquote></div>` })).toBe("New text");
    expect(buildSnippet({ html: `<p>New text</p><div class="gmail_signature">Sig line</div>` })).toBe("New text");
    expect(buildSnippet({ html: `<p>New text</p><div id="divRplyFwdMsg"><b>From:</b> x</div><div>old body</div>` })).toBe("New text old body");
    expect(buildSnippet({ html: `<p>New text</p><hr><p><b>From:</b> Sample Person<br><b>Sent:</b> Monday</p><p>old</p>` })).toBe("New text");
  });
});

describe("buildSnippet: length and empties", () => {
  it("cuts at SNIPPET_LENGTH with an ellipsis, at a word boundary", () => {
    const s = buildSnippet({ text: "word ".repeat(100) })!;
    expect(s.length).toBeLessThanOrEqual(SNIPPET_LENGTH);
    expect(s.endsWith("word…")).toBe(true);
    const long = buildSnippet({ text: "x".repeat(500) })!;
    expect(long).toHaveLength(SNIPPET_LENGTH);
    expect(buildSnippet({ text: "y".repeat(SNIPPET_LENGTH) })).toBe("y".repeat(SNIPPET_LENGTH));
    expect(buildSnippet({ text: "y".repeat(SNIPPET_LENGTH + 1) })).toHaveLength(SNIPPET_LENGTH);
  });

  it("null when there is no text", () => {
    expect(buildSnippet({})).toBeNull();
    expect(buildSnippet({ text: null, html: null })).toBeNull();
    expect(buildSnippet({ text: "   \n\n" })).toBeNull();
    expect(buildSnippet({ html: "<img src='https://x.example.test/a.png'>" })).toBeNull();
    expect(buildSnippet({ text: "https://only.example.test/link\n-----" })).toBeNull();
  });

  it("falls back to text/plain when the HTML has no text", () => {
    expect(buildSnippet({ html: "<img src='cid:a'>", text: "See the picture." })).toBe("See the picture.");
  });
});

describe("htmlText", () => {
  it("skips scripts, styles and head; survives unbalanced markup", () => {
    const r = htmlText("<head><title>T</title><style>p{}</style></head><script>x()</script><div><p>a<span>b</div>c</p><i>d");
    expect(r.text.replace(/\s+/g, " ").trim()).toBe("ab c d");
    expect(r.preheader).toBe("");
  });
});

describe("one hidden rule shared with the sanitiser (TASK-016d, ADR-039)", () => {
  it("text in a font-size:0 column wrapper is visible (hybrid layouts give each column its own size)", () => {
    const html = '<table><tr><td style="font-size:0"><div style="display:inline-block;font-size:14px">Your order has shipped.</div></td></tr></table>';
    expect(buildSnippet({ html })).toBe("Your order has shipped.");
  });

  it("a preheader hidden only by width:0 and transparent text still leads", () => {
    const html = '<div style="color:transparent;width:0">Your weekly summary.</div><p>Hello there.</p>';
    expect(buildSnippet({ html })).toBe("Your weekly summary.");
  });
});

describe("messageText (TASK-028)", () => {
  it("keeps the new lines of a plain reply and drops the quote, attribution and signature", () => {
    const text = ["Hvala, torek ustreza.", "", "Lep pozdrav", "Ana", "", "On Mon, 2 Nov 2026 at 10:00, Bor <bor@example.test> wrote:", "> Ali ustreza torek?", "> Bor", "-- ", "Ana Novak, Primer d.o.o."].join("\n");
    expect(messageText({ text })).toBe("Hvala, torek ustreza.\nLep pozdrav\nAna");
  });

  it("reads the HTML when the text part is missing or is HTML, without blockquotes or tags", () => {
    const html = "<div><p>Novi predlog: <b>sreda</b>.</p><blockquote><p>Stari predlog: torek</p></blockquote></div>";
    expect(messageText({ html })).toBe("Novi predlog: sreda.");
    expect(messageText({ text: html })).toBe("Novi predlog: sreda.");
  });

  it("stops at an Outlook header block and is empty without text", () => {
    expect(messageText({ text: "Potrjeno.\nFrom: Bor\nSent: Monday\nSubject: Termin\nStaro besedilo" })).toBe("Potrjeno.");
    expect(messageText({})).toBe("");
  });
});

describe("messageText: forwarded messages are content (TASK-081)", () => {
  const sig = ["-- ", "Mia Primer", "Primer d.o.o. | +386 1 000 00 00"];
  const gmailText = [
    ...sig,
    "",
    "---------- Forwarded message ---------",
    "From: Audit Service <report@example.test>",
    "Date: Mon, 21 Dec 2026 at 09:00",
    "Subject: Audit 3",
    "To: <mia@example.test>",
    "",
    "Ocena strani: 72/100.",
    "Priporočilo: hitrejše slike, https://audit.example.test/r/3",
  ].join("\n");

  it("keeps a Gmail plain-text forward after the sender's signature", () => {
    expect(messageText({ text: gmailText, subject: "Fwd: Audit 3" })).toBe(
      [
        "---------- Forwarded message ---------",
        "From: Audit Service report@example.test",
        "Date: Mon, 21 Dec 2026 at 09:00",
        "Subject: Audit 3",
        "To: mia@example.test",
        "Ocena strani: 72/100.",
        "Priporočilo: hitrejše slike,",
      ].join("\n"),
    );
  });

  it("keeps a Gmail HTML forward (inside gmail_quote) after the sender's own text", () => {
    const html = `<div dir="ltr">Glej spodaj.<br><div class="gmail_signature">Mia Primer</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong>Audit Service</strong> <span>&lt;report@example.test&gt;</span><br>Subject: Audit 3<br></div><br><div><p>Ocena strani: 72/100.</p></div></div></div>`;
    expect(messageText({ html })).toBe(
      ["Glej spodaj.", "---------- Forwarded message ---------", "From: Audit Service report@example.test", "Subject: Audit 3", "Ocena strani: 72/100."].join("\n"),
    );
  });

  it("keeps an Apple Mail forward and a Slovenian Gmail forward", () => {
    const apple = `<div>Za tebe.</div><div><br><blockquote type="cite"><div>Begin forwarded message:</div><br><div><b>From: </b>Bor &lt;bor@example.test&gt;</div><div><b>Subject: </b>Termin</div><br><div>Torek ob desetih.</div></blockquote></div>`;
    expect(messageText({ html: apple })).toBe(["Za tebe.", "Begin forwarded message:", "From: Bor bor@example.test", "Subject: Termin", "Torek ob desetih."].join("\n"));
    const sl = ["---------- Posredovano sporočilo ---------", "Od: Bor <bor@example.test>", "", "Torek ob desetih."].join("\n");
    expect(messageText({ text: sl })).toBe(["---------- Posredovano sporočilo ---------", "Od: Bor bor@example.test", "Torek ob desetih."].join("\n"));
  });

  it("keeps an Outlook forward, whose header looks like a reply's, when the subject says forward", () => {
    const text = ["Posredujem.", "", "________________________________", "From: Bor <bor@example.test>", "Sent: Monday, 21 December 2026 09:00", "To: Mia", "Subject: Termin", "", "Torek ob desetih."].join("\n");
    expect(messageText({ text, subject: "FW: Termin" })).toBe(["Posredujem.", "From: Bor bor@example.test", "Sent: Monday, 21 December 2026 09:00", "To: Mia", "Subject: Termin", "Torek ob desetih."].join("\n"));
    expect(messageText({ text, subject: "Posl.: Termin" })).toContain("Torek ob desetih.");
    // The same block under "RE:" is a reply's quote: left out as before.
    expect(messageText({ text, subject: "RE: Termin" })).toBe("Posredujem.");
  });

  it("leaves out a forward that is only inside a reply's quoted history", () => {
    const text = ["Hvala, preberem.", "", "On Mon, 21 Dec 2026 at 09:00, Mia <mia@example.test> wrote:", "> ---------- Forwarded message ---------", "> From: Bor <bor@example.test>", "> Torek ob desetih."].join("\n");
    expect(messageText({ text, subject: "Re: Fwd: Termin" })).toBe("Hvala, preberem.");
    const html = `<div>Hvala, preberem.</div><div class="gmail_quote"><div class="gmail_attr">On Mon, 21 Dec 2026, Mia wrote:</div><blockquote class="gmail_quote"><div>---------- Forwarded message ---------</div><div>Torek ob desetih.</div></blockquote></div>`;
    expect(messageText({ html })).toBe("Hvala, preberem.");
  });
});
