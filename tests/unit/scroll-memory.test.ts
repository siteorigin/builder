/**
 * Where the author last had the canvas's page scrolled (#4511): kept from the reports of the page that last said it was
 * ready, and given back to a page the canvas loaded again on the same address (a new frame, its recovery's reload, a
 * reload), never to another address, a visitor's link, a Back or Forward, or a page arriving to show the selection.
 */
import { describe, expect, it } from 'vitest';
import {
  RESTORE_HOLD_MS,
  arrived,
  arrivedBroken,
  arrivedPassing,
  arrivedRestored,
  brokenAtWidth,
  navigatedIn,
  documentOf,
  leaving,
  newScrollMemory,
  noteScroll,
  reloadingFrame,
  restoreEnded,
  restoring
} from '../../src/renderer/src/lib/scroll-memory';

const W = 'w';
type Arrival = Parameters<typeof arrived>[1];
/** A page arriving: reloaded, unless said otherwise. */
const at = (doc: string, path = '/', over: Partial<Arrival> = {}): Arrival => ({
  doc,
  workspace: W,
  path,
  navType: 'reload',
  shown: false,
  selection: null,
  now: 0,
  ...over
});
type Memory = ReturnType<typeof newScrollMemory>;
const scrolled = (memory: Memory, doc: string | null, y: unknown, path = '/', now = 0) =>
  noteScroll(memory, { doc, workspace: W, path, y, now });
/** A page at 900 on `/`, the document `s:a`. */
const working = () => {
  const m = newScrollMemory();
  arrived(m, at('s:a'));
  scrolled(m, 's:a', 900);
  return m;
};

describe('the place the canvas’s page keeps (#4511)', () => {
  it('names a document by its session and the document its navigation is from', () => {
    expect(documentOf('s1', 'dabc.0')).toBe('s1:dabc');
    expect(documentOf('s1', 'dabc.3')).toBe('s1:dabc');
    expect(documentOf('s2', 'dabc.0')).toBe('s2:dabc');
    expect(documentOf('s1', undefined)).toBeNull();
    expect(documentOf('s1', '')).toBeNull();
    expect(documentOf('s1', 7)).toBeNull();
  });

  it('gives a page reloaded on the same address the place the one before had', () => {
    const m = working();
    expect(arrived(m, at('s:b', '/', { selection: 'sel' }))).toBe(900);
    expect(restoring(m, 's:b', 0)).toBe(true);
    expect(arrivedRestored(m, 's:b', 'sel')).toBe(true);
    expect(arrivedRestored(m, 's:other', 'sel')).toBe(false);
  });

  it('gives it to a new frame on the address (Try again, the server started again), however it loaded', () => {
    const m = working();
    expect(arrived(m, at('t:b', '/', { navType: 'navigate' }))).toBe(900);
  });

  it('gives it to the frame the canvas loaded again itself, the recovery from a load that failed', () => {
    const m = working();
    reloadingFrame(m, 's');
    expect(arrived(m, at('s:b', '/', { navType: 'navigate' }))).toBe(900);
    // Once: a later page in the frame is a page of its own.
    restoreEnded(m, 's:b');
    expect(arrived(m, at('s:c', '/', { navType: 'navigate' }))).toBeNull();
  });

  it('keeps the place through an error page, for the page that works once loaded again', () => {
    const m = working();
    arrivedBroken(m, 's:err', '/');
    scrolled(m, 's:err', 0);
    expect(m.kept?.y).toBe(900);
    reloadingFrame(m, 's');
    expect(arrived(m, at('s:b', '/', { navType: 'navigate' }))).toBe(900);

    // Try again after the error page: a new frame, though no working page came between.
    const n = working();
    arrivedBroken(n, 's:err', '/');
    expect(arrived(n, at('t:b', '/', { navType: 'navigate' }))).toBe(900);
  });

  it('takes a frame that showed an error page for the frame it is: a visitor’s link in it starts at the top', () => {
    const m = working();
    // Try again opens a new frame, which shows an error page; a link in it opens the page.
    arrivedBroken(m, 't:err', '/');
    expect(arrived(m, at('t:b', '/', { navType: 'navigate' }))).toBeNull();
  });

  it('keeps the place of a page reached in place from an error page, and gives it back', () => {
    const m = working();
    arrivedBroken(m, 's:err', '/gone/');
    // A jump to a #section of the error page is the error page still.
    navigatedIn(m, 's:err', { workspace: W, path: '/gone', selection: null, now: 0 });
    scrolled(m, 's:err', 0);
    expect(m.kept?.y).toBe(900);
    navigatedIn(m, 's:err', { workspace: W, path: '/', selection: null, now: 0 });
    scrolled(m, 's:err', 400);
    expect(m.kept?.y).toBe(400);
    // A document that has a page that works already stays the one whose reports are kept.
    navigatedIn(m, 's:other', { workspace: W, path: '/about/', selection: null, now: 0 });
    scrolled(m, 's:other', 100);
    expect(m.kept?.y).toBe(400);
    expect(arrived(m, at('t:b'))).toBe(400);
  });

  it('gives the place to the page a new frame moves on to in place, on its way to a visitor’s address', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/post/', { navType: 'navigate' }));
    scrolled(m, 's:a', 700, '/post/');
    // Try again: the new frame opens the editor's page, which reports nothing kept, then the post in place.
    arrivedPassing(m, 't:x');
    scrolled(m, 't:x', 0, '/');
    expect(navigatedIn(m, 't:x', { workspace: W, path: '/post/', selection: 'a', now: 0 })).toBe(700);
    expect(restoring(m, 't:x', 0)).toBe(true);
    expect(arrivedRestored(m, 't:x', 'a')).toBe(true);
    // Once: its next step in place is a page of its own, whose reports are kept.
    restoreEnded(m, 't:x');
    expect(navigatedIn(m, 't:x', { workspace: W, path: '/post/', selection: 'a', now: 0 })).toBeNull();
    scrolled(m, 't:x', 300, '/post/');
    expect(m.kept?.y).toBe(300);
  });

  it('keeps the place through an error page a passing frame or a working page opens in place', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/post/', { navType: 'navigate' }));
    scrolled(m, 's:a', 700, '/post/');
    arrivedPassing(m, 't:x');
    expect(navigatedIn(m, 't:x', { workspace: W, path: '/post/', selection: null, now: 0, error: true })).toBeNull();
    scrolled(m, 't:x', 100, '/post/');
    expect(m.kept?.y).toBe(700);
    // Loaded again once it works: the place comes back.
    expect(arrived(m, at('t:y', '/post/'))).toBe(700);
    restoreEnded(m, 't:y');
    // A working page that opens the error page in place reports nothing kept either.
    navigatedIn(m, 't:y', { workspace: W, path: '/post/', selection: null, now: 0, error: true });
    scrolled(m, 't:y', 100, '/post/');
    expect(m.kept?.y).toBe(700);
  });

  it('follows each step in place from an error page opened in place by whether it shows the error page', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/post/', { navType: 'navigate' }));
    scrolled(m, 's:a', 700, '/post/');
    const step = (path: string, error = false) => navigatedIn(m, 's:a', { workspace: W, path, selection: null, now: 0, error });
    // Another page fails, then the post fails too: neither is kept.
    step('/other/', true);
    step('/post/', true);
    scrolled(m, 's:a', 100, '/post/');
    expect(m.kept?.y).toBe(700);
    // Back to the post, at the same address, working: kept from now.
    step('/post/');
    scrolled(m, 's:a', 300, '/post/');
    expect(m.kept?.y).toBe(300);
  });

  it('starts the page a passing frame moves on to at its top when it is another page', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/post/', { navType: 'navigate' }));
    scrolled(m, 's:a', 700, '/post/');
    arrivedPassing(m, 't:x');
    expect(navigatedIn(m, 't:x', { workspace: W, path: '/other/', selection: null, now: 0 })).toBeNull();
    expect(m.kept).toBeNull();
  });

  it('forgets the canvas’s reload of a frame once it came to an error page', () => {
    const m = working();
    reloadingFrame(m, 's');
    arrivedBroken(m, 's:err', '/');
    expect(arrived(m, at('s:b', '/', { navType: 'navigate' }))).toBeNull();
  });

  it('starts a page a visitor’s link opened in the same frame at its top', () => {
    const m = working();
    expect(arrived(m, at('s:b', '/', { navType: 'navigate' }))).toBeNull();
    expect(restoring(m, 's:b', 0)).toBe(false);
  });

  it('leaves a page that came by Back or Forward where the browser puts it', () => {
    const m = working();
    expect(arrived(m, at('t:b', '/', { navType: 'back_forward' }))).toBeNull();
    expect(restoring(m, 't:b', 0)).toBe(false);
  });

  it('shows the selection asked to be shown on the page’s way, instead', () => {
    const m = working();
    expect(arrived(m, at('s:b', '/', { shown: true, selection: 'sel' }))).toBeNull();
    expect(arrivedRestored(m, 's:b', 'sel')).toBe(false);
  });

  it('scrolls to a selection made after the page arrived, and to the first again once another was selected', () => {
    const m = working();
    arrived(m, at('s:b', '/', { selection: 'a' }));
    expect(arrivedRestored(m, 's:b', 'a')).toBe(true);
    expect(arrivedRestored(m, 's:b', 'b')).toBe(false);
    expect(arrivedRestored(m, 's:b', 'a')).toBe(false);
  });

  it('scrolls to the selection made again after none was selected', () => {
    const m = working();
    arrived(m, at('s:b', '/', { selection: 'a' }));
    expect(arrivedRestored(m, 's:b', null)).toBe(false);
    expect(arrivedRestored(m, 's:b', 'a')).toBe(false);
  });

  it('keeps a place at the top too, so the page stays there', () => {
    const m = working();
    scrolled(m, 's:a', 0);
    expect(arrived(m, at('s:b'))).toBe(0);
  });

  it('takes no report from a document that has not said it is ready, or one that came before', () => {
    const m = working();
    // The page loading again reports its top before it says it is ready; the page that left reports late.
    scrolled(m, 's:b', 0);
    scrolled(m, null, 0);
    expect(arrived(m, at('s:b'))).toBe(900);
    restoreEnded(m, 's:b');
    scrolled(m, 's:a', 50);
    expect(arrived(m, at('s:c'))).toBe(900);
  });

  it('takes nothing a page reports on its way back, until it says it is done or the wait is over', () => {
    const m = working();
    expect(arrived(m, at('s:b'))).toBe(900);
    scrolled(m, 's:b', 300, '/', 10);
    expect(m.kept?.y).toBe(900);
    // Another document saying it is done ends nothing.
    restoreEnded(m, 's:a');
    scrolled(m, 's:b', 300, '/', 15);
    expect(m.kept?.y).toBe(900);
    restoreEnded(m, 's:b');
    scrolled(m, 's:b', 300, '/', 20);
    expect(m.kept?.y).toBe(300);

    // One that never says so stops holding reports back once the editor's wait is over.
    const n = working();
    arrived(n, at('s:b'));
    scrolled(n, 's:b', 100, '/', RESTORE_HOLD_MS - 1);
    expect(n.kept?.y).toBe(900);
    scrolled(n, 's:b', 100, '/', RESTORE_HOLD_MS);
    expect(n.kept?.y).toBe(100);
  });

  it('asks nothing again of the same document saying it is ready again, and keeps its place', () => {
    const m = working();
    expect(arrived(m, at('s:a'))).toBeNull();
    expect(m.kept?.y).toBe(900);
  });

  it('starts another address at its top, and forgets the place there', () => {
    const m = working();
    expect(arrived(m, at('s:b', '/about/'))).toBeNull();
    expect(arrived(m, at('s:c', '/'))).toBeNull();
  });

  it('takes the same address with or without its trailing slash as the same page', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/about'));
    scrolled(m, 's:a', 900, '/about');
    expect(arrived(m, at('s:b', '/about/'))).toBe(900);
  });

  it('forgets the place once the editor asks for another address, before it arrives', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/about'));
    scrolled(m, 's:a', 900, '/about');
    // The same page asked for again (with its trailing slash) keeps it.
    leaving(m, '/about/');
    expect(m.kept?.y).toBe(900);
    leaving(m, '/contact/');
    // The page asked for never arrived (it failed), and the page is loaded again: it starts at its top.
    expect(arrived(m, at('s:b', '/about/'))).toBeNull();
  });

  it('keeps each workspace’s place to itself', () => {
    const m = working();
    expect(arrived(m, at('s:b', '/', { workspace: 'other' }))).toBeNull();
  });

  it('forgets the place when a page showing a note is set to another width', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    noteScroll(m, { doc: 's:a', workspace: W, path: '/', y: 900, width: 900, now: 0 });
    brokenAtWidth(m, 's:a', 900);
    brokenAtWidth(m, 's:other', 700);
    expect(m.kept?.y).toBe(900);
    brokenAtWidth(m, 's:a', 700);
    expect(m.kept).toBeNull();
  });

  it('keeps no report that is not a distance down the page', () => {
    const m = working();
    for (const y of [undefined, null, '400', -5, Number.NaN, Number.POSITIVE_INFINITY]) scrolled(m, 's:a', y);
    expect(m.kept?.y).toBe(900);
  });
});
