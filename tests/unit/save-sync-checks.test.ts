/**
 * A save never asks the disk whether a history version or a preview variant is there with a synchronous call (#4295):
 * those block the main process for every document a change names. It looks for them together, asynchronously, and
 * still stores each version a change names exactly once, keeps the ones already stored, and drops a variant only
 * while it is there.
 */
import { cpSync, mkdtempSync, promises as fsp, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const probes = vi.hoisted(() => ({ paths: [] as string[] }));
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  const existsSync = ((path: import('node:fs').PathLike) => {
    probes.paths.push(String(path));
    return fs.existsSync(path);
  }) as typeof fs.existsSync;
  return { ...fs, default: { ...fs, existsSync }, existsSync };
});

const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { sha } = await import('../../src/main/project/fsutil');
type EditOperation = import('@shared/ops').EditOperation;

type Session = InstanceType<typeof ProjectSession>;
const dirs: string[] = [];
const sessions: Session[] = [];
beforeEach(() => {
  probes.paths.length = 0;
});
afterEach(async () => {
  for (const s of sessions.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-save-sync-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Sync Checks', false));
  sessions.push(s);
  // No sweep a save made due runs on its own while a test looks: a test asks for the one it wants.
  (s as unknown as { sweepDelayMs: number }).sweepDelayMs = 3_600_000;
  return { dir, s };
}

const blobDir = (dir: string) => join(dir, '.siteorigin', 'history', 'blobs');
const blobFile = (dir: string, h: string) => join(blobDir(dir), `${h}.json`);
const pagePath = (id: string) => `siteorigin/pages/${id}.json`;
/** Make the session's next call of `method` fail as a full disk does, once. */
function failOnce(s: Session, method: string) {
  const session = s as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const original = session[method].bind(s);
  session[method] = async () => {
    session[method] = original;
    throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
  };
}
/** The synchronous looks at history versions and preview variants since the test started. */
/** Whether `p` is there, looked at with the real file system (existsSync is the one being watched). */
const probe = (p: string) =>
  ((): boolean => {
    try {
      statSync(p);
      return true;
    } catch {
      return false;
    }
  })();
/** Record every history version a save looks for (path), calling `hit` once a look finds one stored. */
function lookingAtVersions(dir: string, hit?: (path: string) => void) {
  const stat = fsp.stat.bind(fsp) as (...a: unknown[]) => Promise<import('node:fs').Stats>;
  const looked: string[] = [];
  const spy = vi.spyOn(fsp, 'stat').mockImplementation(((path: string, ...rest: unknown[]) => {
    const p = String(path);
    if (!p.startsWith(blobDir(dir))) return stat(path, ...rest);
    looked.push(p);
    return stat(path, ...rest).then((st) => {
      if (st.isFile()) hit?.(p);
      return st;
    });
  }) as typeof fsp.stat);
  return { looked, restore: () => spy.mockRestore() };
}
const syncProbes = () =>
  probes.paths.filter((p) => p.includes(`history${sep}blobs`) || p.includes(['.siteorigin', 'cache', 'dev'].join(sep)));

describe('a save looks for history versions without blocking (#4295)', () => {
  it('stores each version a change names, never asking with existsSync, and keeps those already stored', async () => {
    const { dir, s } = await make();
    const home = s.state.site.pageOrder[0];
    const title = s.state.pages[home].title;
    const page = () => readFileSync(join(dir, pagePath(home)), 'utf8');
    const original = page();
    const rename = async (to: string, label: string) =>
      expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, title: to }] }, { label })).ok).toBe(true);
    await rename('First', 'First');
    const first = page();
    // Both versions the step names are stored, under their hashes.
    for (const v of [original, first]) expect(readFileSync(blobFile(dir, sha(v)), 'utf8')).toBe(v);
    const files = () => [original, first].map((v) => statSync(blobFile(dir, sha(v))).ino);
    const stored = files();
    // Putting the title back names both versions again: each already stored, so neither is written again (a version
    // is written by replacing its file, which would give it another inode).
    await rename(title, 'Back');
    expect(page()).toBe(original);
    expect(files()).toEqual(stored);
    // Undo and Redo find every version.
    expect((await s.undo()).ok).toBe(true);
    expect(page()).toBe(first);
    expect((await s.undo()).ok).toBe(true);
    expect(page()).toBe(original);
    expect((await s.redo()).ok).toBe(true);
    expect(page()).toBe(first);
    expect(syncProbes()).toEqual([]);
  });

  it('looks for each version a batch saved as steps names once, however many times its steps name it', async () => {
    const { dir, s } = await make();
    const blog: EditOperation[] = [
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', entryId: 'en_spring', title: 'Spring', publishedAt: '2027-03-02', body: ['Zero'] }
    ];
    expect((await s.apply({ operations: blog }, { label: 'Start the blog' })).ok).toBe(true);
    const text = (body: string[]): EditOperation => ({ type: 'entry.update', collectionId: 'posts', entryId: 'en_spring', body });
    const file = join(dir, 'siteorigin', 'collections', 'posts', 'entries', 'en_spring.json');
    const zero = readFileSync(file, 'utf8');
    // Zero to One to Two: One is the first step's after and the second's before; Zero and Two are each named by the
    // step and by the change as a whole.
    const { looked, restore } = lookingAtVersions(dir);
    try {
      expect(
        (
          await s.apply(
            { operations: [text(['One']), text(['Two'])], expectedRevision: s.revision },
            { label: 'Edit post text', steps: ['k1', 'k2'] }
          )
        ).ok
      ).toBe(true);
    } finally {
      restore();
    }
    const two = readFileSync(file, 'utf8');
    expect((await s.undo()).ok).toBe(true);
    const one = readFileSync(file, 'utf8');
    expect(new Set([zero, one, two]).size).toBe(3);
    expect(looked.sort()).toEqual([zero, one, two].map((v) => blobFile(dir, sha(v))).sort());
    for (const v of [zero, one, two]) expect(readFileSync(blobFile(dir, sha(v)), 'utf8')).toBe(v);
    expect(syncProbes()).toEqual([]);
  });

  it('carries exactly the versions not stored yet in its journal, so a save stopped part way is finished on reopening', async () => {
    const { dir, s } = await make();
    const [home, about] = s.state.site.pageOrder;
    const file = (root: string, id: string) => join(root, pagePath(id));
    const aboutTitle = s.state.pages[about].title;
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, title: 'Pre' }] }, { label: 'Pre' })).ok).toBe(true);
    // Stored by the step before: the home page as it is now, and as it was.
    const homePre = readFileSync(file(dir, home), 'utf8');
    const aboutBefore = readFileSync(file(dir, about), 'utf8');
    expect(readFileSync(blobFile(dir, sha(homePre)), 'utf8')).toBe(homePre);
    expect(() => statSync(blobFile(dir, sha(aboutBefore)))).toThrow(/ENOENT/);
    // Its History and revision, and the versions not stored yet, cannot be written once the documents are in place.
    failOnce(s, 'finishSave');
    await expect(
      s.apply(
        {
          operations: [
            { type: 'page.update', pageId: home, title: 'Batch home' },
            { type: 'page.update', pageId: about, title: 'Batch about' }
          ]
        },
        { label: 'Batch' }
      )
    ).rejects.toThrow(/ENOSPC/);
    expect(syncProbes()).toEqual([]);
    const homeBatch = readFileSync(file(dir, home), 'utf8');
    const aboutBatch = readFileSync(file(dir, about), 'utf8');
    // The journal carries each version it names that was not stored, and nothing else: not the one already stored.
    const journal = JSON.parse(readFileSync(join(dir, '.siteorigin', 'journal.json'), 'utf8')) as {
      writes: Array<{ path: string; blob: string; before: string | null }>;
      versions?: Record<string, string>;
    };
    expect(journal.writes.map((w) => [w.path, w.before, w.blob]).sort()).toEqual(
      [
        [pagePath(home), sha(homePre), sha(homeBatch)],
        [pagePath(about), sha(aboutBefore), sha(aboutBatch)]
      ].sort()
    );
    expect(journal.versions).toEqual(Object.fromEntries([aboutBefore, homeBatch, aboutBatch].map((v) => [sha(v), v])));
    // Reopened from a copy whose documents never landed, as after a crash just as the journal took its place: the
    // save is finished from the journal, and Undo finds the versions it carried.
    const copy = mkdtempSync(join(tmpdir(), 'so-save-sync-copy-'));
    dirs.push(copy);
    cpSync(dir, copy, { recursive: true });
    rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
    writeFileSync(file(copy, home), homePre);
    writeFileSync(file(copy, about), aboutBefore);
    const reopened = await ProjectSession.open(copy, 'reopen');
    sessions.push(reopened);
    expect([home, about].map((id) => reopened.state.pages[id].title)).toEqual(['Batch home', 'Batch about']);
    expect(readFileSync(file(copy, about), 'utf8')).toBe(aboutBatch);
    expect(reopened.historyInfo().undoLabel).toBe('Batch');
    expect((await reopened.undo()).ok).toBe(true);
    expect([home, about].map((id) => reopened.state.pages[id].title)).toEqual(['Pre', aboutTitle]);
    expect(readFileSync(file(copy, about), 'utf8')).toBe(aboutBefore);
  });

  it('keeps a stored version a save finds while a sweep asked for then waits its turn behind the save', async () => {
    const { dir, s } = await make();
    const home = s.state.site.pageOrder[0];
    const page = () => readFileSync(join(dir, pagePath(home)), 'utf8');
    const rename = async (to: string, label: string) =>
      expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, title: to }] }, { label })).ok).toBe(true);
    await rename('First', 'First');
    const first = page();
    expect((await s.undo()).ok).toBe(true);
    // A new step drops the undone one: the first version is stored still, but nothing names it.
    await rename('Second', 'Second');
    const second = page();
    expect(readFileSync(blobFile(dir, sha(first)), 'utf8')).toBe(first);
    // A version nothing will name, stored under its own hash: the sweep removes it.
    const orphanText = '{"orphan":true}';
    const orphan = blobFile(dir, sha(orphanText));
    writeFileSync(orphan, orphanText);
    // When the sweep starts: the save's journal gone and its revision recorded by then.
    const session = s as unknown as { collectGarbage(): Promise<void>; collectGarbageNow(): Promise<void> };
    const sweepNow = session.collectGarbageNow.bind(s);
    const started: Array<{ journal: boolean; revision: number }> = [];
    session.collectGarbageNow = () => {
      started.push({ journal: probe(join(dir, '.siteorigin', 'journal.json')), revision: s.revision });
      return sweepNow();
    };
    // A sweep asked for once the next save has found the first version stored (that save names it again).
    let sweep: Promise<void> | null = null;
    const { restore } = lookingAtVersions(dir, (p) => {
      if (p === blobFile(dir, sha(first)) && !sweep) sweep = session.collectGarbage();
    });
    const revision = s.revision;
    try {
      await rename('First', 'First again');
    } finally {
      restore();
    }
    expect(page()).toBe(first);
    expect(sweep).not.toBeNull();
    await sweep;
    expect(started).toEqual([{ journal: false, revision: revision + 1 }]);
    // The sweep ran (the orphan is gone), and the version the save found is kept: Undo and Redo still reach it.
    expect(() => statSync(orphan)).toThrow(/ENOENT/);
    expect(readFileSync(blobFile(dir, sha(first)), 'utf8')).toBe(first);
    expect((await s.undo()).ok).toBe(true);
    expect(page()).toBe(second);
    expect((await s.redo()).ok).toBe(true);
    expect(page()).toBe(first);
    expect(syncProbes()).toEqual([]);
  });

  it('stores the versions an AI request starts from without existsSync, before its marker names them', async () => {
    const { dir, s } = await make();
    const home = s.state.site.pageOrder[0];
    const before = readFileSync(join(dir, pagePath(home)), 'utf8');
    expect(await s.beginRun('run_1')).toBeNull();
    probes.paths.length = 0;
    const { looked, restore } = lookingAtVersions(dir);
    try {
      expect(
        (await s.apply({ operations: [{ type: 'page.update', pageId: home, title: 'By the run' }] }, { label: 'AI', runId: 'run_1' })).ok
      ).toBe(true);
    } finally {
      restore();
    }
    const marker = JSON.parse(readFileSync(join(dir, '.siteorigin', 'sessions', 'active-run.json'), 'utf8')) as {
      paths: Record<string, { before: string | null }>;
    };
    expect(marker.paths[pagePath(home)].before).toBe(sha(before));
    expect(readFileSync(blobFile(dir, sha(before)), 'utf8')).toBe(before);
    // The marker's versions are looked for as they are stored (putBlob), never with a synchronous call.
    expect(looked).toContain(blobFile(dir, sha(before)));
    expect(syncProbes()).toEqual([]);
  });
});

describe('a generated file edited outside the app (#4295)', () => {
  it('drops its preview variant without existsSync, touching the file only when it drops one', async () => {
    const { dir, s } = await make();
    const rel = 'src/routes/about/+page.svelte';
    const variant = join(dir, '.siteorigin', 'cache', 'dev', rel);
    expect(statSync(variant).isFile()).toBe(true);
    writeFileSync(join(dir, rel), '<h1>Hand edited</h1>\n');
    const past = new Date('2020-01-01T00:00:00Z');
    const modified = () => statSync(join(dir, rel)).mtimeMs;
    utimesSync(join(dir, rel), past, past);
    const about = s.state.site.pageOrder[1];
    probes.paths.length = 0;
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: about, title: 'About us' }] }, { label: 'Rename' })).ok).toBe(true);
    expect(s.conflicts).toEqual([expect.objectContaining({ path: rel, kind: 'generated' })]);
    expect(() => statSync(variant)).toThrow(/ENOENT/);
    // Touched, so a preview that cached the variant loads the file instead.
    expect(modified()).toBeGreaterThan(past.getTime());
    // The next save finds the variant already gone: nothing to drop or touch, and the save goes on.
    utimesSync(join(dir, rel), past, past);
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: about, title: 'About' }] }, { label: 'Rename back' })).ok).toBe(
      true
    );
    expect(() => statSync(variant)).toThrow(/ENOENT/);
    expect(modified()).toBe(past.getTime());
    expect(readFileSync(join(dir, rel), 'utf8')).toBe('<h1>Hand edited</h1>\n');
    expect(syncProbes()).toEqual([]);
  });
});
