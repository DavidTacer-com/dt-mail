/**
 * The holiday tree (TASK-052): pixel art on a 9 × 12 grid of square cells with a small gap, in the logo's grid language.
 * Colours are the greeting's own tokens (`--dt-greet-*`, globals.css, light + dark); cell size and gap are the
 * `--dt-greet-cell` / `--dt-greet-gap` variables (smaller on a phone). The star has a soft glow; the star and two ornaments
 * twinkle gently, and `prefers-reduced-motion` stops that (globals.css).
 */
const ART = [
  "....S....",
  "....G....",
  "...GGG...",
  "..GRGGG..",
  "...GGG...",
  "..GGGRG..",
  ".GRGGGGG.",
  "..GGGGG..",
  ".GGGRGGG.",
  "GRGGGGGRG",
  "....B....",
  "....B....",
] as const;

const COLUMNS = 9;
const FILL = { S: "var(--dt-greet-star)", G: "var(--dt-greet-green)", R: "var(--dt-greet-red)", B: "var(--dt-greet-trunk)" } as const;
/** Cells that twinkle: the star and two ornaments (row, column). */
const TWINKLE = new Set(["0,4", "5,5", "9,1"]);

export function HolidayTree() {
  const cells: { key: string; row: number; col: number; kind: keyof typeof FILL }[] = [];
  ART.forEach((line, row) => {
    [...line].forEach((ch, col) => {
      if (ch !== ".") cells.push({ key: `${row}-${col}`, row, col, kind: ch as keyof typeof FILL });
    });
  });
  return (
    <div
      aria-hidden
      data-announcement-art="holiday-tree"
      className="grid"
      style={{ gridTemplateColumns: `repeat(${COLUMNS}, var(--dt-greet-cell))`, gridAutoRows: "var(--dt-greet-cell)", gap: "var(--dt-greet-gap)" }}
    >
      {cells.map(({ key, row, col, kind }) => (
        <span
          key={key}
          className={TWINKLE.has(`${row},${col}`) ? (kind === "S" ? "dt-twinkle" : "dt-twinkle dt-twinkle-late") : undefined}
          style={{ gridRow: row + 1, gridColumn: col + 1, background: FILL[kind], ...(kind === "S" ? { boxShadow: "0 0 10px var(--dt-greet-star)" } : {}) }}
        />
      ))}
    </div>
  );
}
