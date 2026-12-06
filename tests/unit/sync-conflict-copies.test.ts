/**
 * A cloud drive's conflict copy of a project document (#3836). Dropbox, OneDrive, Google Drive and iCloud each keep a
 * second copy of a file two computers changed (`home (conflicted copy).json`, `home-LAPTOP.json`, `home (1).json`,
 * `home 2.json`). The project still opens with the originals, the copies stay where they are, and the open says which
 * copies it found. A document that is damaged, and no copy of another, still stops the open.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { readProject, stateToDocs } from '../../src/main/project/documents';
import { ProjectSession } from '../../src/main/project/session';
import { SCHEMA_VERSION, type ProjectState } from '@shared/types';
import type { CloudCopy } from '@shared/api';

// The renderer's own module, loaded as the renderer's: this test is compiled with the main process's files.
const load = (path: string) => import(/* @vite-ignore */ path);
const { cloudCopySubject } = (await load('../../src/renderer/src/lib/cloud-copies')) as { cloudCopySubject: (state: ProjectState, copy: CloudCopy) => string };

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
    const { state: opened, raw } = await readProject(dir);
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
  it.each([['blog 2'], ['blog (conflicted copy)'], ['blog-laptop']])('opens with the collection when its folder was copied as "%s"', async (copyName) => {
    const { dir, state } = project();
    cpSync(join(dir, 'siteorigin/collections/blog'), join(dir, 'siteorigin/collections', copyName), { recursive: true });
    const { state: opened } = await readProject(dir);
    expect(Object.keys(opened.collections)).toEqual(['blog']);
    expect(opened.collections.blog.entries[ENTRY].title).toBe(state.collections.blog.entries[ENTRY].title);
  });

  it.each([[' 2'], [' (conflicted copy)'], ['-LAPTOP']])('opens with the component when its folder was copied with "%s"', async (suffix) => {
    const { dir, state, component } = project();
    cpSync(join(dir, 'siteorigin/components', component), join(dir, 'siteorigin/components', component + suffix), { recursive: true });
    const { state: opened } = await readProject(dir);
    expect(Object.keys(opened.components).sort()).toEqual(Object.keys(state.components).sort());
  });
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
    expect(cloudCopies).toEqual(expect.arrayContaining([
      { path: `siteorigin/pages/${home} (conflicted copy).json`, original: `siteorigin/pages/${home}.json`, kind: 'page' },
      { path: `siteorigin/components/${component} 2`, original: `siteorigin/components/${component}`, kind: 'component' },
      { path: 'siteorigin/collections/blog (1)', original: 'siteorigin/collections/blog', kind: 'collection' },
      { path: `siteorigin/collections/blog/entries/${ENTRY} 2.json`, original: `siteorigin/collections/blog/entries/${ENTRY}.json`, kind: 'entry' }
    ]));
  });

  it('takes an entry copy as one of its own collection, even when an entry of another has its ID', async () => {
    const { dir } = project();
    write(dir, 'siteorigin/collections/news/collection.json', JSON.stringify({ schemaVersion: SCHEMA_VERSION, id: 'news', name: 'News' }));
    write(dir, `siteorigin/collections/news/entries/${ENTRY} 2.json`, read(dir, `siteorigin/collections/blog/entries/${ENTRY}.json`));
    const { state, cloudCopies } = await readProject(dir);
    expect(Object.keys(state.collections.news.entries)).toEqual([]);
    expect(cloudCopies).toEqual([{ path: `siteorigin/collections/news/entries/${ENTRY} 2.json`, original: `siteorigin/collections/news/entries/${ENTRY}.json`, kind: 'entry', originalMissing: true }]);
  });

  it('still opens once the original of a copy no document could be named like has gone, and not for one a document could', async () => {
    const { dir, state, home } = project();
    const page = { ...state.pages[home], id: 'gone' };
    write(dir, 'siteorigin/pages/gone (conflicted copy).json', JSON.stringify(page));
    expect((await readProject(dir)).cloudCopies).toEqual([{ path: 'siteorigin/pages/gone (conflicted copy).json', original: 'siteorigin/pages/gone.json', kind: 'page', originalMissing: true }]);
    rmSync(join(dir, 'siteorigin/pages/gone (conflicted copy).json'));
    write(dir, 'siteorigin/pages/gone-LAPTOP.json', JSON.stringify(page));
    await expect(readProject(dir)).rejects.toThrow('siteorigin/pages/gone-LAPTOP.json has a mismatched id "gone".');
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
  const digest = (text: string) => createHash('sha256').update(text).digest('hex');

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
    expect(r).toEqual({ ok: true, original: { state: 'text', text: s.heldDocs.get(original) }, copy: { state: 'text', text: read(dir, copy) } });
    expect((await s.compareCloudCopy('siteorigin/pages/nothing.json')).ok).toBe(false);
  });

  it('keeps the original: the project is unchanged and the copy goes, whole, to the recovery folder', async () => {
    const { dir, s, home, copy } = await opened();
    const text = read(dir, copy);
    const before = s.state;
    const r = await s.resolveCloudCopy(copy, 'original', digest(text));
    expect(r).toEqual({ ok: true, movedTo: expect.stringMatching(/^\.siteorigin\/recovery\/cloud-copies\/\d+-[0-9a-f]+-.+\(conflicted copy\)\.json$/) });
    expect(existsSync(join(dir, copy))).toBe(false);
    expect(read(dir, r.movedTo!)).toBe(text);
    expect(s.state).toBe(before);
    expect(s.cloudCopies).toEqual([]);
    // Reopened, nothing is listed.
    await s.close();
    const again = await ProjectSession.open(dir, 'test');
    sessions.push(again);
    expect(again.cloudCopies).toEqual([]);
    expect(again.state.pages[home].title).toBe(before.pages[home].title);
  });

  it.each([['Dropbox', (id: string) => `${id} (conflicted copy).json`], ['OneDrive', (id: string) => `${id}-LAPTOP.json`]])(
    'keeps a %s copy: its page is the project’s, as a step Undo takes back, with the original under Saved copies',
    async (_drive, name) => {
      const { dir, s, home, original, copy } = await opened(name);
      const was = read(dir, original);
      const r = await s.resolveCloudCopy(copy, 'copy', digest(read(dir, copy)));
      expect(r.ok, r.message).toBe(true);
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
    const compared = read(dir, copy);
    write(dir, copy, compared.replace('Edited on the laptop', 'Edited again'));
    const r = await s.resolveCloudCopy(copy, 'copy', digest(compared));
    expect(r).toEqual({ ok: false, message: expect.stringContaining('changed since you compared it') });
    expect(s.state.pages[home].title).not.toBe('Edited again');
    expect(existsSync(join(dir, copy))).toBe(true);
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
    expect(again.cloudCopies).toContainEqual({ path: copy, original: `siteorigin/pages/${menu.id}.json`, kind: 'page', originalMissing: true });
    expect(await again.compareCloudCopy(copy)).toMatchObject({ ok: true, original: { state: 'missing' } });
    expect(await again.resolveCloudCopy(copy, 'original')).toMatchObject({ ok: true });
    expect(existsSync(join(dir, copy))).toBe(false);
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
    expect(cloudCopySubject(state, { path: 'x', original: `siteorigin/pages/${home}.json`, kind: 'page' })).toBe(`${state.pages[home].title} page`);
    expect(cloudCopySubject(state, { path: 'x', original: `siteorigin/components/${component}`, kind: 'component' })).toBe(`${state.components[component].name} component`);
    expect(cloudCopySubject(state, { path: 'x', original: 'siteorigin/collections/blog', kind: 'collection' })).toBe(`${state.collections.blog.settings.name} collection`);
    expect(cloudCopySubject(state, { path: 'x', original: `siteorigin/collections/blog/entries/${ENTRY}.json`, kind: 'entry' })).toBe(`“Hello” in ${state.collections.blog.settings.name}`);
    expect(cloudCopySubject(state, { path: 'x', original: 'siteorigin/pages/gone.json', kind: 'page', originalMissing: true })).toBe('Page no longer in the project');
  });
});
