/**
 * Which recent project Welcome says the author is about to open (#1767): a pointer at rest on a card, or keyboard focus
 * that stays on one, starts its preview; moving across the list starts nothing, one card at a time is sent, and leaving
 * the cards for a while lets it go.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LEAVE_MS, REST_MS, REST_SLOP_PX, RecentPreviewIntent } from '../../src/renderer/src/lib/recent-preview-intent';

let sent: Array<string | null>;
let intent: RecentPreviewIntent;

beforeEach(() => {
  vi.useFakeTimers();
  sent = [];
  intent = new RecentPreviewIntent((dir) => void sent.push(dir));
});
afterEach(() => {
  vi.useRealTimers();
});

/** Move the pointer down the list across `cards`, `stepMs` apart, a card's height (60 px) at a time. */
function sweep(cards: string[], stepMs: number) {
  cards.forEach((dir, i) => {
    intent.pointer(dir, 100, i * 60);
    vi.advanceTimersByTime(stepMs);
  });
}

describe('the pointer', () => {
  it('sends the project of a card it comes to rest on, once', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS - 1);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual(['/a']);
    // Still there, drifting a little: nothing more.
    intent.pointer('/a', 100 + REST_SLOP_PX - 1, 10);
    vi.advanceTimersByTime(REST_MS * 5);
    expect(sent).toEqual(['/a']);
  });

  it('sends nothing for a sweep down the list, then the card it stops on', () => {
    sweep(['/a', '/b', '/c', '/d', '/e'], REST_MS / 3);
    expect(sent).toEqual([]);
    intent.pointer('/f', 100, 400);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/f']);
  });

  it('waits while the pointer keeps moving across one card, and rests from where it stops', () => {
    // Each step is just past the slop: the rest starts again from every one.
    for (let x = 0; x <= (REST_SLOP_PX + 1) * 8; x += REST_SLOP_PX + 1) {
      intent.pointer('/a', x, 10);
      vi.advanceTimersByTime(REST_MS / 2);
    }
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(REST_MS / 2);
    expect(sent).toEqual(['/a']);
  });

  it('counts small moves that add up to less than the slop as at rest', () => {
    intent.pointer('/a', 0, 10);
    for (let x = 1; x <= REST_SLOP_PX; x++) {
      intent.pointer('/a', x, 10);
      vi.advanceTimersByTime(REST_MS / (REST_SLOP_PX + 1));
    }
    vi.advanceTimersByTime(REST_MS / (REST_SLOP_PX + 1));
    expect(sent).toEqual(['/a']);
  });

  it('replaces the project sent with the next card it rests on', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    intent.pointer('/b', 100, 70);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/a', '/b']);
  });

  it('keeps the project sent when it only passes over another card on its way back', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    intent.pointer('/b', 100, 70);
    vi.advanceTimersByTime(REST_MS / 2);
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS * 3);
    expect(sent).toEqual(['/a']);
  });

  it('lets the project go once it has been off the cards for LEAVE_MS, and not if it comes back first', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    intent.pointer(null);
    vi.advanceTimersByTime(LEAVE_MS - 1);
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(LEAVE_MS * 2);
    expect(sent).toEqual(['/a']);
    intent.pointer(null);
    vi.advanceTimersByTime(LEAVE_MS);
    expect(sent).toEqual(['/a', null]);
    // Gone already: nothing more to let go.
    vi.advanceTimersByTime(LEAVE_MS * 2);
    expect(sent).toEqual(['/a', null]);
  });

  it('calls off a card still coming to rest when it leaves it', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS / 2);
    intent.pointer(null);
    vi.advanceTimersByTime(REST_MS + LEAVE_MS);
    expect(sent).toEqual([]);
  });
});

describe('keyboard focus', () => {
  it('sends the project of the card it stays on, and nothing for cards it passes on the way (a held arrow key)', () => {
    for (const dir of ['/a', '/b', '/c', '/d']) {
      intent.focus(dir);
      vi.advanceTimersByTime(30);
    }
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/d']);
  });

  it('sends nothing for a card opened straight away with Enter', () => {
    intent.focus('/a');
    vi.advanceTimersByTime(REST_MS / 4);
    intent.opening();
    vi.advanceTimersByTime(REST_MS + LEAVE_MS);
    expect(sent).toEqual([]);
  });

  it('keeps a card the pointer rests on coming to rest when focus leaves it, and the other way round', () => {
    intent.pointer('/a', 100, 10);
    intent.focus('/a');
    intent.focus(null);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/a']);
    intent.focus('/b');
    intent.pointer('/b', 100, 70);
    intent.pointer(null);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/a', '/b']);
  });

  it('lets the project go only once neither the pointer nor focus is on a card', () => {
    intent.focus('/a');
    vi.advanceTimersByTime(REST_MS);
    intent.pointer('/a', 100, 10);
    intent.focus(null);
    vi.advanceTimersByTime(LEAVE_MS * 2);
    expect(sent).toEqual(['/a']);
    intent.pointer(null);
    vi.advanceTimersByTime(LEAVE_MS);
    expect(sent).toEqual(['/a', null]);
  });
});

describe('the pointer and focus together', () => {
  it('hands back to the card focus stays on once the pointer that replaced it leaves the cards', () => {
    intent.focus('/a');
    vi.advanceTimersByTime(REST_MS);
    intent.pointer('/b', 100, 70);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/a', '/b']);
    intent.pointer(null);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/a', '/b', '/a']);
    // Focus is still on a card: nothing is let go.
    vi.advanceTimersByTime(LEAVE_MS * 2);
    expect(sent).toEqual(['/a', '/b', '/a']);
  });

  it('brings the card focus is on to rest after the pointer only crossed another one', () => {
    intent.focus('/a');
    vi.advanceTimersByTime(REST_MS / 2);
    intent.pointer('/b', 100, 70);
    vi.advanceTimersByTime(REST_MS / 2);
    intent.pointer(null);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/a']);
  });

  it('measures the drift in both directions', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS / 2);
    // Straight down, past the slop: moving.
    intent.pointer('/a', 100, 10 + REST_SLOP_PX + 1);
    vi.advanceTimersByTime(REST_MS / 2);
    expect(sent).toEqual([]);
    vi.advanceTimersByTime(REST_MS / 2);
    expect(sent).toEqual(['/a']);
  });
});

describe('leaving without moving', () => {
  it('lets the project go when the window loses focus with the pointer left on its card', () => {
    intent.pointer('/a', 100, 10);
    intent.focus('/a');
    vi.advanceTimersByTime(REST_MS);
    intent.leave();
    vi.advanceTimersByTime(LEAVE_MS);
    expect(sent).toEqual(['/a', null]);
  });

  it('calls off a card coming to rest when the window loses focus', () => {
    intent.pointer('/a', 100, 10);
    intent.leave();
    vi.advanceTimersByTime(REST_MS + LEAVE_MS);
    expect(sent).toEqual([]);
  });

  it('leaves a card that is no longer shown (filtered out under a still pointer), and keeps one that is', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    intent.shown(new Set(['/a', '/b']));
    vi.advanceTimersByTime(LEAVE_MS);
    expect(sent).toEqual(['/a']);
    intent.shown(new Set(['/b']));
    vi.advanceTimersByTime(LEAVE_MS);
    expect(sent).toEqual(['/a', null]);
    // One still coming to rest when its card goes never arrives.
    intent.pointer('/b', 100, 70);
    intent.shown(new Set(['/c']));
    vi.advanceTimersByTime(REST_MS + LEAVE_MS);
    expect(sent).toEqual(['/a', null]);
  });
});

describe('opening and leaving Welcome', () => {
  it('leaves the project sent to the open, sends nothing while it runs, and reads the cards afresh once Welcome is back', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    intent.opening();
    // Nothing is let go for the open, and nothing read meanwhile.
    intent.pointer(null);
    intent.pointer('/b', 100, 70);
    vi.advanceTimersByTime(REST_MS + LEAVE_MS);
    expect(sent).toEqual(['/a']);
    // The open did not happen: the main process let the preview go with it, so the same card is sent again.
    intent.resume();
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    expect(sent).toEqual(['/a', '/a']);
  });

  it('lets the project go when Welcome goes, unless an open has it', () => {
    intent.pointer('/a', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    intent.dispose();
    expect(sent).toEqual(['/a', null]);
    // Disposed: nothing is sent again.
    intent.pointer('/b', 100, 70);
    vi.advanceTimersByTime(REST_MS + LEAVE_MS);
    expect(sent).toEqual(['/a', null]);

    const opened = new RecentPreviewIntent((dir) => void sent.push(dir));
    sent = [];
    opened.pointer('/c', 100, 10);
    vi.advanceTimersByTime(REST_MS);
    opened.opening();
    opened.dispose();
    vi.advanceTimersByTime(REST_MS + LEAVE_MS);
    expect(sent).toEqual(['/c']);
  });

  it('starts no timer once disposed with a card still coming to rest', () => {
    intent.pointer('/a', 100, 10);
    intent.dispose();
    expect(vi.getTimerCount()).toBe(0);
    expect(sent).toEqual([]);
  });
});
