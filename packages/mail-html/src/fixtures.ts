/**
 * Synthetic raw mail HTML (as senders send it, before sanitising) for the fidelity tests and screenshots (TASK-016d).
 * Shaped like real notification and newsletter mail: `<head>` with `<style>` and a remote `@font-face`, a long system
 * font stack on `<body>`, a hidden preheader, bordered cards and remote images with width and height. Every name,
 * address and text is invented; no real mail is used.
 */

/** The system sans stack notification mail usually sets on `<body>` (longer than 200 characters on purpose). */
export const SYSTEM_STACK =
  "-apple-system, system-ui, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', 'Fira Sans', Ubuntu, Oxygen, 'Oxygen Sans', Cantarell, 'Droid Sans', 'Apple Color Emoji', 'Segoe UI Emoji', 'Segoe UI Symbol', 'Lucida Grande', Helvetica, Arial, sans-serif";

/** Text a preheader carries; it must never be visible in the frame. */
export const PREHEADER_TEXT = "Ana Novak in trije drugi so si ta teden ogledali vaš profil";

/** Each technique senders use to hide a preheader, as one inline style (plus the `hidden` attribute). */
export const HIDING_STYLES: Record<string, string> = {
  "display:none": "display: none",
  "display:none !important": "display:none !important; mso-hide: all",
  "visibility:hidden": "visibility: hidden",
  "opacity:0": "opacity: 0",
  "mso-hide:all": "mso-hide: all",
  "max-height:0 + overflow:hidden": "max-height: 0px; overflow: hidden",
  "height:0 + overflow:hidden": "height: 0; overflow: hidden",
  "width:0": "width: 0",
  "max-width:0": "max-width: 0px",
  "font-size:0 + line-height:0": "font-size: 0; line-height: 0",
  "font-size:0 + color:transparent": "font-size: 0px; color: transparent",
  "notification preheader": "overflow:hidden;color:transparent;visibility:hidden;mso-hide:all;width:0;font-size:0;opacity:0;height:0",
};

const head = `<head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>@font-face { font-family: 'Brand Sans'; src: url(https://static.network.example/brand.woff2); }
.hide { display: none !important; } @media (max-width: 600px) { .card { width: 100% !important; } }</style></head>`;

/** A social-network notification: hidden preheader in a `td`, logo as a blocked image, bordered cards, avatar boxes. */
export const NOTIFICATION = `<!doctype html><html lang="sl">${head}
<body style="margin: 0; padding: 0; background-color: #f3f2ef; font-family: ${SYSTEM_STACK}">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color: #f3f2ef"><tr>
<td style="overflow:hidden;color:transparent;visibility:hidden;mso-hide:all;width:0;max-width:0;opacity:0;max-height:0">${PREHEADER_TEXT}&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;</td>
<td align="center" style="padding: 24px 8px">
<table role="presentation" class="card" width="512" cellpadding="0" cellspacing="0" style="width: 512px; background-color: #ffffff; border: 1px solid #e0dfdc; border-radius: 8px">
<tr><td style="padding: 20px 24px 12px; border-bottom: 1px solid #e8e8e8">
<a href="https://www.network.example/feed"><img src="https://static.network.example/logo.png" alt="Mreža" width="84" height="21" style="width: 84px; height: 21px; border: 0; display: block"></a></td></tr>
<tr><td style="padding: 20px 24px 8px; font-size: 20px; line-height: 1.3; font-weight: 600; color: #191919">Vaš profil si je ogledalo 4 ljudi</td></tr>
<tr><td style="padding: 0 24px 16px; font-size: 14px; line-height: 1.45; color: #666666">Poglejte, kdo se zanima za vaše delo, in se povežite.</td></tr>
${["Ana Novak · Vodja projektov", "Marko Kralj · Razvijalec", "Tina Zupan · Oblikovalka"]
  .map(
    (who, i) => `<tr><td style="padding: 0 24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid #e0dfdc; border-radius: 8px; border-collapse: separate"><tr>
<td width="56" style="padding: 12px 0 12px 12px; vertical-align: top"><img src="https://media.network.example/avatar-${i}.jpg" alt="" width="48" height="48" style="width: 48px; height: 48px; border-radius: 50%; display: block"></td>
<td style="padding: 12px; font-size: 14px; line-height: 1.4; color: #191919"><strong>${who.split(" · ")[0]}</strong><br><span style="color: #666666; font-size: 13px">${who.split(" · ")[1]}</span></td>
<td align="right" style="padding: 12px"><a href="https://www.network.example/in/${i}" style="display: inline-block; padding: 6px 16px; border: 1px solid #0a66c2; border-radius: 24px; color: #0a66c2; font-size: 14px; font-weight: 600; text-decoration: none">Poveži</a></td>
</tr></table></td></tr>`,
  )
  .join("\n")}
<tr><td style="padding: 8px 24px 24px"><a href="https://www.network.example/me/views" style="display: inline-block; padding: 10px 24px; background-color: #0a66c2; border-radius: 24px; color: #ffffff; font-size: 16px; font-weight: 600; text-decoration: none">Poglej vse oglede</a></td></tr>
</table>
<table role="presentation" width="512" cellpadding="0" cellspacing="0" style="width: 512px"><tr><td style="padding: 16px 24px; font-size: 12px; line-height: 1.4; color: #666666">
To obvestilo je bilo poslano na naslov uporabnika omrežja. <a href="https://www.network.example/settings" style="color: #0a66c2">Nastavitve obvestil</a> · <a href="https://www.network.example/unsub" style="color: #0a66c2">Odjava</a><br>© 2026 Mreža d.o.o., Dunajska 1, Ljubljana</td></tr></table>
</td></tr></table>
<img src="https://www.network.example/track/open.gif" width="1" height="1" alt="" style="display: block; width: 1px; height: 1px">
</body></html>`;

/** A retail newsletter: span preheader with filler, serif headings, sans text without a generic family, product cards. */
export const NEWSLETTER = `<!doctype html><html>${head}
<body style="margin: 0; background-color: #f4f1ec" bgcolor="#f4f1ec">
<span style="display: none !important; visibility: hidden; opacity: 0; color: transparent; height: 0; width: 0; max-height: 0; max-width: 0; overflow: hidden; mso-hide: all">Nova jesenska kolekcija je tu: brezplačna dostava ves vikend.${"&zwnj;&nbsp;".repeat(30)}</span>
<div style="font-size: 0; line-height: 0; max-height: 0; overflow: hidden">Skrito besedilo za predogled</div>
<table width="100%" cellpadding="0" cellspacing="0" bgcolor="#f4f1ec"><tr><td align="center" style="padding: 24px 8px">
<table width="600" cellpadding="0" cellspacing="0" style="width: 600px; background-color: #ffffff; border: 1px solid #e4ded3; border-radius: 6px">
<tr><td align="center" style="padding: 24px"><img src="https://img.shop.example/logo.png" alt="Hiša Lan" width="140" height="40" style="display: block"></td></tr>
<tr><td style="padding: 0 32px 8px; font-family: Georgia, 'Times New Roman', serif; font-size: 28px; line-height: 1.25; color: #2b2622">Jesenska kolekcija</td></tr>
<tr><td style="padding: 0 32px 20px; font-family: Helvetica, Arial; font-size: 15px; line-height: 1.55; color: #4a443e">Mehki puloverji iz merino volne, odeje iz lanu in skodelice, ki ohranijo toplino. Ves vikend z brezplačno dostavo.</td></tr>
<tr><td style="padding: 0 24px 8px"><table width="100%" cellpadding="0" cellspacing="0"><tr>
${["Pulover Mehko · 69 €", "Odeja Lan · 89 €"]
  .map(
    (item, i) => `<td width="50%" style="padding: 8px; vertical-align: top"><table width="100%" cellpadding="0" cellspacing="0" style="border: 1px solid #e4ded3; border-radius: 6px; border-collapse: separate; overflow: hidden">
<tr><td><img src="https://img.shop.example/p${i}.jpg" alt="${item.split(" · ")[0]}" width="260" height="180" style="display: block; width: 100%; height: auto; border-top-left-radius: 6px; border-top-right-radius: 6px"></td></tr>
<tr><td style="padding: 12px 14px; font-family: Helvetica, Arial; font-size: 15px; color: #2b2622"><strong>${item.split(" · ")[0]}</strong><br><span style="color: #8a5a2b">${item.split(" · ")[1]}</span></td></tr></table></td>`,
  )
  .join("")}
</tr></table></td></tr>
<tr><td align="center" style="padding: 16px 32px 28px"><a href="https://shop.example/kolekcija" style="display: inline-block; padding: 12px 28px; background-color: #2b2622; color: #ffffff; font-family: Helvetica, Arial; font-size: 15px; font-weight: bold; text-decoration: none; border-radius: 4px">Oglej si kolekcijo</a></td></tr>
<tr><td style="padding: 16px 32px; border-top: 1px solid #e4ded3; font-family: Helvetica, Arial; font-size: 12px; color: #8c857d">Hiša Lan d.o.o. · Prejemate, ker ste naročeni na novice. <a href="https://shop.example/odjava" style="color: #8a5a2b">Odjava</a></td></tr>
</table></td></tr></table></body></html>`;

/** Alt texts of the blocked logos in `BRAND_NEWSLETTER`, with the ground each one sits on as sent (TASK-016f). */
export const BRAND_LOGOS = {
  "Orbita": "#000000",
  "Orbita Pro": "#e30613",
  "Orbita Cloud": "#4b3bd8",
  "Orbita Sun": "#ffd400",
  "Orbita Doma": "#ffffff",
  "Orbita Teal": "#00857c",
  "Orbita Noč": "#1a1a1a",
} as const;

/**
 * A commercial newsletter (TASK-016f): a 640 px centred layout whose blocked logos sit on a black header band, brand
 * colour bands, a gradient with a fallback colour (the sanitiser keeps only the colour), white and a near-black footer.
 * The header logo's ground is set on an ancestor table, not its own cell. Brand and text are invented.
 */
export const BRAND_NEWSLETTER = `<!doctype html><html>${head}
<body style="margin: 0; background-color: #ffffff; font-family: Arial, Helvetica, sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="width: 640px">
<tr><td><table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#000000"><tr><td style="padding: 20px 24px"><img src="https://img.orbita.example/logo.png" alt="Orbita" width="150" height="40" style="display: block"></td>
<td align="right" style="padding: 20px 24px; color: #ffffff; font-size: 13px">Novice · november</td></tr></table></td></tr>
<tr><td style="padding: 28px 24px; background-color: #e30613; color: #ffffff"><img src="https://img.orbita.example/pro.png" alt="Orbita Pro" width="180" height="48" style="display: block">
<p style="margin: 16px 0 0; font-size: 24px; font-weight: bold">Delajte hitreje na vseh napravah</p></td></tr>
<tr><td style="padding: 28px 24px; background: linear-gradient(90deg, #6a11cb, #2575fc); background-color: #4b3bd8; color: #ffffff"><img src="https://img.orbita.example/cloud.png" alt="Orbita Cloud" width="180" height="48" style="display: block">
<p style="margin: 16px 0 0; font-size: 16px">Vaše datoteke povsod, kjer jih potrebujete.</p></td></tr>
<tr><td style="padding: 28px 24px; background-color: #ffd400; color: #1a1a1a"><img src="https://img.orbita.example/sun.png" alt="Orbita Sun" width="180" height="48" style="display: block">
<p style="margin: 16px 0 0; font-size: 16px">Popust 30 % do konca meseca.</p></td></tr>
<tr><td style="padding: 28px 24px; color: #333333; font-size: 16px; line-height: 1.5"><img src="https://img.orbita.example/doma.png" alt="Orbita Doma" width="180" height="48" style="display: block">
<p style="margin: 16px 0 0">Preizkusite brezplačno 14 dni. Brez kartice, brez obveznosti, odpoved kadarkoli.</p></td></tr>
<tr><td style="padding: 28px 24px; background-color: #00857c; color: #ffffff"><img src="https://img.orbita.example/teal.png" alt="Orbita Teal" width="180" height="48" style="display: block"></td></tr>
<tr><td style="padding: 20px 24px; background-color: #1a1a1a; color: #bbbbbb; font-size: 12px"><img src="https://img.orbita.example/noc.png" alt="Orbita Noč" width="120" height="32" style="display: block">
<p style="margin: 12px 0 0">Orbita d.o.o. · Prejemate, ker ste naročeni na novice. <a href="https://orbita.example/odjava" style="color: #ffffff">Odjava</a></p></td></tr>
</table></td></tr></table></body></html>`;

/*
 * HTML signatures as people paste them (TASK-041b): the output of signature generators, Outlook and Gmail. Every
 * name, address, number and domain is invented (`.example` domains only).
 */

/** A generator-made table signature: logo cell, name and role, contact rows, a row of social icons, a disclaimer. */
export const SIGNATURE_TABLE = `<table cellpadding="0" cellspacing="0" border="0" class="sig-table" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial;">
  <tbody>
    <tr>
      <td width="96" valign="top" style="padding-right: 16px; border-right: 2px solid #1d6f5f;">
        <img src="https://cdn.primer.example/sig/logo.png" width="80" height="80" alt="Primer d.o.o." style="display: block; max-width: 80px; border-radius: 40px;">
      </td>
      <td valign="top" style="padding-left: 16px;">
        <h3 color="#1d2a33" style="margin: 0px; font-size: 18px; color: rgb(29, 42, 51);"><span>Ana</span><span>&nbsp;</span><span>Zgled</span></h3>
        <p color="#1d2a33" font-size="medium" style="margin: 0px; color: rgb(29, 42, 51); font-size: 14px; line-height: 22px;"><span>Vodja prodaje</span></p>
        <table cellpadding="0" cellspacing="0" border="0" style="margin-top: 8px; font-size: 13px;">
          <tbody>
            <tr height="25" style="vertical-align: middle;">
              <td width="30" style="vertical-align: middle;"><img src="https://cdn.primer.example/sig/phone.png" width="13" alt="T" style="display: block;"></td>
              <td style="padding: 0px; color: rgb(29, 42, 51);"><a href="tel:+38610000000" style="text-decoration: none; color: rgb(29, 42, 51);">+386 1 000 00 00</a></td>
            </tr>
            <tr height="25" style="vertical-align: middle;">
              <td width="30" style="vertical-align: middle;"><img src="https://cdn.primer.example/sig/mail.png" width="13" alt="E" style="display: block;"></td>
              <td style="padding: 0px;"><a href="mailto:ana.zgled@primer.example" style="text-decoration: none; color: rgb(29, 42, 51);">ana.zgled@primer.example</a></td>
            </tr>
            <tr height="25" style="vertical-align: middle;">
              <td width="30" style="vertical-align: middle;"><img src="https://cdn.primer.example/sig/web.png" width="13" alt="W" style="display: block;"></td>
              <td style="padding: 0px;"><a href="https://www.primer.example/" style="text-decoration: none; color: rgb(29, 42, 51);">www.primer.example</a></td>
            </tr>
          </tbody>
        </table>
        <table cellpadding="0" cellspacing="0" border="0" style="margin-top: 10px;">
          <tbody>
            <tr>
              <td><a href="https://social.example/primer" style="display: inline-block; padding: 0px; background-color: rgb(29, 111, 95);"><img src="https://cdn.primer.example/sig/in.png" alt="LinkedIn" height="24" style="max-width: 135px; display: block;"></a></td>
              <td width="5"><div></div></td>
              <td><a href="https://video.example/@primer" style="display: inline-block; padding: 0px; background-color: rgb(29, 111, 95);"><img src="https://cdn.primer.example/sig/yt.png" alt="YouTube" height="24" style="max-width: 135px; display: block;"></a></td>
            </tr>
          </tbody>
        </table>
      </td>
    </tr>
  </tbody>
</table>
<p style="margin: 12px 0 0; font-size: 11px; color: #6b7177; max-width: 480px;">To sporočilo je namenjeno samo naslovniku.</p>`;

/** Outlook's own signature HTML: a `<style>` block, MsoNormal classes, `<o:p>`, conditional comments, mso styles. */
export const SIGNATURE_OUTLOOK = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><meta http-equiv=Content-Type content="text/html; charset=utf-8"><style><!--
p.MsoNormal {margin:0cm; font-size:11.0pt; font-family:"Calibri",sans-serif;}
--></style><!--[if gte mso 9]><xml><o:shapedefaults v:ext="edit" spidmax="1026" /></xml><![endif]--></head>
<body lang=SL link="#0563C1" vlink="#954F72" style='word-wrap:break-word'><div class=WordSection1>
<p class=MsoNormal><b><span style='font-size:10.0pt;font-family:"Segoe UI",sans-serif;color:#1F3864;mso-fareast-language:SL'>Bor Primerni</span></b><o:p></o:p></p>
<p class=MsoNormal><span style='font-size:9.0pt;font-family:"Segoe UI",sans-serif;color:#7F7F7F'>Tehnična podpora | Primer d.o.o.<br>Testna ulica 1, 1000 Ljubljana<o:p></o:p></span></p>
<p class=MsoNormal><span style='font-size:9.0pt'><a href="https://www.primer.example/"><span style='color:#0563C1'>www.primer.example</span></a><o:p></o:p></span></p>
<p class=MsoNormal><img width=120 height=32 id="Picture_1" src="https://cdn.primer.example/sig/logo-wide.png" alt="Primer"><o:p></o:p></p>
</div></body></html>`;

/** Gmail's signature HTML: `dir="ltr"`, the `gmail_signature` classes, `<font>` with colour and size. */
export const SIGNATURE_GMAIL = `<div dir="ltr" class="gmail_signature" data-smartmail="gmail_signature"><div dir="ltr"><div><font color="#444444" face="arial, sans-serif"><b>Cene Vzorec</b></font></div><div><font color="#888888" size="1">Oblikovalec</font></div><div><font size="1"><a href="https://studio.example" target="_blank">studio.example</a> · <a href="mailto:cene@studio.example" target="_blank">cene@studio.example</a></font></div><hr style="border:none;border-top:1px solid #dddddd;width:120px;margin:8px 0" align="left"></div></div>`;

/**
 * Attempts to run code, load content or escape the message, each in a signature-like wrapper. None of the patterns in
 * `XSS_FORBIDDEN` may survive cleaning.
 */
export const XSS_CORPUS: string[] = [
  `<script>alert(1)</script>Ana`,
  `<img src="https://x.example/a.png" onerror="alert(1)">`,
  `<img src=x onerror=alert(1)>`,
  `<svg onload=alert(1)><circle r="5"/></svg>`,
  `<a href="javascript:alert(1)">x</a>`,
  `<a href="JaVaScRiPt:alert(1)">x</a>`,
  `<a href="&#106;avascript:alert(1)">x</a>`,
  `<a href="java\nscript:alert(1)">x</a>`,
  `<a href=" javascript:alert(1)">x</a>`,
  `<a href="vbscript:msgbox(1)">x</a>`,
  `<a href="data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==">x</a>`,
  `<a href="http://plain.example">x</a>`,
  `<iframe src="https://x.example"></iframe>`,
  `<iframe srcdoc="<script>alert(1)</script>"></iframe>`,
  `<object data="https://x.example/a.swf"></object><embed src="https://x.example/a.swf">`,
  `<form action="https://x.example"><input name="p"><button formaction="https://x.example">go</button></form>`,
  `<style>@import url(https://x.example/a.css); body{background:url(https://x.example/t.png)}</style>`,
  `<link rel="stylesheet" href="https://x.example/a.css">`,
  `<meta http-equiv="refresh" content="0;url=https://x.example">`,
  `<base href="https://x.example/">`,
  `<div style="background-image:url(https://x.example/t.png)">x</div>`,
  `<div style="background:url(javascript:alert(1))">x</div>`,
  `<div style="width:expression(alert(1))">x</div>`,
  `<div style="position:fixed;top:0;left:0;width:100%;height:100%;z-index:9999">x</div>`,
  `<div style="position:absolute;top:-100px">x</div>`,
  `<div style="behavior:url(x.htc);-moz-binding:url(x.xml#xss)">x</div>`,
  `<div style="color:red;\\62 ackground:url(x)">x</div>`,
  `<div style="height:100vh">x</div>`,
  `<img src="data:image/png;base64,iVBORw0KGgo=">`,
  `<img src="http://x.example/a.png">`,
  `<img src="cid:logo@x">`,
  `<img src="//x.example/a.png">`,
  `<img srcset="https://x.example/a.png 1x" src="https://x.example/b.png">`,
  `<img src="https://x.example/a.png" style="content:url(https://x.example/c.png)">`,
  `<table background="https://x.example/bg.png"><tr><td background="javascript:alert(1)">x</td></tr></table>`,
  `<div onclick="alert(1)" onmouseover="alert(1)" class="x" id="y">x</div>`,
  `<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>`,
  `<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>`,
  `<template><script>alert(1)</script></template>`,
  `<textarea><script>alert(1)</script></textarea>`,
  `<a href="https://x.example" target="_top">x</a>`,
  `<video src="https://x.example/v.mp4"></video><audio src="https://x.example/a.mp3"></audio>`,
  `<div data-dt-signature="html"><b>x</b></div>`,
  `<!--<img src=x onerror=alert(1)>-->`,
  `<img src="https://x.example/a.png" alt="x" width="1" height="1" style="display:none">`,
];

/** Patterns that must not appear in a cleaned signature (case-insensitive). */
export const XSS_FORBIDDEN: RegExp[] = [
  /<script/i, /javascript:/i, /vbscript:/i, /\son\w+\s*=/i, /url\s*\(/i, /expression\s*\(/i, /<iframe/i, /<object/i,
  /<embed/i, /<form/i, /<input/i, /<button/i, /<style/i, /<link/i, /<meta/i, /<base/i, /<svg/i, /<math/i, /<video/i,
  /<audio/i, /<textarea/i, /data:/i, /http:/i, /cid:/i, /position\s*:/i, /srcset/i, /formaction/i, /background\s*=/i,
  /\sclass\s*=/i, /\sid\s*=/i, /data-dt-signature/i, /target="_top"/i, /\\/, /vh\b/i, /behavior/i, /binding/i,
  /content\s*:/i, /z-index/i, /<!--/,
];
