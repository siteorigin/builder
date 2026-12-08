/**
 * Opening a project checks each folder on the way to its documents once per pass (#4399): the format scan, the check of
 * its texts and the read each look at `siteorigin/collections/<id>/entries` once (and once more as the pass ends), not
 * once per entry, while every document's own file is still looked at on its own, so a link in place of a file or a
 * folder is refused as ever, including one swapped in part way through a pass.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { readFileSync, statSync } from 'node:fs';
import { stampOf } from '../../src/main/project/stable-read';
import { SCHEMA_VERSION } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

/** Every path looked at by lstatSync while recording, as given. */
const { looked, watch, hooks } = vi.hoisted(() => ({
  looked: [] as string[],
  watch: { on: false },
  /** Called once after the next look at a path ending in `at`, then dropped. */
  hooks: { after: null as { at: string; run: () => void } | null }
}));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const lstatSync = ((path: unknown, ...rest: unknown[]) => {
    if (watch.on) looked.push(String(path));
    const out = (fs.lstatSync as (...a: unknown[]) => unknown)(path, ...rest);
    const hook = hooks.after;
    if (hook && String(path).endsWith(hook.at)) {
      hooks.after = null;
      hook.run();
    }
    return out;
  }) as typeof fs.lstatSync;
  return { ...fs, default: { ...fs, lstatSync }, lstatSync };
});

// The test setup loads the project's file helpers before this file's mock is in place: loaded again, they look through it.
let foreignDocument: typeof import('../../src/main/project/documents').foreignDocument;
let readProject: typeof import('../../src/main/project/documents').readProject;
let stillScanned: typeof import('../../src/main/project/session-lock').stillScanned;
beforeAll(async () => {
  vi.resetModules();
  ({ foreignDocument, readProject } = await import('../../src/main/project/documents'));
  ({ stillScanned } = await import('../../src/main/project/session-lock'));
});

const dirs: string[] = [];
afterEach(() => {
  watch.on = false;
  hooks.after = null;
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
const FIRST_ENTRY = `${ENTRY_DIR}/en_post00.json`;

/** Moves the project's entries folder out of it and puts a link to it in its place. */
function swapForLink(dir: string): void {
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'so-folder-checks-out-')));
  dirs.push(outside);
  renameSync(join(dir, ENTRY_DIR), join(outside, 'entries'));
  symlinkSync(join(outside, 'entries'), join(dir, ENTRY_DIR), 'dir');
}

/** Swaps the entries folder for a link just after the first entry file is looked at, part way through a pass. */
const swapAfterFirstEntry = (dir: string) => (hooks.after = { at: FIRST_ENTRY.split('/').join(sep), run: () => swapForLink(dir) });

/** Every entry's text with the stamp of its file, as the format scan keeps them. */
function scannedEntries(dir: string): Map<string, { text: string; stamp: string }> {
  const out = new Map<string, { text: string; stamp: string }>();
  for (let i = 0; i < ENTRIES; i++) {
    const rel = `${ENTRY_DIR}/en_post${String(i).padStart(2, '0')}.json`;
    out.set(rel, { text: readFileSync(join(dir, rel), 'utf8'), stamp: stampOf(statSync(join(dir, rel), { bigint: true })) });
  }
  return out;
}
const host = (dir: string, scanned: Map<string, { text: string; stamp: string }>) =>
  ({ dir, scanned }) as unknown as Parameters<typeof stillScanned>[0];
/** Each folder is looked at once to check the paths below it, and once more as the pass ends (FolderPass.stillOwn). */
const LOOKS_PER_FOLDER = 2;
const FOLDERS = ['siteorigin', 'siteorigin/collections', 'siteorigin/collections/posts', ENTRY_DIR];
const entryFiles = (seen: Map<string, number>) => [...seen].filter(([rel]) => rel.startsWith(`${ENTRY_DIR}/`));

describe('the folders on the way to the documents (#4399)', () => {
  it('are each looked at once by the format scan, and every entry file on its own', async () => {
    const dir = await makeProject();
    const seen = await looks(dir, () => foreignDocument(dir));
    for (const f of FOLDERS) expect(seen.get(f) ?? 0, f).toBeLessThanOrEqual(LOOKS_PER_FOLDER);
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
    for (const f of FOLDERS) expect(seen.get(f) ?? 0, f).toBeLessThanOrEqual(LOOKS_PER_FOLDER);
    expect(entryFiles(seen)).toHaveLength(ENTRIES);
    expect(entryFiles(seen).filter(([, n]) => n !== 1)).toEqual([]);
  });

  it('are looked at again by each pass: a folder swapped for a link after one read is refused by the next', async () => {
    const dir = await makeProject();
    await readProject(dir);
    swapForLink(dir);
    await expect(readProject(dir)).rejects.toThrow(/through a link/);
  });

  it('refuse a folder swapped for a link part way through the read, its files read or known', async () => {
    for (const known of [false, true]) {
      const dir = await makeProject();
      const texts = known ? new Map([...scannedEntries(dir)].map(([rel, { text }]) => [rel, text])) : undefined;
      swapAfterFirstEntry(dir);
      await expect(readProject(dir, { known: texts }), `known: ${known}`).rejects.toThrow(/through a link/);
      expect(hooks.after, `known: ${known}`).toBeNull();
    }
  });

  it('let the scan find nothing through a folder swapped for a link part way through it', async () => {
    const dir = await makeProject();
    // A document of another format among the entries: once their folder is a link, it is outside the project.
    writeFileSync(join(dir, ENTRY_DIR, 'en_zzzz.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, id: 'en_zzzz' }));
    swapAfterFirstEntry(dir);
    expect(await foreignDocument(dir)).toBeNull();
    expect(hooks.after).toBeNull();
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

describe('the format scan\'s texts checked again before the read uses them (#4399)', () => {
  it('are kept while their files are as scanned, each folder on the way looked at once', async () => {
    const dir = await makeProject();
    const scanned = scannedEntries(dir);
    let kept = new Map<string, string>();
    const seen = await looks(dir, async () => (kept = await stillScanned(host(dir, scanned))));
    expect([...kept.keys()].sort()).toEqual([...scanned.keys()].sort());
    for (const f of FOLDERS) expect(seen.get(f) ?? 0, f).toBeLessThanOrEqual(LOOKS_PER_FOLDER);
    expect(entryFiles(seen).filter(([, n]) => n !== 1)).toEqual([]);
  });

  it('drop a file changed since, and keep the rest', async () => {
    const dir = await makeProject();
    const scanned = scannedEntries(dir);
    const rel = `${ENTRY_DIR}/en_post03.json`;
    writeFileSync(join(dir, rel), readFileSync(join(dir, rel), 'utf8') + ' ');
    const kept = await stillScanned(host(dir, scanned));
    expect(kept.has(rel)).toBe(false);
    expect(kept.size).toBe(ENTRIES - 1);
  });

  it('drop every file below a folder swapped for a link, before the check or part way through it', async () => {
    const dir = await makeProject();
    const before = scannedEntries(dir);
    swapForLink(dir);
    expect((await stillScanned(host(dir, before))).size).toBe(0);
    const other = await makeProject();
    const during = scannedEntries(other);
    swapAfterFirstEntry(other);
    expect((await stillScanned(host(other, during))).size).toBe(0);
    expect(hooks.after).toBeNull();
  });
});
