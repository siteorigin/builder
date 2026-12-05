/**
 * A project a cloud drive left partly in the cloud only (#3413): every one of its files there is downloaded, many at
 * once, before the open reads anything of the project, with the dialog told how many of how many are down. A project
 * with none pays only for the look, and one whose files cannot be downloaded says so, leaving its folder as it was.
 * The drive is a stand-in (setCloudFiles): a file it holds reads as a placeholder until it is downloaded.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Downloading } from '@shared/api';

/** A stand-in for Electron's utility process that starts at once and exits when asked to stop. */
class FakeWorker extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  constructor(public cwd: string) {
    super();
  }
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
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
vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  utilityProcess: { fork: (_path: string, _args: string[], opts: { cwd: string }) => new FakeWorker(opts.cwd) }
}));

const { Controller } = await import('../../src/main/controller');
const { ProjectSession } = await import('../../src/main/project/session');
const { createStarterState } = await import('@catalogue/starters');
const { sha } = await import('../../src/main/project/fsutil');
const { DOWNLOADS_AT_ONCE, darwinCloudFiles, setCloudFiles } = await import('../../src/main/runtime/cloud-files');
const { KeptPages } = await import('../../src/main/kept-pages');
const { KeptPageStore } = await import('../../src/main/kept-page-store');

const dirs: string[] = [];
const controllers: InstanceType<typeof Controller>[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-cloud-${name}-`)));
  dirs.push(d);
  return d;
};

beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  setCloudFiles(null);
  vi.restoreAllMocks();
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** A project with its website tools in place, as the app leaves it once the preview has run. */
async function makeProject(name: string): Promise<string> {
  const dir = temp(name);
  const created = await ProjectSession.create(dir, createStarterState('blank', name, false));
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  mkdirSync(join(dir, 'node_modules/.bin'));
  symlinkSync('../@sveltejs/kit/package.json', join(dir, 'node_modules/.bin/kit'));
  writeFileSync(join(dir, '.siteorigin/cache/deps.json'), JSON.stringify({ lockHash: sha('' + pkg), preparedAt: '2026-01-01T00:00:00.000Z' }));
  return dir;
}

/** Every file in `dir` outside its website tools, by path. */
function projectFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (at: string) => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) {
        if (e.name !== 'node_modules') walk(p);
      } else if (e.isFile()) out.push(p);
    }
  };
  walk(dir);
  return out.sort();
}

/** What a file a cloud drive left in the cloud only reads as here, until it is downloaded: nothing the open could use. */
const PLACEHOLDER = '\0 in the cloud only \0';

/**
 * A cloud drive standing in for iCloud. Evicting a folder leaves every file in it (website tools aside) as a placeholder,
 * its bytes held "in the cloud"; downloading one puts its bytes back. Each download takes a moment, or waits for
 * `release` while `held`; one named in `refuses` fails, as one does offline.
 */
function cloudDrive() {
  const drive = {
    cloud: new Map<string, Buffer>(),
    looks: [] as string[],
    downloads: [] as string[],
    events: [] as string[],
    refuses: new Set<string>(),
    signals: [] as AbortSignal[],
    inFlight: 0,
    most: 0,
    held: false,
    /** Stops answering looks, as a drive that cannot be reached does. */
    unanswered: false,
    /** The files downloaded, in the order they landed. */
    landed: [] as string[],
    /** Called after each download lands. */
    after: () => {},
    release: () => {},
    evict(dir: string) {
      for (const file of projectFiles(dir)) {
        drive.cloud.set(file, readFileSync(file));
        writeFileSync(file, PLACEHOLDER);
      }
      return [...drive.cloud.keys()].filter((f) => f.startsWith(dir + sep));
    }
  };
  let gate = Promise.resolve();
  const hold = () => {
    drive.held = true;
    gate = new Promise<void>((r) => (drive.release = r));
  };
  setCloudFiles({
    cloudOnly: async () => false,
    keepLocal: async () => true,
    cloudOnlyFiles: async (dir, opts) => {
      drive.looks.push(opts?.first ? 'first' : 'all');
      if (drive.unanswered) return null;
      const found = [...drive.cloud.keys()].filter((f) => f.startsWith(dir + sep));
      return opts?.first ? found.slice(0, 1) : found;
    },
    download: async (file, signal) => {
      drive.downloads.push(file);
      drive.signals.push(signal);
      drive.most = Math.max(drive.most, ++drive.inFlight);
      try {
        await new Promise((r) => setTimeout(r, 2));
        await gate;
        if (signal.aborted || drive.refuses.has(file)) return false;
        writeFileSync(file, drive.cloud.get(file)!);
        drive.cloud.delete(file);
        drive.events.push('downloaded');
        drive.landed.push(file);
        drive.after();
        return true;
      } finally {
        drive.inFlight--;
      }
    }
  });
  return Object.assign(drive, { hold });
}

/** A controller whose dialog messages (`projects:downloading`) are recorded. */
function controller() {
  const c = new Controller(() => null);
  const sent: Array<Downloading | null> = [];
  c.send = (channel: string, payload?: unknown) => {
    if (channel === 'projects:downloading') sent.push(payload as Downloading | null);
  };
  controllers.push(c);
  return { c, sent };
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 400 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  if (!check()) throw new Error(`Timed out waiting for ${what}`);
}

describe('opening a project a cloud drive left in the cloud only (#3413)', () => {
  it('downloads every file there, many at once, before anything of the project is read, and counts them for the dialog', async () => {
    const dir = await makeProject('offloaded');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    // More than are downloaded at once, the project's documents and its configuration among them.
    expect(evicted.length).toBeGreaterThan(DOWNLOADS_AT_ONCE);
    for (const rel of ['siteorigin.project.json', 'siteorigin/site.json', 'package.json', 'vite.config.js']) expect(evicted).toContain(join(dir, rel));
    // When the session first reads the project, against the downloads.
    const real = ProjectSession.open.bind(ProjectSession);
    vi.spyOn(ProjectSession, 'open').mockImplementation((...args) => (drive.events.push('session'), real(...args)));
    const { c, sent } = controller();
    const r = await c.trustAndOpen(dir);
    expect(r).toEqual({ ok: true });
    // All of it came down, at most DOWNLOADS_AT_ONCE at a time and more than one at a time, before the session read any of it.
    expect([...drive.downloads].sort()).toEqual([...evicted].sort());
    expect(drive.most).toBeGreaterThan(1);
    expect(drive.most).toBeLessThanOrEqual(DOWNLOADS_AT_ONCE);
    expect(drive.events.indexOf('session')).toBe(evicted.length);
    // Looked at once more once they were down, finding nothing left in the cloud.
    expect(drive.looks).toEqual(['all', 'all']);
    // The project opened as it is, read from its real files.
    expect(c.snapshot()?.dir).toBe(dir);
    // The dialog counted them: none down at first, then up to all of them, then it was taken away.
    const total = evicted.length;
    expect(sent[0]).toEqual({ name: dir.split(sep).pop(), dir, done: 0, total });
    expect(sent.at(-2)).toEqual({ name: dir.split(sep).pop(), dir, done: total, total });
    expect(sent.at(-1)).toBeNull();
    const dones = sent.slice(0, -1).map((d) => d!.done);
    expect(dones).toEqual([...dones].sort((a, b) => a - b));
    // Trust was given to the configuration as it is, not to its placeholders: opened again, it is trusted.
    expect((await c.closeProject()).ok).toBe(true);
    expect(await c.open(dir)).toEqual({ ok: true });
  });

  it('looks once more once they are down, and downloads what the drive let go again meanwhile', async () => {
    const dir = await makeProject('again');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    // Once a few are down, the drive lets the first of them go again (a newer copy from another device, say).
    let again = '';
    drive.after = () => {
      if (drive.landed.length !== 3) return;
      again = drive.landed[0];
      drive.cloud.set(again, readFileSync(again));
      writeFileSync(again, PLACEHOLDER);
    };
    const { c, sent } = controller();
    expect(await c.trustAndOpen(dir)).toEqual({ ok: true });
    expect(drive.looks).toEqual(['all', 'all']);
    expect(drive.landed.filter((f) => f === again)).toHaveLength(2);
    expect(readFileSync(again, 'utf8')).not.toBe(PLACEHOLDER);
    // The dialog counted it too.
    expect(sent.at(-2)).toEqual(expect.objectContaining({ done: evicted.length + 1, total: evicted.length + 1 }));
    expect(sent.at(-1)).toBeNull();
  });

  it('says plainly when the folder stops answering the look, and reads nothing of the project', async () => {
    const dir = await makeProject('unanswered');
    const drive = cloudDrive();
    drive.evict(dir);
    drive.unanswered = true;
    const { c, sent } = controller();
    const r = await c.trustAndOpen(dir);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('couldn’t check whether this project’s files are on this Mac');
    expect(r.message).toContain('connected to the internet');
    expect(r.message).toContain(dir);
    expect(drive.downloads).toEqual([]);
    expect(sent).toEqual([]);
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
    expect(c.snapshot()).toBeNull();
  });

  it('begins no check of the picture kept of a project with files in the cloud only, and still hands over its bytes', async () => {
    const dir = await makeProject('pictured');
    const drive = cloudDrive();
    const { c } = controller();
    c.keepPages({ store: new KeptPageStore(temp('kept')), shoot: async () => ({ ok: false }) as never, build: () => 'build' });
    const check = vi.spyOn(KeptPages.prototype, 'check');
    const peek = vi.spyOn(KeptPages.prototype, 'peek');
    // On the disk as it is: its check begins, once the look has found nothing in the cloud only.
    await c.keptPicture(dir);
    await until(() => check.mock.calls.length === 1, 'the check to begin');
    expect(drive.looks).toEqual(['first']);
    // Some of it in the cloud only: the picture is still asked for, and no check begins.
    drive.evict(dir);
    check.mockClear();
    await c.keptPicture(dir);
    await until(() => drive.looks.length === 2, 'the look');
    await new Promise((r) => setTimeout(r, 20));
    expect(check).not.toHaveBeenCalled();
    expect(peek).toHaveBeenCalledTimes(2);
  });

  it('pays only for the look when nothing is in the cloud only', async () => {
    const dir = await makeProject('local');
    const drive = cloudDrive();
    const { c, sent } = controller();
    expect(await c.trustAndOpen(dir)).toEqual({ ok: true });
    expect((await c.closeProject()).ok).toBe(true);
    expect(await c.open(dir)).toEqual({ ok: true });
    // One look for each open, and nothing downloaded or shown.
    expect(drive.looks).toEqual(['all', 'all']);
    expect(drive.downloads).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('downloads them before asking for trust, which then reads the real configuration', async () => {
    const dir = await makeProject('untrusted');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    const { c, sent } = controller();
    const r = await c.open(dir);
    expect(r.ok).toBe(false);
    // The prompt names the project from its real manifest.
    expect(r.needsTrust?.name).toBe('untrusted');
    expect([...drive.downloads].sort()).toEqual([...evicted].sort());
    expect(sent.at(-1)).toBeNull();
  });

  it('says plainly when the files cannot be downloaded, stops the rest, and leaves the folder as it was', async () => {
    const dir = await makeProject('offline');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    drive.refuses.add(join(dir, 'siteorigin.project.json'));
    const { c, sent } = controller();
    const r = await c.trustAndOpen(dir);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('could not be downloaded');
    expect(r.message).toContain('connected to the internet');
    expect(r.message).toContain(dir);
    // Nothing of the project was read or written: no lock taken, no project open, nothing trusted.
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
    expect(c.snapshot()).toBeNull();
    // Every download still under way when it failed was stopped, and the dialog was taken away.
    expect(drive.signals.every((s) => s.aborted)).toBe(true);
    expect(drive.downloads.length).toBeLessThanOrEqual(evicted.length);
    expect(sent.at(-1)).toBeNull();
    // Opened again once the drive can be reached, it downloads what is still in the cloud and opens.
    drive.refuses.clear();
    expect(await c.trustAndOpen(dir)).toEqual({ ok: true });
    expect([...drive.cloud.keys()].filter((f) => f.startsWith(dir + sep))).toEqual([]);
  });

  it('is called off by the dialog’s Cancel, which leaves the folder as it was and says nothing', async () => {
    const dir = await makeProject('cancelled');
    const drive = cloudDrive();
    drive.evict(dir);
    drive.hold();
    const { c, sent } = controller();
    const opening = c.trustAndOpen(dir);
    await until(() => drive.inFlight === DOWNLOADS_AT_ONCE, 'the downloads to start');
    expect(sent).toEqual([expect.objectContaining({ done: 0 })]);
    c.cancelUnpacking();
    drive.release();
    expect(await opening).toEqual({ ok: false });
    expect(drive.signals.every((s) => s.aborted)).toBe(true);
    expect(sent.at(-1)).toBeNull();
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
    expect(c.snapshot()).toBeNull();
  });
});

describe('the macOS look and download', () => {
  it.runIf(process.platform === 'darwin')('finds no file in the cloud only in a local project, and reads a file through to download it', async () => {
    const dir = temp('local-files');
    mkdirSync(join(dir, 'src', 'routes'), { recursive: true });
    const page = join(dir, 'src', 'routes', '+page.svelte');
    writeFileSync(page, '<h1>Hi</h1>');
    mkdirSync(join(dir, 'node_modules', 'vite'), { recursive: true });
    writeFileSync(join(dir, 'node_modules', 'vite', 'package.json'), '{}');
    expect(await darwinCloudFiles.cloudOnlyFiles(dir)).toEqual([]);
    expect(await darwinCloudFiles.cloudOnlyFiles(dir, { first: true })).toEqual([]);
    expect(await darwinCloudFiles.download(page, new AbortController().signal)).toBe(true);
    expect(await darwinCloudFiles.download(join(dir, 'missing.svelte'), new AbortController().signal)).toBe(false);
    const stopped = new AbortController();
    stopped.abort();
    expect(await darwinCloudFiles.download(page, stopped.signal)).toBe(false);
  });
});
