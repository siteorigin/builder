import { afterEach, describe, expect, it } from 'vitest';
import { constants, cpSync, mkdirSync, mkdtempSync, promises as fsp, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import { SCHEMA_VERSION } from '@shared/types';
import { publicationTempPrefix } from '../../src/main/project/fsutil';
import { ProjectSession } from '../../src/main/project/session';
import type { EditOperation } from '@shared/ops';
import { readFields } from '@shared/held';

/** Where History keeps each version of a document, as the paths written there spell it on this system. */
const BLOBS = `${sep}history${sep}blobs${sep}`;

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  disarm?.();
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

async function make() {
  const dir = mkdtempSync(join(tmpdir(), 'so-crash-'));
  dirs.push(dir);
  const s = await ProjectSession.create(dir, createStarterState('business', 'Persist', false));
  return { dir, s };
}

async function reopen(dir: string) {
  // The crashed session lives on in this process; a real crash ends it, and a claim it held while writing is then
  // cleared at once (its process is gone). Clearing it here stands in for that.
  for (const f of readdirSync(join(dir, '.siteorigin'))) if (/^lock\.json\..*\.claim\.\d+$/.test(f)) rmSync(join(dir, '.siteorigin', f));
  const s = await ProjectSession.open(dir, `after-crash-${Math.random()}`, { force: true });
  open.push(s);
  return s;
}

/** A path with `/` between its parts on every platform, to match it against a project-relative suffix. */
const slash = (p: unknown) => String(p).replaceAll('\\', '/');

/** Every file system call that changes something on disk. */
const MUTATING = [
  'writeFile',
  'appendFile',
  'rename',
  'rm',
  'unlink',
  'link',
  'rmdir',
  'mkdir',
  'utimes',
  'chmod',
  'copyFile',
  'open',
  'truncate'
] as const;
const WRITE_FLAGS = constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND;
let disarm: (() => void) | null = null;

/**
 * Simulate the process dying just before its `step`-th change to the disk: that change and every one after it
 * never happens. Reads still work, so the code under test may carry on in memory, but nothing more reaches the disk.
 */
function crashBefore(step: number | ((method: string, args: unknown[]) => boolean)): { crashed: () => boolean } {
  const fs = fsp as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const originals = new Map(MUTATING.map((m) => [m, fs[m]]));
  let count = 0;
  let dead = false;
  for (const m of MUTATING) {
    const real = originals.get(m)!;
    fs[m] = function (this: unknown, ...args: unknown[]) {
      // Opening for reading changes nothing, whether the flags are spelled as a string or as numbers (a theme's font
      // file is opened read-only and without following links).
      if (m === 'open' && (args[1] === undefined || args[1] === 'r' || (typeof args[1] === 'number' && (args[1] & WRITE_FLAGS) === 0)))
        return real.apply(this, args);
      if (dead || (typeof step === 'number' ? ++count >= step : step(m, args))) {
        dead = true;
        return Promise.reject(Object.assign(new Error('injected crash'), { code: 'EIO' }));
      }
      return real.apply(this, args);
    };
  }
  disarm = () => {
    for (const [m, real] of originals) fs[m] = real;
    disarm = null;
  };
  return { crashed: () => dead };
}

/**
 * Run `op` with a crash injected before each disk change in turn, checking the reopened project every time. `build`
 * prepares the project once; each crash point starts from a copy of it, opened and then readied by `start`.
 */
async function eachCrashPoint(
  setup: { build: (s: ProjectSession) => Promise<void>; start?: (s: ProjectSession) => Promise<void>; afterCrash?: (dir: string) => void },
  op: (s: ProjectSession) => Promise<unknown>,
  check: (s: ProjectSession) => Promise<void>
) {
  const base = await make();
  await setup.build(base.s);
  await base.s.close();
  let points = 0;
  for (let step = 1; step < 500; step++) {
    const dir = mkdtempSync(join(tmpdir(), 'so-crash-'));
    dirs.push(dir);
    cpSync(base.dir, dir, { recursive: true });
    const s = await ProjectSession.open(dir, `before-crash-${step}`);
    open.push(s);
    await setup.start?.(s);
    const crash = crashBefore(step);
    await op(s).catch(() => undefined);
    const crashed = crash.crashed();
    disarm?.();
    // What the disk holds when the process has died: anything checked or changed here comes before recovery.
    if (crashed) setup.afterCrash?.(dir);
    const again = await reopen(dir);
    await check(again);
    if (!crashed) return points;
    points++;
  }
  throw new Error('The operation never finished.');
}

const pageTitles = (s: ProjectSession) => Object.values(s.state.pages).map((p) => p.title);
function stagedHere(name: string) {
  return (
    /^\.[0-9a-f]{12}\.tmp$/.test(name) ||
    (name.startsWith(publicationTempPrefix) && /^[0-9a-f]{12}\.tmp$/.test(name.slice(publicationTempPrefix.length)))
  );
}
function filesContaining(dir: string, text: string): string[] {
  if (!existsSync(dir)) return [];
  return (
    readdirSync(dir, { recursive: true, withFileTypes: true })
      // A write's own temporary file (hidden, never served) can be left by a crash; it is not a published file.
      .filter((e) => e.isFile() && !stagedHere(e.name))
      .map((e) => join(e.parentPath, e.name))
      .filter((f) => readFileSync(f, 'utf8').includes(text))
  );
}

describe('crash durability', { timeout: 300_000 }, () => {
  it('recovers an AI run interrupted while completing to the complete run or its checkpoint, never a mixture', async () => {
    const setup = {
      build: async (s: ProjectSession) => {
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'Before run' }] }, { label: 'Rename' })).ok).toBe(true);
      },
      start: async (s: ProjectSession) => {
        expect(await s.beginRun('run_c')).toBeNull();
        const r = await s.apply(
          {
            operations: [
              { type: 'site.update', name: 'AI name' },
              { type: 'page.create', title: 'AI page' }
            ]
          },
          { label: 'AI', source: 'ai', runId: 'run_c', history: false }
        );
        expect(r.ok).toBe(true);
      }
    };
    const outcomes = new Set<string>();
    const points = await eachCrashPoint(
      setup,
      (s) => s.completeRun('AI: test'),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        const group = s.historyInfo().entries.find((e) => e.runId === 'run_c');
        if (s.state.site.name === 'AI name') {
          outcomes.add('complete');
          // The complete run: its work, and one undoable group that takes the project back to the checkpoint.
          expect(pageTitles(s)).toContain('AI page');
          expect(group?.applied).toBe(true);
          expect((await s.undo()).ok).toBe(true);
          expect(s.state.site.name).toBe('Before run');
          expect(pageTitles(s)).not.toContain('AI page');
        } else {
          outcomes.add('checkpoint');
          expect(s.state.site.name).toBe('Before run');
          expect(pageTitles(s)).not.toContain('AI page');
          expect(group).toBeUndefined();
          // The edit before the run is still the one to undo.
          expect((await s.undo()).ok).toBe(true);
          expect(s.state.site.name).toBe('Persist');
        }
      }
    );
    expect(points).toBeGreaterThan(0);
    expect(outcomes).toEqual(new Set(['complete', 'checkpoint']));
  });

  it('keeps an edit saved while the AI waits (#1281) whole or not at all, wherever a crash stops it, and the run rolled back', async () => {
    const URL = 'https://example.com/builder';
    let base: unknown[] = [];
    let ops: EditOperation[] = [];
    let before: { baseUrl?: string; title: string } = { title: '' };
    let marker = '';
    let revision = 0;
    const setup = {
      build: async (s: ProjectSession) => {
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'Before run' }] }, { label: 'Rename' })).ok).toBe(true);
      },
      start: async (s: ProjectSession) => {
        const home = s.state.site.homePageId;
        // One field in the document the run changes too (site.json), and one in a document it leaves alone (the home page).
        ops = [
          { type: 'site.update', baseUrl: URL },
          { type: 'page.update', pageId: home, title: 'My home' }
        ];
        base = readFields(s.state, ops)!.map((r) => (r.found ? r.value : undefined));
        before = { baseUrl: s.state.site.baseUrl, title: s.state.pages[home].title };
        expect(await s.beginRun('run_s')).toBeNull();
        const r = await s.apply(
          {
            operations: [
              { type: 'site.update', name: 'AI name' },
              { type: 'page.create', title: 'AI page' }
            ]
          },
          { label: 'AI', source: 'ai', runId: 'run_s', history: false }
        );
        expect(r.ok).toBe(true);
        marker = readFileSync(join(s.dir, '.siteorigin/sessions/active-run.json'), 'utf8');
        revision = s.revision;
      },
      // Until the save's journal is on disk, the run's marker is just as it was: a crash restores the checkpoint without the edit.
      afterCrash: (dir: string) => {
        const site = JSON.parse(readFileSync(join(dir, 'siteorigin/site.json'), 'utf8')) as { baseUrl?: string };
        if (!existsSync(join(dir, '.siteorigin/journal.json')) && site.baseUrl !== URL)
          expect(readFileSync(join(dir, '.siteorigin/sessions/active-run.json'), 'utf8')).toBe(marker);
      }
    };
    const outcomes = new Set<string>();
    const points = await eachCrashPoint(
      setup,
      (s) => s.apply({ operations: ops }, { label: 'My edit', source: 'user', asking: { runId: 'run_s', base } }),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        expect(existsSync(join(s.dir, '.siteorigin/sessions/active-run.json'))).toBe(false);
        // The run is rolled back whichever way the save went.
        expect(s.state.site.name).toBe('Before run');
        expect(pageTitles(s)).not.toContain('AI page');
        expect(filesContaining(join(s.dir, 'src'), 'AI page')).toEqual([]);
        const home = s.state.pages[s.state.site.homePageId];
        const steps = s.historyInfo().entries.map((e) => e.label);
        if (s.state.site.baseUrl === URL) {
          outcomes.add('saved');
          expect(s.revision).toBe(revision + 1);
          // The whole edit, as the author's own step, which takes back only what it changed.
          expect(home.title).toBe('My home');
          expect(steps).toEqual(['Rename', 'My edit']);
          expect((await s.undo()).ok).toBe(true);
          expect(s.state.site.baseUrl).toBe(before.baseUrl);
          expect(s.state.pages[s.state.site.homePageId].title).toBe(before.title);
          expect(s.state.site.name).toBe('Before run');
        } else {
          outcomes.add('not saved');
          expect(s.revision).toBe(revision);
          expect(s.state.site.baseUrl).toBe(before.baseUrl);
          expect(home.title).toBe(before.title);
          expect(steps).toEqual(['Rename']);
          expect((await s.undo()).ok).toBe(true);
          expect(s.state.site.name).toBe('Persist');
        }
      }
    );
    expect(points).toBeGreaterThan(0);
    expect(outcomes).toEqual(new Set(['saved', 'not saved']));
  });

  it('rolls an AI change interrupted at any point back to its checkpoint, generated files included', async () => {
    const setup = {
      build: async (s: ProjectSession) => {
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'Before run' }] }, { label: 'Rename' })).ok).toBe(true);
      },
      start: async (s: ProjectSession) => {
        expect(await s.beginRun('run_b')).toBeNull();
      }
    };
    await eachCrashPoint(
      setup,
      (s) =>
        s.apply(
          {
            operations: [
              { type: 'site.update', name: 'AI name' },
              { type: 'page.create', title: 'Interrupted page' }
            ]
          },
          { label: 'AI', source: 'ai', runId: 'run_b', history: false }
        ),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        expect(s.state.site.name).toBe('Before run');
        expect(pageTitles(s)).not.toContain('Interrupted page');
        // No route or other generated file is left behind from the interrupted batch.
        expect(filesContaining(join(s.dir, 'src'), 'Interrupted page')).toEqual([]);
        expect((await s.undo()).ok).toBe(true);
        expect(s.state.site.name).toBe('Persist');
      }
    );
  });

  it('keeps the undo position across a crash at any point of an undo', async () => {
    const setup = {
      build: async (s: ProjectSession) => {
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'One' }] }, { label: 'One' })).ok).toBe(true);
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'Two' }] }, { label: 'Two' })).ok).toBe(true);
      }
    };
    await eachCrashPoint(
      setup,
      (s) => s.undo(),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        if (s.state.site.name === 'Two') {
          expect(s.historyInfo().canRedo).toBe(false);
          expect((await s.undo()).ok).toBe(true);
          expect(s.state.site.name).toBe('One');
        } else {
          expect(s.state.site.name).toBe('One');
          expect(s.historyInfo().redoLabel).toBe('Two');
          expect((await s.redo()).ok).toBe(true);
          expect(s.state.site.name).toBe('Two');
          expect((await s.undo()).ok).toBe(true);
        }
        expect((await s.undo()).ok).toBe(true);
        expect(s.state.site.name).toBe('Persist');
      }
    );
  });

  it('keeps the undo position across a crash at any point of a redo', async () => {
    const setup = {
      build: async (s: ProjectSession) => {
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'One' }] }, { label: 'One' })).ok).toBe(true);
        expect((await s.undo()).ok).toBe(true);
      }
    };
    await eachCrashPoint(
      setup,
      (s) => s.redo(),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        if (s.state.site.name === 'One') {
          expect(s.historyInfo().canRedo).toBe(false);
          expect((await s.undo()).ok).toBe(true);
        } else {
          expect(s.state.site.name).toBe('Persist');
          expect((await s.redo()).ok).toBe(true);
          expect(s.state.site.name).toBe('One');
          expect((await s.undo()).ok).toBe(true);
        }
        expect(s.state.site.name).toBe('Persist');
        expect(s.historyInfo().canUndo).toBe(false);
      }
    );
  });

  it('deletes a whole collection or none of it, whatever point a crash interrupts it (#392)', async () => {
    const setup = {
      build: async (s: ProjectSession) => {
        const r = await s.apply(
          {
            operations: [
              { type: 'collection.create', collectionId: 'posts' },
              { type: 'entry.create', collectionId: 'posts', entryId: 'en_first', title: 'One' },
              { type: 'entry.create', collectionId: 'posts', entryId: 'en_second', title: 'Two', body: ['See [one](entry:en_first).'] }
            ]
          },
          { label: 'Blog' }
        );
        expect(r.error?.message).toBeUndefined();
        expect(r.ok).toBe(true);
      }
    };
    const outcomes = new Set<string>();
    const entriesOf = (s: ProjectSession) => Object.keys(s.state.collections.posts?.entries ?? {}).sort();
    const posts = (dir: string) => join(dir, 'siteorigin/collections/posts');
    // Before recovery, an entry is never on disk without its collection's settings: entries go first.
    const left = (dir: string) => (existsSync(join(posts(dir), 'entries')) ? readdirSync(join(posts(dir), 'entries')) : []);
    Object.assign(setup, {
      afterCrash: (dir: string) => expect(left(dir).length === 0 || existsSync(join(posts(dir), 'collection.json'))).toBe(true)
    });
    await eachCrashPoint(
      setup,
      (s) => s.apply({ operations: [{ type: 'collection.remove', collectionId: 'posts' }] }, { label: 'Delete Posts' }),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        const posts = join(s.dir, 'siteorigin/collections/posts');
        if (s.state.collections.posts) {
          outcomes.add('kept');
          expect(entriesOf(s)).toEqual(['en_first', 'en_second']);
          expect(readdirSync(join(posts, 'entries')).sort()).toEqual(['en_first.json', 'en_second.json']);
          expect(s.historyInfo().undoLabel).toBe('Blog');
        } else {
          outcomes.add('deleted');
          expect(existsSync(join(posts, 'collection.json'))).toBe(false);
          expect(existsSync(join(posts, 'entries'))).toBe(false);
          expect(s.historyInfo().undoLabel).toBe('Delete Posts');
          expect((await s.undo()).ok).toBe(true);
          expect(entriesOf(s)).toEqual(['en_first', 'en_second']);
        }
      }
    );
    expect(outcomes).toEqual(new Set(['kept', 'deleted']));
  });

  it('keeps a collection whose deletion was interrupted while an entry was added to it outside the app (#392)', async () => {
    const late = {
      schemaVersion: SCHEMA_VERSION,
      id: 'en_late',
      slug: 'late',
      title: 'Late',
      publishedAt: '2026-01-01',
      draft: true,
      terms: {},
      values: {},
      body: []
    };
    const setup = {
      build: async (s: ProjectSession) => {
        const r = await s.apply(
          {
            operations: [
              { type: 'collection.create', collectionId: 'posts' },
              { type: 'entry.create', collectionId: 'posts', entryId: 'en_first', title: 'One' }
            ]
          },
          { label: 'Blog' }
        );
        expect(r.ok).toBe(true);
      },
      afterCrash: (dir: string) => {
        const entries = join(dir, 'siteorigin/collections/posts/entries');
        if (existsSync(join(dir, 'siteorigin/collections/posts/collection.json'))) {
          mkdirSync(entries, { recursive: true });
          writeFileSync(join(entries, 'en_late.json'), JSON.stringify(late));
        }
      }
    };
    let added = 0;
    await eachCrashPoint(
      setup,
      (s) => s.apply({ operations: [{ type: 'collection.remove', collectionId: 'posts' }] }, { label: 'Delete Posts' }),
      async (s) => {
        // The project opens; the late entry keeps its collection whenever it was added.
        if (existsSync(join(s.dir, 'siteorigin/collections/posts/entries/en_late.json'))) {
          added++;
          expect(s.state.collections.posts?.entries.en_late).toEqual(late);
          rmSync(join(s.dir, 'siteorigin/collections/posts/entries/en_late.json'));
        }
      }
    );
    expect(added).toBeGreaterThan(0);
  });

  it('records an edit and its undo step together, whatever point a crash interrupts it', async () => {
    const setup = {
      build: async (s: ProjectSession) => {
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'One' }] }, { label: 'One' })).ok).toBe(true);
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'Tail' }] }, { label: 'Tail' })).ok).toBe(true);
        expect((await s.undo()).ok).toBe(true);
      }
    };
    await eachCrashPoint(
      setup,
      (s) => s.apply({ operations: [{ type: 'site.update', name: 'Two' }] }, { label: 'Two' }),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        if (s.state.site.name === 'Two') {
          // The edit replaced the redo tail.
          expect(s.historyInfo().undoLabel).toBe('Two');
          expect(s.historyInfo().canRedo).toBe(false);
          expect((await s.undo()).ok).toBe(true);
        } else {
          expect(s.historyInfo().redoLabel).toBe('Tail');
        }
        expect(s.state.site.name).toBe('One');
        expect(s.historyInfo().undoLabel).toBe('One');
        expect((await s.undo()).ok).toBe(true);
        expect(s.state.site.name).toBe('Persist');
      }
    );
  });

  it('keeps an undone AI step redoable, or notes it undone, whatever point a crash interrupts the edit that replaces it (issue 276)', async () => {
    const setup = {
      build: async (s: ProjectSession) => {
        expect((await s.apply({ operations: [{ type: 'site.update', name: 'One' }] }, { label: 'One' })).ok).toBe(true);
        expect(await s.beginRun('run_tail')).toBeNull();
        expect(
          (
            await s.apply(
              { operations: [{ type: 'site.update', name: 'Tail' }] },
              { label: 'AI', source: 'ai', runId: 'run_tail', history: false }
            )
          ).ok
        ).toBe(true);
        expect(await s.completeRun('AI: Tail')).toBe(true);
        expect((await s.undoGroup('run_tail')).ok).toBe(true);
      }
    };
    await eachCrashPoint(
      setup,
      (s) => s.apply({ operations: [{ type: 'site.update', name: 'Two' }] }, { label: 'Two' }),
      async (s) => {
        expect(s.conflicts).toEqual([]);
        const info = s.historyInfo();
        if (s.state.site.name === 'Two') {
          // The edit replaced the redo tail, and History noted the AI step it let go as undone.
          expect(info.entries.some((e) => e.runId === 'run_tail')).toBe(false);
          expect(info.droppedRuns).toEqual({ run_tail: 'undone' });
          expect(info.undoLabel).toBe('Two');
          expect((await s.undo()).ok).toBe(true);
          expect(s.state.site.name).toBe('One');
        } else {
          expect(s.state.site.name).toBe('One');
          expect(info.entries.find((e) => e.runId === 'run_tail')).toMatchObject({ applied: false });
          expect(info.droppedRuns).toBeUndefined();
          expect((await s.redo()).ok).toBe(true);
          expect(s.state.site.name).toBe('Tail');
        }
      }
    );
  });

  describe('a save that fails part way', () => {
    /** Make every rename onto `suffix` fail, as a full or failing disk would. */
    const failRenameTo = (suffix: string) => {
      const real = fsp.rename.bind(fsp);
      const fs = fsp as unknown as Record<string, unknown>;
      fs.rename = async (from: string, to: string) => {
        if (slash(to).endsWith(suffix)) throw Object.assign(new Error('injected failure'), { code: 'EIO' });
        return real(from, to);
      };
      disarm = () => {
        fs.rename = real;
        disarm = null;
      };
    };

    it('blocks further edits until the project is reopened, which finishes the save', async () => {
      const { dir, s } = await make();
      failRenameTo('siteorigin/site.json');
      await expect(s.apply({ operations: [{ type: 'site.update', name: 'Half saved' }] }, { label: 'x' })).rejects.toThrow(
        'injected failure'
      );
      disarm?.();
      const next = await s.apply({ operations: [{ type: 'page.create', title: 'Later' }] }, { label: 'y' });
      expect(next.ok).toBe(false);
      expect(next.error?.message).toMatch(/reopen/);
      const again = await reopen(dir);
      expect(again.state.site.name).toBe('Half saved');
      expect(again.historyInfo().undoLabel).toBe('x');
    });

    it('leaves a run whose save failed for reopening to undo, rather than keeping it without an undo step', async () => {
      const { dir, s } = await make();
      expect(await s.beginRun('run_f')).toBeNull();
      failRenameTo('siteorigin/site.json');
      await expect(
        s.apply(
          {
            operations: [
              { type: 'site.update', name: 'AI name' },
              { type: 'page.create', title: 'AI page' }
            ]
          },
          { label: 'AI', source: 'ai', runId: 'run_f', history: false }
        )
      ).rejects.toThrow();
      disarm?.();
      // The orchestrator's error path.
      expect(await s.abortRun()).toEqual({ restored: false });
      expect(existsSync(join(dir, '.siteorigin/sessions/active-run.json'))).toBe(true);
      const again = await reopen(dir);
      expect(again.state.site.name).toBe('Persist');
      expect(pageTitles(again)).not.toContain('AI page');
      expect(again.conflicts).toEqual([]);
    });

    it('reports a run as finished once its completion is decided, even if recording it then fails', async () => {
      const { dir, s } = await make();
      expect(await s.beginRun('run_d')).toBeNull();
      expect(
        (
          await s.apply(
            { operations: [{ type: 'site.update', name: 'AI name' }] },
            { label: 'AI', source: 'ai', runId: 'run_d', history: false }
          )
        ).ok
      ).toBe(true);
      failRenameTo('history/history.json');
      expect(await s.completeRun('AI: decided')).toBe(true);
      disarm?.();
      expect((await s.apply({ operations: [{ type: 'site.update', name: 'x' }] }, { label: 'x' })).ok).toBe(false);
      const again = await reopen(dir);
      expect(again.state.site.name).toBe('AI name');
      expect(again.historyInfo().entries.find((e) => e.runId === 'run_d')?.applied).toBe(true);
    });

    it('finishes a run that changed only pinned notes (#2000), keeping its step and the note changes still to make', async () => {
      const { dir, s } = await make();
      expect(await s.beginRun('run_n')).toBeNull();
      const c = crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('history/history.json'));
      await s
        .completeRun('AI: resolve a note', undefined, undefined, [{ kind: 'resolve', id: 'n-crash001', resolved: true }])
        .catch(() => undefined);
      expect(c.crashed()).toBe(true);
      disarm?.();
      const again = await reopen(dir);
      expect(again.historyInfo().entries.find((e) => e.runId === 'run_n')?.applied).toBe(true);
      expect(again.notesPending()).toEqual([
        expect.objectContaining({ direction: 'forward', changes: [{ kind: 'resolve', id: 'n-crash001', resolved: true }] })
      ]);
      expect(again.recoveryNotes.join(' ')).not.toMatch(/could not be finished/);
    });

    it('undoes a run instead of finishing it from a damaged completion', async () => {
      const { dir, s } = await make();
      expect(await s.beginRun('run_x')).toBeNull();
      expect(
        (
          await s.apply(
            { operations: [{ type: 'site.update', name: 'AI name' }] },
            { label: 'AI', source: 'ai', runId: 'run_x', history: false }
          )
        ).ok
      ).toBe(true);
      const c = crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('history/history.json'));
      await s.completeRun('AI: test').catch(() => undefined);
      expect(c.crashed()).toBe(true);
      disarm?.();
      const journalPath = join(dir, '.siteorigin/journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      expect(journal.finishRun).toBe('run_x');
      journal.history.cursor = journal.history.entries.length + 5;
      writeFileSync(journalPath, JSON.stringify(journal));
      const again = await reopen(dir);
      expect(again.state.site.name).toBe('Persist');
      expect(again.historyInfo().entries.find((e) => e.runId === 'run_x')).toBeUndefined();
      expect(again.recoveryNotes.join(' ')).toMatch(/could not be finished/);
    });

    it('never finishes a run from a completion whose History is of another format, and installs none of it', async () => {
      const { dir, s } = await make();
      expect(await s.beginRun('run_v')).toBeNull();
      expect(
        (
          await s.apply(
            { operations: [{ type: 'site.update', name: 'AI name' }] },
            { label: 'AI', source: 'ai', runId: 'run_v', history: false }
          )
        ).ok
      ).toBe(true);
      crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('history/history.json'));
      await s.completeRun('AI: test').catch(() => undefined);
      disarm?.();
      const journalPath = join(dir, '.siteorigin/journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      expect(journal.finishRun).toBe('run_v');
      journal.history.schemaVersion = SCHEMA_VERSION - 1;
      writeFileSync(journalPath, JSON.stringify(journal));
      const again = await reopen(dir);
      expect(again.state.site.name).toBe('Persist');
      expect(again.historyInfo().entries.find((e) => e.runId === 'run_v')).toBeUndefined();
      expect(again.recoveryNotes.join(' ')).toMatch(/could not be finished/);
    });

    it('never finishes a run from a completion whose step leaves out a file the run changed', async () => {
      const { dir, s } = await make();
      expect(await s.beginRun('run_p')).toBeNull();
      expect(
        (
          await s.apply(
            {
              operations: [
                { type: 'site.update', name: 'AI name' },
                { type: 'page.create', title: 'AI page' }
              ]
            },
            { label: 'AI', source: 'ai', runId: 'run_p', history: false }
          )
        ).ok
      ).toBe(true);
      crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('history/history.json'));
      await s.completeRun('AI: test').catch(() => undefined);
      disarm?.();
      const journalPath = join(dir, '.siteorigin/journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
      const step = journal.history.entries.find((e: { runId?: string }) => e.runId === 'run_p');
      const page = Object.keys(step.docs).find((p) => p.startsWith('siteorigin/pages/') && step.docs[p].before === null)!;
      delete step.docs[page];
      writeFileSync(journalPath, JSON.stringify(journal));
      const again = await reopen(dir);
      expect(again.state.site.name).toBe('Persist');
      expect(pageTitles(again)).not.toContain('AI page');
      expect(again.recoveryNotes.join(' ')).toMatch(/could not be finished/);
    });

    it('never finishes a run from a completion with an empty or unapplied step, nor decides one beside an unreadable marker', async () => {
      const MARKER = '.siteorigin/sessions/active-run.json';
      const damage: Array<(j: { history: { cursor: number; entries: Array<{ runId?: string; docs: unknown }> } }, dir: string) => void> = [
        (j) => (j.history.entries.find((e) => e.runId === 'run_x')!.docs = {}),
        (j) => (j.history.cursor = j.history.entries.findIndex((e) => e.runId === 'run_x')),
        (j) => (j.history.entries.find((e) => e.runId === 'run_x')!.docs = null),
        (_j, dir) => writeFileSync(join(dir, MARKER), '{"id": "run_x", "paths": {'.slice(0, 12))
      ];
      for (const [i, harm] of damage.entries()) {
        const { dir, s } = await make();
        expect(await s.beginRun('run_x')).toBeNull();
        expect(
          (
            await s.apply(
              { operations: [{ type: 'site.update', name: 'AI name' }] },
              { label: 'AI', source: 'ai', runId: 'run_x', history: false }
            )
          ).ok
        ).toBe(true);
        crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('history/history.json'));
        await s.completeRun('AI: test').catch(() => undefined);
        disarm?.();
        const journalPath = join(dir, '.siteorigin/journal.json');
        const journal = JSON.parse(readFileSync(journalPath, 'utf8'));
        harm(journal, dir);
        writeFileSync(journalPath, JSON.stringify(journal));
        const again = await reopen(dir);
        expect(again.historyInfo().entries.find((e) => e.runId === 'run_x' && e.applied)).toBeUndefined();
        if (i < 3) {
          expect(again.recoveryNotes.join(' ')).toMatch(/could not be finished/);
          continue;
        }
        // A marker read short is never taken for another run's (#6529): the save and the run both wait, their records
        // kept, until a Retry or reopen reads it whole.
        expect(again.saveUnfinished).toBe(true);
        expect(again.recoveryNotes.join(' ')).toMatch(/could not be read/);
        expect(existsSync(journalPath)).toBe(true);
        expect(readFileSync(join(dir, MARKER), 'utf8')).toBe('{"id": "run_x", "paths": {'.slice(0, 12));
      }
    });
  });

  describe('a component definition deleted outside the app while its source remains', () => {
    /** An unplaced code component, and an AI run that removes it and is interrupted at `crash`. */
    async function interruptedRemoval(crash: (method: string, args: unknown[]) => boolean) {
      const { dir, s } = await make();
      expect(
        (
          await s.apply(
            { operations: [{ type: 'component.createCode', name: 'Widget', source: '<p>Widget</p>' }] },
            { label: 'Add widget' }
          )
        ).ok
      ).toBe(true);
      const def = Object.values(s.state.components).find((d) => d.name === 'Widget')!;
      const meta = `siteorigin/components/${def.id}/component.json`;
      const source = def.sourcePath!;
      const sourceText = readFileSync(join(dir, source), 'utf8');
      expect(await s.beginRun('run_m')).toBeNull();
      const c = crashBefore(crash);
      await s
        .apply(
          { operations: [{ type: 'component.remove', definitionId: def.id }] },
          { label: 'AI', source: 'ai', runId: 'run_m', history: false }
        )
        .catch(() => undefined);
      expect(c.crashed()).toBe(true);
      disarm?.();
      // While the app is down, someone deletes only the definition.
      rmSync(join(dir, meta), { force: true });
      expect(existsSync(join(dir, source))).toBe(true);
      return { dir, def, meta, source, sourceText };
    }

    async function expectReported({ dir, def, meta, source, sourceText }: Awaited<ReturnType<typeof interruptedRemoval>>) {
      const again = await reopen(dir);
      // Reported, not silently recreated: the definition stays deleted on disk until the user chooses.
      expect(again.conflicts).toContainEqual(expect.objectContaining({ path: meta, kind: 'canonical' }));
      expect(existsSync(join(dir, meta))).toBe(false);
      expect(readFileSync(join(dir, source), 'utf8')).toBe(sourceText);
      // Keeping the external change leaves the definition deleted and the source exactly as found.
      expect((await again.resolveConflict(meta, 'keep')).ok).toBe(true);
      expect(again.state.components[def.id]).toBeUndefined();
      expect(existsSync(join(dir, meta))).toBe(false);
      expect(readFileSync(join(dir, source), 'utf8')).toBe(sourceText);
    }

    it('is reported when the run stopped before its save was journaled', async () => {
      await expectReported(await interruptedRemoval((m, args) => m === 'rename' && slash(args[1]).endsWith('journal.json')));
    });

    it('is reported when the run stopped after its delete was journaled', async () => {
      await expectReported(await interruptedRemoval((m, args) => m === 'rm' && slash(args[0]).endsWith('.svelte')));
    });

    it('is still reported after a second crash part way through recovery', async () => {
      const r = await interruptedRemoval((m, args) => m === 'rm' && slash(args[0]).endsWith('.svelte'));
      const c = crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('conflicts.json'));
      await ProjectSession.open(r.dir, 'interrupted-recovery', { force: true }).catch(() => undefined);
      expect(c.crashed()).toBe(true);
      disarm?.();
      await expectReported(r);
    });

    it('can be undone after the deletion is kept', async () => {
      const r = await interruptedRemoval((m, args) => m === 'rename' && slash(args[1]).endsWith('journal.json'));
      const again = await reopen(r.dir);
      expect((await again.resolveConflict(r.meta, 'keep')).ok).toBe(true);
      expect((await again.undo()).ok).toBe(true);
      expect(again.state.components[r.def.id]?.source).toBe(r.sourceText);
      expect(existsSync(join(r.dir, r.meta))).toBe(true);
    });

    it('can still be restored', async () => {
      const r = await interruptedRemoval((m, args) => m === 'rename' && slash(args[1]).endsWith('journal.json'));
      const again = await reopen(r.dir);
      expect((await again.resolveConflict(r.meta, 'restore')).ok).toBe(true);
      expect(again.conflicts).toEqual([]);
      expect(existsSync(join(r.dir, r.meta))).toBe(true);
      expect(again.state.components[r.def.id]?.source).toBe(r.sourceText);
    });
  });

  it('keeps a branch’s head on the documents a save leaves, wherever the save is cut short (#5168)', async () => {
    const own = async (s: ProjectSession) => {
      await s.ownBranch('c_a');
    };
    const points = await eachCrashPoint(
      {
        build: async (s) => {
          await own(s);
          const start = await s.forkStart('c_a');
          await s.forkRecord(start, 'c_a', 'c_b', null, null);
          // Their files, so reopening keeps both branches.
          mkdirSync(join(s.dir, '.siteorigin', 'sessions', 'chat'), { recursive: true });
          for (const id of ['c_a', 'c_b'])
            writeFileSync(
              join(s.dir, '.siteorigin', 'sessions', 'chat', `${id}.json`),
              JSON.stringify({ id, title: id, createdAt: '', messages: [] })
            );
        },
        start: own
      },
      (s) => s.apply({ operations: [{ type: 'site.update', name: 'Saved in A' }] }, { label: 'Rename site' }),
      async (s) => {
        const h = JSON.parse(readFileSync(join(s.dir, '.siteorigin', 'history', 'history.json'), 'utf8')) as {
          branches: Record<string, { base: string; head: string }>;
        };
        const blob = (hash: string) => readFileSync(join(s.dir, '.siteorigin', 'history', 'blobs', `${hash}.json`), 'utf8');
        const site = (ref: string) => blob((JSON.parse(blob(ref)) as { docs: Record<string, string> }).docs['siteorigin/site.json']);
        // A's head is the project as reopening leaves it, the save whole or not at all; its base and B's never moved.
        expect(site(h.branches.c_a.head)).toBe(readFileSync(join(s.dir, 'siteorigin', 'site.json'), 'utf8'));
        expect(h.branches.c_a.base).toBeNull();
        expect(h.branches.c_b.head).toBe(h.branches.c_b.base);
        expect(JSON.parse(site(h.branches.c_b.head)).name).toBe('Persist');
      }
    );
    expect(points).toBeGreaterThan(3);
  });
});

describe('flush order', () => {
  /** A flush also has when it started and ended, so flushes that ran together can be told from ones in turn. */
  type Step = { op: 'write' | 'sync' | 'rename' | 'rm'; path: string; to?: string; start?: number; end?: number };
  /**
   * Record, in completion order, every write through a file handle, every flush of a file or folder, and every rename
   * and removal. A flush takes a few milliseconds here, and any rename or removal while one is still running is
   * recorded as a violation: the code must wait for each flush before its next step.
   */
  async function trace() {
    const log: Step[] = [];
    const violations: string[] = [];
    let flushing = 0;
    const fs = fsp as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const realOpen = fs.open;
    const realRename = fs.rename;
    const realRm = fs.rm;
    fs.open = async function (this: unknown, ...args: unknown[]) {
      const handle = (await realOpen.apply(this, args)) as { sync: () => Promise<void>; writeFile: (...a: unknown[]) => Promise<void> };
      const sync = handle.sync.bind(handle);
      const writeFile = handle.writeFile.bind(handle);
      handle.writeFile = async (...a: unknown[]) => {
        await writeFile(...a);
        log.push({ op: 'write', path: String(args[0]) });
      };
      handle.sync = async () => {
        flushing++;
        const start = performance.now();
        try {
          await sync();
          await new Promise((r) => setTimeout(r, 5));
        } finally {
          flushing--;
        }
        log.push({ op: 'sync', path: String(args[0]), start, end: performance.now() });
      };
      return handle;
    };
    fs.rename = async function (this: unknown, ...args: unknown[]) {
      if (flushing) violations.push(`rename ${String(args[1])} while a flush was running`);
      await realRename.apply(this, args);
      log.push({ op: 'rename', path: String(args[0]), to: String(args[1]) });
    };
    fs.rm = async function (this: unknown, ...args: unknown[]) {
      if (flushing) violations.push(`remove ${String(args[0])} while a flush was running`);
      await realRm.apply(this, args);
      log.push({ op: 'rm', path: String(args[0]) });
    };
    disarm = () => {
      Object.assign(fs, { open: realOpen, rename: realRename, rm: realRm });
      disarm = null;
    };
    const at = (pred: (e: Step) => boolean, from = 0) => {
      const i = log.findIndex((e, n) => n >= from && pred(e));
      expect(i, 'missing step').toBeGreaterThanOrEqual(0);
      return i;
    };
    /** A durable replacement: data written and flushed, then renamed into place, then its folder flushed. */
    const durableWrite = (path: string, from: number) => {
      const rename = at((e) => e.op === 'rename' && e.to === path, from);
      const tmp = log[rename].path;
      const flushed = at((e) => e.op === 'sync' && e.path === tmp, from);
      expect(at((e) => e.op === 'write' && e.path === tmp, from)).toBeLessThan(flushed);
      expect(flushed).toBeLessThan(rename);
      return at((e) => e.op === 'sync' && e.path === dirname(path), rename);
    };
    const durableRemove = (path: string, from: number) =>
      at(
        (e) => e.op === 'sync' && e.path === dirname(path),
        at((e) => e.op === 'rm' && e.path === path, from)
      );
    return { log, violations, at, durableWrite, durableRemove };
  }

  it('makes the journal, then each document, then the history durable before the journal goes', async () => {
    const { dir, s } = await make();
    const custom = join(dir, 'src/lib/siteorigin/custom');
    const newCustomFolder = !existsSync(custom);
    const { log, violations, at, durableWrite, durableRemove } = await trace();
    // What each change's journal said, read as it took its place.
    const journals: Array<{ versions?: Record<string, string> }> = [];
    const session = s as unknown as { placeJournal: (j: { versions?: Record<string, string> }, ...rest: unknown[]) => Promise<void> };
    const placeJournal = session.placeJournal.bind(s);
    session.placeJournal = async (j, ...rest) => {
      journals.push(j);
      return placeJournal(j, ...rest);
    };
    expect(
      (await s.apply({ operations: [{ type: 'component.createCode', name: 'Widget', source: '<p>Widget</p>' }] }, { label: 'Add widget' }))
        .ok
    ).toBe(true);
    const def = Object.values(s.state.components).find((d) => d.name === 'Widget')!;
    expect((await s.apply({ operations: [{ type: 'component.remove', definitionId: def.id }] }, { label: 'Remove widget' })).ok).toBe(true);
    disarm?.();
    session.placeJournal = placeJournal;
    expect(journals).toHaveLength(2);
    expect(violations).toEqual([]);

    const local = join(dir, '.siteorigin');
    const journal = join(local, 'journal.json');
    const meta = join(dir, 'siteorigin/components', def.id, 'component.json');
    const source = join(dir, def.sourcePath!);
    let from = 0;
    for (const [n, change] of (['create', 'remove'] as const).entries()) {
      const journalRename = at((e) => e.op === 'rename' && e.to === journal, from);
      const journalWritten = durableWrite(journal, from);
      const removed = at((e) => e.op === 'rm' && e.path === journal, journalWritten);
      // Every version the change stores is carried by its journal (so recovery can store it) or stored before the
      // journal is renamed into place, and is durable before the journal goes.
      const carried = journals[n].versions ?? {};
      for (const [i, e] of log.entries()) {
        if (i < from || i > removed || e.op !== 'rename' || !e.to?.includes(BLOBS)) continue;
        if (i > journalRename) expect(Object.keys(carried)).toContain(basename(e.to, '.json'));
        expect(durableWrite(e.to, from)).toBeLessThan(removed);
      }
      const history = durableWrite(join(local, 'history', 'history.json'), journalWritten);
      if (change === 'create') {
        for (const doc of [meta, source]) {
          const renamed = at((e) => e.op === 'rename' && e.to === doc, from);
          expect(renamed).toBeGreaterThan(journalWritten);
          expect(durableWrite(doc, journalWritten)).toBeLessThan(removed);
          // The documents go before the history that records them.
          expect(renamed).toBeLessThan(at((e) => e.op === 'rename' && e.to === join(local, 'history', 'history.json'), journalWritten));
        }
        // New folders are recorded in their parents before the journal goes.
        expect(at((e) => e.op === 'sync' && e.path === join(dir, 'siteorigin/components'), from)).toBeLessThan(removed);
        if (newCustomFolder) expect(at((e) => e.op === 'sync' && e.path === dirname(custom), from)).toBeLessThan(removed);
      } else {
        // The source goes first, then its definition, each flushed, all before the history and the journal go.
        const sourceGone = durableRemove(source, journalWritten);
        const metaGone = durableRemove(meta, journalWritten);
        expect(sourceGone).toBeLessThan(metaGone);
        expect(metaGone).toBeLessThan(history);
      }
      expect(history).toBeLessThan(removed);
      // The revision goes with History (#3841): the change records no state.json of its own.
      expect(log.some((e, i) => i >= from && i < removed && e.op === 'rename' && e.to === join(local, 'state.json'))).toBe(false);
      expect(durableWrite(join(dir, 'siteorigin/generated-manifest.json'), journalWritten)).toBeLessThan(removed);
      // The journal's removal is itself flushed before the change counts as done.
      from = durableRemove(journal, removed) + 1;
    }
  });

  it('flushes only the journal and the documents before the preview’s files, then the versions and History, with the revision, together (#962)', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const { log, violations, at } = await trace();
    // The project's first edit: neither version of the home page's document is stored yet.
    expect(
      (await s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Together' }] }, { label: 'Together' })).ok
    ).toBe(true);
    disarm?.();
    expect(violations).toEqual([]);
    const local = join(dir, '.siteorigin');
    const page = join(dir, 'siteorigin', 'pages', `${home}.json`);
    const history = join(local, 'history', 'history.json');
    const state = join(local, 'state.json');
    const journal = join(local, 'journal.json');
    const manifest = join(dir, 'siteorigin', 'generated-manifest.json');
    const renamed = (path: string) => at((e) => e.op === 'rename' && e.to === path);
    const flushOfTemp = (path: string) => log[at((e) => e.op === 'sync' && e.path === log[renamed(path)].path)];
    const flushOfFolder = (path: string) => log[at((e) => e.op === 'sync' && e.path === dirname(path), renamed(path))];
    const together = (a: Step, b: Step) => a.start! < b.end! && b.start! < a.end!;
    const blobs = log.filter((e) => e.op === 'rename' && e.to?.includes(BLOBS)).map((e) => e.to!);
    expect(blobs).toHaveLength(2);
    // Before the preview's files are published: the journal, then the document, and nothing else of the save.
    expect(log.indexOf(flushOfTemp(journal))).toBeLessThan(log.indexOf(flushOfTemp(page)));
    expect(renamed(page)).toBeLessThan(renamed(manifest));
    const published = log.findLastIndex((e) => e.op === 'rename' && e.to === manifest);
    // After them, the versions and History (which records the revision, #3841) are flushed together, then their folders
    // with the document's, before the journal goes. No state.json is written beside them.
    expect(log.some((e) => e.op === 'rename' && e.to === state)).toBe(false);
    expect(JSON.parse(readFileSync(history, 'utf8')).revision).toBe(s.revision);
    // Nor is its folder flushed for it: only the journal's removal flushes that folder after the preview's files.
    expect(log.filter((e, i) => i > published && e.op === 'sync' && e.path === local)).toHaveLength(1);
    for (const p of [...blobs, history]) {
      expect(log.indexOf(flushOfTemp(p))).toBeGreaterThan(published);
      expect(together(flushOfTemp(blobs[0]), flushOfTemp(p))).toBe(true);
      expect(together(flushOfFolder(page), flushOfFolder(p))).toBe(true);
    }
    expect(log.indexOf(flushOfFolder(page))).toBeLessThan(at((e) => e.op === 'rm' && e.path === journal));
  });

  it('finishes an edit whose document, versions, History and revision reached their places but not the disk when the power went (#962)', async () => {
    const { dir, s } = await make();
    const local = join(dir, '.siteorigin');
    const files = [join(dir, 'siteorigin', 'site.json'), join(local, 'history', 'history.json'), join(local, 'state.json')];
    const before = files.map((f) => (existsSync(f) ? readFileSync(f) : null));
    const stored = new Set(existsSync(join(local, 'history', 'blobs')) ? readdirSync(join(local, 'history', 'blobs')) : []);
    const revision = s.revision;
    // Stopped once the files were renamed into place, before the journal went.
    const c = crashBefore((m, args) => m === 'rm' && slash(args[0]).endsWith('.siteorigin/journal.json'));
    await s.apply({ operations: [{ type: 'site.update', name: 'Lost' }] }, { label: 'Lost' }).catch(() => undefined);
    expect(c.crashed()).toBe(true);
    disarm?.();
    // Their renames were never flushed, so the disk lost them: each file is as it was before the edit.
    files.forEach((f, i) => (before[i] === null ? rmSync(f, { force: true }) : writeFileSync(f, before[i]!)));
    // And so are the versions of the site's document the edit stored, which only its journal still carries.
    const lost = readdirSync(join(local, 'history', 'blobs')).filter((f) => !stored.has(f));
    expect(lost.length).toBeGreaterThan(0);
    for (const f of lost) rmSync(join(local, 'history', 'blobs', f));
    const again = await reopen(dir);
    expect(again.state.site.name).toBe('Lost');
    expect(again.historyInfo().undoLabel).toBe('Lost');
    expect(again.revision).toBe(revision + 1);
    expect(existsSync(join(local, 'journal.json'))).toBe(false);
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.site.name).toBe('Persist');
  });

  it('finishes an edit whose replacement of a page another editor had reformatted was lost when the power went (#962)', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const file = join(dir, 'siteorigin', 'pages', `${home}.json`);
    // Saved by another editor in its own formatting: the same document, so the edit goes ahead and replaces it.
    const reformatted = JSON.stringify(JSON.parse(readFileSync(file, 'utf8')));
    writeFileSync(file, reformatted);
    const c = crashBefore((m, args) => m === 'rm' && slash(args[0]).endsWith('.siteorigin/journal.json'));
    await s
      .apply({ operations: [{ type: 'page.update', pageId: home, description: 'Kept' }] }, { label: 'Describe' })
      .catch(() => undefined);
    expect(c.crashed()).toBe(true);
    disarm?.();
    // The replacement never reached the disk: the page is the other editor's file again.
    writeFileSync(file, reformatted);
    const again = await reopen(dir);
    expect(again.conflicts).toEqual([]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toMatchObject({ seo: { description: 'Kept' } });
    expect(again.historyInfo().undoLabel).toBe('Describe');
  });

  it('flushes the folders a stopped save created before recovery retires its journal', async () => {
    const { dir, s } = await make();
    const c = crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('component.json'));
    await s
      .apply({ operations: [{ type: 'component.createCode', name: 'Widget', source: '<p>Widget</p>' }] }, { label: 'Add widget' })
      .catch(() => undefined);
    expect(c.crashed()).toBe(true);
    disarm?.();
    const journal = join(dir, '.siteorigin/journal.json');
    const created = JSON.parse(readFileSync(journal, 'utf8'))
      .writes.map((w: { path: string }) => w.path)
      .find((p: string) => p.endsWith('component.json'))!;
    const { violations, at } = await trace();
    const again = await ProjectSession.open(dir, 'after', { force: true });
    disarm?.();
    expect(Object.values(again.state.components).some((d) => d.name === 'Widget')).toBe(true);
    expect(violations).toEqual([]);
    const retired = at((e) => e.op === 'rm' && e.path === journal);
    for (const folder of [dirname(join(dir, created)), join(dir, 'siteorigin/components'), join(dir, 'siteorigin')])
      expect(at((e) => e.op === 'sync' && e.path === folder)).toBeLessThan(retired);
    await again.close();
  });

  it('records a finished AI run before clearing its marker, and clears the marker before the journal', async () => {
    const { dir, s } = await make();
    expect(await s.beginRun('run_f')).toBeNull();
    expect(
      (
        await s.apply(
          { operations: [{ type: 'site.update', name: 'AI name' }] },
          { label: 'AI', source: 'ai', runId: 'run_f', history: false }
        )
      ).ok
    ).toBe(true);
    const { violations, durableWrite, durableRemove } = await trace();
    expect(await s.completeRun('AI: test')).toBe(true);
    disarm?.();
    expect(violations).toEqual([]);
    const local = join(dir, '.siteorigin');
    const journal = join(local, 'journal.json');
    const decided = durableWrite(journal, 0);
    const history = durableWrite(join(local, 'history', 'history.json'), decided);
    const marker = durableRemove(join(local, 'sessions', 'active-run.json'), history);
    expect(durableRemove(journal, marker)).toBeGreaterThan(marker);
  });

  it('flushes each generated file before it replaces its path, and each folder once after all of them, before the manifest that drops what they replaced (#3841)', async () => {
    const { dir, s } = await make();
    const { log, violations, at } = await trace();
    // A shared edit: the site's name is on every page.
    expect((await s.apply({ operations: [{ type: 'site.update', name: 'Shared' }] }, { label: 'Rename' })).ok).toBe(true);
    disarm?.();
    expect(violations).toEqual([]);
    const manifest = join(dir, 'siteorigin', 'generated-manifest.json');
    const claims = at((e) => e.op === 'rename' && e.to === manifest);
    const final = log.findLastIndex((e) => e.op === 'rename' && e.to === manifest);
    expect(final).toBeGreaterThan(claims);
    const src = join(dir, 'src') + sep;
    const renames = log.flatMap((e, i) => (e.op === 'rename' && e.to?.startsWith(src) ? [i] : []));
    const folders = new Map<string, number[]>();
    for (const i of renames) folders.set(dirname(log[i].to!), [...(folders.get(dirname(log[i].to!)) ?? []), i]);
    // A folder that more than one file was renamed into, so flushing it once for all of them is seen.
    expect([...folders.values()].some((r) => r.length > 1)).toBe(true);
    for (const i of renames) {
      // Each one's data flushed before it takes its path, which is after the claims are on disk.
      const flushed = at((e) => e.op === 'sync' && e.path === log[i].path);
      expect(flushed).toBeLessThan(i);
      expect(i).toBeGreaterThan(at((e) => e.op === 'sync' && e.path === dirname(manifest), claims));
    }
    for (const [folder, renamed] of folders) {
      // Flushed once, after the last file renamed into it and before the final manifest.
      const syncs = log.flatMap((e, i) => (e.op === 'sync' && e.path === folder && i > renamed[0] && i < final ? [i] : []));
      expect(syncs, folder).toHaveLength(1);
      expect(syncs[0]).toBeGreaterThan(Math.max(...renamed));
    }
  });
});

describe('the revision (#3841)', () => {
  const persisted = (dir: string) => {
    const read = (f: string) => (existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')).revision ?? 0) : 0);
    return { state: read(join(dir, '.siteorigin', 'state.json')), history: read(join(dir, '.siteorigin', 'history', 'history.json')) };
  };

  it('is recorded with History by a change that records History, and state.json only by one that does not', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const state = join(dir, '.siteorigin', 'state.json');
    const before = readFileSync(state, 'utf8');
    expect(
      (await s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Recorded' }] }, { label: 'Recorded' })).ok
    ).toBe(true);
    expect(readFileSync(state, 'utf8')).toBe(before);
    expect(persisted(dir).history).toBe(s.revision);
    // The name it already has: no document changes and no History step, only the revision moves.
    expect((await s.apply({ operations: [{ type: 'site.update', name: s.state.site.name }] }, { label: 'Same name' })).ok).toBe(true);
    expect(persisted(dir)).toEqual({ state: s.revision, history: s.revision - 1 });
    expect((await s.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Again' }] }, { label: 'Again' })).ok).toBe(
      true
    );
    expect(persisted(dir)).toEqual({ state: s.revision - 1, history: s.revision });
  });

  it('is the one History recorded for a change from outside the app, when a crash stops its own record', async () => {
    const { dir, s } = await make();
    // A change that records its revision with History first, so the one on disk is History's own.
    expect(
      (await s.apply({ operations: [{ type: 'page.update', pageId: s.state.site.homePageId, description: 'First' }] }, { label: 'First' }))
        .ok
    ).toBe(true);
    const revision = s.revision;
    expect(revision).toBeGreaterThan(0);
    const site = join(dir, 'siteorigin', 'site.json');
    writeFileSync(site, readFileSync(site, 'utf8').replace(/"name": "[^"]*"/, '"name": "From outside"'));
    const c = crashBefore((m, args) => m === 'rename' && slash(args[1]).endsWith('.siteorigin/state.json'));
    await s.reloadFromDisk().catch(() => undefined);
    expect(c.crashed()).toBe(true);
    disarm?.();
    // The change's History step reached the disk, and its revision with it (#6532); state.json did not.
    expect(JSON.parse(readFileSync(join(dir, '.siteorigin', 'history', 'history.json'), 'utf8')).entries.at(-1)?.label).toBe(
      'External change'
    );
    const again = await reopen(dir);
    expect(again.state.site.name).toBe('From outside');
    expect(again.revision).toBe(revision + 1);
  });

  it('reopens at the revision the last save left, whichever file recorded it', async () => {
    const { dir, s } = await make();
    const home = s.state.site.homePageId;
    const sameName = (x: ProjectSession) =>
      x.apply({ operations: [{ type: 'site.update', name: x.state.site.name }] }, { label: 'Same name' });
    const steps: Array<(x: ProjectSession) => Promise<unknown>> = [
      (x) => x.apply({ operations: [{ type: 'page.update', pageId: home, description: 'One' }] }, { label: 'One' }),
      sameName,
      (x) => x.undo(),
      sameName,
      (x) => x.redo(),
      (x) => x.apply({ operations: [{ type: 'page.update', pageId: home, description: 'Two' }] }, { label: 'Two' })
    ];
    let current = s;
    for (const step of steps) {
      const revision = current.revision;
      expect((await step(current)) as { ok?: boolean }).toMatchObject({ ok: true });
      expect(current.revision).toBe(revision + 1);
      await current.close();
      const readOnly = await ProjectSession.openReadOnly(dir, { reason: 'Looked at', canUnlock: false });
      open.push(readOnly);
      expect(readOnly.revision).toBe(revision + 1);
      current = await reopen(dir);
      expect(current.revision).toBe(revision + 1);
    }
    expect(current.state.pages[home].seo?.description).toBe('Two');
    // With no state.json at all (a copy that left it behind), History's record is the revision.
    const revision = current.revision;
    await current.close();
    rmSync(join(dir, '.siteorigin', 'state.json'));
    const readOnly = await ProjectSession.openReadOnly(dir, { reason: 'Looked at', canUnlock: false });
    open.push(readOnly);
    expect(readOnly.revision).toBe(revision);
    expect((await reopen(dir)).revision).toBe(revision);
  });
});
