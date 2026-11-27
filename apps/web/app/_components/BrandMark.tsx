/**
 * DT Mail marks (docs/design/DESIGN.md §Logo). The DT mark is the Owner's logo (original vector:
 * docs/design/logo/dt-symbol-on-*.svg — 6 × 4 equal blocks of 32 × 26 with 3 seams); "mail" is built from the same
 * blocks, with the i's dot as the green block. UI sizes use the same grid snapped to pixels (6 × 5 px blocks, 1 px
 * seams) at whole multiples with crisp edges, so the seams never blur into grey lines.
 */
type Block = readonly [x: number, y: number, w: number, h: number, green?: true | undefined];

const COL = 6;
const GAP = 1;
const ROW_Y = [0, 6, 12, 18] as const;
const ROW_H = [5, 5, 5, 5] as const;
const HEIGHT = 23;

function block(col: number, row: number, cols = 1, rows = 1, width = COL, green?: true | undefined): Block {
  const y = ROW_Y[row]!;
  const end = ROW_Y[row + rows - 1]! + ROW_H[row + rows - 1]!;
  return [col * (width + GAP), y, cols * width + (cols - 1) * GAP, end - y, green];
}

const DT: Block[] = [
  block(0, 0), block(1, 0), block(0, 1), block(0, 2), block(0, 3), block(1, 3), block(2, 1), block(2, 2, 1, 1, COL, true),
  block(3, 0), block(4, 0), block(5, 0), block(4, 1), block(4, 2), block(4, 3),
];
const DT_WIDTH = 6 * COL + 5 * GAP;

const MAIL_COL = 4;
const LETTER_GAP = 3;
const GLYPHS: Record<string, [number, number, number, number, true?][]> = {
  m: [[0, 1, 5, 1], [0, 2, 1, 2], [2, 2, 1, 2], [4, 2, 1, 2]],
  a: [[0, 1, 2, 1], [2, 1, 1, 3], [0, 2, 1, 2], [1, 3, 1, 1]],
  i: [[0, 0, 1, 1, true], [0, 1, 1, 3]],
  l: [[0, 0, 1, 4]],
};

function mail(offset: number): { blocks: Block[]; end: number } {
  const blocks: Block[] = [];
  let x = offset;
  for (const letter of "mail") {
    let cols = 0;
    for (const [c, r, w, h, green] of GLYPHS[letter]!) {
      const [bx, by, bw, bh] = block(c, r, w, h, MAIL_COL);
      blocks.push([x + bx, by, bw, bh, green]);
      cols = Math.max(cols, c + w);
    }
    x += cols * MAIL_COL + (cols - 1) * GAP + LETTER_GAP;
  }
  return { blocks, end: x - LETTER_GAP };
}

const LOCKUP = mail(DT_WIDTH + 7);

function Svg({ blocks, width, scale, label }: { blocks: Block[]; width: number; scale: number; label: string }) {
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      width={width * scale}
      height={HEIGHT * scale}
      shapeRendering="crispEdges"
      className="block"
    >
      {blocks.map(([x, y, w, h, green]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={w} height={h} fill={green ? "var(--dt-color-brand)" : "currentColor"} />
      ))}
    </svg>
  );
}

/** "DT mail" horizontal lockup; `scale` is a whole number (1 = 25 px tall). */
export function Lockup({ scale = 1 }: { scale?: number }) {
  return <Svg blocks={[...DT, ...LOCKUP.blocks]} width={LOCKUP.end} scale={scale} label="DT Mail" />;
}

export function DtMark({ scale = 1 }: { scale?: number }) {
  return <Svg blocks={DT} width={DT_WIDTH} scale={scale} label="DT Mail" />;
}
