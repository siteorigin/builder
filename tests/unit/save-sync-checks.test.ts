/**
 * A save never asks the disk whether a history version or a preview variant is there with a synchronous call (#4295):
 * those block the main process for every document a change names. It looks for them together, asynchronously, and
 * still stores each version a change names exactly once, keeps the ones already stored, and drops a variant only
 * while it is there.
 */
import { cpSync, mkdtempSync, promises as fsp, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const syncProbes = () =>
  probes.paths.filter((p) => p.includes(`history${sep}blobs`) || p.includes(['.siteorigin', 'cache', 'dev'].join(sep)));

describe('a save looks for history versions without blocking (#4295)', () => {
  it('stores each version a change names, never asking with existsSync, and keeps those already stored', async () => {
    const { dir, s } = await make();
    const home = s.state.site.pageOrder[0];
    const title = s.state.pages[home].title;
    const original = readFileSync(join(dir, pagePath(home)), 'utf8');
    const rename = async (to: string, label: string) =>
      expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, title: to }] }, { label })).ok).toBe(true);
    await rename('First', 'First');
    const first = readFileSync(join(dir, pagePath(home)), 'utf8');
    // Both versions the step names are stored, under their hashes.
    for (const v of [original, first]) expect(readFileSync(blobFile(dir, sha(v)), 'utf8')).toBe(v);
    const stored = statSync(blobFile(dir, sha(original)));
    // Putting the title back names the original version again: already stored, so it is not written again.
    await rename(title, 'Back');
    expect(readFileSync(join(dir, pagePath(home)), 'utf8')).toBe(original);
    const again = statSync(blobFile(dir, sha(original)));
    expect([again.ino, again.mtimeMs]).toEqual([stored.ino, stored.mtimeMs]);
    // Undo and Redo find every version.
    expect((await s.undo()).ok).toBe(true);
    expect(readFileSync(join(dir, pagePath(home)), 'utf8')).toBe(first);
    expect((await s.undo()).ok).toBe(true);
    expect(readFileSync(join(dir, pagePath(home)), 'utf8')).toBe(original);
    expect((await s.redo()).ok).toBe(true);
    expect(readFileSync(join(dir, pagePath(home)), 'utf8')).toBe(first);
    expect(syncProbes()).toEqual([]);
  });

  it('carries the versions a save names in its journal once each, so a save stopped part way is finished on reopening', async () => {
    const { dir, s } = await make();
    const [home, about] = s.state.site.pageOrder;
    const titles = [home, about].map((id) => s.state.pages[id].title);
    const before = new Set(readdirSync(blobDir(dir)));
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
    // The journal names each version once, and carries each one not stored before the save.
    const journal = JSON.parse(readFileSync(join(dir, '.siteorigin', 'journal.json'), 'utf8')) as {
      writes: Array<{ path: string; blob: string; before: string | null }>;
      versions?: Record<string, string>;
    };
    const named = new Set(journal.writes.flatMap((w) => [w.blob, w.before ?? []].flat()));
    expect(journal.writes.map((w) => w.path).sort()).toEqual([pagePath(home), pagePath(about)].sort());
    for (const h of named) expect(before.has(`${h}.json`) || Object.hasOwn(journal.versions ?? {}, h)).toBe(true);
    for (const h of Object.keys(journal.versions ?? {})) expect(before.has(`${h}.json`)).toBe(false);
    // Reopened from what is on disk now, as after a crash: the save is finished, and Undo finds the versions it names.
    const copy = mkdtempSync(join(tmpdir(), 'so-save-sync-copy-'));
    dirs.push(copy);
    cpSync(dir, copy, { recursive: true });
    rmSync(join(copy, '.siteorigin', 'lock.json'), { force: true });
    const reopened = await ProjectSession.open(copy, 'reopen');
    sessions.push(reopened);
    expect(reopened.state.pages[home].title).toBe('Batch home');
    expect(reopened.historyInfo().undoLabel).toBe('Batch');
    expect((await reopened.undo()).ok).toBe(true);
    expect([home, about].map((id) => reopened.state.pages[id].title)).toEqual(titles);
  });

  it('keeps a stored version a save finds, looking for it once, while a sweep waits its turn behind the save', async () => {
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
    // A version nothing will name, which the sweep removes.
    const orphan = blobFile(dir, 'f'.repeat(64));
    writeFileSync(orphan, '{}');
    // A sweep asked for as the next save looks for the first version, which that save names again, runs after it.
    const access = fsp.access.bind(fsp);
    const looked: string[] = [];
    let sweep: Promise<void> | null = null;
    const spy = vi.spyOn(fsp, 'access').mockImplementation((path, mode) => {
      const p = String(path);
      if (p.startsWith(blobDir(dir))) looked.push(p);
      if (p === blobFile(dir, sha(first)) && !sweep) sweep = (s as unknown as { collectGarbage(): Promise<void> }).collectGarbage();
      return access(path, mode);
    });
    try {
      await rename('First', 'First again');
    } finally {
      spy.mockRestore();
    }
    expect(page()).toBe(first);
    expect(sweep).not.toBeNull();
    await sweep;
    // Each version the save names was looked for once, and the one it found is kept: Undo and Redo still reach it.
    expect(looked.sort()).toEqual([blobFile(dir, sha(first)), blobFile(dir, sha(second))].sort());
    expect(() => statSync(orphan)).toThrow(/ENOENT/);
    expect(readFileSync(blobFile(dir, sha(first)), 'utf8')).toBe(first);
    expect((await s.undo()).ok).toBe(true);
    expect(page()).toBe(second);
    expect((await s.redo()).ok).toBe(true);
    expect(page()).toBe(first);
    expect(syncProbes()).toEqual([]);
  });
});

describe('a generated file edited outside the app (#4295)', () => {
  it('drops its preview variant without existsSync, and saves again once the variant is gone', async () => {
    const { dir, s } = await make();
    const rel = 'src/routes/about/+page.svelte';
    const variant = join(dir, '.siteorigin', 'cache', 'dev', rel);
    expect(statSync(variant).isFile()).toBe(true);
    writeFileSync(join(dir, rel), '<h1>Hand edited</h1>\n');
    const about = s.state.site.pageOrder[1];
    probes.paths.length = 0;
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: about, title: 'About us' }] }, { label: 'Rename' })).ok).toBe(true);
    expect(s.conflicts).toEqual([expect.objectContaining({ path: rel, kind: 'generated' })]);
    expect(() => statSync(variant)).toThrow(/ENOENT/);
    // The next save finds the variant already gone: nothing to drop, and the save goes on.
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: about, title: 'About' }] }, { label: 'Rename back' })).ok).toBe(
      true
    );
    expect(() => statSync(variant)).toThrow(/ENOENT/);
    expect(readFileSync(join(dir, rel), 'utf8')).toBe('<h1>Hand edited</h1>\n');
    expect(syncProbes()).toEqual([]);
  });
});
