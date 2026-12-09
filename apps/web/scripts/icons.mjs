/* global document, Image */
// Favicon and app icons from the DT mark (docs/design/logo/, DESIGN.md §Logo). Run after a change to the mark:
//   node apps/web/scripts/icons.mjs
// Writes app/icon.svg, app/favicon.ico, app/apple-icon.png, public/icon-192.png, public/icon-512.png (committed).
// Every size is drawn on its own whole-pixel grid, so the block seams stay sharp (no scaled-down blur).
import { writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const web = fileURLToPath(new URL("..", import.meta.url));
const INK = "#1E1C17"; // tokens.color.light.ink
const PAPER = "#F3EFE6"; // tokens.color.light.paper
const DARK_INK = "#ECE7DC"; // tokens.color.dark.ink
const BRAND = "#92F90A";

// The Owner's mark: 6 columns × 4 rows; [col, row], the green block marked.
const CELLS = [
  [0, 0], [1, 0], [3, 0], [4, 0], [5, 0],
  [0, 1], [2, 1], [4, 1],
  [0, 2], [2, 2, true], [4, 2],
  [0, 3], [1, 3], [4, 3],
];

/**
 * Block rectangles on a pixel grid: column width `w`, row height `h`, seam `gap`; `seams` overrides the 5 column
 * seams (16 px: the seam between D and T is dropped, its blocks never share a row, so the letters stay apart).
 */
function blocks({ w, h, gap, seams = [gap, gap, gap, gap, gap], x0 = 0, y0 = 0 }) {
  const xs = [x0];
  for (let i = 0; i < 5; i++) xs.push(xs[i] + w + seams[i]);
  return CELLS.map(([c, r, green]) => ({ x: xs[c], y: y0 + r * (h + gap), w, h, green: !!green }));
}
const width = (w, seams) => 6 * w + seams.reduce((a, b) => a + b, 0);
const rects = (list, ink) =>
  list.map((b) => `<rect x="${b.x}" y="${b.y}" width="${b.w}" height="${b.h}" fill="${b.green ? BRAND : ink}"/>`).join("");

/** A mark centred on a square of `size` px, optionally on a paper tile (opaque icons: iOS, manifest). */
function svg(size, grid, { tile = false, ink = INK, extra = "" } = {}) {
  const seams = grid.seams ?? [grid.gap, grid.gap, grid.gap, grid.gap, grid.gap];
  const markW = width(grid.w, seams);
  const markH = 4 * grid.h + 3 * grid.gap;
  // App tiles: centred by the mark's visual weight, not its box. The D's full left column and the T's stem put the weight
  // about a third of a column step left of the box centre, so the tile looked shifted left (Owner, 2026-12-09).
  const optical = tile ? Math.round((grid.w + grid.gap) / 3) : 0;
  const x0 = Math.floor((size - markW) / 2) + optical;
  const y0 = Math.floor((size - markH) / 2);
  const bg = tile ? `<rect width="${size}" height="${size}" fill="${PAPER}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" shape-rendering="crispEdges">${extra}${bg}${rects(blocks({ ...grid, seams, x0, y0 }), ink)}</svg>`;
}

const G16 = { w: 2, h: 2, gap: 1, seams: [1, 1, 0, 1, 1] }; // 16 × 11
const G32 = { w: 4, h: 4, gap: 1 }; // 29 × 19
const G48 = { w: 6, h: 5, gap: 1 }; // 41 × 23, the UI grid (BrandMark)
const tileGrid = (k) => ({ w: 6 * k, h: 5 * k, gap: k }); // the UI grid × k

// SVG favicon: the 16 px grid (exact at 16 and 32 px); ink on light tabs, light ink on dark ones.
const iconSvg = svg(16, G16, {
  extra: `<style>rect{fill:${INK}}rect.g{fill:${BRAND}}@media (prefers-color-scheme:dark){rect{fill:${DARK_INK}}}</style>`,
}).replace(new RegExp(`fill="${BRAND}"`, "g"), 'class="g"').replace(new RegExp(` fill="${INK}"`, "g"), "");

/** PNG, colour type 6 (RGBA, 8 bit): the .ico decoders (and Next's) require RGBA entries. */
function encodePng(size, rgba) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

const browser = await chromium.launch();
const page = await browser.newPage();
/** Rasterises the SVG in the browser (canvas, no smoothing needed: every edge is on the pixel grid). */
async function png(markup, size) {
  const rgba = await page.evaluate(
    async ([svgText, n]) => {
      const img = new Image();
      img.src = `data:image/svg+xml;base64,${btoa(svgText)}`;
      await img.decode();
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = n;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, n, n);
      return Array.from(ctx.getImageData(0, 0, n, n).data);
    },
    [markup, size],
  );
  return encodePng(size, Buffer.from(rgba));
}

// ICO fallback (browsers without SVG favicons): a paper tile keeps the dark mark readable on dark tabs.
const ico16 = await png(svg(16, G16), 16);
const ico32 = await png(svg(32, G32, { tile: true }), 32);
const ico48 = await png(svg(48, G48, { tile: true }), 48);
const apple = await png(svg(180, tileGrid(3), { tile: true }), 180);
const m192 = await png(svg(192, tileGrid(3), { tile: true }), 192);
const m512 = await png(svg(512, tileGrid(8), { tile: true }), 512); // 328 px wide: inside the maskable safe zone
await browser.close();

/** ICO with PNG entries (supported by every browser that reads .ico). */
function ico(images) {
  const header = Buffer.alloc(6 + 16 * images.length);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, data }, i) => {
    const e = 6 + 16 * i;
    header.writeUInt8(size % 256, e);
    header.writeUInt8(size % 256, e + 1);
    header.writeUInt16LE(1, e + 4); // planes
    header.writeUInt16LE(32, e + 6); // bits per pixel
    header.writeUInt32LE(data.length, e + 8);
    header.writeUInt32LE(offset, e + 12);
    offset += data.length;
  });
  return Buffer.concat([header, ...images.map((i) => i.data)]);
}

writeFileSync(`${web}app/icon.svg`, `${iconSvg}\n`);
writeFileSync(`${web}app/favicon.ico`, ico([{ size: 16, data: ico16 }, { size: 32, data: ico32 }, { size: 48, data: ico48 }]));
writeFileSync(`${web}app/apple-icon.png`, apple);
writeFileSync(`${web}public/icon-192.png`, m192);
writeFileSync(`${web}public/icon-512.png`, m512);
console.log("icons written");
