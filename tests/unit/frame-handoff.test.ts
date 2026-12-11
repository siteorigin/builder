import { describe, expect, it } from 'vitest';
import { canHandoffPage, leavingLoad, shownLoad, type FrameLoad } from '../../src/renderer/src/lib/frame-handoff';

const load = (session: string, src = `http://preview.test/${session}`, opening: string | null = 'w'): FrameLoad => ({
  session,
  src,
  opening
});

describe('the page kept on screen while its frame is replaced (#4508)', () => {
  const a = load('a');
  const b = load('b');
  const c = load('c');

  it('shows a load once its page is ready, and keeps the same one while nothing changes', () => {
    expect(shownLoad(null, { current: a, ready: true, hold: false, opening: 'w' })).toBe(a);
    const again = { ...a };
    // The same load, made afresh by the next render, is still the one shown.
    expect(shownLoad(a, { current: again, ready: true, hold: false, opening: 'w' })).toBe(a);
    expect(shownLoad(null, { current: a, ready: false, hold: true, opening: 'w' })).toBeNull();
  });

  it('keeps the page shown, leaving, while a held replacement loads, and hands over the moment it is ready', () => {
    const during = shownLoad(a, { current: b, ready: false, hold: true, opening: 'w' });
    expect(during).toBe(a);
    expect(leavingLoad(during, b)).toBe(a);
    const after = shownLoad(during, { current: b, ready: true, hold: true, opening: 'w' });
    expect(after).toBe(b);
    expect(leavingLoad(after, b)).toBeNull();
  });

  it('keeps it through a server restart with no frame at all, and through a second reload replacing the first', () => {
    expect(shownLoad(a, { current: null, ready: false, hold: true, opening: 'w' })).toBe(a);
    expect(leavingLoad(a, null)).toBe(a);
    // A reload before b was ready: c replaces b, and a stays the page on screen; b's page never counts.
    expect(shownLoad(a, { current: c, ready: false, hold: true, opening: 'w' })).toBe(a);
    expect(leavingLoad(a, c)).toBe(a);
  });

  it('lets the page go when it may not be held, and never takes it back', () => {
    const gone = shownLoad(a, { current: b, ready: false, hold: false, opening: 'w' });
    expect(gone).toBeNull();
    expect(shownLoad(gone, { current: b, ready: false, hold: true, opening: 'w' })).toBeNull();
    expect(leavingLoad(gone, b)).toBeNull();
  });

  it('takes a new load at the same address as another load, and tells loads apart by every part of them', () => {
    const again = load('b', a.src);
    expect(shownLoad(a, { current: again, ready: true, hold: true, opening: 'w' })).toBe(again);
    const moved = { ...a, src: 'http://elsewhere.test/a' };
    expect(shownLoad(a, { current: moved, ready: true, hold: true, opening: 'w' })).toBe(moved);
    const reopened = { ...a, opening: 'other' };
    expect(shownLoad(a, { current: reopened, ready: true, hold: true, opening: 'other' })).toBe(reopened);
  });

  it('never keeps a page of another opening of the project, with a frame or without one', () => {
    expect(shownLoad(a, { current: load('b', undefined, 'other'), ready: false, hold: true, opening: 'other' })).toBeNull();
    expect(shownLoad(a, { current: null, ready: false, hold: true, opening: 'other' })).toBeNull();
  });

  it('leaves the frame its own page while its load is the one shown, ready or not', () => {
    expect(shownLoad(a, { current: a, ready: false, hold: false, opening: 'w' })).toBe(a);
    expect(leavingLoad(a, a)).toBeNull();
  });

  it('hands off a page switch to a new hidden frame only when a live same-opening edit frame can stay on screen', () => {
    const ok = {
      url: 'http://preview.test',
      shown: a,
      opening: 'w',
      previewing: false,
      studio: false,
      expired: null,
      ended: null
    };
    expect(canHandoffPage(ok)).toBe(true);
    expect(canHandoffPage({ ...ok, url: null })).toBe(false);
    expect(canHandoffPage({ ...ok, shown: null })).toBe(false);
    expect(canHandoffPage({ ...ok, previewing: true })).toBe(false);
    expect(canHandoffPage({ ...ok, studio: true })).toBe(false);
    expect(canHandoffPage({ ...ok, opening: 'other' })).toBe(false);
    expect(canHandoffPage({ ...ok, expired: a.session })).toBe(false);
    expect(canHandoffPage({ ...ok, ended: a.session })).toBe(false);
    // An older session expiring or ending never blocks a handoff from the current shown session.
    expect(canHandoffPage({ ...ok, expired: b.session, ended: c.session })).toBe(true);
  });
});
