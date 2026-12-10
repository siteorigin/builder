/**
 * An import's read for its review, as the editor follows it (#3691): what the status bar says of how far it has got,
 * that it follows only its own read, and that Cancel ends the read and lets go of a review that comes anyway.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PostImportKind, PostReadProgress, PostReadProgressEvent } from '@shared/api';

const bridge = vi.hoisted(() => ({
  listeners: new Set<(e: unknown) => void>(),
  stopped: [] as string[],
  cancelled: [] as string[]
}));
vi.stubGlobal('window', {
  builder: {
    project: {
      saveLocalState: async () => undefined,
      stopPostRead: async (id: string) => void bridge.stopped.push(id),
      cancelPostImport: async (id: string) => void bridge.cancelled.push(id)
    },
    on: (channel: string, cb: (e: unknown) => void) => {
      if (channel !== 'posts:readProgress') return () => undefined;
      bridge.listeners.add(cb);
      return () => void bridge.listeners.delete(cb);
    },
    platform: 'darwin'
  },
  addEventListener: () => undefined,
  removeEventListener: () => undefined
});

// Loaded by path, as the renderer's modules are not this project's to type-check (tsconfig.web.json's are).
type Result = { ok: boolean; preview?: { id: string } };
type Mod = {
  postReadProgressText: (p: PostReadProgress | null, kind: PostImportKind) => string;
  withPostRead: (opening: string, kind: PostImportKind, read: (requestId: string) => Promise<Result>) => Promise<Result | null>;
  cancelPostRead: () => void;
};
type Store = { setState: (p: Record<string, unknown>) => void; getState: () => { postRead: unknown } };
const load = (path: string) => import(/* @vite-ignore */ path);
let m: Mod;
let store: Store;
beforeAll(async () => {
  store = (await load('../../src/renderer/src/store')) as Store;
  m = (await load('../../src/renderer/src/lib/post-read')) as Mod;
});
beforeEach(() => {
  bridge.stopped.length = 0;
  bridge.cancelled.length = 0;
  store.setState({ postRead: null });
});
const say = (e: PostReadProgressEvent) => [...bridge.listeners].forEach((l) => l(e));

describe('what the status bar says of a read', () => {
  it('names the step and how much of it is done', () => {
    const t = m.postReadProgressText;
    expect(t({ phase: 'file', done: 30, total: 120 }, 'wordpress')).toBe('Opening the file, 25% done');
    expect(t({ phase: 'parse', done: 0, total: 10 }, 'wordpress')).toBe('Reading the export, 0% done');
    // A backup (#3703): walked header by header, then its database read.
    expect(t({ phase: 'archive', done: 50, total: 200 }, 'wordpress')).toBe('Looking through the backup, 25% done');
    expect(t({ phase: 'database', done: 3, total: 4 }, 'wordpress')).toBe('Reading the site’s database, 75% done');
    expect(t({ phase: 'items', done: 1200, total: 2400 }, 'wordpress')).toBe('Reading 1,200 of 2,400 posts and pages');
    expect(t({ phase: 'items', done: 3, total: 9 }, 'markdown')).toBe('Reading 3 of 9 posts');
    expect(t({ phase: 'folder', done: 1 }, 'markdown')).toBe('Looking through the folder, 1 file or folder so far');
    expect(t({ phase: 'folder', done: 1240 }, 'markdown')).toBe('Looking through the folder, 1,240 files and folders so far');
    expect(t({ phase: 'files', done: 4, total: 8 }, 'markdown')).toBe('Reading 4 of 8 post files');
    // A website's folder is read for its pages (#4562).
    expect(t({ phase: 'files', done: 4, total: 8 }, 'static-site')).toBe('Reading 4 of 8 pages');
    expect(t({ phase: 'index', done: 10, total: 30 }, 'wordpress')).toBe('Sorting out what is there, 10 of 30 done');
    expect(t({ phase: 'keep', done: 1, total: 4 }, 'wordpress')).toBe('Keeping what was read for the review, 25% done');
    // A step whose size is not known says how much is done, never a share of nothing.
    expect(t({ phase: 'file', done: 30 }, 'wordpress')).toBe('Opening the file');
    expect(t({ phase: 'items', done: 7 }, 'markdown')).toBe('Reading posts, 7 so far');
    expect(t({ phase: 'pictures', done: 2, total: 5 }, 'wordpress')).toBe('Looking for the pictures, 2 of 5 done');
    expect(t(null, 'wordpress')).toBe('Preparing the review');
    // A published web page (#5395): fetched, read, then its pictures downloaded for the review.
    expect(t({ phase: 'file', done: 0 }, 'web-page')).toBe('Fetching the page');
    expect(t({ phase: 'files', done: 0, total: 1 }, 'web-page')).toBe('Reading the page');
    expect(t({ phase: 'download', done: 0, total: 3 }, 'web-page')).toBe('Downloading 3 pictures');
    expect(t({ phase: 'download', done: 0, total: 1 }, 'web-page')).toBe('Downloading 1 picture');
    expect(t({ phase: 'download', done: 0 }, 'web-page')).toBe('Downloading the pictures');
  });
});

describe('following a read', () => {
  it('shows only its own read’s progress, and goes once the read answers', async () => {
    let answer!: (r: Result) => void;
    let id = '';
    const read = m.withPostRead('w1', 'wordpress', (requestId) => ((id = requestId), new Promise<Result>((res) => (answer = res))));
    expect(store.getState().postRead).toBeNull();
    say({ requestId: 'someone-else', name: 'other.xml', progress: { phase: 'file', done: 1 } });
    expect(store.getState().postRead).toBeNull();
    say({ requestId: id, name: 'export.xml', progress: { phase: 'parse', done: 5, total: 10 } });
    expect(store.getState().postRead).toEqual({
      opening: 'w1',
      requestId: id,
      kind: 'wordpress',
      name: 'export.xml',
      progress: { phase: 'parse', done: 5, total: 10 }
    });
    answer({ ok: false });
    expect(await read).toEqual({ ok: false });
    expect(store.getState().postRead).toBeNull();
    expect(bridge.listeners.size).toBe(0);
  });

  it('cancels the read, says no more of it, and lets go of a review that comes anyway', async () => {
    let answer!: (r: Result) => void;
    let id = '';
    const read = m.withPostRead('w1', 'markdown', (requestId) => ((id = requestId), new Promise<Result>((res) => (answer = res))));
    say({ requestId: id, name: 'posts', progress: { phase: 'folder', done: 10 } });
    m.cancelPostRead();
    expect(bridge.stopped).toEqual([id]);
    expect(store.getState().postRead).toBeNull();
    // What the reader said on its way out is not shown again.
    say({ requestId: id, name: 'posts', progress: { phase: 'folder', done: 20 } });
    expect(store.getState().postRead).toBeNull();
    answer({ ok: true, preview: { id: 'review-1' } });
    expect(await read).toBeNull();
    expect(bridge.cancelled).toEqual(['review-1']);
    // The next read is followed afresh.
    let next = '';
    const again = m.withPostRead('w1', 'markdown', async (requestId) => {
      next = requestId;
      say({ requestId, name: 'posts', progress: null });
      // Read, and its review being prepared.
      expect(store.getState().postRead).toMatchObject({ requestId, progress: null });
      return { ok: false };
    });
    expect(await again).toEqual({ ok: false });
    expect(next).not.toBe(id);
  });

  it('lets an earlier read go when another begins, leaving the later one shown', async () => {
    const answers: Array<(r: Result) => void> = [];
    const ids: string[] = [];
    const hold = (requestId: string) => (ids.push(requestId), new Promise<Result>((res) => answers.push(res)));
    const first = m.withPostRead('w1', 'wordpress', hold);
    say({ requestId: ids[0], name: 'a.xml', progress: { phase: 'file', done: 0 } });
    const second = m.withPostRead('w1', 'wordpress', hold);
    // Taken on once it first reports: the earlier one says no more.
    say({ requestId: ids[1], name: 'b.xml', progress: { phase: 'parse', done: 1, total: 2 } });
    say({ requestId: ids[0], name: 'a.xml', progress: { phase: 'parse', done: 1, total: 2 } });
    // The earlier one's review comes after all: it is let go of, and the later one is still shown.
    answers[0]({ ok: true, preview: { id: 'review-a' } });
    expect(await first).toBeNull();
    expect(bridge.cancelled).toEqual(['review-a']);
    expect(store.getState().postRead).toMatchObject({ requestId: ids[1], name: 'b.xml' });
    answers[1]({ ok: true, preview: { id: 'review-b' } });
    expect(await second).toEqual({ ok: true, preview: { id: 'review-b' } });
    expect(bridge.cancelled).toEqual(['review-a']);
    expect(store.getState().postRead).toBeNull();
  });

  it('keeps an earlier read’s review when a later read is refused before it is taken on', async () => {
    let answer!: (r: Result) => void;
    let id = '';
    const first = m.withPostRead('w1', 'wordpress', (requestId) => ((id = requestId), new Promise<Result>((res) => (answer = res))));
    say({ requestId: id, name: 'a.xml', progress: { phase: 'file', done: 0 } });
    // Refused at once (its collection is gone, say): it never reports.
    expect(await m.withPostRead('w1', 'wordpress', async () => ({ ok: false }))).toEqual({ ok: false });
    expect(store.getState().postRead).toMatchObject({ requestId: id });
    answer({ ok: true, preview: { id: 'review-a' } });
    expect(await first).toEqual({ ok: true, preview: { id: 'review-a' } });
    expect(bridge.cancelled).toEqual([]);
  });

  it('forgets a cancelled read that failed, so nothing of it is held', async () => {
    let fail!: (e: Error) => void;
    const read = m.withPostRead(
      'w1',
      'wordpress',
      (requestId) => (
        say({ requestId, name: 'a.xml', progress: { phase: 'file', done: 0 } }),
        new Promise<Result>((_res, rej) => (fail = rej))
      )
    );
    m.cancelPostRead();
    fail(new Error('gone'));
    await expect(read).rejects.toThrow('gone');
    expect(store.getState().postRead).toBeNull();
    expect(bridge.listeners.size).toBe(0);
    // The next read's review is its own.
    expect(await m.withPostRead('w1', 'wordpress', async () => ({ ok: true, preview: { id: 'review-c' } }))).toEqual({
      ok: true,
      preview: { id: 'review-c' }
    });
    expect(bridge.cancelled).toEqual([]);
  });
});
