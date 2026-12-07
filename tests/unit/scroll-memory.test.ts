/**
 * Where the author last had the canvas's page scrolled (#4511): kept from the reports of the page that last said it was
 * ready, and given back to a new document on the same address, never to another address or a Back or Forward.
 */
import { describe, expect, it } from 'vitest';
import {
  RESTORE_HOLD_MS,
  arrived,
  arrivedRestored,
  documentOf,
  leaving,
  newScrollMemory,
  noteScroll,
  restoreEnded,
  restoring
} from '../../src/renderer/src/lib/scroll-memory';

const W = 'w';
const at = (doc: string, path = '/', over: Partial<Parameters<typeof arrived>[1]> = {}) => ({
  doc,
  workspace: W,
  path,
  traversed: false,
  selection: null,
  now: 0,
  ...over
});
const scrolled = (memory: ReturnType<typeof newScrollMemory>, doc: string | null, y: unknown, path = '/', now = 0) =>
  noteScroll(memory, { doc, workspace: W, path, y, now });

describe('the place the canvas’s page keeps (#4511)', () => {
  it('names a document by its session and the document its navigation is from', () => {
    expect(documentOf('s1', 'dabc.0')).toBe('s1:dabc');
    expect(documentOf('s1', 'dabc.3')).toBe('s1:dabc');
    expect(documentOf('s2', 'dabc.0')).toBe('s2:dabc');
    expect(documentOf('s1', undefined)).toBeNull();
    expect(documentOf('s1', '')).toBeNull();
  });

  it('gives a new document on the same address the place the one before had', () => {
    const m = newScrollMemory();
    expect(arrived(m, at('s:a'))).toBeNull();
    scrolled(m, 's:a', 900);
    expect(arrived(m, at('s:b', '/', { selection: 'sel' }))).toBe(900);
    expect(restoring(m, 's:b', 0)).toBe(true);
    expect(arrivedRestored(m, 's:b', 'sel')).toBe(true);
    // A selection made since is scrolled to as usual.
    expect(arrivedRestored(m, 's:b', 'other')).toBe(false);
    // Another session's new frame on the address (Try again, the server started again) too.
    restoreEnded(m, 's:b');
    expect(arrived(m, at('t:c', '/'))).toBe(900);
  });

  it('keeps a place at the top too, so the page stays there', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    scrolled(m, 's:a', 900);
    scrolled(m, 's:a', 0);
    expect(arrived(m, at('s:b'))).toBe(0);
  });

  it('takes no report from a document that has not said it is ready, or one that came before', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    scrolled(m, 's:a', 900);
    // The page loading again reports its top before it says it is ready; the page that left reports late.
    scrolled(m, 's:b', 0);
    scrolled(m, null, 0);
    expect(arrived(m, at('s:b'))).toBe(900);
    restoreEnded(m, 's:b');
    scrolled(m, 's:a', 50);
    expect(arrived(m, at('s:c'))).toBe(900);
  });

  it('takes nothing a page reports on its way back, until it says it is done or the wait is over', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    scrolled(m, 's:a', 900);
    expect(arrived(m, at('s:b'))).toBe(900);
    scrolled(m, 's:b', 300, '/', 10);
    expect(m.kept?.y).toBe(900);
    restoreEnded(m, 's:b');
    scrolled(m, 's:b', 300, '/', 20);
    expect(m.kept?.y).toBe(300);

    // One that never says so stops holding reports back once the editor's wait is over.
    const n = newScrollMemory();
    arrived(n, at('s:a'));
    scrolled(n, 's:a', 900);
    arrived(n, at('s:b'));
    scrolled(n, 's:b', 100, '/', RESTORE_HOLD_MS - 1);
    expect(n.kept?.y).toBe(900);
    scrolled(n, 's:b', 100, '/', RESTORE_HOLD_MS);
    expect(n.kept?.y).toBe(100);
  });

  it('asks nothing again of the same document saying it is ready again', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    scrolled(m, 's:a', 900);
    expect(arrived(m, at('s:a'))).toBeNull();
  });

  it('starts another address at its top, and forgets the place there', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/'));
    scrolled(m, 's:a', 900, '/');
    expect(arrived(m, at('s:b', '/about/'))).toBeNull();
    expect(arrived(m, at('s:c', '/'))).toBeNull();
  });

  it('forgets the place once the editor asks for another address, before it arrives', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a', '/about'));
    scrolled(m, 's:a', 900, '/about');
    // The same page asked for again (with its trailing slash) keeps it.
    leaving(m, '/about/');
    expect(m.kept?.y).toBe(900);
    leaving(m, '/contact/');
    // The page asked for never arrived (it failed), and the author opens the first again: it starts at its top.
    expect(arrived(m, at('s:b', '/about/'))).toBeNull();
  });

  it('leaves a page that came by Back or Forward where the browser puts it', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    scrolled(m, 's:a', 900);
    expect(arrived(m, at('s:b', '/', { traversed: true }))).toBeNull();
    expect(restoring(m, 's:b', 0)).toBe(false);
  });

  it('keeps each workspace’s place to itself', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    scrolled(m, 's:a', 900);
    expect(arrived(m, at('s:b', '/', { workspace: 'other' }))).toBeNull();
  });

  it('keeps no report that is not a distance down the page', () => {
    const m = newScrollMemory();
    arrived(m, at('s:a'));
    scrolled(m, 's:a', 900);
    for (const y of [undefined, null, '400', -5, Number.NaN, Number.POSITIVE_INFINITY]) scrolled(m, 's:a', y);
    expect(m.kept?.y).toBe(900);
  });
});
