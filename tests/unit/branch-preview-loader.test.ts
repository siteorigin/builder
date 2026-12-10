/**
 * An artboard's branch preview (#5175): prepared one at a time under one handle, refreshed as its head moves, and every
 * handle main gives it let go of as the artboard goes or its preview server stops, whatever order the replies come in.
 */
import { describe, expect, it } from 'vitest';
import type { BranchPagePreview, BranchPagePreviewRequest } from '../../src/shared/api';
import { BranchPreviewLoader, type BranchPreviewState } from '../../src/renderer/src/lib/branch-preview-loader';

const pages = [
  { id: 'home', title: 'Home', route: '/' },
  { id: 'about', title: 'About', route: '/about/' }
];

/** A main that answers each preparation when the test says, recording what was asked and let go of. */
function fakeMain() {
  const asked: Array<{ request: BranchPagePreviewRequest; opening: string; answer: (r: BranchPagePreview) => Promise<void> }> = [];
  const released: Array<[string, string]> = [];
  const calls = {
    prepare: (request: BranchPagePreviewRequest, opening: string) =>
      new Promise<BranchPagePreview>((resolve) => {
        asked.push({
          request,
          opening,
          answer: async (r) => {
            resolve(r);
            // Let the loader's continuations run.
            for (let i = 0; i < 5; i++) await Promise.resolve();
          }
        });
      }),
    release: async (handle: string, opening: string) => {
      released.push([handle, opening]);
    }
  };
  return { asked, released, calls };
}

const shown = (handle: string, key: string, pageId = 'home'): BranchPagePreview => ({
  ok: true,
  handle,
  key,
  path: `/__siteorigin/isolated/${key}/`,
  stateRef: `state-${key}`,
  pageId,
  pages
});

function loader(main: ReturnType<typeof fakeMain>) {
  const states: BranchPreviewState[] = [];
  const l = new BranchPreviewLoader({ conversationId: 'bold', at: 'head' }, 'w1', main.calls, (s) => states.push(s));
  return { l, states };
}

describe('a branch preview loader', () => {
  it('prepares once without a handle, then under the handle main gave it', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show(null);
    expect(main.asked).toHaveLength(1);
    expect(main.asked[0]!.request).toEqual({ source: { conversationId: 'bold', at: 'head' }, page: null });
    expect(main.asked[0]!.opening).toBe('w1');
    await main.asked[0]!.answer(shown('h1', 'k1'));
    expect(states.at(-1)).toMatchObject({ kind: 'shown', key: 'k1', pageId: 'home' });
    l.refresh();
    expect(main.asked[1]!.request).toEqual({ source: { conversationId: 'bold', at: 'head' }, page: null, handle: 'h1' });
    await main.asked[1]!.answer(shown('h1', 'k2'));
    expect(states.at(-1)).toMatchObject({ kind: 'shown', key: 'k2' });
    expect(main.released).toEqual([]);
  });

  it('asks one at a time, and only the latest of what was asked meanwhile', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show(null);
    l.show({ pageId: 'about' });
    l.refresh();
    l.show({ pageId: 'home' });
    expect(main.asked).toHaveLength(1);
    await main.asked[0]!.answer(shown('h1', 'k1'));
    // The page asked for first is no longer the one chosen: nothing of it is shown.
    expect(main.asked).toHaveLength(2);
    expect(new Set(states.map((s) => s.kind))).toEqual(new Set(['preparing']));
    expect(main.asked[1]!.request.page).toEqual({ pageId: 'home' });
    expect(main.asked[1]!.request.handle).toBe('h1');
    await main.asked[1]!.answer(shown('h1', 'k2'));
    expect(states.at(-1)).toMatchObject({ kind: 'shown', key: 'k2' });
  });

  it('keeps no page shown through a failure once main has put another in its place', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show({ pageId: 'home' });
    await main.asked[0]!.answer(shown('h1', 'k1'));
    // About asked for, then Home again while About is prepared: main replaces Home's files with About's.
    l.show({ pageId: 'about' });
    l.show({ pageId: 'home' });
    await main.asked[1]!.answer(shown('h1', 'k2', 'about'));
    await main.asked[2]!.answer({ ok: false, reason: 'prepare-failed', message: 'Disk full', handle: 'h1' });
    expect(states.at(-1)).toEqual({ kind: 'failed', reason: 'prepare-failed', message: 'Disk full' });
  });

  it('says another page could not be prepared, rather than leave the last one shown under its name', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show({ pageId: 'home' });
    await main.asked[0]!.answer(shown('h1', 'k1'));
    l.show({ pageId: 'about' });
    await main.asked[1]!.answer({ ok: false, reason: 'prepare-failed', message: 'Disk full', handle: 'h1' });
    expect(states.at(-1)).toEqual({ kind: 'failed', reason: 'prepare-failed', message: 'Disk full' });
    // Main still holds the handle: the next ask is under it, and nothing was let go of.
    l.show({ pageId: 'home' });
    expect(main.asked[2]!.request.handle).toBe('h1');
    expect(main.released).toEqual([]);
  });

  it('lets go of a handle that arrives after the artboard went, in the opening it was asked in', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show({ pageId: 'about' });
    l.dispose();
    await main.asked[0]!.answer(shown('late', 'k1', 'about'));
    expect(main.released).toEqual([['late', 'w1']]);
    // Nothing more is said once it went.
    expect(states.every((s) => s.kind === 'preparing')).toBe(true);
  });

  it('lets go of a page-missing handle that arrives late too', async () => {
    const main = fakeMain();
    const { l } = loader(main);
    l.show({ pageId: 'menu' });
    l.dispose();
    await main.asked[0]!.answer({ ok: false, reason: 'page-missing', message: 'No such page', handle: 'late', stateRef: 's', pages });
    expect(main.released).toEqual([['late', 'w1']]);
  });

  it('lets go of the handle it holds as it goes', async () => {
    const main = fakeMain();
    const { l } = loader(main);
    l.show(null);
    await main.asked[0]!.answer(shown('h1', 'k1'));
    l.dispose();
    expect(main.released).toEqual([['h1', 'w1']]);
    l.refresh();
    expect(main.asked).toHaveLength(1);
  });

  it('says a page its design lacks, which page that is, with its pages, and asks under the same handle for the next one', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show({ pageId: 'menu' });
    await main.asked[0]!.answer({ ok: false, reason: 'page-missing', message: 'No such page', handle: 'h1', stateRef: 's', pages });
    expect(states.at(-1)).toEqual({ kind: 'missing', message: 'No such page', pages, page: { pageId: 'menu' } });
    l.show({ pageId: 'about' });
    expect(main.asked[1]!.request.handle).toBe('h1');
  });

  it('starts afresh on a preview server that started again, letting go of what an earlier one prepared', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show(null);
    await main.asked[0]!.answer(shown('h1', 'k1'));
    // A refresh still on its way as the server stops.
    l.refresh();
    l.reset();
    expect(main.released).toEqual([['h1', 'w1']]);
    expect(states.at(-1)).toEqual({ kind: 'preparing' });
    l.show(null);
    // The new server's preparation waits for the one still on its way, which is no use any more.
    await main.asked[1]!.answer(shown('stale', 'k2'));
    expect(states.at(-1)).toEqual({ kind: 'preparing' });
    expect(main.released).toEqual([
      ['h1', 'w1'],
      ['stale', 'w1']
    ]);
    expect(main.asked).toHaveLength(3);
    expect(main.asked[2]!.request.handle).toBeUndefined();
    await main.asked[2]!.answer(shown('h2', 'k3'));
    expect(states.at(-1)).toMatchObject({ kind: 'shown', key: 'k3' });
    // The stale reply's handle was let go of once more, never the new one.
    expect(main.released.map(([h]) => h)).not.toContain('h2');
  });

  it('asks again once without a handle main let go of', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show(null);
    await main.asked[0]!.answer(shown('h1', 'k1'));
    l.refresh();
    await main.asked[1]!.answer({ ok: false, reason: 'preview-gone', message: 'Gone' });
    expect(main.asked).toHaveLength(3);
    expect(main.asked[2]!.request.handle).toBeUndefined();
    await main.asked[2]!.answer({ ok: false, reason: 'preview-gone', message: 'Gone again' });
    expect(main.asked).toHaveLength(3);
    expect(states.at(-1)).toEqual({ kind: 'failed', reason: 'preview-gone', message: 'Gone again' });
  });

  it('keeps the page shown through a failed refresh while main still holds it', async () => {
    const main = fakeMain();
    const { l, states } = loader(main);
    l.show(null);
    await main.asked[0]!.answer(shown('h1', 'k1'));
    l.refresh();
    await main.asked[1]!.answer({ ok: false, reason: 'prepare-failed', message: 'Disk full', handle: 'h1' });
    expect(states.at(-1)).toMatchObject({ kind: 'shown', key: 'k1' });
    // One that failed without a handle back says so.
    l.refresh();
    await main.asked[2]!.answer({ ok: false, reason: 'state-unavailable', message: 'That design is no longer in this project.' });
    expect(states.at(-1)).toEqual({ kind: 'failed', reason: 'state-unavailable', message: 'That design is no longer in this project.' });
    l.refresh();
    expect(main.asked[3]!.request.handle).toBeUndefined();
  });
});
