/**
 * Opening a project checks each folder on the way to its documents once per pass (#4399): the format scan, the check of
 * its texts and the read each look at `siteorigin/collections/<id>/entries` once (and once more as the pass ends), not
 * once per entry, while every document's own file is still looked at on its own, so a link in place of a file or a
 * folder is refused as ever, including one swapped in part way through a pass.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { SCHEMA_VERSION } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import type { EditOperation } from '@shared/ops';
import { stampOf } from '../../src/main/project/stable-read';
import { ProjectSession } from '../../src/main/project/session';

/** Every path looked at by lstatSync, and by an async stat, while recording, as given. */
const { looked, listed, statted, watch, hooks } = vi.hoisted(() => ({
  looked: [] as string[],
  listed: [] as string[],
  statted: [] as string[],
  watch: { on: false },
  /** Called once just after the next look at the path `at`, then dropped. */
  hooks: { after: null as { at: string; run: () => void } | null }
}));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const lstatSync = ((path: unknown, ...rest: unknown[]) => {
    if (watch.on) looked.push(String(path));
    const out = (fs.lstatSync as (...a: unknown[]) => unknown)(path, ...rest);
    const hook = hooks.after;
    if (hook && String(path) === hook.at) {
      hooks.after = null;
      hook.run();
    }
    return out;
  }) as typeof fs.lstatSync;
  const stat = ((path: unknown, ...rest: unknown[]) => {
    if (watch.on) statted.push(String(path));
    return (fs.promises.stat as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.promises.stat;
  const readdirSync = ((path: unknown, ...rest: unknown[]) => {
    if (watch.on) listed.push(String(path));
    return (fs.readdirSync as (...a: unknown[]) => unknown)(path, ...rest);
  }) as typeof fs.readdirSync;
  const promises = { ...fs.promises, stat };
  return { ...fs, default: { ...fs, lstatSync, readdirSync, promises }, lstatSync, readdirSync, promises };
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
  statted.length = 0;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ENTRIES = 24;
const entryId = (i: number) => `en_post${String(i).padStart(2, '0')}`;
const ENTRY_DIR = 'siteorigin/collections/posts/entries';
const entryPath = (i: number) => `${ENTRY_DIR}/${entryId(i)}.json`;
/** Each folder is looked at once to check the paths below it, and once more as the pass ends (FolderPass.stillOwn). */
const LOOKS_PER_FOLDER = 2;
const FOLDERS = ['siteorigin', 'siteorigin/collections', 'siteorigin/collections/posts', ENTRY_DIR];

const tempDir = (prefix: string) => {
  const made = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(made);
  return realpathSync(made);
};

/** A project with one collection of `ENTRIES` entries (and `more` collections of one entry each), closed again. */
async function makeProject(more = 0): Promise<string> {
  const dir = tempDir('so-folder-checks-');
  const ops: EditOperation[] = [
    { type: 'collection.create', collectionId: 'posts' },
    ...Array.from({ length: ENTRIES }, (_, i) => ({
      type: 'entry.create' as const,
      collectionId: 'posts',
      entryId: entryId(i),
      title: `Post ${i}`,
      publishedAt: '2026-03-02',
      draft: false
    }))
  ];
  for (let c = 0; c < more; c++)
    ops.push(
      { type: 'collection.create', collectionId: `col${c}` },
      {
        type: 'entry.create',
        collectionId: `col${c}`,
        entryId: `en_col${c}item`,
        title: `Item ${c}`,
        publishedAt: '2026-03-02',
        draft: false
      }
    );
  const { state } = applyOperations(createStarterState('business', 'Folder Checks', false), ops);
  await (await ProjectSession.create(dir, state)).close();
  return dir;
}

/** How many times each project-relative path was looked at while `fn` ran, by lstatSync and by an async stat. */
async function looks(dir: string, fn: () => Promise<unknown>): Promise<{ sync: Map<string, number>; stats: number }> {
  looked.length = 0;
  listed.length = 0;
  statted.length = 0;
  watch.on = true;
  try {
    await fn();
  } finally {
    watch.on = false;
  }
  const sync = new Map<string, number>();
  for (const p of looked) {
    const rel = relative(dir, p).split(sep).join('/');
    if (rel && !rel.startsWith('..')) sync.set(rel, (sync.get(rel) ?? 0) + 1);
  }
  return { sync, stats: statted.filter((p) => !relative(dir, p).startsWith('..')).length };
}

/** Whether every folder was looked at exactly LOOKS_PER_FOLDER times and every entry file exactly once. */
function expectOnePass(seen: Map<string, number>): void {
  expect(Object.fromEntries(FOLDERS.map((f) => [f, seen.get(f)]))).toEqual(Object.fromEntries(FOLDERS.map((f) => [f, LOOKS_PER_FOLDER])));
  const entries = [...seen].filter(([rel]) => rel.startsWith(`${ENTRY_DIR}/`));
  expect(Object.fromEntries(entries)).toEqual(Object.fromEntries(Array.from({ length: ENTRIES }, (_, i) => [entryPath(i), 1])));
}

/** Moves the project's folder `rel` out of it and puts a link to it in its place. */
function swapForLink(dir: string, rel = ENTRY_DIR): void {
  const outside = join(tempDir('so-folder-checks-out-'), 'moved');
  renameSync(join(dir, rel), outside);
  symlinkSync(outside, join(dir, rel), 'dir');
}

/** Swaps the folder `rel` for a link just after the file `after` is looked at, part way through a pass. */
function swapAfter(dir: string, after: string, rel = ENTRY_DIR): () => void {
  hooks.after = { at: join(dir, after), run: () => swapForLink(dir, rel) };
  // Called once the pass is over: the swap was made, and what is there now is a link.
  return () => {
    expect(hooks.after).toBeNull();
    expect(lstatSync(join(dir, rel)).isSymbolicLink()).toBe(true);
  };
}

/** Each file's text with the stamp of its file, as the format scan keeps them. */
function scanned(dir: string, rels: string[]): Map<string, { text: string; stamp: string }> {
  return new Map(
    rels.map((rel) => [rel, { text: readFileSync(join(dir, rel), 'utf8'), stamp: stampOf(statSync(join(dir, rel), { bigint: true })) }])
  );
}
const ALL_ENTRIES = Array.from({ length: ENTRIES }, (_, i) => entryPath(i));
const SITE = 'siteorigin/site.json';
const host = (dir: string, texts: Map<string, { text: string; stamp: string }>) =>
  ({ dir, scanned: texts }) as unknown as Parameters<typeof stillScanned>[0];
const otherFormat = (id: string) => JSON.stringify({ schemaVersion: SCHEMA_VERSION + 1, id });

describe('the folders on the way to the documents (#4399)', () => {
  it('are each looked at once for every few documents the format scan reads together, and every entry file on its own', async () => {
    const dir = await makeProject();
    const { sync } = await looks(dir, () => foreignDocument(dir));
    const documents = [...sync.keys()].filter((rel) => rel.endsWith('.json')).length;
    // The scan reads its documents sixteen at a time, checking each sixteen together first.
    const batches = Math.ceil(documents / 16);
    expect(batches).toBeLessThan(ENTRIES / 4);
    for (const f of FOLDERS) expect(sync.get(f), f).toBeLessThanOrEqual(batches);
    const entries = [...sync].filter(([rel]) => rel.startsWith(`${ENTRY_DIR}/`));
    expect(Object.fromEntries(entries)).toEqual(Object.fromEntries(Array.from({ length: ENTRIES }, (_, i) => [entryPath(i), 1])));
  });

  it('are each looked at one by one by the format scan, however many sit side by side, never by reading their folder', async () => {
    const dir = await makeProject(12);
    const { sync } = await looks(dir, () => foreignDocument(dir));
    expect(listed).toEqual([]);
    const documents = [...sync.keys()].filter((rel) => rel.endsWith('.json')).length;
    for (let c = 0; c < 12; c++)
      expect(sync.get(`siteorigin/collections/col${c}`), `col${c}`).toBeLessThanOrEqual(Math.ceil(documents / 16));
  });

  it('are each looked at once by the read, and every entry file on its own', async () => {
    const dir = await makeProject();
    let entries: string[] = [];
    const { sync } = await looks(dir, async () => {
      entries = Object.keys((await readProject(dir)).state.collections.posts.entries).sort();
    });
    expect(entries).toEqual(Array.from({ length: ENTRIES }, (_, i) => entryId(i)));
    expectOnePass(sync);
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
      const texts = known ? new Map([...scanned(dir, ALL_ENTRIES)].map(([rel, { text }]) => [rel, text])) : undefined;
      const swapped = swapAfter(dir, entryPath(0));
      await expect(readProject(dir, { known: texts }), `known: ${known}`).rejects.toThrow(/through a link/);
      swapped();
    }
  });

  it('refuse a folder learned from its parent’s listing and swapped for a link part way through the read', async () => {
    const dir = await makeProject(10);
    const late = 'siteorigin/collections/col9';
    // Past the eighth collection the folder of collections is read whole: the last is never looked at on its own.
    const { sync } = await looks(dir, () => readProject(dir));
    expect(sync.get(late)).toBe(1);
    const swapped = swapAfter(dir, `${late}/collection.json`, late);
    await expect(readProject(dir)).rejects.toThrow(/through a link/);
    swapped();
  });

  it('let the scan refuse a folder swapped for a link once the documents checked with it are read', async () => {
    const dir = await makeProject();
    // A document of another format among the last entries, read with the next few: by then their folder is a link
    // leading out of the project.
    const zzzz = `${ENTRY_DIR}/en_zzzz.json`;
    writeFileSync(join(dir, zzzz), otherFormat('en_zzzz'));
    const reads: string[] = [];
    const found = await foreignDocument(dir, async (abs, rel) => {
      reads.push(rel);
      const text = readFileSync(abs, 'utf8');
      if (rel === entryPath(0)) swapForLink(dir);
      return text;
    });
    expect(lstatSync(join(dir, ENTRY_DIR)).isSymbolicLink()).toBe(true);
    expect(found).toBeNull();
    expect(reads).toContain(entryPath(0));
    expect(reads).not.toContain(zzzz);
  });

  it('let the scan tell of a document of another format it read before its folder changed', async () => {
    const dir = await makeProject();
    const zzzz = `${ENTRY_DIR}/en_zzzz.json`;
    writeFileSync(join(dir, zzzz), otherFormat('en_zzzz'));
    const found = await foreignDocument(dir, async (abs, rel) => {
      const text = readFileSync(abs, 'utf8');
      if (rel === zzzz) swapForLink(dir);
      return text;
    });
    expect(found).toEqual({ path: zzzz, version: SCHEMA_VERSION + 1 });
  });

  it('still refuse an entry file that is a link, and the scan reads nothing through it', async () => {
    const dir = await makeProject();
    // A document of another format, outside the project, linked in as the last entry: past every folder already found.
    const target = join(tempDir('so-folder-checks-out-'), 'en_zzzz.json');
    writeFileSync(target, otherFormat('en_zzzz'));
    const rel = `${ENTRY_DIR}/en_zzzz.json`;
    symlinkSync(target, join(dir, rel));
    const reads: string[] = [];
    let found: unknown;
    const { sync } = await looks(dir, async () => {
      found = await foreignDocument(dir, async (abs, r) => (reads.push(r), readFileSync(abs, 'utf8')));
    });
    expect(found).toBeNull();
    expect(sync.get(rel)).toBe(1);
    expect(reads).not.toContain(rel);
    await expect(readProject(dir)).rejects.toThrow(/through a link/);
  });

  it('still let the scan find a document of another format inside the project, past a damaged one', async () => {
    const dir = await makeProject();
    const rel = `${ENTRY_DIR}/en_zzzz.json`;
    writeFileSync(join(dir, entryPath(0)), '{ not json');
    writeFileSync(join(dir, rel), otherFormat('en_zzzz'));
    expect(await foreignDocument(dir)).toEqual({ path: rel, version: SCHEMA_VERSION + 1 });
  });

  it('leave a held document over a known text, and a known text over the file', async () => {
    const dir = await makeProject();
    const titled = (i: number, title: string) => JSON.stringify({ ...JSON.parse(readFileSync(join(dir, entryPath(i)), 'utf8')), title });
    const read = await readProject(dir, {
      overlay: new Map([[entryPath(0), titled(0, 'Held')]]),
      known: new Map([
        [entryPath(0), titled(0, 'Known 0')],
        [entryPath(1), titled(1, 'Known 1')]
      ])
    });
    const entries = read.state.collections.posts.entries;
    expect([entries[entryId(0)].title, entries[entryId(1)].title, entries[entryId(2)].title]).toEqual(['Held', 'Known 1', 'Post 2']);
    expect(JSON.parse(read.raw.get(entryPath(1))!).title).toBe('Known 1');
  });
});

describe("the format scan's texts checked again before the read uses them (#4399)", () => {
  it('are kept while their files are as scanned, each folder on the way looked at once and each file stat taken by that look', async () => {
    const dir = await makeProject();
    const texts = scanned(dir, ALL_ENTRIES);
    let kept = new Map<string, string>();
    const { sync, stats } = await looks(dir, async () => (kept = await stillScanned(host(dir, texts))));
    expect(kept).toEqual(new Map([...texts].map(([rel, { text }]) => [rel, text])));
    expectOnePass(sync);
    expect(stats).toBe(0);
  });

  it('drop a file changed since, and keep the rest', async () => {
    const dir = await makeProject();
    const texts = scanned(dir, ALL_ENTRIES);
    const rel = entryPath(3);
    const before = readFileSync(join(dir, rel), 'utf8');
    // The same length, so only the file's stat tells that it changed.
    const after = before.replace('"Post 3"', '"Post Z"');
    expect(after).not.toBe(before);
    expect(after.length).toBe(before.length);
    renameSync(join(dir, rel), join(dir, `${rel}.old`));
    writeFileSync(join(dir, rel), after);
    expect(stampOf(statSync(join(dir, rel), { bigint: true }))).not.toBe(texts.get(rel)!.stamp);
    const kept = await stillScanned(host(dir, texts));
    expect(kept).toEqual(new Map([...texts].filter(([r]) => r !== rel).map(([r, { text }]) => [r, text])));
  });

  it('drop the files below a folder swapped for a link before the check, and keep the rest', async () => {
    const dir = await makeProject();
    const texts = scanned(dir, [SITE, ...ALL_ENTRIES]);
    swapForLink(dir);
    expect(await stillScanned(host(dir, texts))).toEqual(new Map([[SITE, texts.get(SITE)!.text]]));
  });

  it('keep nothing when a folder is swapped for a link part way through the check', async () => {
    const dir = await makeProject();
    const texts = scanned(dir, [SITE, ...ALL_ENTRIES]);
    const swapped = swapAfter(dir, entryPath(0));
    expect((await stillScanned(host(dir, texts))).size).toBe(0);
    swapped();
  });
});
