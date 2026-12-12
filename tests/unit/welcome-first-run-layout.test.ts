/**
 * The grid a first run shows (first-run-layout.ts, used by WelcomeDesigns): two rows whenever they fit above the foot, one row
 * of at least three otherwise, never more columns than a card's floor allows, and a choice that depends on the room
 * alone, never on the grid already drawn (each candidate's words judged at its own card width).
 */
import { describe, expect, it } from 'vitest';
import {
  CAPTION_DEFAULTS,
  FIRST_RUN_CARD_MIN,
  captionHeight,
  chooseFirstRunLayout
} from '../../src/renderer/src/components/first-run-layout';

const GAP = 16;
const caption = (card: number) => captionHeight(CAPTION_DEFAULTS, card);
/** Two rows of `cols` cards in `width`, with their words. */
const twoRows = (width: number, cols: number) => {
  const card = (width - (cols - 1) * GAP) / cols;
  return 2 * (card * (10 / 16) + caption(card)) + GAP;
};

describe('a first run’s grid', () => {
  it('shows two rows of three when they fit, and one row when they do not', () => {
    const width = 900;
    expect(chooseFirstRunLayout(width, twoRows(width, 3), caption, GAP)).toEqual({ cols: 3, rows: 2 });
    expect(chooseFirstRunLayout(width, 300, caption, GAP)).toEqual({ cols: 3, rows: 1 });
  });

  it('takes a fourth column when that is what lets a second row fit', () => {
    const width = 1000;
    const room = twoRows(width, 4);
    expect(room).toBeLessThan(twoRows(width, 3));
    expect(chooseFirstRunLayout(width, room, caption, GAP)).toEqual({ cols: 4, rows: 2 });
  });

  it('never chooses more columns than cards of the floor width fit', () => {
    const width = 3 * FIRST_RUN_CARD_MIN + 2 * GAP;
    for (const room of [200, 400, 800, 2000]) expect(chooseFirstRunLayout(width, room, caption, GAP).cols).toBeLessThanOrEqual(3);
  });

  it('judges each candidate by its own card width, so the answer for a room never changes', () => {
    // A narrower card wraps its words onto more lines: the caption grows as the card shrinks.
    expect(caption(FIRST_RUN_CARD_MIN)).toBeGreaterThan(caption(320));
    const width = 796;
    for (let room = 300; room <= 700; room += 7) {
      const once = chooseFirstRunLayout(width, room, caption, GAP);
      expect(chooseFirstRunLayout(width, room, caption, GAP)).toEqual(once);
    }
  });
});
