/**
 * A cloud drive's conflict copy of a project document (#3836). Dropbox, OneDrive, Google Drive and iCloud each keep a
 * second copy of a file two computers changed (`home (conflicted copy).json`, `home-LAPTOP.json`, `home (1).json`,
 * `home 2.json`). The project still opens with the originals, the copies stay where they are, and the open says which
 * copies it found. A document that is damaged, and no copy of another, still stops the open.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import { readProject, stateToDocs } from '../../src/main/project/documents';
import type { ProjectState } from '@shared/types';

const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const ENTRY = 'en_abc123';

/** A project on disk with a page, a component and a collection holding one entry. */
function project(): { dir: string; state: ProjectState; home: string; component: string } {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-sync-copies-')));
  dirs.push(dir);
  const state = createStarterState('blank', 'Cafe', false);
  state.collections.blog = {
    settings: { schemaVersion: state.site.schemaVersion, id: 'blog', name: 'Blog' },
    entries: { [ENTRY]: { schemaVersion: state.site.schemaVersion, id: ENTRY, slug: 'hello', title: 'Hello', publishedAt: '2026-01-01', status: 'published', rootIds: [], nodes: {} } as never }
  };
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
