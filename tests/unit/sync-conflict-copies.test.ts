/**
 * A cloud drive's conflict copy of a project document (#3836). Dropbox, OneDrive, Google Drive and iCloud each keep a
 * second copy of a file two computers changed (`home (conflicted copy).json`, `home-LAPTOP.json`, `home (1).json`,
 * `home 2.json`). The project still opens with the originals, the copies stay where they are, and the open says which
 * copies it found. A document that is damaged, and no copy of another, still stops the open.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { isCloudCopyDocument, readProject, stateToDocs } from '../../src/main/project/documents';
import { ProjectSession } from '../../src/main/project/session';
import { SCHEMA_VERSION, type ProjectState } from '@shared/types';
import type { CloudCopy } from '@shared/api';

// The renderer's own module, loaded as the renderer's: this test is compiled with the main process's files.
const load = (path: string) => import(/* @vite-ignore */ path);
const { cloudCopySubject } = (await load('../../src/renderer/src/lib/cloud-copies')) as {
  cloudCopySubject: (state: ProjectState, copy: CloudCopy) => string;
};

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const ENTRY = 'en_abc123';

/** A project on disk with a page, a component and a collection holding one entry. */
function project(): { dir: string; state: ProjectState; home: string; component: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-sync-copies-')));
  dirs.push(dir);
  const state = applyOperations(createStarterState('blank', 'Cafe', false), [
    { type: 'collection.create', collectionId: 'blog' },
    { type: 'entry.create', collectionId: 'blog', entryId: ENTRY, title: 'Hello', publishedAt: '2026-01-01', draft: false }
  ]).state;
  for (const [rel, text] of stateToDocs(state)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  const component = Object.keys(state.components)[0];
  return { dir, state, home: state.site.homePageId, component };
}

const write = (dir: string, rel: string, text: string) => {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text);
};
const read = (dir: string, rel: string) => readFileSync(join(dir, rel), 'utf8');

describe('a conflict copy of a page', () => {
  it.each([
    ['Dropbox', (id: string) => `${id} (conflicted copy).json`],
    ['Dropbox, naming the computer and the day', (id: string) => `${id} (Greg's conflicted copy 2026-12-01).json`],
    ['OneDrive', (id: string) => `${id}-LAPTOP.json`],
    ['Google Drive', (id: string) => `${id} (1).json`],
    ['iCloud', (id: string) => `${id} 2.json`]
  ])('opens with the original when %s kept a copy, and leaves the copy where it is', async (_drive, name) => {
    const { dir, state, home } = project();
    const copy = `siteorigin/pages/${name(home)}`;
    const edited = { ...state.pages[home], title: 'Edited on the laptop' };
    write(dir, copy, JSON.stringify(edited, null, 2));
    const before = read(dir, copy);
    const { state: opened, raw, cloudCopies } = await readProject(dir);
    expect(cloudCopies).toEqual([{ path: copy, original: `siteorigin/pages/${home}.json`, kind: 'page' }]);
    expect(Object.keys(opened.pages)).toEqual(Object.keys(state.pages));
    expect(opened.pages[home].title).toBe(state.pages[home].title);
    expect([...raw.keys()]).not.toContain(copy);
    expect(read(dir, copy)).toBe(before);
  });

  it('still stops the open for a page whose id names no page in the folder', async () => {
    const { dir, state, home } = project();
    write(dir, 'siteorigin/pages/stray.json', JSON.stringify({ ...state.pages[home], id: 'gone' }));
    await expect(readProject(dir)).rejects.toThrow('siteorigin/pages/stray.json has a mismatched id "gone".');
  });

  it('still stops the open for a copy that is itself damaged', async () => {
    const { dir, home } = project();
    write(dir, `siteorigin/pages/${home} (conflicted copy).json`, '{"id": "');
    await expect(readProject(dir)).rejects.toThrow();
  });
});

describe('a conflict copy of an entry', () => {
  it.each([
    ['Dropbox', `${ENTRY} (conflicted copy).json`],
    ['OneDrive', `${ENTRY}-LAPTOP.json`],
    ['iCloud', `${ENTRY} 2.json`]
  ])('opens with the original when %s kept a copy', async (_drive, name) => {
    const { dir, state } = project();
    const original = `siteorigin/collections/blog/entries/${ENTRY}.json`;
    const copy = `siteorigin/collections/blog/entries/${name}`;
    write(dir, copy, JSON.stringify({ ...JSON.parse(read(dir, original)), title: 'Edited elsewhere' }));
    const { state: opened } = await readProject(dir);
    expect(opened.collections.blog.entries[ENTRY].title).toBe(state.collections.blog.entries[ENTRY].title);
    expect(Object.keys(opened.collections.blog.entries)).toEqual([ENTRY]);
  });

  it('still stops the open for a file named like no entry and copying none', async () => {
    const { dir } = project();
    write(dir, 'siteorigin/collections/blog/entries/notes.json', '{}');
    await expect(readProject(dir)).rejects.toThrow('is not named like an entry');
  });
});

describe('a conflict copy of a folder', () => {
  it.each([['blog 2'], ['blog (conflicted copy)'], ['blog-laptop']])(
    'opens with the collection when its folder was copied as "%s"',
    async (copyName) => {
      const { dir, state } = project();
      cpSync(join(dir, 'siteorigin/collections/blog'), join(dir, 'siteorigin/collections', copyName), { recursive: true });
      const { state: opened } = await readProject(dir);
      expect(Object.keys(opened.collections)).toEqual(['blog']);
      expect(opened.collections.blog.entries[ENTRY].title).toBe(state.collections.blog.entries[ENTRY].title);
    }
  );

  it.each([[' 2'], [' (conflicted copy)'], ['-LAPTOP']])(
    'opens with the component when its folder was copied with "%s"',
    async (suffix) => {
      const { dir, state, component } = project();
      cpSync(join(dir, 'siteorigin/components', component), join(dir, 'siteorigin/components', component + suffix), { recursive: true });
      const { state: opened } = await readProject(dir);
      expect(Object.keys(opened.components).sort()).toEqual(Object.keys(state.components).sort());
    }
  );
});

describe('what the reader reports', () => {
  it('names each copy and its original, and reads a page named like a copy that holds its own ID as a page', async () => {
    const { dir, state, home, component } = project();
    write(dir, `siteorigin/pages/${home} (conflicted copy).json`, read(dir, `siteorigin/pages/${home}.json`));
    // A page of the author's own whose name only looks like a OneDrive copy: its ID is its name.
    const own = { ...state.pages[home], id: `${home}-LAPTOP`, route: '/laptop', title: 'Laptop' };
    write(dir, `siteorigin/pages/${home}-LAPTOP.json`, JSON.stringify(own));
    write(dir, `siteorigin/collections/blog/entries/${ENTRY} 2.json`, read(dir, `siteorigin/collections/blog/entries/${ENTRY}.json`));
    cpSync(join(dir, 'siteorigin/components', component), join(dir, 'siteorigin/components', `${component} 2`), { recursive: true });
    cpSync(join(dir, 'siteorigin/collections/blog'), join(dir, 'siteorigin/collections/blog (1)'), { recursive: true });
    const { state: opened, cloudCopies } = await readProject(dir);
    expect(opened.pages[`${home}-LAPTOP`]?.title).toBe('Laptop');
    expect(cloudCopies).toHaveLength(4);
    expect(cloudCopies).toEqual(
      expect.arrayContaining([
        { path: `siteorigin/pages/${home} (conflicted copy).json`, original: `siteorigin/pages/${home}.json`, kind: 'page' },
        { path: `siteorigin/components/${component} 2`, original: `siteorigin/components/${component}`, kind: 'component' },
        { path: 'siteorigin/collections/blog (1)', original: 'siteorigin/collections/blog', kind: 'collection' },
        {
          path: `siteorigin/collections/blog/entries/${ENTRY} 2.json`,
          original: `siteorigin/collections/blog/entries/${ENTRY}.json`,
          kind: 'entry'
        }
      ])
    );
  });

  it('takes an entry copy as one of its own collection, even when an entry of another has its ID', async () => {
    const { dir } = project();
    write(dir, 'siteorigin/collections/news/collection.json', JSON.stringify({ schemaVersion: SCHEMA_VERSION, id: 'news', name: 'News' }));
    write(dir, `siteorigin/collections/news/entries/${ENTRY} 2.json`, read(dir, `siteorigin/collections/blog/entries/${ENTRY}.json`));
    const { state, cloudCopies } = await readProject(dir);
    expect(Object.keys(state.collections.news.entries)).toEqual([]);
    expect(cloudCopies).toEqual([
      {
        path: `siteorigin/collections/news/entries/${ENTRY} 2.json`,
        original: `siteorigin/collections/news/entries/${ENTRY}.json`,
        kind: 'entry',
        originalMissing: true
      }
    ]);
  });

  it.each([['gone (conflicted copy).json'], ['gone-LAPTOP.json'], ['gone 2.json']])(
    'still opens once the original of a copy named %s has gone, listing it as such',
    async (name) => {
      const { dir, state, home } = project();
      write(dir, `siteorigin/pages/${name}`, JSON.stringify({ ...state.pages[home], id: 'gone' }));
      expect((await readProject(dir)).cloudCopies).toEqual([
        { path: `siteorigin/pages/${name}`, original: 'siteorigin/pages/gone.json', kind: 'page', originalMissing: true }
      ]);
    }
  );

  it('lists a copied collection folder named like a collection, whatever its entries folder holds', async () => {
    const { dir } = project();
    write(dir, 'siteorigin/collections/blog-laptop/collection.json', read(dir, 'siteorigin/collections/blog/collection.json'));
    // A file where its entries folder would be: never looked into.
    write(dir, 'siteorigin/collections/blog-laptop/entries', 'not a folder');
    const { state, cloudCopies } = await readProject(dir);
    expect(Object.keys(state.collections)).toEqual(['blog']);
    expect(cloudCopies).toEqual([
      { path: 'siteorigin/collections/blog-laptop', original: 'siteorigin/collections/blog', kind: 'collection' }
    ]);
  });

  it('reads no copy from a saved version, which holds only the documents it names', async () => {
    const { dir, home } = project();
    write(dir, `siteorigin/pages/${home} 2.json`, read(dir, `siteorigin/pages/${home}.json`));
    const only = new Map((await readProject(dir)).raw);
    expect((await readProject(dir, { only })).cloudCopies).toEqual([]);
  });
});

describe('settling a copy in Project health', () => {
  const sessions: ProjectSession[] = [];
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  });
  /** A project made and closed, a copy of its home page left beside it, then opened for editing. */
  async function opened(copyName = (id: string) => `${id} (conflicted copy).json`) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-sync-session-')));
    dirs.push(dir);
    const made = await ProjectSession.create(dir, createStarterState('blank', 'Cafe', false));
    const home = made.state.site.homePageId;
    await made.close();
    const original = `siteorigin/pages/${home}.json`;
    const copy = `siteorigin/pages/${copyName(home)}`;
    write(dir, copy, JSON.stringify({ ...JSON.parse(read(dir, original)), title: 'Edited on the laptop' }, null, 2) + '\n');
    const s = await ProjectSession.open(dir, 'test');
    sessions.push(s);
    return { dir, s, home, original, copy };
  }
  /** What the author compared, as Project health sends it back with a choice. */
  const compared = async (s: ProjectSession, copy: string) => (await s.compareCloudCopy(copy)).token;

  it('opens with the original, lists the copy and says so once', async () => {
    const { s, home, original, copy } = await opened();
    expect(s.state.pages[home].title).not.toBe('Edited on the laptop');
    expect(s.cloudCopies).toEqual([{ path: copy, original, kind: 'page' }]);
    expect(s.openNotes).toEqual([expect.stringContaining('A cloud drive kept a second copy of a file')]);
    expect(s.recoveryNotes).toEqual([]);
  });

  it('compares the original as the project holds it with the copy as it is on disk', async () => {
    const { dir, s, original, copy } = await opened();
    const r = await s.compareCloudCopy(copy);
    expect(r).toEqual({
      ok: true,
      original: { state: 'text', text: s.heldDocs.get(original) },
      copy: { state: 'text', text: read(dir, copy) },
      token: expect.stringMatching(/^[0-9a-f]{64}$/)
    });
    expect((await s.compareCloudCopy('siteorigin/pages/nothing.json')).ok).toBe(false);
  });

  it('keeps the original: the project is unchanged and the copy goes, whole, to the recovery folder', async () => {
    const { dir, s, home, copy } = await opened();
    const text = read(dir, copy);
    const before = s.state;
    const revision = s.revision;
    const r = await s.resolveCloudCopy(copy, 'original', await compared(s, copy));
    expect(r).toEqual({
      ok: true,
      saved: 0,
      movedTo: expect.stringMatching(/^\.siteorigin\/recovery\/cloud-copies\/\d+-[0-9a-f]+-.+\(conflicted copy\)\.json$/)
    });
    expect(existsSync(join(dir, copy))).toBe(false);
    expect(read(dir, r.movedTo!)).toBe(text);
    expect(s.state).toBe(before);
    expect(s.revision).toBe(revision);
    expect(s.savedCopies).toEqual([]);
    expect(s.cloudCopies).toEqual([]);
    // Reopened, nothing is listed.
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(again.cloudCopies).toEqual([]);
    expect(again.state.pages[home].title).toBe(before.pages[home].title);
  });

  it.each([
    ['Dropbox', (id: string) => `${id} (conflicted copy).json`],
    ['OneDrive', (id: string) => `${id}-LAPTOP.json`]
  ])(
    'keeps a %s copy: its page is the project’s, as a step Undo takes back, with the original under Saved copies',
    async (_drive, name) => {
      const { dir, s, home, original, copy } = await opened(name);
      const was = read(dir, original);
      const text = read(dir, copy);
      const r = await s.resolveCloudCopy(copy, 'copy', await compared(s, copy));
      expect(r).toEqual({ ok: true, saved: 1, movedTo: expect.stringMatching(/^\.siteorigin\/recovery\/cloud-copies\//) });
      expect(read(dir, r.movedTo!)).toBe(text);
      expect(s.state.pages[home].title).toBe('Edited on the laptop');
      expect(JSON.parse(read(dir, original)).title).toBe('Edited on the laptop');
      expect(existsSync(join(dir, copy))).toBe(false);
      expect(s.cloudCopies).toEqual([]);
      expect(s.savedCopies).toEqual([expect.objectContaining({ path: original, side: 'builder' })]);
      expect(read(dir, s.savedCopies[0].file)).toBe(was);
      expect((await s.undo()).ok).toBe(true);
      expect(read(dir, original)).toBe(was);
    }
  );

  it('refuses a copy that changed since it was compared, changing nothing', async () => {
    const { dir, s, home, copy } = await opened();
    const text = read(dir, copy);
    const expect_ = await compared(s, copy);
    write(dir, copy, text.replace('Edited on the laptop', 'Edited again'));
    // Neither choice is made against versions that changed since they were compared.
    expect(await s.resolveCloudCopy(copy, 'original', expect_)).toMatchObject({ ok: false });
    const r = await s.resolveCloudCopy(copy, 'copy', expect_);
    expect(r).toEqual({ ok: false, message: expect.stringContaining('changed since you compared them') });
    expect(s.state.pages[home].title).not.toBe('Edited again');
    expect(read(dir, copy)).toContain('Edited again');
    expect(s.savedCopies).toEqual([]);
  });

  it('refuses a copy that is no longer a page it can use, keeping both', async () => {
    const { dir, s, home, copy } = await opened();
    write(dir, copy, JSON.stringify({ ...JSON.parse(read(dir, copy)), rootIds: {} }));
    const r = await s.resolveCloudCopy(copy, 'copy');
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/^The copy could not be used, so nothing was changed/);
    expect(s.state.pages[home].title).not.toBe('Edited on the laptop');
    expect(existsSync(join(dir, copy))).toBe(true);
  });

  it('reopens after the page a listed copy was made of is deleted, listing the copy as one of a page no longer there', async () => {
    const { dir, s } = await opened();
    const added = await s.apply({ operations: [{ type: 'page.create', title: 'Menu' }] }, { label: 'Add page' });
    expect(added.ok).toBe(true);
    const menu = Object.values(s.state.pages).find((p) => p.title === 'Menu')!;
    const copy = `siteorigin/pages/${menu.id} 2.json`;
    write(dir, copy, read(dir, `siteorigin/pages/${menu.id}.json`));
    expect((await s.reloadChanged([copy])).ok).toBe(true);
    expect((await s.apply({ operations: [{ type: 'page.remove', pageId: menu.id }] }, { label: 'Delete page' })).ok).toBe(true);
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(again.cloudCopies).toContainEqual({
      path: copy,
      original: `siteorigin/pages/${menu.id}.json`,
      kind: 'page',
      originalMissing: true
    });
    expect(await again.compareCloudCopy(copy)).toMatchObject({ ok: true, original: { state: 'missing' } });
    expect(await again.resolveCloudCopy(copy, 'original')).toMatchObject({ ok: true });
    expect(existsSync(join(dir, copy))).toBe(false);
  });

  it('takes only the copy: an edit made outside the app meanwhile makes it wait, changing nothing', async () => {
    const { dir, s, home, original, copy } = await opened();
    const added = await s.apply({ operations: [{ type: 'page.create', title: 'Menu' }] }, { label: 'Add page' });
    expect(added.ok).toBe(true);
    const menu = Object.values(s.state.pages).find((p) => p.title === 'Menu')!;
    const menuFile = `siteorigin/pages/${menu.id}.json`;
    write(dir, menuFile, read(dir, menuFile).replace('"Menu"', '"Menu edited elsewhere"'));
    const was = read(dir, original);
    const r = await s.resolveCloudCopy(copy, 'copy');
    expect(r.ok).toBe(false);
    expect(s.state.pages[home].title).not.toBe('Edited on the laptop');
    expect(s.state.pages[menu.id].title).toBe('Menu');
    expect(read(dir, original)).toBe(was);
    expect(existsSync(join(dir, copy))).toBe(true);
  });

  it('puts a page back whose original was removed, at the end of the page order', async () => {
    const { dir, s } = await opened();
    await s.apply({ operations: [{ type: 'page.create', title: 'Menu' }] }, { label: 'Add page' });
    const menu = Object.values(s.state.pages).find((p) => p.title === 'Menu')!;
    const copy = `siteorigin/pages/${menu.id} (1).json`;
    write(dir, copy, read(dir, `siteorigin/pages/${menu.id}.json`).replace('"Menu"', '"Menu from the laptop"'));
    await s.reloadChanged([copy]);
    expect((await s.apply({ operations: [{ type: 'page.remove', pageId: menu.id }] }, { label: 'Delete page' })).ok).toBe(true);
    // As the watcher tells of the page's file going: the original of a listed copy, so the folder is read again.
    expect((await s.reloadChanged([`siteorigin/pages/${menu.id}.json`])).ok).toBe(true);
    expect(s.cloudCopies).toContainEqual({ path: copy, original: `siteorigin/pages/${menu.id}.json`, kind: 'page', originalMissing: true });
    const r = await s.resolveCloudCopy(copy, 'copy', await compared(s, copy));
    expect(r, r.message).toMatchObject({ ok: true, saved: 0 });
    expect(s.state.pages[menu.id].title).toBe('Menu from the laptop');
    expect(s.state.site.pageOrder.at(-1)).toBe(menu.id);
  });

  it('reopens after the page a OneDrive copy was made of is deleted, the copy listed as one of a page no longer there', async () => {
    const { dir, s } = await opened();
    await s.apply({ operations: [{ type: 'page.create', title: 'Menu' }] }, { label: 'Add page' });
    const menu = Object.values(s.state.pages).find((p) => p.title === 'Menu')!;
    const copy = `siteorigin/pages/${menu.id}-LAPTOP.json`;
    write(dir, copy, read(dir, `siteorigin/pages/${menu.id}.json`));
    await s.reloadChanged([copy]);
    expect((await s.apply({ operations: [{ type: 'page.remove', pageId: menu.id }] }, { label: 'Delete page' })).ok).toBe(true);
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(again.cloudCopies).toContainEqual({
      path: copy,
      original: `siteorigin/pages/${menu.id}.json`,
      kind: 'page',
      originalMissing: true
    });
  });

  it('keeps a copied collection whole: its settings and entries, entries it lacks removed, as one step Undo takes back', async () => {
    const { dir, s } = await opened();
    await s.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'blog' },
          { type: 'entry.create', collectionId: 'blog', entryId: 'en_first', title: 'First', publishedAt: '2026-01-01', draft: false },
          { type: 'entry.create', collectionId: 'blog', entryId: 'en_second', title: 'Second', publishedAt: '2026-01-02', draft: false }
        ]
      },
      { label: 'Blog' }
    );
    cpSync(join(dir, 'siteorigin/collections/blog'), join(dir, 'siteorigin/collections/blog 2'), { recursive: true });
    const first = 'siteorigin/collections/blog 2/entries/en_first.json';
    write(dir, first, read(dir, first).replace('"First"', '"First, from the laptop"'));
    rmSync(join(dir, 'siteorigin/collections/blog 2/entries/en_second.json'));
    // What Windows adds to a folder it shows is no part of the copy.
    write(dir, 'siteorigin/collections/blog 2/desktop.ini', '[.ShellClassInfo]');
    await s.reloadChanged(['siteorigin/collections/blog 2/collection.json']);
    expect(s.cloudCopies).toContainEqual({
      path: 'siteorigin/collections/blog 2',
      original: 'siteorigin/collections/blog',
      kind: 'collection'
    });
    const view = await s.compareCloudCopy('siteorigin/collections/blog 2');
    expect(view.original?.state === 'text' && view.original.text).toContain('── entries/en_second.json ──');
    const r = await s.resolveCloudCopy('siteorigin/collections/blog 2', 'copy', await compared(s, 'siteorigin/collections/blog 2'));
    expect(r, r.message).toMatchObject({ ok: true, saved: 2 });
    expect(Object.keys(s.state.collections.blog.entries)).toEqual(['en_first']);
    expect(s.state.collections.blog.entries.en_first.title).toBe('First, from the laptop');
    expect(existsSync(join(dir, 'siteorigin/collections/blog/entries/en_second.json'))).toBe(false);
    expect(existsSync(join(dir, r.movedTo!, 'entries/en_first.json'))).toBe(true);
    expect((await s.undo()).ok).toBe(true);
    expect(Object.keys(s.state.collections.blog.entries).sort()).toEqual(['en_first', 'en_second']);
  });

  it('checks code a copied component brings as edited code read from disk is, keeping the original when it has problems', async () => {
    const { dir, s } = await opened();
    const id = Object.keys(s.state.components).find((c) => s.state.components[c].kind === 'code' && !s.state.components[c].sourcePath)!;
    const source = s.state.components[id].source;
    const def = JSON.parse(read(dir, `siteorigin/components/${id}/component.json`));
    write(
      dir,
      `siteorigin/components/${id} 2/component.json`,
      JSON.stringify({ ...def, source: '<div>\n  <p>Hello</p>\n  {broken\n</div>\n' })
    );
    await s.reloadChanged([`siteorigin/components/${id} 2/component.json`]);
    expect(s.cloudCopies).toContainEqual({
      path: `siteorigin/components/${id} 2`,
      original: `siteorigin/components/${id}`,
      kind: 'component'
    });
    const r = await s.resolveCloudCopy(`siteorigin/components/${id} 2`, 'copy');
    expect(r).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^The copy was not kept: The edited code for ".+" has problems, so it was not loaded/)
    });
    expect(s.state.components[id].source).toBe(source);
    expect(s.savedCopies).toEqual([]);
    expect(existsSync(join(dir, `siteorigin/components/${id} 2`))).toBe(true);
  });

  it('refuses a copied folder it cannot read whole, never taking its documents as removed', async () => {
    const { dir, s } = await opened();
    await s.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'blog' },
          { type: 'entry.create', collectionId: 'blog', entryId: 'en_first', title: 'First', publishedAt: '2026-01-01', draft: false }
        ]
      },
      { label: 'Blog' }
    );
    for (const [name, entries] of [
      ['blog 2', 'link'],
      ['blog-laptop', 'file']
    ] as const) {
      mkdirSync(join(dir, 'siteorigin/collections', name));
      cpSync(join(dir, 'siteorigin/collections/blog/collection.json'), join(dir, 'siteorigin/collections', name, 'collection.json'));
      if (entries === 'link')
        symlinkSync(join(dir, 'siteorigin/collections/blog/entries'), join(dir, 'siteorigin/collections', name, 'entries'));
      else write(dir, `siteorigin/collections/${name}/entries`, 'not a folder');
      await s.reloadChanged([`siteorigin/collections/${name}/collection.json`]);
      const r = await s.resolveCloudCopy(`siteorigin/collections/${name}`, 'copy');
      expect(r).toMatchObject({ ok: false, message: expect.stringContaining('could not be read whole') });
      expect(Object.keys(s.state.collections.blog.entries)).toEqual(['en_first']);
    }
  });

  it('lists a copy that arrives while the project is open, and drops one deleted outside the app', async () => {
    const { dir, s, original, copy } = await opened((id) => `${id}-LAPTOP.json`);
    rmSync(join(dir, copy));
    expect((await s.reloadChanged([copy])).ok).toBe(true);
    expect(s.cloudCopies).toEqual([]);
    const later = original.replace('.json', ' 2.json');
    write(dir, later, read(dir, original));
    expect((await s.reloadChanged([later])).ok).toBe(true);
    expect(s.cloudCopies).toEqual([{ path: later, original, kind: 'page' }]);
    // Edits go on meanwhile, the copy untouched.
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Renamed' }] }, { label: 'x' })).ok).toBe(true);
    expect(existsSync(join(dir, later))).toBe(true);
  });
});

/** What the second computer changed in each of the project's single documents (#6446). */
const ELSEWHERE: Record<string, (doc: any) => unknown> = {
  site: (d) => ({ ...d, description: 'Described on the laptop' }),
  tokens: (d) => ({ ...d, overrides: { ...d.overrides, 'color.primary': '#123456' } }),
  assets: (d) => ({ ...d, assets: { ...d.assets, as_mill: { ...PICTURE, description: 'A mill at dawn' } } }),
  brief: (d) => ({ ...d, notes: 'Notes from the laptop' }),
  tasks: (d) => ({ ...d, items: [{ ...d.items[0], title: 'Call the printer' }] }),
  handover: (d) => ({ ...d, note: 'Welcome, from the laptop' }),
  authors: (d) => ({ ...d, authors: { ...d.authors, au_sara00: { ...d.authors.au_sara00, name: 'Sara Laptop' } } })
};
const PICTURE = {
  id: 'as_mill',
  name: 'Mill',
  file: 'static/assets/mill-12345678.png',
  mime: 'image/png',
  bytes: 4,
  width: 10,
  height: 10,
  hash: '12345678',
  kind: 'image',
  description: 'A mill'
};

describe('a conflict copy of the site settings or the project’s notes', () => {
  const sessions: ProjectSession[] = [];
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  });
  const path = (id: string, suffix = '') => `siteorigin/${id}${suffix}.json`;
  /** A closed project holding one of each single document, with the file of its one library picture. */
  async function full() {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-sync-single-')));
    dirs.push(dir);
    const state = createStarterState('blank', 'Cafe', false);
    state.assets = { ...state.assets, assets: { ...state.assets.assets, as_mill: PICTURE as never } };
    state.brief = { schemaVersion: SCHEMA_VERSION, description: 'A cafe', notes: 'Notes' };
    state.tasks = { schemaVersion: SCHEMA_VERSION, items: [{ id: 'task_abcd', title: 'Call', done: false } as never] };
    state.handover = { schemaVersion: SCHEMA_VERSION, note: 'Welcome' };
    state.authors = {
      schemaVersion: SCHEMA_VERSION,
      authors: { au_sara00: { id: 'au_sara00', name: 'Sara', slug: 'sara', retired: false } as never }
    };
    write(dir, PICTURE.file, 'png');
    await (await ProjectSession.create(dir, state)).close();
    return dir;
  }
  /** The copy of `id` a second computer's change left, as that computer wrote it. */
  const leave = (dir: string, id: string, suffix = ' (1)', change = ELSEWHERE[id]) => {
    write(dir, path(id, suffix), JSON.stringify(change(JSON.parse(read(dir, path(id)))), null, 2) + '\n');
    return path(id, suffix);
  };
  const open = async (dir: string) => {
    const s = await ProjectSession.open(dir, 'test');
    sessions.push(s);
    return s;
  };
  const keep = async (s: ProjectSession, copy: string) => s.resolveCloudCopy(copy, 'copy', (await s.compareCloudCopy(copy)).token);

  it.each([[' 2'], [' (1)'], ['-MOUNTAIN-PC'], ['-Saras-MacBook'], [" (Sara's conflicted copy 2026-12-09)"]])(
    'opens with the originals and lists a copy of each named with "%s"',
    async (suffix) => {
      const dir = await full();
      const before = new Map<string, string>();
      for (const id of Object.keys(ELSEWHERE)) {
        const copy = leave(dir, id, suffix);
        for (const p of [copy, path(id)]) before.set(p, read(dir, p));
      }
      const s = await open(dir);
      expect(s.cloudCopies).toHaveLength(7);
      expect(s.cloudCopies).toEqual(
        expect.arrayContaining(Object.keys(ELSEWHERE).map((id) => ({ path: path(id, suffix), original: path(id), kind: 'document' })))
      );
      expect(s.openNotes).toEqual([expect.stringContaining('second copies of 7 files')]);
      expect(s.state.brief?.notes).toBe('Notes');
      expect(s.state.handover?.note).toBe('Welcome');
      for (const [p, text] of before) expect(read(dir, p), p).toBe(text);
    }
  );

  it('passes over a file that is no such copy, never stopping the open', async () => {
    const dir = await full();
    const site = read(dir, path('site'));
    const changed = JSON.stringify(ELSEWHERE.site(JSON.parse(site)));
    // Files of the author's own, whatever they hold.
    for (const name of ['site-backup', 'site-old-2', 'site copy', 'my site (1)', 'sitemap (1)', 'site 1', 'theme-lock (1)'])
      write(dir, path(name), changed);
    // The same as the original, its fields in another order.
    write(dir, path('site', ' 2'), JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(site)).reverse())));
    // Damaged, of another format, another document, one that holds nothing, a folder and a link.
    write(dir, path('site', ' 3'), changed.slice(0, 40));
    write(dir, path('site', ' 4'), JSON.stringify({ ...JSON.parse(changed), schemaVersion: SCHEMA_VERSION + 1 }));
    write(dir, path('site', ' 5'), changed.replace(/\}$/, `,"deep":${'['.repeat(20000)}${']'.repeat(20000)}}`));
    write(dir, path('tokens', ' 2'), changed);
    write(dir, path('assets', ' 2'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, assets: { as_x: 'x' } }));
    write(dir, path('brief', ' 2'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, description: '', notes: ' ' }));
    write(dir, path('tasks', ' 2'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, items: [] }));
    mkdirSync(join(dir, path('handover', ' 2')));
    write(dir, 'elsewhere.json', JSON.stringify({ schemaVersion: SCHEMA_VERSION, note: 'Elsewhere' }));
    symlinkSync(join(dir, 'elsewhere.json'), join(dir, path('handover', ' 3')));
    expect((await readProject(dir)).cloudCopies).toEqual([]);
    expect((await readProject(dir, { only: (await readProject(dir)).raw })).cloudCopies).toEqual([]);
    expect((await open(dir)).openNotes).toEqual([]);
  });

  it.each(Object.keys(ELSEWHERE))('keeps the copy of %s as a step Undo takes back, with the original under Saved copies', async (id) => {
    const dir = await full();
    const was = read(dir, path(id));
    const copy = leave(dir, id);
    const text = read(dir, copy);
    const s = await open(dir);
    const r = await keep(s, copy);
    expect(r, r.message).toMatchObject({ ok: true, saved: 1 });
    expect(JSON.parse(read(dir, path(id)))).toEqual(JSON.parse(text));
    expect(read(dir, r.movedTo!)).toBe(text);
    expect(existsSync(join(dir, copy))).toBe(false);
    expect(s.cloudCopies).toEqual([]);
    expect(read(dir, s.savedCopies[0].file)).toBe(was);
    expect((await s.undo()).ok).toBe(true);
    expect(read(dir, path(id))).toBe(was);
  });

  it('keeps the original: the project is unchanged and the copy goes to the recovery folder', async () => {
    const dir = await full();
    const copy = leave(dir, 'brief');
    const text = read(dir, copy);
    const s = await open(dir);
    const r = await s.resolveCloudCopy(copy, 'original');
    expect(read(dir, r.movedTo!)).toBe(text);
    expect(s.state.brief?.notes).toBe('Notes');
    expect(s.cloudCopies).toEqual([]);
  });

  it('puts back notes the project no longer has', async () => {
    const dir = await full();
    const copy = leave(dir, 'brief');
    rmSync(join(dir, path('brief')));
    const s = await open(dir);
    expect(s.cloudCopies).toEqual([{ path: copy, original: path('brief'), kind: 'document', originalMissing: true }]);
    expect(await s.compareCloudCopy(copy)).toMatchObject({ ok: true, original: { state: 'missing' } });
    expect(await keep(s, copy)).toMatchObject({ ok: true, saved: 0 });
    expect(s.state.brief?.notes).toBe('Notes from the laptop');
  });

  it('lists a copy that arrives while the project is open', async () => {
    const dir = await full();
    const s = await open(dir);
    expect(s.cloudCopies).toEqual([]);
    const copy = leave(dir, 'tasks');
    expect((await s.reloadChanged([copy])).ok).toBe(true);
    expect(s.cloudCopies).toEqual([{ path: copy, original: path('tasks'), kind: 'document' }]);
  });

  it('keeps the site settings’ copy with the pages that are here, and names the project as the copy does', async () => {
    const dir = await full();
    const first = await ProjectSession.open(dir, 'test');
    const old = JSON.parse(read(dir, path('site')));
    expect((await first.apply({ operations: [{ type: 'page.create', title: 'Menu' }] }, { label: 'Add page' })).ok).toBe(true);
    await first.close();
    // The laptop never knew of Menu.
    const copy = path('site', ' (1)');
    write(dir, copy, JSON.stringify({ ...old, name: 'Harbour Cafe' }));
    const s = await open(dir);
    const order = s.state.site.pageOrder;
    const r = await keep(s, copy);
    expect(r, r.message).toMatchObject({ ok: true });
    expect(s.state.site.pageOrder).toEqual(order);
    expect(s.state.site.name).toBe('Harbour Cafe');
    expect(s.state.manifest.name).toBe('Harbour Cafe');
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.manifest.name).toBe('Cafe');
  });

  it('brings in the page a site settings copy lists once its file is here, though the original kept it out', async () => {
    const dir = await full();
    const s = await open(dir);
    const home = s.state.pages[s.state.site.homePageId];
    const menu = { ...home, id: 'pg_menu', title: 'Menu', route: '/menu/' };
    write(dir, 'siteorigin/pages/pg_menu.json', JSON.stringify(menu, null, 2) + '\n');
    const copy = leave(dir, 'site', ' (1)', (d) => ({ ...d, pageOrder: ['pg_menu', ...d.pageOrder] }));
    expect((await s.reloadChanged(['siteorigin/pages/pg_menu.json', copy])).ok).toBe(false);
    const r = await keep(s, copy);
    expect(r, r.message).toMatchObject({ ok: true });
    expect(s.state.site.pageOrder).toEqual(['pg_menu', home.id]);
    expect(s.state.pages.pg_menu.title).toBe('Menu');
  });

  it('keeps the welcome note’s words alone: where the site is published stays as the project records it', async () => {
    const dir = await full();
    const published = { provider: 'netlify', kind: 'site', siteName: 'harbour' };
    write(dir, path('handover'), JSON.stringify({ ...JSON.parse(read(dir, path('handover'))), published }, null, 2) + '\n');
    // A copy that differs in that record alone has nothing of the author's to recover.
    write(dir, path('handover', ' 2'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, note: 'Welcome' }));
    const theirs = { ...published, siteName: 'another' };
    const copy = leave(dir, 'handover', ' (1)', (d) => ({ ...d, note: 'Hello', published: theirs }));
    // The note cleared on the other computer, its record kept.
    const cleared = leave(dir, 'handover', ' 3', (d) => ({ ...d, note: '', published: theirs }));
    const s = await open(dir);
    expect(s.cloudCopies.map((c) => c.path)).toEqual([copy, cleared]);
    expect((await keep(s, copy)).ok).toBe(true);
    expect(s.state.handover).toEqual({ schemaVersion: SCHEMA_VERSION, note: 'Hello', published });
    expect((await keep(s, cleared)).ok).toBe(true);
    expect(s.state.handover).toEqual({ schemaVersion: SCHEMA_VERSION, note: '', published });
  });

  it('keeps an author’s published archive address working when the copy has another slug', async () => {
    const dir = await full();
    const first = await ProjectSession.open(dir, 'test');
    const blog = await first.apply(
      {
        operations: [
          { type: 'collection.create', collectionId: 'blog' },
          {
            type: 'entry.create',
            collectionId: 'blog',
            entryId: ENTRY,
            title: 'Hello',
            publishedAt: '2026-01-01',
            draft: false,
            authors: [{ authorId: 'au_sara00' }]
          }
        ]
      } as never,
      { label: 'Blog' }
    );
    expect(blog.ok, JSON.stringify(blog)).toBe(true);
    const at = '/blog/author/sara/';
    await first.close();
    const published = {
      schemaVersion: SCHEMA_VERSION,
      pages: {},
      entries: {},
      archives: { [at]: 'blog' },
      archiveAuthors: { [at]: 'au_sara00' }
    };
    write(dir, path('published'), JSON.stringify(published, null, 2) + '\n');
    const copy = leave(dir, 'authors', ' (1)', (d) => ({ ...d, authors: { au_sara00: { ...d.authors.au_sara00, slug: 'sara-b' } } }));
    const s = await open(dir);
    const r = await keep(s, copy);
    expect(r, r.message).toMatchObject({ ok: true });
    expect(s.state.site.redirects).toContainEqual({ from: at, to: '/blog/author/sara-b/', archiveOf: 'blog' });
  });

  it('refuses a copy the rest of the project cannot take, keeping both', async () => {
    const dir = await full();
    const first = await ProjectSession.open(dir, 'test');
    const shown = await first.apply(
      {
        operations: [
          { type: 'site.update', favicon: 'as_mill' },
          { type: 'collection.create', collectionId: 'blog' },
          {
            type: 'entry.create',
            collectionId: 'blog',
            entryId: ENTRY,
            title: 'Hello',
            publishedAt: '2026-01-01',
            draft: false,
            authors: [{ authorId: 'au_sara00' }]
          }
        ]
      } as never,
      { label: 'Use it' }
    );
    expect(shown.ok, JSON.stringify(shown)).toBe(true);
    await first.close();
    const cases: Array<[string, (d: any) => unknown, RegExp]> = [
      ['site', (d) => ({ ...d, themeId: 'another' }), /made with another theme/],
      // Its file may still be on its way.
      ['site', (d) => ({ ...d, pageOrder: [...d.pageOrder, 'menu'] }), /lists a page that is not in the project folder/],
      ['assets', (d) => ({ ...d, assets: {} }), /does not have “Mill”, which the site uses/],
      [
        'assets',
        (d) => ({ ...d, assets: { as_mill: { ...d.assets.as_mill, file: 'static/assets/new-87654321.png' } } }),
        /The file of “Mill”, which the site uses, is not in the project folder/
      ],
      [
        'authors',
        (d) => ({ ...d, authors: { au_greg00: { ...d.authors.au_sara00, id: 'au_greg00', slug: 'greg' } } }),
        /Sara is still credited by “Hello”/
      ]
    ];
    for (const [id, change, why] of cases) {
      const copy = leave(dir, id, ' (1)', change);
      const was = read(dir, path(id));
      const s = await open(dir);
      const r = await keep(s, copy);
      expect(r).toMatchObject({ ok: false, message: expect.stringMatching(why) });
      expect(read(dir, path(id))).toBe(was);
      expect(existsSync(join(dir, copy))).toBe(true);
      expect(s.savedCopies).toEqual([]);
      await s.close();
      rmSync(join(dir, copy));
    }
  });

  it('keeps words but no design in Content mode', async () => {
    const dir = await full();
    const manifest = JSON.parse(read(dir, 'siteorigin.project.json'));
    write(dir, 'siteorigin.project.json', JSON.stringify({ ...manifest, editingMode: 'content' }, null, 2) + '\n');
    for (const id of Object.keys(ELSEWHERE)) leave(dir, id);
    const other = leave(dir, 'assets', ' 2', (d) => ({ ...d, assets: { as_mill: { ...d.assets.as_mill, hash: '87654321' } } }));
    const s = await open(dir);
    for (const copy of [path('site', ' (1)'), path('tokens', ' (1)'), other])
      expect(await keep(s, copy), copy).toMatchObject({ ok: false, message: expect.stringContaining('unlock design editing') });
    for (const id of ['assets', 'brief', 'tasks', 'handover', 'authors']) {
      const r = await keep(s, path(id, ' (1)'));
      expect(r, `${id} ${r.message}`).toMatchObject({ ok: true });
    }
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.authors?.authors.au_sara00.name).toBe('Sara');
  });
});

describe('naming a copy in Project health', () => {
  it('names it by what its original holds, or as gone when the original is', () => {
    const { state, home, component } = project();
    expect(cloudCopySubject(state, { path: 'x', original: `siteorigin/pages/${home}.json`, kind: 'page' })).toBe(
      `${state.pages[home].title} page`
    );
    expect(cloudCopySubject(state, { path: 'x', original: `siteorigin/components/${component}`, kind: 'component' })).toBe(
      `${state.components[component].name} component`
    );
    expect(cloudCopySubject(state, { path: 'x', original: 'siteorigin/collections/blog', kind: 'collection' })).toBe(
      `${state.collections.blog.settings.name} collection`
    );
    expect(cloudCopySubject(state, { path: 'x', original: `siteorigin/collections/blog/entries/${ENTRY}.json`, kind: 'entry' })).toBe(
      `“Hello” in ${state.collections.blog.settings.name}`
    );
    expect(cloudCopySubject(state, { path: 'x', original: 'siteorigin/pages/gone.json', kind: 'page', originalMissing: true })).toBe(
      'Page no longer in the project'
    );
    const single = (id: string, originalMissing?: true) =>
      cloudCopySubject(state, { path: 'x', original: `siteorigin/${id}.json`, kind: 'document', originalMissing });
    expect(['site', 'tokens', 'assets', 'brief', 'tasks', 'handover', 'authors'].map((id) => single(id))).toEqual([
      'Site settings',
      'Site styles',
      'Asset library',
      'Project brief',
      'Project tasks',
      'Welcome note',
      'Author directory'
    ]);
    expect(single('brief', true)).toBe('Project brief');
  });
});

describe('publishing beside a copy', () => {
  it('tells the files of a copy from the project’s documents, as the reader does', async () => {
    const doc = (id: string, extra: object = {}) => JSON.stringify({ schemaVersion: SCHEMA_VERSION, id, ...extra });
    const files: Record<string, string> = {
      'siteorigin/pages/home-LAPTOP.json': doc('home'),
      'siteorigin/pages/away-LAPTOP.json': doc('away-LAPTOP'),
      'siteorigin/pages/broken-LAPTOP.json': '{"id":',
      'siteorigin/pages/old-LAPTOP.json': JSON.stringify({ id: 'old' }),
      'siteorigin/components/hero-LAPTOP/component.json': doc('hero'),
      'siteorigin/collections/blog-laptop/collection.json': doc('blog'),
      'siteorigin/collections/constructor-laptop/collection.json': doc('constructor'),
      'siteorigin/collections/news/collection.json': doc('news')
    };
    const copy = (p: string) => isCloudCopyDocument(p, async (at) => files[at] ?? null);
    expect(await copy('siteorigin/pages/home-LAPTOP.json')).toBe(true);
    expect(await copy('siteorigin/components/hero-LAPTOP/component.json')).toBe(true);
    expect(await copy('siteorigin/collections/blog-laptop/collection.json')).toBe(true);
    expect(await copy('siteorigin/collections/blog-laptop/entries/en_abc123.json')).toBe(true);
    expect(await copy('siteorigin/pages/away-LAPTOP.json')).toBe(false);
    expect(await copy('siteorigin/pages/broken-LAPTOP.json')).toBe(false);
    // What the reader would refuse is no copy: a document of no format, or one whose ID no document can have.
    expect(await copy('siteorigin/pages/old-LAPTOP.json')).toBe(false);
    expect(await copy('siteorigin/collections/constructor-laptop/collection.json')).toBe(false);
    expect(await copy('siteorigin/collections/news/entries/en_abc123.json')).toBe(false);
    expect(await copy('siteorigin/site.json')).toBe(false);
  });
});
