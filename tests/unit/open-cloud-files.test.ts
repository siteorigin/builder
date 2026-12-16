/**
 * A project a cloud drive left partly in the cloud only (#3413): every one of its files there is downloaded, many at
 * once, before the open reads anything of the project, with the dialog told how many of how many are down. A project
 * with none pays only for the look, and one whose files cannot be downloaded says so, leaving its folder as it was.
 * The drive is a stand-in (setCloudFiles): a file it holds reads as a placeholder until it is downloaded.
 */
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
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
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha('' + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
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
 * `release` while held (settling at once when called off); one named in `refuses` fails, as one does offline. Every
 * read of one of its files through `fs.promises.readFile` is noted in `events`, beside each download as it lands.
 */
function cloudDrive() {
  const drive = {
    cloud: new Map<string, Buffer>(),
    /** Every file it ever held, so a read of one is noted whether or not it is down yet. */
    held: new Set<string>(),
    looks: [] as string[],
    downloads: [] as string[],
    events: [] as string[],
    refuses: new Set<string>(),
    signals: [] as AbortSignal[],
    inFlight: 0,
    most: 0,
    /** Stops answering looks, as a drive that cannot be reached does. */
    unanswered: false,
    /** The files downloaded, in the order they landed. */
    landed: [] as string[],
    /** Called after each download lands. */
    after: () => {},
    release: () => {},
    /** Called when a look is held (holdLook), and to let it answer. */
    looking: () => {},
    answer: () => {},
    evict(dir: string) {
      for (const file of projectFiles(dir)) {
        drive.cloud.set(file, readFileSync(file));
        drive.held.add(file);
        writeFileSync(file, PLACEHOLDER);
      }
      return [...drive.cloud.keys()].filter((f) => f.startsWith(dir + sep));
    }
  };
  let gate = Promise.resolve();
  let heldLook = 0;
  let lookGate = Promise.resolve();
  const hold = () => (gate = new Promise<void>((r) => (drive.release = r)));
  /** Hold the `n`th look (from 1) until `answer`, telling `looking` when it begins. */
  const holdLook = (n: number) => {
    heldLook = n;
    lookGate = new Promise<void>((r) => (drive.answer = r));
  };
  const stopped = (signal: AbortSignal) =>
    new Promise<void>((r) => (signal.aborted ? r() : signal.addEventListener('abort', () => r(), { once: true })));
  setCloudFiles({
    cloudOnly: async () => false,
    keepLocal: async () => true,
    marked: async () => false,
    cloudOnlyFiles: async (dir, opts) => {
      drive.looks.push(opts?.first ? 'first' : 'all');
      if (drive.looks.length === heldLook) {
        drive.looking();
        // Called off meanwhile, it still answers what it found (nothing left in the cloud, say).
        await Promise.race([lookGate, ...(opts?.signal ? [stopped(opts.signal)] : [])]);
      }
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
        // Refused at once, held or not.
        if (drive.refuses.has(file)) return false;
        await Promise.race([gate, stopped(signal)]);
        if (signal.aborted) return false;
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
  const real = fsp.readFile.bind(fsp);
  vi.spyOn(fsp, 'readFile').mockImplementation(((path: Parameters<typeof fsp.readFile>[0], ...rest: unknown[]) => {
    if (typeof path === 'string' && drive.held.has(path)) drive.events.push('read');
    return (real as (...a: unknown[]) => Promise<unknown>)(path, ...rest);
  }) as typeof fsp.readFile);
  return Object.assign(drive, { hold, holdLook });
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

/** A project opened once (so trusted, and in Recent projects) and closed again. */
async function openedOnce(name: string) {
  const dir = await makeProject(name);
  const { c } = controller();
  expect(await c.trustAndOpen(dir)).toEqual({ ok: true });
  expect((await c.closeProject()).ok).toBe(true);
  return dir;
}

describe('opening a project a cloud drive left in the cloud only (#3413)', () => {
  it('downloads every file there, many at once, before anything of the project is read, and counts them for the dialog', async () => {
    const dir = await makeProject('offloaded');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    // More than are downloaded at once, the project's documents and its configuration among them.
    expect(evicted.length).toBeGreaterThan(16);
    for (const rel of ['siteorigin.project.json', 'siteorigin/site.json', 'package.json', 'vite.config.js'])
      expect(evicted).toContain(join(dir, rel));
    // When the session first reads the project, against the downloads.
    const real = ProjectSession.open.bind(ProjectSession);
    vi.spyOn(ProjectSession, 'open').mockImplementation((...args) => (drive.events.push('session'), real(...args)));
    const { c, sent } = controller();
    const r = await c.trustAndOpen(dir);
    expect(r).toEqual({ ok: true });
    // All of it came down, sixteen at a time and never more, before anything of the project was read.
    expect([...drive.downloads].sort()).toEqual([...evicted].sort());
    expect(DOWNLOADS_AT_ONCE).toBe(16);
    expect(drive.most).toBe(16);
    const downloaded = drive.events.lastIndexOf('downloaded');
    expect(downloaded).toBe(evicted.length - 1);
    expect(drive.events.indexOf('read')).toBeGreaterThan(downloaded);
    expect(drive.events.indexOf('session')).toBeGreaterThan(downloaded);
    // Looked at once more once they were down, finding nothing left in the cloud.
    expect(drive.looks).toEqual(['all', 'all']);
    // The project opened as it is, read from its real files.
    expect(c.snapshot()?.dir).toBe(dir);
    // The dialog counted them: none down at first, then up to all of them, then it was taken away.
    const total = evicted.length;
    const name = dir.split(sep).pop();
    expect(sent[0]).toEqual({ id: expect.any(Number), name, dir, done: 0, total });
    expect(sent.at(-2)).toEqual({ id: sent[0]!.id, name, dir, done: total, total });
    expect(sent.at(-1)).toBeNull();
    const dones = sent.slice(0, -1).map((d) => d!.done);
    expect(dones).toEqual([...dones].sort((a, b) => a - b));
    // Trust was given to the configuration as it is, not to its placeholders: opened again, it is trusted.
    expect((await c.closeProject()).ok).toBe(true);
    expect(await c.open(dir)).toEqual({ ok: true });
  });

  it('downloads a trusted project’s files before its configuration is read for the trust check', async () => {
    const dir = await openedOnce('trusted');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    const { c } = controller();
    // Read as placeholders, its configuration would not be the one trusted, and the open would ask again.
    expect(await c.open(dir)).toEqual({ ok: true });
    expect([...drive.downloads].sort()).toEqual([...evicted].sort());
    expect(drive.events.indexOf('read')).toBeGreaterThan(drive.events.lastIndexOf('downloaded'));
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
    // The dialog was told of the one more as soon as it was found, then counted it down.
    const total = evicted.length;
    expect(sent).toContainEqual(expect.objectContaining({ done: total, total: total + 1 }));
    expect(sent.at(-2)).toEqual(expect.objectContaining({ done: total + 1, total: total + 1 }));
    expect(sent.at(-1)).toBeNull();
  });

  it('is called off by Cancel during its second look, and never opens', async () => {
    const dir = await makeProject('second-look');
    const drive = cloudDrive();
    drive.evict(dir);
    drive.holdLook(2);
    let looking = false;
    drive.looking = () => (looking = true);
    const opening = vi.spyOn(ProjectSession, 'open');
    const { c, sent } = controller();
    const r = c.trustAndOpen(dir);
    await until(() => looking, 'the second look');
    c.cancelDownload(sent[0]!.id);
    // Settled without the look ever answering.
    expect(await r).toEqual({ ok: false });
    expect(opening).not.toHaveBeenCalled();
    expect(drive.events).not.toContain('read');
    expect(sent.at(-1)).toBeNull();
  });

  it('is called off by its window going during the first look, and reads nothing of the project', async () => {
    const dir = await makeProject('window-gone');
    const drive = cloudDrive();
    drive.holdLook(1);
    let looking = false;
    drive.looking = () => (looking = true);
    const opening = vi.spyOn(ProjectSession, 'open');
    const { c, sent } = controller();
    const r = c.open(dir);
    await until(() => looking, 'the first look');
    c.cancelOpen();
    // Nothing of it is in the cloud, but its editor has gone: the open goes no further, not even to ask for trust.
    expect(await r).toEqual({ ok: false });
    expect(opening).not.toHaveBeenCalled();
    expect(vi.mocked(fsp.readFile).mock.calls.filter(([p]) => typeof p === 'string' && p.startsWith(dir + sep))).toEqual([]);
    expect(sent).toEqual([]);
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
    expect(r.message).toContain('then open the project again');
    expect(r.message).toContain(dir);
    expect(drive.downloads).toEqual([]);
    expect(drive.events).toEqual([]);
    expect(sent).toEqual([]);
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
    expect(c.snapshot()).toBeNull();
  });

  it('begins the check of a kept picture only once a look finds nothing in the cloud only, and still hands over its bytes', async () => {
    const dir = await makeProject('pictured');
    const drive = cloudDrive();
    const { c } = controller();
    c.keepPages({ store: new KeptPageStore(temp('kept')), shoot: async () => ({ ok: false }) as never, build: () => 'build' });
    const check = vi.spyOn(KeptPages.prototype, 'check').mockResolvedValue(null);
    const peek = vi.spyOn(KeptPages.prototype, 'peek');
    const picture = { token: 'kept-1', format: 'png' as const, bytes: Buffer.from('picture') };
    const handed = { token: 'kept-1', type: 'image/png', bytes: new Uint8Array(Buffer.from('picture')) };
    // No picture kept: nothing is looked at, and no check begins.
    peek.mockResolvedValue(null);
    expect(await c.keptPicture(dir)).toBeNull();
    expect(peek).toHaveBeenLastCalledWith(dir, expect.any(Number), { check: false });
    // On the disk as it is: its check begins, once the look has found nothing in the cloud only.
    peek.mockResolvedValue(picture);
    expect(await c.keptPicture(dir)).toEqual(handed);
    await until(() => check.mock.calls.length === 1, 'the check to begin');
    expect(drive.looks).toEqual(['first']);
    // Some of it in the cloud only, or a folder that does not answer: the picture is still handed over, and no check begins.
    drive.evict(dir);
    expect(await c.keptPicture(dir)).toEqual(handed);
    drive.unanswered = true;
    expect(await c.keptPicture(dir)).toEqual(handed);
    await until(() => drive.looks.length === 3, 'the looks');
    await new Promise((r) => setTimeout(r, 20));
    expect(check).toHaveBeenCalledTimes(1);
  });

  it('decodes the kept picture during the open’s cloud scan without starting a second scan', async () => {
    const dir = await makeProject('one-look');
    const drive = cloudDrive();
    drive.holdLook(1);
    const { c } = controller();
    c.keepPages({ store: new KeptPageStore(temp('kept')), shoot: async () => ({ ok: false }) as never, build: () => 'build' });
    const check = vi.spyOn(KeptPages.prototype, 'check').mockResolvedValue(null);
    const picture = { token: 'kept-1', format: 'png' as const, bytes: Buffer.from('picture') };
    vi.spyOn(KeptPages.prototype, 'peek').mockResolvedValue(picture);
    const opening = c.trustAndOpen(dir);
    await until(() => drive.looks.length > 0, 'the open to begin its look');
    try {
      expect(await c.keptPicture(dir)).toEqual({ token: picture.token, type: 'image/png', bytes: new Uint8Array(picture.bytes) });
      expect(drive.looks).toEqual(['all']);
      expect(check).not.toHaveBeenCalled();
    } finally {
      drive.answer();
      await opening;
    }
    expect(await opening).toEqual({ ok: true });
    expect(check).toHaveBeenCalledWith(dir, expect.any(Number));
    expect(drive.looks).toEqual(['all']);
    // A new request after this opening must once again check for cloud-only files.
    await c.keptPicture(dir);
    expect(drive.looks).toEqual(['all', 'first']);
  });

  it("hands Welcome's newest card its kept picture as it is, looking at nothing and beginning no check", async () => {
    const dir = await makeProject('recent-card');
    const drive = cloudDrive();
    const { c } = controller();
    // Nothing to read from before the app keeps pictures.
    expect(await c.recentPicture(dir)).toBeNull();
    c.keepPages({ store: new KeptPageStore(temp('kept')), shoot: async () => ({ ok: false }) as never, build: () => 'build' });
    const check = vi.spyOn(KeptPages.prototype, 'check').mockResolvedValue(null);
    const peek = vi.spyOn(KeptPages.prototype, 'peek');
    peek.mockResolvedValue(null);
    expect(await c.recentPicture(dir)).toBeNull();
    peek.mockResolvedValue({ token: 'kept-2', format: 'jpeg', bytes: Buffer.from('picture') });
    expect(await c.recentPicture(dir)).toEqual({ token: 'kept-2', type: 'image/jpeg', bytes: new Uint8Array(Buffer.from('picture')) });
    expect(peek).toHaveBeenLastCalledWith(dir, expect.any(Number), { check: false });
    // A store that cannot be read answers as one with no picture; anything but a folder is no question at all.
    peek.mockRejectedValue(new Error('unreadable'));
    expect(await c.recentPicture(dir)).toBeNull();
    expect(await c.recentPicture(42)).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(check).not.toHaveBeenCalled();
    expect(drive.looks).toEqual([]);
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

  it('downloads them before asking for trust, which then reads the real manifest', async () => {
    const dir = await makeProject('untrusted');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    const { c, sent } = controller();
    const r = await c.open(dir);
    expect(r.ok).toBe(false);
    // The prompt names the project from its real manifest.
    expect(r.needsTrust?.name).toBe('untrusted');
    expect([...drive.downloads].sort()).toEqual([...evicted].sort());
    expect(drive.events.indexOf('read')).toBeGreaterThan(drive.events.lastIndexOf('downloaded'));
    expect(sent.at(-1)).toBeNull();
  });

  it('says plainly when the files cannot be downloaded, stops the rest, and leaves the folder as it was', async () => {
    const dir = await makeProject('offline');
    const drive = cloudDrive();
    const evicted = drive.evict(dir);
    // The first file asked for fails while the other fifteen are still on their way, held by the drive.
    void drive.hold();
    drive.refuses.add(evicted[0]);
    const { c, sent } = controller();
    const answer = await c.trustAndOpen(dir);
    expect(answer.ok).toBe(false);
    expect(answer.message).toContain('could not be downloaded');
    expect(answer.message).toContain('connected to the internet, then open the project again');
    expect(answer.message).toContain(dir);
    // The rest were stopped where they were, and none was begun after: nothing of the project was read or written.
    expect(drive.signals.every((s) => s.aborted)).toBe(true);
    expect(drive.downloads).toHaveLength(DOWNLOADS_AT_ONCE);
    expect(drive.events).not.toContain('read');
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
    expect(c.snapshot()).toBeNull();
    expect(sent.at(-1)).toBeNull();
    // Opened again once the drive can be reached, it downloads what is still in the cloud and opens.
    drive.refuses.clear();
    drive.release();
    expect(await c.trustAndOpen(dir)).toEqual({ ok: true });
    expect([...drive.cloud.keys()].filter((f) => f.startsWith(dir + sep))).toEqual([]);
  });

  it('is called off by the dialog’s Cancel at once, and only by a Cancel of the download it shows', async () => {
    const dir = await makeProject('cancelled');
    const drive = cloudDrive();
    drive.evict(dir);
    void drive.hold();
    const { c, sent } = controller();
    const opening = c.trustAndOpen(dir);
    await until(() => drive.inFlight === DOWNLOADS_AT_ONCE, 'the downloads to start');
    expect(sent).toEqual([expect.objectContaining({ done: 0 })]);
    const id = sent[0]!.id;
    // A Cancel for a download that has ended (another id), or the unpacking dialog's, calls nothing off.
    c.cancelDownload(id - 1);
    c.cancelUnpacking();
    expect(drive.signals.some((s) => s.aborted)).toBe(false);
    // Its own does, without waiting for the files on their way.
    c.cancelDownload(id);
    expect(await opening).toEqual({ ok: false });
    expect(drive.signals.every((s) => s.aborted)).toBe(true);
    expect(drive.events).not.toContain('read');
    expect(sent.at(-1)).toBeNull();
    expect(existsSync(join(dir, '.siteorigin/lock.json'))).toBe(false);
    expect(c.snapshot()).toBeNull();
    // Opened again, its download has an id of its own: a Cancel pressed late for the one called off leaves it be.
    const again = c.trustAndOpen(dir);
    await until(() => sent.filter((d) => d?.done === 0).length === 2, 'the second download to start');
    const next = sent.filter((d) => d?.done === 0)[1]!.id;
    expect(next).not.toBe(id);
    const before = drive.signals.length;
    c.cancelDownload(id);
    expect(drive.signals.slice(before).some((s) => s.aborted)).toBe(false);
    drive.release();
    expect(await again).toEqual({ ok: true });
  });
});

describe('the macOS look and download', () => {
  it.runIf(process.platform === 'darwin')(
    'finds no file in the cloud only in a local project, and reads a file through to download it',
    async () => {
      const dir = temp('local-files');
      mkdirSync(join(dir, 'src', 'routes'), { recursive: true });
      const page = join(dir, 'src', 'routes', '+page.svelte');
      writeFileSync(page, '<h1>Hi</h1>');
      mkdirSync(join(dir, 'node_modules', 'vite'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'vite', 'package.json'), '{}');
      expect(await darwinCloudFiles.cloudOnlyFiles(dir)).toEqual([]);
      expect(await darwinCloudFiles.cloudOnlyFiles(dir, { first: true })).toEqual([]);
      expect(await darwinCloudFiles.download(page, new AbortController().signal)).toBe(true);
      // One gone since it was found needs nothing; one that cannot be read through (a folder, here) was not downloaded.
      expect(await darwinCloudFiles.download(join(dir, 'missing.svelte'), new AbortController().signal)).toBe(true);
      expect(await darwinCloudFiles.download(join(dir, 'src', 'missing', 'x.svelte'), new AbortController().signal)).toBe(true);
      expect(await darwinCloudFiles.download(join(dir, 'src'), new AbortController().signal)).toBe(false);
      const stopped = new AbortController();
      stopped.abort();
      expect(await darwinCloudFiles.download(page, stopped.signal)).toBe(false);
    }
  );
});
