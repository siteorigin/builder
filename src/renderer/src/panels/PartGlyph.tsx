/**
 * Where a side of Border or a corner of Corner radius sits on the box, drawn small: the box faint, the named edge or
 * corner in the current colour (#6836). A corner is drawn rounded or square as it shows; a row's glyph says which
 * corner, so it is drawn rounded unless the corner is square.
 */

type Where = 'top' | 'bottom' | 'left' | 'right' | 'tl' | 'tr' | 'bl' | 'br';

/** Each side and corner by where it sits on a page read left to right, as its short name says. */
const WHERE: Readonly<Record<string, Where>> = {
  borderBlockStart: 'top',
  borderBlockEnd: 'bottom',
  borderInlineStart: 'left',
  borderInlineEnd: 'right',
  radiusStartStart: 'tl',
  radiusStartEnd: 'tr',
  radiusEndStart: 'bl',
  radiusEndEnd: 'br'
};

export const hasPartGlyph = (id: string) => Object.hasOwn(WHERE, id);

// The box runs from 2 to 12 on a 14 square, drawn faint as one outline; an edge is one whole side of it, a corner the
// bend between two, drawn over it.
const BOX = 'M4 2H10A2 2 0 0 1 12 4V10A2 2 0 0 1 10 12H4A2 2 0 0 1 2 10V4A2 2 0 0 1 4 2Z';
const EDGES: Readonly<Record<string, string>> = {
  top: 'M2 2H12',
  bottom: 'M2 12H12',
  left: 'M2 2V12',
  right: 'M12 2V12'
};
// A corner's arms reach past the middle of each side, so which corner it is reads at 12px.
const ROUND: Readonly<Record<string, string>> = {
  tl: 'M2 9.5V6A4 4 0 0 1 6 2H9.5',
  tr: 'M4.5 2H8A4 4 0 0 1 12 6V9.5',
  bl: 'M2 4.5V8A4 4 0 0 0 6 12H9.5',
  br: 'M4.5 12H8A4 4 0 0 0 12 8V4.5'
};
const SQUARE: Readonly<Record<string, string>> = {
  tl: 'M2 9.5V2H9.5',
  tr: 'M4.5 2H12V9.5',
  bl: 'M2 4.5V12H9.5',
  br: 'M4.5 12H12V4.5'
};

// A double edge as two thin lines either side of where a single one runs.
const DOUBLE: Readonly<Record<string, string>> = {
  top: 'M2 1H12M2 3.5H12',
  bottom: 'M2 10.5H12M2 13H12',
  left: 'M1 2V12M3.5 2V12',
  right: 'M10.5 2V12M13 2V12'
};

/** An edge's mark is drawn in its line where that is not solid: dashed, dotted or double. */
export function PartGlyph({ part, square = false, line }: { part: string; square?: boolean; line?: string }) {
  const where = WHERE[part];
  if (!where) return null;
  const edge = EDGES[where];
  const mark = edge ?? (square ? SQUARE : ROUND)[where];
  return (
    <svg className="part-glyph" width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path className="part-glyph-box" d={BOX} strokeWidth="1" />
      {edge && line === 'double' ? (
        <path d={DOUBLE[where]} stroke="currentColor" strokeWidth="1.25" />
      ) : (
        <path
          d={mark}
          stroke="currentColor"
          strokeWidth="2.25"
          strokeLinecap={edge && line === 'dashed' ? 'butt' : 'round'}
          strokeLinejoin="round"
          strokeDasharray={edge && line === 'dashed' ? '2.5 1.75' : edge && line === 'dotted' ? '0.01 3.3' : undefined}
        />
      )}
    </svg>
  );
}
