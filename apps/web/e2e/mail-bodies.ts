import { deflateSync } from "node:zlib";

/**
 * Message bodies for the body-rendering tests and screenshots (TASK-016b), shaped like the server's sanitised output
 * (ADR-025: no <style> blocks, inline styles and colour attributes kept, remote images in `data-dt-src`).
 */

const para = (n: number) =>
  Array.from(
    { length: n },
    (_, i) =>
      `<p>${i + 1}. Na sestanku smo pregledali razpored del za prenovo pisarne. Mizar potrebuje še tri dni za sejno mizo, električar pride v ponedeljek, slikopleskar pa takoj zatem. Prosim, potrdite termin do petka.</p>`,
  ).join("");

/** Mail that sets no colours: renders in the app's theme. Long enough to need far more than the pane's height. */
export const PLAIN_LONG = `<p>Pozdravljeni,</p>${para(24)}<p>Lep pozdrav,<br>Mojca</p>`;

/** A newsletter with its own colours and a 600 px layout table (wider than the old 560 px frame). */
export function newsletter(origin: string, opts: { images?: "blocked" | "shown"; rows?: number } = {}): string {
  const shown = opts.images === "shown";
  const hero = shown
    ? `<img src="${origin}/api/v1/img/hero" alt="Jesenska ponudba" width="600" style="width: 100%; display: block">`
    : `<img data-dt-src="https://newsletter.example/hero.png" alt="Jesenska ponudba" width="600" style="width: 100%; display: block">`;
  const rows = Array.from(
    { length: opts.rows ?? 8 },
    (_, i) => `<tr><td style="padding: 16px 32px; border-bottom: 1px solid #e5e1d8; color: #333333; font-family: Arial, sans-serif; font-size: 15px; line-height: 1.5">
<strong style="color: #0b4f6c">Izdelek ${i + 1}: pisarniški stol Ergo</strong><br>Nastavljiva višina, mrežast naslon, pet let garancije. Zdaj 20 % ceneje do konca meseca.</td></tr>`,
  ).join("");
  return `<table width="100%" bgcolor="#eeeae2" cellpadding="0" cellspacing="0" style="background-color: #eeeae2"><tr><td align="center" style="padding: 24px 0">
<table width="600" bgcolor="#ffffff" cellpadding="0" cellspacing="0" style="width: 600px; background-color: #ffffff">
<tr><td style="padding: 20px 32px; background-color: #0b4f6c; color: #ffffff; font-family: Arial, sans-serif; font-size: 22px; font-weight: bold">Pisarna Plus · novice</td></tr>
<tr><td>${hero}</td></tr>
${rows}
<tr><td style="padding: 20px 32px; color: #555555; font-family: Arial, sans-serif; font-size: 13px">Prejemate, ker ste naročeni na novice. <a href="https://newsletter.example/odjava" style="color: #0b4f6c">Odjava</a></td></tr>
</table></td></tr></table>`;
}

/** Unstyled mail with a data table far wider than the message column: scrolls inside the body only. */
export const WIDE_TABLE = `<p>Pozdravljeni, v prilogi je pregled stroškov po mesecih.</p>
<table border="1" cellpadding="6" cellspacing="0" width="1100"><tr>${Array.from({ length: 12 }, (_, i) => `<th>Mesec ${i + 1}</th>`).join("")}</tr>
<tr>${Array.from({ length: 12 }, (_, i) => `<td>${(1200 + i * 37).toLocaleString("sl-SI")}&nbsp;€</td>`).join("")}</tr></table>
<p>Lep pozdrav,<br>Mojca</p>`;

// ---- TASK-016c: transactional layouts for the dark adaptation (synthetic; no real mail) ----

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf: Buffer) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** A tiny RGBA PNG (transparent ground) drawn by `paint(x, y)`, as a data: URL (the frame's CSP allows data:). */
export function pngDataUrl(width: number, height: number, paint: (x: number, y: number) => [number, number, number, number]): string {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) raw.set(paint(x, y), y * (width * 4 + 1) + 1 + x * 4);
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  return `data:image/png;base64,${png.toString("base64")}`;
}

/** A dark "logo" (three blocks and a bar) on a transparent ground: invisible on a dark surface without a backing. */
export const DARK_LOGO = pngDataUrl(120, 36, (x, y) => {
  const block = (x0: number) => x >= x0 && x < x0 + 20 && y >= 4 && y < 32;
  return block(4) || block(28) || block(52) || (x >= 80 && x < 116 && y >= 14 && y < 22) ? [24, 24, 32, 255] : [0, 0, 0, 0];
});

const SANS = "font-family: Arial, Helvetica, sans-serif";

/** An order confirmation: centred white card on grey, logo PNG, branded button, zebra table with borders, grey footer. */
export const RECEIPT = `<table width="100%" cellpadding="0" cellspacing="0" style="background-color: #f2f2f2"><tr><td align="center" style="padding: 32px 12px">
<table width="560" cellpadding="0" cellspacing="0" style="width: 560px; background-color: #ffffff; border: 1px solid #e0e0e0">
<tr><td style="padding: 24px 32px 8px"><img src="${DARK_LOGO}" alt="Trgovina Polica" width="120" height="36"></td></tr>
<tr><td style="padding: 8px 32px; color: #111111; ${SANS}; font-size: 22px; font-weight: bold">Hvala za naročilo št. 10482</td></tr>
<tr><td style="padding: 4px 32px 16px; color: #333333; ${SANS}; font-size: 15px; line-height: 1.55">Pozdravljeni, vaše naročilo smo prejeli in ga pripravljamo za odpremo. Ko paket odpošljemo, vam pošljemo številko za sledenje.</td></tr>
<tr><td style="padding: 8px 32px 24px"><a href="https://shop.example/narocilo" style="display: inline-block; background-color: #5b2bd1; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; ${SANS}; font-weight: bold">Poglej naročilo</a></td></tr>
<tr><td style="padding: 0 32px 24px"><table width="100%" cellpadding="8" cellspacing="0" style="border-collapse: collapse; ${SANS}; font-size: 14px; color: #333333">
<tr style="background-color: #f7f7f7"><th align="left" style="border-bottom: 2px solid #dddddd">Izdelek</th><th align="right" style="border-bottom: 2px solid #dddddd">Cena</th></tr>
<tr><td style="border-bottom: 1px solid #eeeeee">Namizna svetilka Luna</td><td align="right" style="border-bottom: 1px solid #eeeeee">49,90&nbsp;€</td></tr>
<tr style="background-color: #fafafa"><td style="border-bottom: 1px solid #eeeeee">Polica iz hrastovine</td><td align="right" style="border-bottom: 1px solid #eeeeee">89,00&nbsp;€</td></tr>
<tr><td><strong>Skupaj</strong></td><td align="right"><strong style="color: #000000">138,90&nbsp;€</strong></td></tr></table></td></tr>
<tr><td style="padding: 16px 32px; background-color: #e8f0fe; color: #1a4fa0; ${SANS}; font-size: 14px">Dostava: 2–3 delovne dni. Vprašanja? <a href="https://shop.example/pomoc" style="color: #1a0dab">Pišite nam</a>.</td></tr>
</table>
<p style="color: #888888; ${SANS}; font-size: 12px; margin: 16px 0 0">Trgovina Polica d.o.o. · To sporočilo je samodejno.</p>
</td></tr></table>`;

/** Plain business mail that only sets dark text on white and has no padding of its own (the "flush left" case). */
export const FLUSH = `<div style="background-color: #ffffff; color: #222222; ${SANS}; font-size: 15px; line-height: 1.5"><p style="margin: 0 0 12px">Pozdravljeni,</p>
<p style="margin: 0 0 12px">v priponki pošiljam popravljen predračun za servis klimatskih naprav. Termin v četrtek ob 9.00 nam ustreza, tehnik bo na lokaciji približno dve uri.</p>
<p style="margin: 0 0 12px">Prosimo, da nam potrdite, ali bo dostop do strehe odklenjen. <a href="https://klima.example/termin" style="color: #0563c1">Potrdi termin</a></p>
<p style="margin: 0; color: #7f7f7f">Lep pozdrav,<br>Tomaž, Klima servis</p></div>`;

/** A promotional block with a bright yellow button and dark text on it, a light pastel box and a dark footer band. */
export const BRIGHT = `<table width="100%" cellpadding="0" cellspacing="0" bgcolor="#ffffff"><tr><td style="padding: 24px; ${SANS}; color: #202124">
<h1 style="margin: 0 0 12px; font-size: 24px; color: #202124">Jesenska razprodaja</h1>
<p style="margin: 0 0 16px; font-size: 15px; line-height: 1.5; color: #5f6368">Do nedelje 30 % na vse plašče. Popust se obračuna v košarici.</p>
<p style="margin: 0 0 20px"><a href="https://shop.example/razprodaja" style="display: inline-block; background-color: #ffd400; color: #1b1b1b; padding: 12px 22px; border-radius: 4px; font-weight: bold; text-decoration: none">Na razprodajo</a></p>
<div style="background-color: #fff4e5; border-left: 4px solid #f57c00; padding: 12px 16px; color: #7a3e00; font-size: 14px">Brezplačna dostava nad 50 €.</div>
</td></tr><tr><td style="background-color: #202124; color: #e8eaed; padding: 16px 24px; ${SANS}; font-size: 12px">© Modna hiša Jesen · <a href="https://shop.example/odjava" style="color: #8ab4f8">Odjava</a></td></tr></table>`;
