/**
 * Opening a project checks each folder on the way to its documents once per pass (#4399): the format scan and the read
 * each look at `siteorigin/collections/<id>/entries` once, not once per entry, while every document's own file is
 * still looked at on its own, so a link in place of a file or a folder is refused as ever.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { SCHEMA_VERSION } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

/** Every path looked at by lstatSync while recording, as given. */
const { looked, watch } = vi.hoisted(() => ({ looked: [] as string[], watch: { on: false } }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const lstatSync = ((path: unknown, ...rest: unknown[]) => {
    if (watch.on) looked.push(String(path));
    return (fs.lstatSync as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.lstatSync;
  return { ...fs, default: { ...fs, lstatSync }, lstatSync };
});

// The test setup loads the project's file helpers before this file's mock is in place: loaded again, they look through it.
let foreignDocument: typeof import('../../src/main/project/documents').foreignDocument;
let readProject: typeof import('../../src/main/project/documents').readProject;
beforeAll(async () => {
  vi.resetModules();
  ({ foreignDocument, readProject } = await import('../../src/main/project/documents'));
});

const dirs: string[] = [];
afterEach(() => {
  watch.on = false;
  looked.length = 0;
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const ENTRIES = 24;

/** A project with one collection of `ENTRIES` entries, closed again. */
async function makeProject(): Promise<string> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'so-folder-checks-')));
  dirs.push(dir);
  const { state } = applyOperations(createStarterState('business', 'Folder Checks', false), [
    { type: 'collection.create', collectionId: 'posts' },
    ...Array.from({ length: ENTRIES }, (_, i) => ({
      type: 'entry.create' as const,
      collectionId: 'posts',
      entryId: `en_post${String(i).padStart(2, '0')}`,
      title: `Post ${i}`,
      publishedAt: '2026-03-02',
      draft: false
    }))
  ]);
  await (await ProjectSession.create(dir, state)).close();
  return dir;
}

/** How many times each project-relative path was looked at while `fn` ran. */
async function looks(dir: string, fn: () => Promise<unknown>): Promise<Map<string, number>> {
  looked.length = 0;
  watch.on = true;
  try {
    await fn();
  } finally {
    watch.on = false;
  }
  const out = new Map<string, number>();
  for (const p of looked) {
    const rel = relative(dir, p).split(sep).join('/');
    if (rel && !rel.startsWith('..')) out.set(rel, (out.get(rel) ?? 0) + 1);
  }
  return out;
}

const ENTRY_DIR = 'siteorigin/collections/posts/entries';
const FOLDERS = ['siteorigin', 'siteorigin/collections', 'siteorigin/collections/posts', ENTRY_DIR];
const entryFiles = (seen: Map<string, number>) => [...seen].filter(([rel]) => rel.startsWith(`${ENTRY_DIR}/`));

describe('the folders on the way to the documents (#4399)', () => {
  it('are each looked at once by the format scan, and every entry file on its own', async () => {
    const dir = await makeProject();
    const seen = await looks(dir, () => foreignDocument(dir));
    for (const f of FOLDERS) expect(seen.get(f) ?? 0, f).toBeLessThanOrEqual(1);
    expect(entryFiles(seen)).toHaveLength(ENTRIES);
    expect(entryFiles(seen).filter(([, n]) => n !== 1)).toEqual([]);
  });

  it('are each looked at once by the read, and every entry file on its own', async () => {
    const dir = await makeProject();
    let entries = 0;
    const seen = await looks(dir, async () => {
      entries = Object.keys((await readProject(dir)).state.collections.posts.entries).length;
    });
    expect(entries).toBe(ENTRIES);
    for (const f of FOLDERS) expect(seen.get(f) ?? 0, f).toBeLessThanOrEqual(1);
    expect(entryFiles(seen)).toHaveLength(ENTRIES);
    expect(entryFiles(seen).filter(([, n]) => n !== 1)).toEqual([]);
  });

  it('are looked at again by each pass: a folder swapped for a link after one read is refused by the next', async () => {
    const dir = await makeProject();
    await readProject(dir);
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'so-folder-checks-out-')));
    dirs.push(outside);
    renameSync(join(dir, ENTRY_DIR), join(outside, 'entries'));
    symlinkSync(join(outside, 'entries'), join(dir, ENTRY_DIR), 'dir');
    await expect(readProject(dir)).rejects.toThrow(/through a link/);
  });

  it('still refuses an entry file that is a link, and the scan reads nothing through it', async () => {
    const dir = await makeProject();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), 'so-folder-checks-out-')));
    dirs.push(outside);
    // A document of another format, outside the project, linked in as the last entry: past every folder already found.
    const target = join(outside, 'en_zzzz.json');
    writeFileSync(target, JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, id: 'en_zzzz' }));
    symlinkSync(target, join(dir, ENTRY_DIR, 'en_zzzz.json'));
    expect(await foreignDocument(dir)).toBeNull();
    await expect(readProject(dir)).rejects.toThrow(/through a link/);
  });

  it('still lets the scan find a document of another format inside the project, past the folders it has checked', async () => {
    const dir = await makeProject();
    const rel = `${ENTRY_DIR}/en_zzzz.json`;
    mkdirSync(join(dir, ENTRY_DIR), { recursive: true });
    writeFileSync(join(dir, rel), JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, id: 'en_zzzz' }));
    expect(await foreignDocument(dir)).toEqual({ path: rel, version: SCHEMA_VERSION + 1 });
  });
});
