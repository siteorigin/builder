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
