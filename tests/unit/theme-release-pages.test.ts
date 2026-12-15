/**
 * A page of the open site before and after the newer release of its theme it is offered, prepared as a pair on the
 * preview server (#6335): both or neither, from one revision, with nothing of the project changed, and nothing left of
 * a pair that failed, was asked of another offer, or outlived the preview it was for.
 */
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThemeReleasePages } from '@shared/api';
import { ISOLATED_DIR } from '@shared/component-preview';
import { themeReleaseOperation } from '@shared/theme-release';
import type { LoadedPack } from '../../src/main/packs/loader';
import { inlinePackFonts } from '../../src/main/runtime/ai-turn-captures';
import { readPackFile } from '../../src/main/packs/files';
import { themeReleasePageFiles } from '../../src/main/theme-release-preview';
import { partOf } from './controller-parts';
import { bodyFont, installReleases, studioRelease, studioSite, uninstallReleases } from './fixtures/theme-releases';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    // The preview holds a save's hot updates when asked (runtime/manager.ts hold), as the real one does, so no save waits
    // out HOLD_ACK_MS.
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (this.exited) return true;
    this.exited = true;
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

const env = vi.hoisted(() => ({ userData: '' }));

/**
 * Every preview written, counted, and the next write (once its files are in place) or removal (before its files go)
 * held when asked.
 */
const writes = vi.hoisted(() => {
  const gates: Record<'write' | 'remove', { entered: () => void; wait: Promise<void> } | null> = { write: null, remove: null };
  const pass = async (at: 'write' | 'remove') => {
    const g = gates[at];
    if (!g) return;
    gates[at] = null;
    g.entered();
    await g.wait;
  };
  return {
    /** Set to fail the write after the next. */
    failSecond: false,
    count: 0,
    /** Hold the next write or removal: `entered` once it is held there, until `go`. */
    hold(at: 'write' | 'remove' = 'write') {
      let entered!: () => void;
      let go!: () => void;
      const reached = new Promise<void>((r) => (entered = r));
      gates[at] = { entered, wait: new Promise<void>((r) => (go = r)) };
      return { entered: reached, go };
    },
    async written() {
      this.count++;
      await pass('write');
    },
    removing: () => pass('remove')
  };
});
vi.mock('../../src/main/runtime/component-preview', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/runtime/component-preview')>();
  return {
    ...real,
    writeComponentPreview: async (...args: Parameters<typeof real.writeComponentPreview>) => {
      if (writes.failSecond && writes.count % 2 === 1) throw new Error('The disk is full.');
      const r = await real.writeComponentPreview(...args);
      await writes.written();
      return r;
    },
    removeComponentPreview: async (...args: Parameters<typeof real.removeComponentPreview>) => {
      await writes.removing();
      return real.removeComponentPreview(...args);
    }
  };
});
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: {
    showSaveDialog: async () => ({ canceled: true }),
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showMessageBox: async () => ({ response: 0 })
  },
  utilityProcess: { fork: () => new FakeWorker() }
}));

const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');

const dirs: string[] = [];
const controllers: Array<InstanceType<typeof Controller>> = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-release-pages-${name}-`)));
  dirs.push(d);
  return d;
};
let lora: LoadedPack;
let inter: LoadedPack;
let later: LoadedPack;
const releases = realpathSync(mkdtempSync(join(tmpdir(), 'so-release-pages-packs-')));
beforeAll(async () => {
  lora = await studioRelease(releases, '1.0.0');
  inter = await studioRelease(releases, '1.1.0', undefined, bodyFont('Inter'));
  later = await studioRelease(releases, '1.2.0', undefined, bodyFont('Inter'));
  return () => rmSync(releases, { recursive: true, force: true });
});
beforeEach(() => {
  env.userData = temp('userdata');
  writes.count = 0;
  writes.failSecond = false;
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
  await uninstallReleases();
});

const URL = 'http://127.0.0.1:5173';
/** A preview server that is running and ready, as the lifecycle sees one. */
const readyServer = () => ({
  url: URL,
  status: { state: 'ready', url: URL },
  stop: async () => undefined,
  exited: Promise.resolve(),
  logs: [],
  hold: async () => () => undefined,
  notifyRevision: () => undefined,
  warmRoute: () => undefined,
  onGone: () => () => undefined
});

/** A site made on 1.0.0 and open with its preview running, with 1.1.0 installed since. */
async function offered() {
  const dir = temp('project');
  installReleases(lora);
  await (await ProjectSession.create(dir, studioSite())).close();
  installReleases(inter, [lora]);
  const c = new Controller(() => null);
  c.send = () => undefined;
  partOf(c, 'runtime').startRuntime = async () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  await vi.waitFor(() => expect(c.snapshot()?.themeUpdates?.release).toBeDefined());
  // The version an opening saves first, in the background: everything written after it is this test's.
  await vi.waitFor(() => expect(existsSync(join(dir, '.siteorigin', 'versions', 'versions.json'))).toBe(true), { timeout: 20_000 });
  const s = c.session!;
  // So is its sweep, which records the documents as saved: sweeps run one at a time, so this one waits for it.
  await s.collectGarbage();
  (c as unknown as { dev: unknown }).dev = readyServer();
  const operation = themeReleaseOperation(c.snapshot()!.themeUpdates!.release!);
  const prepare = (over: object = {}) =>
    c.prepareThemeReleasePages({ operation, revision: s.revision, pageId: null, ...over }, c.openingKey!);
  return { c, dir, s, operation, prepare };
}

const isolated = (dir: string) => join(dir, '.siteorigin', 'cache', 'dev', ISOLATED_DIR);
const folders = (dir: string) => (existsSync(isolated(dir)) ? readdirSync(isolated(dir)).filter((n) => !n.startsWith('.')) : []);
/** What an open project goes on writing by itself: its caches, and its lock's heartbeat. */
const SETTLING = [join('.siteorigin', 'cache'), join('.siteorigin', 'lock.json')];
/** Every file of the project but those, by path, with a hash of what it holds: its documents, History, website. */
function projectFiles(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const abs = join(at, name);
      const rel = relative(dir, abs);
      if (SETTLING.some((p) => rel === p || rel.startsWith(p))) continue;
      if (statSync(abs).isDirectory()) walk(abs);
      else out[relative(dir, abs)] = createHash('sha256').update(readFileSync(abs)).digest('hex');
    }
  };
  walk(dir);
  return out;
}
/** Everything a prepared page is made of, by path under its key. */
function pageFiles(dir: string, key: string): Record<string, string> {
  const out: Record<string, string> = {};
  const base = join(isolated(dir), key);
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const abs = join(at, name);
      if (statSync(abs).isDirectory()) walk(abs);
      else out[relative(base, abs)] = readFileSync(abs, 'utf8');
    }
  };
  walk(base);
  return out;
}
const all = (files: Record<string, string>) => Object.values(files).join('\n');
function pair(r: ThemeReleasePages): Extract<ThemeReleasePages, { ok: true }> {
  if (!r.ok) throw new Error(r.message);
  return r;
}

describe('a page before and after the release a site is offered (#6335)', () => {
  it('prepares both, changing nothing of the project, and the page is the one the update leaves', async () => {
    const { c, dir, s, operation, prepare } = await offered();
    const was = { files: projectFiles(dir), lock: structuredClone(s.state.themeLock), state: s.state, revision: s.revision };
    const history = structuredClone(c.snapshot()!.history);
    const r = pair(await prepare());
    expect(r.pageId).toBe(s.state.site.homePageId);
    expect(r.pages.map((p) => p.route)).toEqual(expect.arrayContaining(['/', '/about/', '/contact/']));
    expect(folders(dir).sort()).toEqual([r.before.key, r.after.key].sort());
    for (const side of [r.before, r.after]) expect(side.path).toBe(`/__siteorigin/component/${side.key}/`);
    const after = pageFiles(dir, r.after.key);
    expect(all(pageFiles(dir, r.before.key))).toContain('Lora');
    expect(all(after)).toContain('Inter');
    const unchanged = () => {
      expect(projectFiles(dir)).toEqual(was.files);
      expect(s.state).toBe(was.state);
      expect(s.revision).toBe(was.revision);
      expect(s.state.themeLock).toEqual(was.lock);
      expect(c.snapshot()!.history).toEqual(history);
    };
    unchanged();
    // Cancelled: both go, and the site is as it was.
    await c.releaseComponentPreview(r.before.key);
    await c.releaseComponentPreview(r.after.key);
    expect(folders(dir)).toEqual([]);
    unchanged();

    // Taken, the site's page is made of exactly what the comparison showed, and one Undo takes it all back.
    const taken = await s.apply({ operations: [operation], expectedRevision: was.revision }, { label: 'Update' });
    expect(taken.error).toBeUndefined();
    expect(s.state.themeLock.theme).toMatchObject({ version: '1.1.0' });
    const made = themeReleasePageFiles(s.state, r.pageId);
    if ('error' in made) throw new Error(made.error);
    const inlined = await inlinePackFonts(made.files, s.state, readPackFile);
    if ('error' in inlined) throw new Error(inlined.error);
    expect(Object.fromEntries([...inlined.files].map(([path, text]) => [join(path), text]))).toEqual(after);
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.themeLock).toEqual(was.lock);
  });

  it('prepares the page asked for, and says so when that one can’t be, with the others to choose from', async () => {
    const { s, prepare } = await offered();
    const about = Object.values(s.state.pages).find((p) => p.route === '/about/')!.id;
    expect(pair(await prepare({ pageId: about })).pageId).toBe(about);
    // A page it no longer has: Home instead.
    expect(pair(await prepare({ pageId: 'p_gone' })).pageId).toBe(s.state.site.homePageId);
  });

  it('answers that it is out of date for another revision or another offer, and refuses what is no such update', async () => {
    const { c, dir, s, operation, prepare } = await offered();
    expect(await prepare({ revision: s.revision + 1 })).toMatchObject({ ok: false, reason: 'stale' });
    const other = { ...operation, release: { ...operation.release!, to: { version: '1.1.0', digest: 'f'.repeat(64) } } };
    expect(await prepare({ operation: other })).toMatchObject({ ok: false, reason: 'stale' });
    expect(await prepare({ operation: { type: 'site.update', name: 'Taken' } })).toMatchObject({ ok: false, reason: 'failed' });
    expect(await c.prepareThemeReleasePages({ operation, revision: s.revision, pageId: null }, 'another')).toMatchObject({ ok: false });
    expect(folders(dir)).toEqual([]);
  });

  it('keeps neither page when the second can’t be written', async () => {
    const { dir, s, prepare } = await offered();
    const was = projectFiles(dir);
    writes.failSecond = true;
    const r = await prepare();
    expect(r).toMatchObject({ ok: false, reason: 'failed', pageId: s.state.site.homePageId });
    expect(!r.ok && r.message).toContain('The disk is full.');
    expect(!r.ok && r.pages?.length).toBeGreaterThan(1);
    expect(folders(dir)).toEqual([]);
    expect(projectFiles(dir)).toEqual(was);
    // Tried again, it is prepared.
    writes.failSecond = false;
    const again = pair(await prepare());
    expect(folders(dir).sort()).toEqual([again.before.key, again.after.key].sort());
  });

  it('keeps neither page when the site changes, or a later release installs, as they are written', async () => {
    const { dir, s, prepare } = await offered();
    let held = writes.hold();
    let asked = prepare();
    await held.entered;
    const r = await s.apply({ operations: [{ type: 'token.set', tokenId: 'color.background', value: '#a10001' }] }, { label: 'Edit' });
    expect(r.error).toBeUndefined();
    held.go();
    expect(await asked).toMatchObject({ ok: false, reason: 'stale' });
    expect(folders(dir)).toEqual([]);

    held = writes.hold();
    asked = prepare({ revision: s.revision });
    await held.entered;
    installReleases(later, [lora]);
    held.go();
    expect(await asked).toMatchObject({ ok: false, reason: 'stale' });
    expect(folders(dir)).toEqual([]);
  });

  it('leaves nothing of a pair the preview stopped before', async () => {
    const { c, dir, prepare } = await offered();
    const held = writes.hold();
    const asked = prepare();
    await held.entered;
    const stopping = partOf<{ stopPreview(): Promise<void> }>(c, 'runtime').stopPreview();
    held.go();
    await stopping;
    expect(folders(dir)).toEqual([]);
    expect(await asked).toMatchObject({ ok: false, reason: 'failed' });
    expect(folders(dir)).toEqual([]);
    // With none running, none is prepared.
    (c as unknown as { dev: unknown }).dev = null;
    expect(await prepare()).toMatchObject({ ok: false, reason: 'failed', message: 'The preview is not running.' });
  });
});
