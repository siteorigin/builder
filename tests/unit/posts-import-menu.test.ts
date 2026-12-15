/**
 * The blog an import makes gets its link in the header menu when the review asks for one (#1509), in the one change the
 * posts land as, and the result says whether the link joined. The controller reads, reviews and commits a real folder
 * of Markdown posts, read in this process rather than the reader's own. Import (#3695) tells a WordPress export, a
 * Markdown folder, a spreadsheet and anything else apart by what they hold, whether dropped or chosen.
 */
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { partOf } from './controller-parts';

/** A stand-in for Electron's utility process (the preview's worker) that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({
  userData: '',
  chosen: [] as unknown[],
  choose: null as string | null,
  gate: null as Promise<void> | null
}));
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  // Import's chooser: what it was asked to show, answered with `env.choose` as it opened (none: closed), once `env.gate`
  // lets it.
  dialog: {
    showOpenDialog: async (_win: unknown, options: unknown) => {
      env.chosen.push(options);
      const answer = env.choose;
      if (env.gate) await env.gate;
      return answer ? { canceled: false, filePaths: [answer] } : { canceled: true, filePaths: [] };
    }
  },
  utilityProcess: { fork: () => new FakeWorker() }
}));
// A picture's copies are made in a worker of the app's own: here it joins the library as its record alone.
vi.mock('../../src/main/project/assets', async (original) => ({
  ...(await original<typeof import('../../src/main/project/assets')>()),
  importPackageImage: async () => ({
    existing: false,
    record: {
      id: 'a_oven',
      name: 'oven',
      file: 'static/assets/oven-1a2b3c4d.png',
      mime: 'image/png',
      bytes: 10,
      hash: 'oven',
      kind: 'image',
      createdAt: '2026-01-01T00:00:00.000Z'
    }
  })
}));
vi.mock('../../src/main/posts-import/process', async () => {
  const { readMarkdownFolder } = await import('../../src/main/posts-import/folder');
  const { readWordPress } = await import('../../src/main/posts-import/wxr');
  // A WordPress export's first read keeps its site for the review, as the reader's process does (#3699).
  type Keeping = Parameters<typeof readWordPress>[7];
  const read = (
    kind: string,
    path: string,
    pages: Parameters<typeof readMarkdownFolder>[1],
    known: never,
    withPages?: boolean,
    postTypes?: string[],
    opts: { keeping?: Keeping; postsPage?: string } = {}
  ) =>
    kind === 'wordpress'
      ? readWordPress(path, pages, undefined, known, withPages, postTypes, undefined, opts.keeping, undefined, opts.postsPage)
      : readMarkdownFolder(path, pages);
  // An archive's pictures, opened here rather than in the import reader's process (#4283).
  const archivePictures = {
    open: async (...a: Parameters<typeof import('../../src/main/posts-import/pictures').openPictures>) =>
      (await import('../../src/main/posts-import/pictures')).openPictures(...a),
    stop: () => undefined
  };
  return { postReader: { read }, archivePictures, stopPostReads: () => undefined };
});

const { copyFileSync } = await import('node:fs');
const { createStarterState } = await import('@catalogue/starters');
const { headerMenu, shellMenu } = await import('@engine/tree');
const { menuExport } = await import('./fixtures/posts-import/wordpress-menus');
const { museumExport } = await import('./fixtures/posts-import/polylang-menus');
const { blockMenuExport, postsPageExport } = await import('./fixtures/posts-import/wordpress-posts-page');
const { applyOperations } = await import('@pipeline/apply');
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

const links = (s: ProjectState) =>
  (headerMenu(s)!.node.props.links ?? headerMenu(s)!.schema.default) as Array<{ label: string; link: unknown }>;
const titles = (s: ProjectState) => Object.values(s.collections.posts.entries).map((e) => e.title);

/** A new Business site, open, with a review of one post that shows a picture: its picture is added before the blog is. */
async function reviewed({ picture = true, fullMenu = false, into = null as string | null, prepare = (s: ProjectState) => s } = {}) {
  env.userData = tmp('so-import-userdata-');
  const dir = tmp('so-import-site-');
  let site = createStarterState('business', 'Riverside Bakery', false);
  if (fullMenu) {
    const menu = headerMenu(site)!;
    // Its top level full, where the blog's link would go.
    const value = Array.from({ length: menu.schema.maxTopLevel! }, (_, i) => ({
      label: `Link ${i + 1}`,
      link: { type: 'page' as const, target: site.site.homePageId }
    }));
    site = applyOperations(site, [
      { type: 'instance.setProp', owner: { kind: 'shell', id: 'header' }, nodeId: menu.node.id, prop: 'links', value }
    ]).state;
  }
  await (await ProjectSession.create(dir, prepare(site))).close();
  const posts = tmp('so-import-posts-');
  mkdirSync(join(posts, 'images'));
  writeFileSync(
    join(posts, 'images', 'oven.png'),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
  );
  writeFileSync(
    join(posts, '2026-01-02-bread.md'),
    '---\ntitle: Bread\n---\nFresh today.\n' + (picture ? '\n![The oven](images/oven.png)\n' : '')
  );
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  // No preview: starting one would install the website's packages.
  c.windowClosed();
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  const opening = c.snapshot()!.workspaceKey;
  const review = await c.reviewPostImport('markdown', opening, into, posts);
  if (!review.ok) throw new Error(review.message);
  return { c, review, posts, commit: (addToNavigation: boolean) => c.commitPostImport(review.preview.id, opening, addToNavigation) };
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
  const notices = (s: ProjectState) =>
    applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'notices',
        name: 'Notices',
        kind: 'editorial',
        hasBody: true,
        pages: { detail: true, archive: true },
        route: '/notices/'
      }
    ]).state;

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

  it('says why before a chooser opens, for a collection Import can bring nothing into', async () => {
    const { c } = await reviewed({ into: 'notices', prepare: notices });
    const opening = c.snapshot()!.workspaceKey;
    env.chosen = [];
    expect(await c.reviewContentImport(opening, { collectionId: 'gone' }, { choose: 'folder' })).toEqual({
      ok: false,
      message: 'That collection is no longer in the project. Choose Import… in the collection to import into.'
    });
    // Each collection nothing can go into, refused with no chooser.
    const settings = c.snapshot()!.state.collections.notices.settings;
    const change = async (to: object) =>
      expect(
        (
          await c.session!.apply(
            { operations: [{ type: 'collection.update', collectionId: 'notices', ...to } as EditOperation] },
            { label: 'Change', source: 'user' }
          )
        ).ok
      ).toBe(true);
    await change({ pages: { detail: false, archive: false } });
    expect(await c.reviewContentImport(opening, { collectionId: 'notices' }, { choose: 'folder' })).toMatchObject({
      ok: false,
      message: expect.stringContaining('has no entry pages')
    });
    expect(env.chosen).toEqual([]);
    expect((await c.session!.undo()).ok).toBe(true);
    // Posts read by path into a collection of records are refused before anything is read.
    await change({ kind: 'structured' });
    const posts = tmp('so-import-refused-');
    writeFileSync(join(posts, 'bread.md'), '# Bread');
    expect(await c.reviewPostImport('markdown', opening, 'notices', posts)).toMatchObject({
      ok: false,
      message: expect.stringContaining('holds records rather than articles')
    });
    expect((await c.session!.undo()).ok).toBe(true);
    expect(c.snapshot()!.state.collections.notices.settings).toEqual(settings);
  });
});

describe('Import tells what it is given from what it holds (#3695)', () => {
  /** A WordPress export saved under a name that says nothing, a CSV of courses, and a PDF, in a folder of their own. */
  function files() {
    const dir = tmp('so-import-files-');
    copyFileSync(join(__dirname, 'fixtures', 'posts-import', 'wordpress', 'export.xml'), join(dir, 'backup.txt'));
    writeFileSync(join(dir, 'courses.csv'), 'title,code\nBotany,B-1\n');
    writeFileSync(join(dir, 'menu.pdf'), '%PDF-1.7\n');
    return dir;
  }
  const courses = (s: ProjectState) =>
    applyOperations(s, [
      {
        type: 'collection.create',
        collectionId: 'courses',
        name: 'Courses',
        kind: 'structured',
        hasBody: false,
        pages: { detail: true, archive: true },
        route: '/courses/',
        fields: { code: { type: 'string', label: 'Code', default: '' } }
      }
    ]).state;

  it('reviews a WordPress export and a Markdown folder by their contents, dropped or chosen, writing nothing', async () => {
    const { c, posts } = await reviewed({ prepare: courses });
    const opening = c.snapshot()!.workspaceKey;
    const revision = c.snapshot()!.revision;
    const dir = files();
    const wxr = await c.reviewContentImport(opening, { collectionId: null }, { path: join(dir, 'backup.txt') });
    expect(wxr).toMatchObject({ ok: true, kind: 'posts', preview: { kind: 'wordpress' } });
    // The same, chosen: the chooser takes any file, its filters none, and is named for where it goes.
    env.chosen = [];
    env.choose = join(dir, 'backup.txt');
    const chosen = await c.reviewContentImport(opening, { collectionId: null }, { choose: 'file' });
    expect(chosen).toMatchObject({ ok: true, kind: 'posts', preview: { kind: 'wordpress' } });
    expect(env.chosen).toEqual([{ title: 'Import into Posts', buttonLabel: 'Read', properties: ['openFile'] }]);
    // A Markdown folder chosen from Pages goes into Posts too, its chooser one for folders.
    env.chosen = [];
    env.choose = posts;
    const folder = await c.reviewContentImport(opening, { collectionId: null, pages: true }, { choose: 'folder' });
    expect(folder).toMatchObject({ ok: true, kind: 'posts', preview: { kind: 'markdown', collection: { id: 'posts' } } });
    expect(env.chosen).toEqual([{ title: 'Import into the site', buttonLabel: 'Read', properties: ['openDirectory'] }]);
    env.choose = null;
    // Closed, the chooser brings nothing and says nothing.
    expect(await c.reviewContentImport(opening, { collectionId: null }, { choose: 'file' })).toEqual({ ok: false });
    expect(c.snapshot()!.revision).toBe(revision);
  });

  it('never lets an Import asked for earlier replace the review of one asked for later, whichever is read first', async () => {
    const { c } = await reviewed({ prepare: courses });
    const opening = c.snapshot()!.workspaceKey;
    const dir = files();
    // Import A's chooser is still open when Import B's export is reviewed.
    let release = () => undefined as void;
    env.gate = new Promise<void>((r) => (release = r));
    env.choose = join(dir, 'backup.txt');
    const a = c.reviewContentImport(opening, { collectionId: null }, { choose: 'file' });
    await new Promise((r) => setTimeout(r, 0));
    env.gate = null;
    env.choose = null;
    const b = await c.reviewContentImport(opening, { collectionId: null }, { path: join(dir, 'backup.txt') });
    expect(b).toMatchObject({ ok: true, kind: 'posts' });
    // A's answer comes last: it is no one's, and B's review is still the one to import.
    release();
    expect(await a).toEqual({ ok: false });
    const id = (b as { preview: { id: string } }).preview.id;
    expect(await c.commitPostImport(id, opening, false)).toMatchObject({ ok: true, imported: 3 });
  });

  it('goes by the project as it is once a file is chosen and read: Posts made meanwhile, or the project turned read-only', async () => {
    const { c } = await reviewed({ prepare: courses });
    const opening = c.snapshot()!.workspaceKey;
    const dir = files();
    const locked = { reason: 'Another window is editing this project.', canUnlock: true };
    // Posts, a collection of records, is made while Content's Import (naming no collection) has its chooser open.
    let release = () => undefined as void;
    env.gate = new Promise<void>((r) => (release = r));
    env.choose = join(dir, 'courses.csv');
    const asked = c.reviewContentImport(opening, { collectionId: null }, { choose: 'file' });
    await new Promise((r) => setTimeout(r, 0));
    env.gate = null;
    env.choose = null;
    const records = {
      type: 'collection.create',
      collectionId: 'posts',
      name: 'Posts',
      kind: 'structured',
      hasBody: false,
      pages: { detail: true, archive: true },
      route: '/posts/',
      fields: { code: { type: 'string', label: 'Code', default: '' } }
    };
    expect((await c.session!.apply({ operations: [records as EditOperation] }, { label: 'Records', source: 'user' })).ok).toBe(true);
    release();
    expect(await asked).toMatchObject({ ok: true, kind: 'records', collectionId: 'posts' });
    // The project turns read-only while a spreadsheet is read: nothing is offered from it.
    const sources = partOf<{ readRecordFile: typeof c.readRecordFile }>(c, 'sources');
    const readRecords = sources.readRecordFile.bind(sources);
    const spyRecords = vi.spyOn(sources, 'readRecordFile').mockImplementation(async (...a: Parameters<typeof c.readRecordFile>) => {
      const r = await readRecords(...a);
      c.session!.readOnly = locked;
      return r;
    });
    expect(await c.reviewContentImport(opening, { collectionId: 'courses' }, { path: join(dir, 'courses.csv') })).toEqual({
      ok: false,
      message: locked.reason
    });
    spyRecords.mockRestore();
    c.session!.readOnly = null;
    // Or while an export is reviewed: its review is let go of, and can't be imported.
    const posts = partOf<{ readForReview: typeof c.reviewPostImport }>(c, 'posts');
    const review = posts.readForReview.bind(posts);
    const ids: string[] = [];
    const spyPosts = vi.spyOn(posts, 'readForReview').mockImplementation(async (...a: Parameters<typeof c.reviewPostImport>) => {
      const r = await review(...a);
      if (r.ok) ids.push(r.preview.id);
      c.session!.readOnly = locked;
      return r;
    });
    expect(await c.reviewContentImport(opening, { collectionId: null, pages: true }, { path: join(dir, 'backup.txt') })).toEqual({
      ok: false,
      message: locked.reason
    });
    spyPosts.mockRestore();
    c.session!.readOnly = null;
    expect(ids).toHaveLength(1);
    expect(await c.commitPostImport(ids[0], opening, false)).toMatchObject({ ok: false });
  });

  it('reads a spreadsheet for a collection of records only, and names anything it can’t import', async () => {
    const { c } = await reviewed({ prepare: courses });
    const opening = c.snapshot()!.workspaceKey;
    const dir = files();
    expect(await c.reviewContentImport(opening, { collectionId: 'courses' }, { path: join(dir, 'courses.csv') })).toEqual({
      ok: true,
      kind: 'records',
      collectionId: 'courses',
      table: { name: 'courses.csv', format: 'csv', columns: ['title', 'code'], rows: [['Botany', 'B-1']], rowNumbers: [2] }
    });
    // Said with where it goes, which the dialog offers to open with the file (#5458).
    const elsewhere = {
      ok: false,
      message: '“courses.csv” looks like a spreadsheet of records. Records are imported into a collection of records.',
      elsewhere: { to: 'records', path: join(dir, 'courses.csv') }
    };
    expect(await c.reviewContentImport(opening, { collectionId: null }, { path: join(dir, 'courses.csv') })).toEqual(elsewhere);
    expect(await c.reviewContentImport(opening, { collectionId: null, pages: true }, { path: join(dir, 'courses.csv') })).toEqual(
      elsewhere
    );
    // A WordPress export into a collection of records whose entries have no text: why posts can't go there. One whose
    // entries have text takes a WordPress site's posts as its records (#6142).
    expect(await c.reviewContentImport(opening, { collectionId: 'courses' }, { path: join(dir, 'backup.txt') })).toMatchObject({
      ok: false,
      message: expect.stringContaining('have no text of their own')
    });
    expect(await c.reviewContentImport(opening, { collectionId: null }, { path: join(dir, 'menu.pdf') })).toEqual({
      ok: false,
      message: '“menu.pdf” looks like a PDF document. A PDF for visitors to download is added in Assets.'
    });
    writeFileSync(join(dir, 'notes.txt'), 'Read me first\n');
    expect(await c.reviewContentImport(opening, { collectionId: 'courses' }, { path: join(dir, 'notes.txt') })).toEqual({
      ok: false,
      message: '“notes.txt” looks like a file of plain text. Import takes a spreadsheet (.csv) or JSON file of records here.'
    });
    expect(await c.reviewContentImport(opening, { collectionId: null }, { path: join(dir, 'gone.xml') })).toEqual({
      ok: false,
      message: '“gone.xml” can’t be read: it is no longer there.'
    });
    expect(await c.reviewContentImport('another', { collectionId: null }, { path: join(dir, 'courses.csv') })).toEqual({
      ok: false,
      message: 'The project was closed before the file could be read.'
    });
  });
});

describe('a WordPress site’s menus (#3706)', () => {
  const footerLinks = (s: ProjectState) =>
    (shellMenu(s, 'footer')!.node.props.links ?? shellMenu(s, 'footer')!.schema.default) as Array<{ label: string; link: unknown }>;

  /** A new Business site, open, with a review of the Riverside export and its two menus. */
  async function reviewedExport(xml = menuExport()) {
    env.userData = tmp('so-import-userdata-');
    const dir = tmp('so-import-site-');
    await (await ProjectSession.create(dir, createStarterState('business', 'Riverside Bakery', false))).close();
    const folder = tmp('so-import-wxr-');
    writeFileSync(join(folder, 'export.xml'), xml);
    const c = new Controller(() => null);
    c.send = () => undefined;
    controllers.push(c);
    c.windowClosed();
    expect((await c.trustAndOpen(dir)).ok).toBe(true);
    const opening = c.snapshot()!.workspaceKey;
    const review = await c.reviewPostImport('wordpress', opening, null, join(folder, 'export.xml'));
    if (!review.ok) throw new Error(review.message);
    lastExport = join(folder, 'export.xml');
    return { c, opening, preview: review.preview };
  }
  /** The export read last, reviewed afresh. */
  let lastExport = '';
  async function reviewedAgain(c: InstanceType<typeof Controller>, opening: string) {
    const review = await c.reviewPostImport('wordpress', opening, null, lastExport);
    if (!review.ok) throw new Error(review.message);
    return review.preview;
  }

  it('shows each menu with its links, and puts the one chosen in place of the header’s links, undone with the import', async () => {
    const { c, opening, preview } = await reviewedExport();
    expect(preview.menus?.map((m) => [m.name, m.suggested, m.header, m.items.filter((it) => it.left).map((it) => it.label)])).toEqual([
      ['Main', undefined, { links: 6, flattened: 1 }, ['Old post', 'Summer plans']],
      ['Footer', undefined, { links: 2 }, []]
    ]);
    const before = { header: links(c.snapshot()!.state), footer: footerLinks(c.snapshot()!.state) };
    const r = await c.commitPostImport(preview.id, opening, true, 'skip', { menus: { header: preview.menus![0].id } });
    // The Blog link goes only in the footer: the header's links are the menu's.
    expect(r).toMatchObject({ ok: true, imported: 3, importedPages: 1, menus: { header: 'Main' }, addedToFooter: true });
    expect(r).not.toHaveProperty('addedToNavigation');
    const after = c.snapshot()!.state;
    expect(links(after).map((l) => [l.label, (l.link as { type: string }).type])).toEqual([
      ['Home', 'page'],
      ['About us', 'page'],
      ['Services', 'none'],
      ['Winter workshop & tasting', 'entry'],
      ['News', 'collection'],
      ['Shop', 'url']
    ]);
    expect(footerLinks(after).map((l) => l.label)).toEqual([...before.footer.map((l) => l.label), 'Blog']);
    // One change: Undo takes the posts, the page and both menus back.
    expect((await c.session!.undo()).ok).toBe(true);
    const undone = c.snapshot()!.state;
    expect(undone.collections.posts).toBeUndefined();
    expect(links(undone)).toEqual(before.header);
    expect(footerLinks(undone)).toEqual(before.footer);
  });

  it('sends the menu’s link to the old posts page the author names to the blog, through every read of the review (#6127)', async () => {
    const { c, opening, preview } = await reviewedExport(postsPageExport());
    // An export doesn't say which page listed the posts: none is taken for it until the author names one.
    expect(preview.postsPage).toEqual({
      pages: [
        { id: '2', title: 'About us', path: '/about/' },
        { id: '23', title: 'Clay journal', path: '/journal/' },
        { id: '24', title: 'Notes', path: '/notes/' }
      ],
      chosen: null
    });
    expect(preview.pages.map((p) => p.title)).toContain('Clay journal');
    // Only a page the review offered: not its front page, not a post.
    for (const id of ['25', '26', '12', '999', '1'.repeat(30)])
      expect(await c.refreshPostImport(preview.id, opening, ['post'], undefined, false, [], undefined, { postsPage: id })).toEqual({
        ok: false,
        message: 'That page can’t be named as the posts page.'
      });
    const named = await c.refreshPostImport(preview.id, opening, ['post'], undefined, false, [], undefined, { postsPage: '23' });
    if (!named.ok) throw new Error(named.message);
    expect(named.preview.postsPage?.chosen).toBe('23');
    expect(named.preview.pages.map((p) => p.title)).not.toContain('Clay journal');
    // Another page named in its place: Clay journal comes back as a page, and Notes goes.
    const notes = await c.refreshPostImport(named.preview.id, opening, ['post'], undefined, false, [], undefined, { postsPage: '24' });
    if (!notes.ok) throw new Error(notes.message);
    expect(notes.preview.postsPage?.chosen).toBe('24');
    expect(notes.preview.pages.map((p) => p.title)).toEqual(expect.arrayContaining(['Clay journal']));
    expect(notes.preview.pages.map((p) => p.title)).not.toContain('Notes');
    const back = await c.refreshPostImport(notes.preview.id, opening, ['post'], undefined, false, [], undefined, { postsPage: '23' });
    if (!back.ok) throw new Error(back.message);
    // Another choice read again keeps it: Replace Home here.
    const home = await c.refreshPostImport(back.preview.id, opening, ['post'], undefined, 'replace');
    if (!home.ok) throw new Error(home.message);
    expect([home.preview.frontPage?.into, home.preview.postsPage?.chosen]).toEqual([true, '23']);
    // Cleared, the page comes as a page again; named again, it goes.
    const cleared = await c.refreshPostImport(home.preview.id, opening, ['post'], undefined, 'replace', [], undefined, { postsPage: null });
    if (!cleared.ok) throw new Error(cleared.message);
    expect([cleared.preview.postsPage?.chosen, cleared.preview.pages.some((p) => p.title === 'Clay journal')]).toEqual([null, true]);
    const again = await c.refreshPostImport(cleared.preview.id, opening, ['post'], undefined, 'replace', [], undefined, {
      postsPage: '23'
    });
    if (!again.ok) throw new Error(again.message);

    const main = again.preview.menus!.find((m) => m.name === 'Main')!;
    const r = await c.commitPostImport(again.preview.id, opening, false, 'skip', { menus: { header: main.id } });
    expect(r).toMatchObject({ ok: true, menus: { header: 'Main' } });
    const after = c.snapshot()!.state;
    expect(Object.values(after.pages).map((p) => p.title)).not.toContain('Clay journal');
    expect(Object.values(after.pages).map((p) => p.title)).toContain('Notes');
    expect(links(after).find((l) => l.label === 'Clay journal')?.link).toEqual({ type: 'collection', target: 'posts' });
    expect((after.site.redirects ?? []).find((x) => x.from === '/journal/')).toMatchObject({ to: '/blog/' });
    const kiln = Object.values(after.collections.posts.entries).find((e) => e.title === 'Kiln day')!;
    expect(JSON.stringify(kiln).match(/"link":\{[^}]*\}/g)).toEqual([
      '"link":{"type":"collection","target":"posts"}',
      '"link":{"type":"collection","target":"posts"}'
    ]);
  });

  it('leaves a translation plugin’s versions unlinked through every read of the review once unticked (#6173)', async () => {
    // Polylang's English and French versions of a page, in one set of translations.
    const language = (id: number, slug: string, locale: string) =>
      `<wp:term><wp:term_id>${id}</wp:term_id><wp:term_taxonomy>language</wp:term_taxonomy><wp:term_slug>${slug}</wp:term_slug><wp:term_name>${slug}</wp:term_name><wp:term_description><![CDATA[a:1:{s:6:"locale";s:${locale.length}:"${locale}";}]]></wp:term_description></wp:term>`;
    const page = (id: number, title: string, path: string, lang: string) =>
      `<item><title>${title}</title><link>https://riverside.example${path}</link><wp:post_id>${id}</wp:post_id><wp:post_type>page</wp:post_type><wp:status>publish</wp:status><wp:post_name>${path.split('/').filter(Boolean).pop()}</wp:post_name><category domain="language" nicename="${lang}"><![CDATA[${lang}]]></category><category domain="post_translations" nicename="pll_visit"><![CDATA[pll_visit]]></category><content:encoded><![CDATA[<p>${title}.</p>]]></content:encoded></item>`;
    const xml = menuExport([]).replace(
      '</channel>',
      `${language(90, 'en', 'en_US')}${language(91, 'fr', 'fr_FR')}${page(901, 'Visit us', '/visit-us/', 'en')}${page(902, 'Nous rendre visite', '/fr/visite/', 'fr')}</channel>`
    );
    const { c, opening, preview } = await reviewedExport(xml);
    expect(preview.translations).toMatchObject({ linked: true, sets: 1, pages: 2 });
    const apart = await c.refreshPostImport(preview.id, opening, ['post'], undefined, false, [], undefined, { translations: false });
    if (!apart.ok) throw new Error(apart.message);
    expect(apart.preview.translations).toMatchObject({ linked: false, sets: 1, pages: 2 });
    // Another read again keeps the choice, and Import makes what the review checked: each page in its language, unlinked.
    const again = await c.refreshPostImport(apart.preview.id, opening, ['post']);
    if (!again.ok) throw new Error(again.message);
    expect(again.preview.translations?.linked).toBe(false);
    // Ticked again, they are linked; unticked once more, they stay apart.
    const ticked = await c.refreshPostImport(again.preview.id, opening, ['post'], undefined, false, [], undefined, { translations: true });
    if (!ticked.ok) throw new Error(ticked.message);
    expect(ticked.preview.translations?.linked).toBe(true);
    const last = await c.refreshPostImport(ticked.preview.id, opening, ['post'], undefined, false, [], undefined, { translations: false });
    if (!last.ok) throw new Error(last.message);
    expect(await c.commitPostImport(last.preview.id, opening, false, 'skip')).toMatchObject({ ok: true });
    const pages = Object.values(c.snapshot()!.state.pages);
    expect(pages.find((p) => p.route === '/fr/visite/')?.language).toBe('fr-FR');
    expect(pages.some((p) => p.translationGroup)).toBe(false);
  });

  it('offers a block theme’s menu beside an old classic one, and puts it in the header with its posts page and post links (#6220)', async () => {
    const { c, opening, preview } = await reviewedExport(blockMenuExport());
    const named = await c.refreshPostImport(preview.id, opening, ['post'], undefined, 'replace', [], undefined, { postsPage: '23' });
    if (!named.ok) throw new Error(named.message);
    // Neither is suggested: an export doesn't say which the site showed, so the author chooses.
    expect(named.preview.menus?.map((m) => [m.name, m.suggested])).toEqual([
      ['Header navigation', undefined],
      ['Main', undefined],
      ['Footer', undefined]
    ]);
    const block = named.preview.menus![0];
    // The pages WordPress listed itself are named in a row of their own, as left out, with what to do instead.
    expect(block.items.filter((it) => it.left).map((it) => [it.label, it.left])).toEqual([
      ['Page list', 'WordPress lists the site’s pages here as it shows each page: add a link to this menu for each page it should show']
    ]);
    // Each link that stays shows where it goes: the old posts page to the blog's index, another site at its address.
    expect(block.items.filter((it) => it.to).map((it) => [it.label, it.to])).toEqual(
      expect.arrayContaining([
        ['Our notebook', '/blog/'],
        ['Breakfast plan', '/blog/kiln-day/'],
        ['Start', '/'],
        ['Elsewhere', 'https://shop.example/']
      ])
    );
    const r = await c.commitPostImport(named.preview.id, opening, false, 'skip', { menus: { header: block.id } });
    expect(r).toMatchObject({ ok: true, menus: { header: 'Header navigation' } });
    const after = c.snapshot()!.state;
    const kiln = Object.values(after.collections.posts.entries).find((e) => e.title === 'Kiln day')!;
    const header = links(after);
    expect(header.map((l) => l.label)).toEqual(['Our notebook', 'Breakfast plan', 'About', 'Bread recipe', 'News', 'Start', 'Elsewhere']);
    expect(header.find((l) => l.label === 'Our notebook')?.link).toEqual({ type: 'collection', target: 'posts' });
    expect(header.find((l) => l.label === 'Breakfast plan')?.link).toEqual({ type: 'entry', target: kiln.id });
    expect(header.find((l) => l.label === 'Start')?.link).toEqual({ type: 'page', target: after.site.homePageId });
  });

  it('gives each language its own menu in the header, undone and redone with the import (#6312)', async () => {
    const { c, opening, preview } = await reviewedExport(museumExport());
    const [english, french, arabic] = preview.menus!;
    expect([english, french, arabic].map((m) => m.language)).toEqual([undefined, 'fr-FR', 'ar']);
    const shown = (language: string) =>
      (shellMenu(c.snapshot()!.state, 'header', language)!.node.props.links as Array<{ label: string }>).map((l) => l.label);
    const before = c.snapshot()!.state.site.shell;
    const menus = {
      header: english.id,
      languages: [
        { language: 'fr-FR', header: french.id },
        { language: 'ar', header: arabic.id }
      ]
    };
    // Two menus for one language’s header, or a language the review didn’t offer: nothing is imported.
    let review = preview;
    for (const languages of [
      [...menus.languages, { language: 'ar', header: french.id }],
      [{ language: 'de', header: french.id }],
      [{ language: '', header: '' }]
    ]) {
      expect(await c.commitPostImport(review.id, opening, false, 'skip', { menus: { languages } })).toMatchObject({
        ok: false,
        message: expect.stringContaining('nothing was imported')
      });
      review = await reviewedAgain(c, opening);
    }
    expect(c.snapshot()!.state.site.shell).toEqual(before);
    const r = await c.commitPostImport(review.id, opening, false, 'skip', { menus });
    expect(r).toMatchObject({
      ok: true,
      menus: {
        header: 'Primary',
        languages: [
          { language: 'fr-FR', header: 'Principal' },
          { language: 'ar', header: 'القائمة' }
        ]
      }
    });
    const each = () => [shown('en-US'), shown('fr-FR'), shown('ar')];
    const imported = each();
    expect(imported.map((l) => l.length)).toEqual([5, 5, 4]);
    expect(imported[1]).toContain('Visites guidées');
    expect((await c.session!.undo()).ok).toBe(true);
    expect(c.snapshot()!.state.site.shell).toEqual(before);
    expect(Object.values(c.snapshot()!.state.pages).map((p) => p.route)).not.toContain('/fr/');
    expect((await c.session!.redo()).ok).toBe(true);
    expect(each()).toEqual(imported);
  });

  it('says where the blog’s link went on a site whose own language has a header of its own (#6312)', async () => {
    for (const own of [true, false]) {
      const { c, opening } = await reviewedExport();
      const operations = [
        { type: 'page.create', title: 'Accueil', route: '/fr/', language: 'fr' },
        { type: 'shell.localize', part: 'header', language: 'fr' },
        { type: 'site.update', language: 'fr' }
      ] as EditOperation[];
      expect((await c.session!.apply({ operations }, { label: 'French', source: 'user' })).ok).toBe(true);
      const preview = await reviewedAgain(c, opening);
      const { id } = preview.menus![0];
      const menus = own ? { languages: [{ language: 'fr', header: id }] } : { header: id };
      const r = await c.commitPostImport(preview.id, opening, true, 'skip', { menus });
      expect(r.ok).toBe(true);
      // The link joins the French header, which French pages show: only a menu put there takes its place.
      const french = shellMenu(c.snapshot()!.state, 'header', 'fr')!.node.props.links as Array<{ label: string }>;
      expect(french.some((l) => l.label === 'Blog')).toBe(!own);
      expect(r.ok && r.addedToNavigation).toBe(own ? undefined : true);
    }
  });

  it('refuses a menu the review didn’t offer for that part, and imports nothing', async () => {
    const { c, opening, preview } = await reviewedExport();
    const before = links(c.snapshot()!.state);
    expect(await c.commitPostImport(preview.id, opening, false, 'skip', { menus: { header: 'not-a-menu' } })).toMatchObject({
      ok: false,
      message: expect.stringContaining('can’t go in the header')
    });
    expect(c.snapshot()!.state.collections.posts).toBeUndefined();
    expect(links(c.snapshot()!.state)).toEqual(before);
  });
});
