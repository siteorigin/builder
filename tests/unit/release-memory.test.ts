import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRelease, RELEASE_AFTER_MS } from '../../src/renderer/src/lib/release-memory';

const AFTER = RELEASE_AFTER_MS;

function made() {
  const release = vi.fn();
  return { release, r: createMemoryRelease(release) };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('giving back what a closed project left in the editor’s renderer (#1941)', () => {
  it('waits ten seconds of Welcome after the close: well past a reopen made at once, before Welcome is read as settled', () => {
    expect(AFTER).toBe(10_000);
  });

  it('gives it back once Welcome has stood the whole wait after a close, and once only', () => {
    vi.useFakeTimers();
    const { r, release } = made();
    r.owed();
    r.stands();
    vi.advanceTimersByTime(AFTER - 1);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(AFTER * 10);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('owes nothing more once given back: Welcome covered and uncovered again gives nothing back twice for one close', () => {
    vi.useFakeTimers();
    const { r, release } = made();
    r.owed();
    const ended = r.stands();
    vi.advanceTimersByTime(AFTER);
    expect(release).toHaveBeenCalledTimes(1);
    ended();
    r.stands();
    vi.advanceTimersByTime(AFTER * 10);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('gives nothing back at a fresh launch: Welcome standing with no project closed owes nothing', () => {
    vi.useFakeTimers();
    const { r, release } = made();
    r.stands();
    vi.advanceTimersByTime(AFTER * 10);
    expect(release).not.toHaveBeenCalled();
  });

  it('counts only while Welcome stands, from the start again each time it stands again', () => {
    vi.useFakeTimers();
    const { r, release } = made();
    // Closed while the editor still shows: nothing counts until Welcome stands.
    r.owed();
    vi.advanceTimersByTime(AFTER * 2);
    expect(release).not.toHaveBeenCalled();
    const ended = r.stands();
    vi.advanceTimersByTime(AFTER - 1000);
    // Covered (the outline of an open that is not Welcome's own, say), then uncovered again: the wait starts over.
    ended();
    vi.advanceTimersByTime(AFTER * 2);
    expect(release).not.toHaveBeenCalled();
    r.stands();
    vi.advanceTimersByTime(AFTER - 1);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('gives nothing back for a close once an open, create or join has begun, even when Welcome stays', () => {
    vi.useFakeTimers();
    const { r, release } = made();
    r.owed();
    r.stands();
    vi.advanceTimersByTime(AFTER - 1);
    // File > Open Project… at the last moment, its chooser left open: Welcome still stands.
    r.forgone();
    vi.advanceTimersByTime(AFTER * 10);
    expect(release).not.toHaveBeenCalled();
    // Nor once the chooser is closed and Welcome stands afresh: that close is forgone.
    const again = r.stands();
    vi.advanceTimersByTime(AFTER * 10);
    expect(release).not.toHaveBeenCalled();
    again();
    // The next close owes again, and is given back in its own time.
    r.owed();
    vi.advanceTimersByTime(AFTER);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('starts the wait over for a close while Welcome already stands', () => {
    vi.useFakeTimers();
    const { r, release } = made();
    r.stands();
    r.owed();
    vi.advanceTimersByTime(AFTER - 1000);
    // An open that failed once its project was attached closes it again, with Welcome on show throughout.
    r.owed();
    vi.advanceTimersByTime(AFTER - 1);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('counts from when Welcome first stood while any standing is left, and ends a standing once however often it is ended', () => {
    vi.useFakeTimers();
    const { r, release } = made();
    r.owed();
    const first = r.stands();
    vi.advanceTimersByTime(AFTER / 2);
    // A second standing, and the first one's end, while Welcome stands throughout, move nothing.
    const second = r.stands();
    first();
    first();
    vi.advanceTimersByTime(AFTER / 2 - 1);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
    // The last standing ended: a close owes again, and nothing counts until Welcome stands again.
    second();
    second();
    r.owed();
    vi.advanceTimersByTime(AFTER * 2);
    expect(release).toHaveBeenCalledTimes(1);
    r.stands();
    vi.advanceTimersByTime(AFTER);
    expect(release).toHaveBeenCalledTimes(2);
  });

  it('waits the time it is given', () => {
    vi.useFakeTimers();
    const release = vi.fn();
    const r = createMemoryRelease(release, 50);
    r.owed();
    r.stands();
    vi.advanceTimersByTime(49);
    expect(release).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(release).toHaveBeenCalledTimes(1);
  });
});
