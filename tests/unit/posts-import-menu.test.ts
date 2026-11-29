/**
 * The blog an import makes gets its link in the header menu when the review asks for one (#1509), in the one change the
 * posts land as, and the result says whether the link joined. The controller reads, reviews and commits a real folder
 * of Markdown posts, read in this process rather than the reader's own.
 */
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';

/** A stand-in for Electron's utility process (the preview's worker) that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {},
  utilityProcess: { fork: () => new FakeWorker() }
}));
// A picture's copies are made in a worker of the app's own: here it joins the library as its record alone.
vi.mock('../../src/main/project/assets', async (original) => ({
  ...(await original<typeof import('../../src/main/project/assets')>()),
  importPackageImage: async () => ({ existing: false, record: { id: 'a_oven', name: 'oven', file: 'static/assets/oven-1a2b3c4d.png', mime: 'image/png', bytes: 10, hash: 'oven', kind: 'image', createdAt: '2026-01-01T00:00:00.000Z' } })
}));
vi.mock('../../src/main/posts-import/process', async () => {
  const { readMarkdownFolder } = await import('../../src/main/posts-import/folder');
  return { postReader: { read: (_kind: string, path: string, pages: Parameters<typeof readMarkdownFolder>[1]) => readMarkdownFolder(path, pages) }, stopPostReads: () => undefined };
});

const { createStarterState } = await import('@catalogue/starters');
const { headerMenu } = await import('@engine/tree');
const { applyOperations } = await import('@engine/apply');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');

const dirs: string[] = [];
const tmp = (prefix: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const links = (s: ProjectState) => (headerMenu(s)!.node.props.links ?? headerMenu(s)!.schema.default) as Array<{ label: string; link: unknown }>;
const titles = (s: ProjectState) => Object.values(s.collections.posts.entries).map((e) => e.title);

/** A new Business site, open, with a review of one post that shows a picture: its picture is added before the blog is. */
async function reviewed({ picture = true, fullMenu = false, into = null as string | null, prepare = (s: ProjectState) => s } = {}) {
  env.userData = tmp('so-import-userdata-');
  const dir = tmp('so-import-site-');
  let site = createStarterState('business', 'Riverside Bakery', false);
  if (fullMenu) {
    const menu = headerMenu(site)!;
    // Its top level full, where the blog's link would go.
    const value = Array.from({ length: menu.schema.maxTopLevel! }, (_, i) => ({ label: `Link ${i + 1}`, link: { type: 'page' as const, target: site.site.homePageId } }));
    site = applyOperations(site, [{ type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: menu.node.id, prop: 'links', value }]).state;
  }
  await (await ProjectSession.create(dir, prepare(site))).close();
  const posts = tmp('so-import-posts-');
  mkdirSync(join(posts, 'images'));
  writeFileSync(join(posts, 'images', 'oven.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'));
  writeFileSync(join(posts, '2026-01-02-bread.md'), '---\ntitle: Bread\n---\nFresh today.\n' + (picture ? '\n![The oven](images/oven.png)\n' : ''));
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  // No preview: starting one would install the website's packages.
  c.windowClosed();
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  const opening = c.snapshot()!.workspaceKey;
  const review = await c.reviewPostImport('markdown', opening, into, posts);
  if (!review.ok) throw new Error(review.message);
  return { c, review, commit: (addToNavigation: boolean) => c.commitPostImport(review.preview.id, opening, addToNavigation) };
}

describe('the header link of a blog an import makes (#1509)', () => {
  it('joins the header menu with the posts, and one Undo takes both back', async () => {
    const { c, commit } = await reviewed();
    const before = links(c.snapshot()!.state);
    const r = await commit(true);
    expect(r).toMatchObject({ ok: true, imported: 1, addedToNavigation: true });
    expect(r.notes).toBeUndefined();
    const after = c.snapshot()!.state;
    expect(Object.keys(after.assets.assets)).toContain('a_oven');
    expect(titles(after)).toEqual(['Bread']);
    expect(JSON.stringify(after.collections.posts.entries)).toContain('a_oven');
    expect(links(after).slice(0, before.length)).toEqual(before);
    expect(links(after).slice(before.length)).toMatchObject([{ label: 'Blog', link: { type: 'collection', target: 'posts' } }]);
    expect((await c.session!.undo()).ok).toBe(true);
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
    expect(links(c.snapshot()!.state)).toEqual(before);
  });

  it('leaves the menu as it is when no link is asked for, and says nothing of one', async () => {
    const { c, commit } = await reviewed();
    const before = links(c.snapshot()!.state);
    const r = await commit(false);
    expect(r).toMatchObject({ ok: true, imported: 1 });
    expect(r).not.toHaveProperty('addedToNavigation');
    expect(titles(c.snapshot()!.state)).toEqual(['Bread']);
    expect(links(c.snapshot()!.state)).toEqual(before);
  });

  it('still imports into a full menu, and says the link did not join', async () => {
    // No picture, so the collection is made by the batch's first operation.
    const { c, commit } = await reviewed({ picture: false, fullMenu: true });
    const before = links(c.snapshot()!.state);
    expect(await commit(true)).toMatchObject({ ok: true, imported: 1, addedToNavigation: false });
    expect(titles(c.snapshot()!.state)).toEqual(['Bread']);
    expect(links(c.snapshot()!.state)).toEqual(before);
  });
});

describe('importing posts into a collection of articles other than Posts (#1917)', () => {
  const notices = (s: ProjectState) => applyOperations(s, [{ type: 'collection.create', collectionId: 'notices', name: 'Notices', kind: 'editorial', hasBody: true, pages: { detail: true, archive: true }, route: '/notices/' }]).state;

  it('reviews and imports into that collection, with no Blog link, and opens the first post there', async () => {
    const { c, review, commit } = await reviewed({ into: 'notices', prepare: notices });
    expect(review.ok && review.preview.collection).toEqual({ id: 'notices', name: 'Notices', route: '/notices/', create: false });
    const before = links(c.snapshot()!.state);
    // A link was asked for, but the import makes no collection: none is added, and none is said.
    const r = await commit(true);
    expect(r).toMatchObject({ ok: true, imported: 1 });
    expect(r).not.toHaveProperty('addedToNavigation');
    const after = c.snapshot()!.state;
    expect(after.collections.posts).toBeUndefined();
    expect(Object.values(after.collections.notices.entries).map((e) => [e.title, e.slug])).toEqual([['Bread', 'bread']]);
    expect(Object.hasOwn(after.collections.notices.entries, r.firstEntryId!)).toBe(true);
    expect(links(after)).toEqual(before);
    expect((await c.session!.undo()).ok).toBe(true);
    expect(c.snapshot()!.state.collections.notices.entries).toEqual({});
  });

  it('says why before a chooser opens, for a collection posts can’t go into', async () => {
    const { c } = await reviewed({ into: 'notices', prepare: notices });
    const opening = c.snapshot()!.workspaceKey;
    // No path: a chooser would open, unless the collection is refused first.
    expect(await c.reviewPostImport('markdown', opening, 'gone')).toEqual({ ok: false, message: 'That collection is no longer in the project. Choose Import posts from the collection to import into.' });
    // Each collection posts can't go into, refused with no chooser (the stand-in dialog has none to open).
    const settings = c.snapshot()!.state.collections.notices.settings;
    const refused = async (change: object) => {
      expect((await c.session!.apply({ operations: [{ type: 'collection.update', collectionId: 'notices', ...change } as EditOperation] }, { label: 'Change', source: 'user' })).ok).toBe(true);
      const r = await c.reviewPostImport('markdown', opening, 'notices');
      expect((await c.session!.undo()).ok).toBe(true);
      return r;
    };
    expect(await refused({ kind: 'structured' })).toMatchObject({ ok: false, message: expect.stringContaining('holds records rather than articles') });
    expect(await refused({ pages: { detail: false, archive: false } })).toMatchObject({ ok: false, message: expect.stringContaining('has no entry pages') });
    expect(c.snapshot()!.state.collections.notices.settings).toEqual(settings);
  });
});
