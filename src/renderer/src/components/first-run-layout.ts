/** How a first run's grid of designs is chosen (WelcomeDesigns' useFirstRunLayout), apart from the DOM it measures. */

/** A first run's grid: how many designs a row, and how many rows. */
export interface FirstRunLayout {
  cols: 2 | 3 | 4;
  rows: 1 | 2;
}

/** The fewest columns a first run's grid takes at `width`: pictures large enough to judge a design by. */
export function firstRunCols(width: number): 2 | 3 | 4 {
  return width < 736 ? 2 : width < 1060 ? 3 : 4;
}

/**
 * The grid a first run shows, from the room the pane has: as few columns as its width allows (firstRunCols), more
 * when that is what lets two rows fit above the foot of the designs (the way to the rest and to a blank site), and one
 * row of at least three only when no two rows fit at all. Each candidate is judged by the height its own cards' words
 * would take at its own card width (`caption`), never by the grid on screen, so the choice cannot flip back and forth as
 * a different grid wraps its names differently.
 */
export function chooseFirstRunLayout(width: number, room: number, caption: (cardWidth: number) => number, gap: number): FirstRunLayout {
  // As many columns as cards of the narrowest width a picture is still read at (FIRST_RUN_CARD_MIN, the grid's own
  // minimum in Welcome.css) fit, so the grid this chooses is always the one CSS draws.
  const fit = Math.max(1, Math.floor((width + gap) / (FIRST_RUN_CARD_MIN + gap)));
  const least = Math.min(firstRunCols(width), fit);
  for (let cols = least; cols <= Math.min(4, fit); cols++) {
    const card = (width - (cols - 1) * gap) / cols;
    if (2 * (card * (10 / 16) + caption(card)) + gap <= room) return { cols: Math.max(2, cols) as 2 | 3 | 4, rows: 2 };
  }
  return { cols: Math.max(2, Math.min(Math.max(3, least), fit, 4)) as 2 | 3 | 4, rows: 1 };
}

/** The narrowest a first run's card is drawn (Welcome.css, `.welcome-hero .welcome-design-grid`). */
export const FIRST_RUN_CARD_MIN = 176;

/** What sets the height of a card's words: its box, its two lines, and the widest name, Preview and kind of site seen. */
export interface CaptionMetrics {
  padBlock: number;
  padInline: number;
  rowGap: number;
  colGap: number;
  nameLine: number;
  kindLine: number;
  go: number;
  name: number;
  kind: number;
}

/**
 * The card's words as Welcome.css draws them, with a long name and kind of site ("Restaurants, cafés and venues") for
 * the widths: what the places kept while the catalogue is read stand for, so the grid they hold is the one that comes.
 */
export const CAPTION_DEFAULTS: CaptionMetrics = {
  padBlock: 26,
  padInline: 28,
  rowGap: 2,
  colGap: 12,
  nameLine: 20,
  kindLine: 18,
  go: 72,
  name: 120,
  kind: 190
};

/** How many lines `text` px of words take in `room` px, allowing for the space a line break leaves at a word's end. */
const linesFor = (text: number, room: number) => (text <= room ? 1 : Math.ceil(text / Math.max(1, room * 0.85)));

/** The height of a card's words at `cardWidth`. */
export function captionHeight(m: CaptionMetrics, cardWidth: number): number {
  const content = cardWidth - m.padInline;
  return m.padBlock + linesFor(m.name, content - m.go - m.colGap) * m.nameLine + m.rowGap + linesFor(m.kind, content) * m.kindLine;
}
