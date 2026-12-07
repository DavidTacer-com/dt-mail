/**
 * The holiday tree (TASK-052): pixel art in the logo's own grid language (docs/design/DESIGN.md §Logo): blocks of 6 × 5
 * units with 1 unit seams, drawn crisp. The tree is ink (like the DT blocks on a light surface), a few ornaments are the
 * muted ink, and the one green block, the logo's accent pixel, is the star. Everything is a token colour, so the dark
 * theme follows by itself. The star twinkles softly; `prefers-reduced-motion` stops that (globals.css).
 */
const COL = 6;
const ROW = 5;
const GAP = 1;

/** [first column, last column] of each row, top to bottom (7 columns wide). */
const ROWS: readonly (readonly [number, number])[] = [
  [3, 3], // star
  [3, 3],
  [2, 4],
  [1, 5],
  [2, 4],
  [1, 5],
  [0, 6],
  [3, 3], // trunk
];
/** Ornaments: [row, column] of blocks drawn in the muted ink. */
const ORNAMENTS: readonly (readonly [number, number])[] = [
  [3, 2],
  [5, 4],
  [6, 1],
  [6, 5],
];
const ORNAMENT_TWINKLE = "5,4";

const WIDTH = 7 * COL + 6 * GAP;
const HEIGHT = ROWS.length * ROW + (ROWS.length - 1) * GAP;

export function HolidayTree({ scale = 4 }: { scale?: number }) {
  const rects: { key: string; x: number; y: number; fill: string; className?: string }[] = [];
  ROWS.forEach(([from, to], r) => {
    for (let c = from; c <= to; c++) {
      const key = `${r}-${c}`;
      const star = r === 0;
      const ornament = ORNAMENTS.some(([or, oc]) => or === r && oc === c);
      rects.push({
        key,
        x: c * (COL + GAP),
        y: r * (ROW + GAP),
        fill: star ? "var(--dt-color-brand)" : ornament ? "var(--dt-color-muted)" : "currentColor",
        ...(star ? { className: "dt-twinkle" } : ornament && `${r},${c}` === ORNAMENT_TWINKLE ? { className: "dt-twinkle dt-twinkle-late" } : {}),
      });
    }
  });
  return (
    <svg aria-hidden focusable="false" viewBox={`0 0 ${WIDTH} ${HEIGHT}`} width={WIDTH * scale} height={HEIGHT * scale} shapeRendering="crispEdges" className="block" data-announcement-art="holiday-tree">
      {rects.map(({ key, x, y, fill, className }) => (
        <rect key={key} x={x} y={y} width={COL} height={ROW} fill={fill} {...(className ? { className } : {})} />
      ))}
    </svg>
  );
}
