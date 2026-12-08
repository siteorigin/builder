/**
 * #4563: a folder the system handed to the app waits for the screen on show to be able to open it (no dialog up, no
 * project on its way or closing), and opens then; a newer one takes its place, and one that waits too long is let go
 * with a word to the author.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chosenIn, forgetHandedPath, handOffPath, RETRY_MS, takeHandedPaths, WAIT_MS } from '../../src/renderer/src/lib/folder-handoff';

describe('a folder handed to the app', () => {
  const stops: (() => void)[] = [];
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    stops.splice(0).forEach((stop) => stop());
    // Anything still waiting is let go, so the next test starts with nothing.
    vi.advanceTimersByTime(WAIT_MS + RETRY_MS);
    vi.useRealTimers();
  });

  it('opens at once on a screen that can take it', () => {
    const opened: string[] = [];
    stops.push(takeHandedPaths((p) => (opened.push(p), true)));
    handOffPath('/sites/clients', () => undefined);
    expect(opened).toEqual(['/sites/clients']);
    vi.advanceTimersByTime(RETRY_MS * 3);
    expect(opened).toEqual(['/sites/clients']);
  });

  it('waits while the screen is busy, opens once it is free, and only the latest', () => {
    let busy = true;
    const opened: string[] = [];
    stops.push(takeHandedPaths((p) => (busy ? false : (opened.push(p), true))));
    handOffPath('/sites/first', () => undefined);
    handOffPath('/sites/second', () => undefined);
    vi.advanceTimersByTime(RETRY_MS * 5);
    expect(opened).toEqual([]);
    busy = false;
    vi.advanceTimersByTime(RETRY_MS);
    expect(opened).toEqual(['/sites/second']);
    // Taken once: never offered again.
    vi.advanceTimersByTime(RETRY_MS * 5);
    expect(opened).toEqual(['/sites/second']);
  });

  it('is let go without a word once the author opens something themselves', () => {
    const expired = vi.fn();
    let busy = true;
    const opened: string[] = [];
    stops.push(takeHandedPaths((p) => (busy ? false : (opened.push(p), true))));
    handOffPath('/sites/clients', expired);
    forgetHandedPath();
    busy = false;
    vi.advanceTimersByTime(WAIT_MS + RETRY_MS);
    expect(opened).toEqual([]);
    expect(expired).not.toHaveBeenCalled();
  });

  it('waits for a screen to come, and is offered to it as it starts taking paths', () => {
    const expired = vi.fn();
    handOffPath('/sites/clients', expired);
    const opened: string[] = [];
    stops.push(takeHandedPaths((p) => (opened.push(p), true)));
    expect(opened).toEqual(['/sites/clients']);
    expect(expired).not.toHaveBeenCalled();
  });

  it('is let go, with a word to the author, when no screen can take it in time', () => {
    const expired = vi.fn();
    let busy = true;
    const opened: string[] = [];
    stops.push(takeHandedPaths((p) => (busy ? false : (opened.push(p), true))));
    handOffPath('/sites/clients', expired);
    vi.advanceTimersByTime(WAIT_MS - RETRY_MS);
    expect(expired).not.toHaveBeenCalled();
    // At the moment it has waited its time, it is let go rather than opened, though the screen is now free.
    busy = false;
    vi.advanceTimersByTime(RETRY_MS);
    expect(expired).toHaveBeenCalledExactlyOnceWith('/sites/clients');
    expect(opened).toEqual([]);
    // Nothing is offered once it has gone.
    const late: string[] = [];
    stops.push(takeHandedPaths((p) => (late.push(p), true)));
    expect(late).toEqual([]);
  });

  it('tells a chooser cancelled from one that chose', () => {
    expect(chosenIn({ ok: false })).toBe(false);
    expect(chosenIn({ ok: true })).toBe(true);
    expect(chosenIn({ ok: false, message: 'That folder is not a project.' } as { ok: boolean })).toBe(true);
  });
});
