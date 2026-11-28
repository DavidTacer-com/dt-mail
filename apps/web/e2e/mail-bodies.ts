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
