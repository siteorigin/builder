/** An image the assistant imports from the web (#3272), landing in the open project as one of its run's own changes. */
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';

const env = vi.hoisted(() => ({ userData: '' }));

class FakeRuntime extends EventEmitter {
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
    if (!this.exited) queueMicrotask(() => this.emit('exit', 0));
    this.exited = true;
    return true;
  }
}

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: (path: string) => (path.endsWith('media-worker.js') ? new InlineMediaWorker() : new FakeRuntime()) }
}));

const { importImageBytes, stopMediaWorker } = await import('../../src/main/project/assets');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { createStarterState } = await import('@catalogue/starters');

/** A whole PNG of one colour, `width` by `height`. */
const png = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 40, g: 80, b: 60 } } })
    .png()
    .toBuffer();
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" onload="alert(1)"><script>alert(2)</script><path d="M0 0h24v24H0z"/></svg>';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-agent-images-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => void (env.userData = temp('userdata')));
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

/** A project an AI run `run_1` holds, whose images come from `replies`. */
async function openRun(replies: Record<string, { bytes: Buffer; mime: string }>) {
  const dir = temp('project');
  await (await ProjectSession.create(dir, createStarterState('business', 'Kiln', false))).close();
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  const run = { id: 'run_1' as string | null };
  c.aiRunId = () => run.id;
  c.aiBusy = () => run.id !== null;
  c.remoteImageFetch = async (url) => ({ ...replies[url], size: replies[url].bytes.length });
  expect(await c.session!.beginRun('run_1')).toBeNull();
  return { c, dir, s: c.session!, run, images: c.agentImages()! };
}
const live = () => new AbortController().signal;

describe('an image the assistant imports', () => {
  it('lands with its copies as the run’s own change, once however often it is imported', async () => {
    const { s, dir, images } = await openRun({
      'https://kiln.example/oven.png': { bytes: await png(1600, 900), mime: 'image/png' },
      'https://cdn.example/same.png': { bytes: await png(1600, 900), mime: 'image/png' }
    });
    const before = { revision: s.revision, entries: s.historyInfo().entries.length };
    const r = await images.add('run_1', { url: 'https://kiln.example/oven.png', fileName: 'Wood oven', alt: 'A wood-fired oven' }, live());
    if (!r.ok) throw new Error(r.message);
    expect(r).toMatchObject({
      existing: false,
      asset: {
        kind: 'image',
        mime: 'image/png',
        width: 1600,
        height: 900,
        altSuggestion: 'A wood-fired oven',
        file: expect.stringMatching(/^static\/assets\/wood-oven-[0-9a-f]{8}\.png$/)
      }
    });
    expect(r.ops).toEqual([{ type: 'asset.add', asset: r.asset }]);
    expect(r.asset.copiesPending).toBeUndefined();
    expect(r.asset.variants!.length).toBeGreaterThan(0);
    for (const f of [r.asset.file, ...r.asset.variants!.map((v) => v.file)]) expect(existsSync(join(dir, f)), f).toBe(true);
    expect(s.state.assets.assets[r.asset.id]).toEqual(r.asset);
    expect(s.revision).toBe(before.revision + 1);
    expect(s.historyInfo().entries).toHaveLength(before.entries);
    // Again, and from another address: the record the library has, as it is.
    for (const url of ['https://kiln.example/oven.png', 'https://cdn.example/same.png'])
      expect(await images.add('run_1', { url, alt: 'Other words' }, live())).toEqual({ ok: true, asset: r.asset, existing: true, ops: [] });
    expect(s.revision).toBe(before.revision + 1);
    // One whose file has left the project folder is given it back.
    unlinkSync(join(dir, r.asset.file));
    expect(await images.add('run_1', { url: 'https://kiln.example/oven.png' }, live())).toMatchObject({ ok: true, existing: true });
    expect(existsSync(join(dir, r.asset.file))).toBe(true);
    // The run undone takes the record with it.
    expect((await s.abortRun()).restored).toBe(true);
    expect(s.state.assets.assets[r.asset.id]).toBeUndefined();
  });

  it('keeps an SVG without what no site image may have, and refuses a damaged picture in the importer’s words', async () => {
    const { s, dir, images } = await openRun({
      'https://kiln.example/logo.svg': { bytes: Buffer.from(SVG), mime: 'image/svg+xml' },
      'https://kiln.example/cut.png': { bytes: (await png(64, 64)).subarray(0, 60), mime: 'image/png' }
    });
    const r = await images.add('run_1', { url: 'https://kiln.example/logo.svg' }, live());
    if (!r.ok) throw new Error(r.message);
    expect(r.asset).toMatchObject({ mime: 'image/svg+xml', width: 24, height: 24 });
    expect(readFileSync(join(dir, r.asset.file), 'utf8')).not.toMatch(/script|onload|alert/);
    const revision = s.revision;
    const cut = await images.add('run_1', { url: 'https://kiln.example/cut.png' }, live());
    expect(cut).toMatchObject({ ok: false, message: expect.not.stringMatching(/was not imported/) });
    expect(s.revision).toBe(revision);
  });

  it('never takes the place of another image that shares the start of its hash', async () => {
    const dir = temp('names');
    const bytes = await png(32, 32);
    const first = await importImageBytes(dir, 'oven.png', bytes, []);
    const other = { ...first.record, hash: `${first.record.hash.slice(0, 8)}${'0'.repeat(56)}` };
    unlinkSync(join(dir, first.record.file));
    await expect(importImageBytes(dir, 'oven.png', bytes, [other])).rejects.toThrow(/take the place of another image/);
    expect(existsSync(join(dir, first.record.file))).toBe(false);
    // One no record names any more, kept for Undo.
    writeFileSync(join(dir, first.record.file), 'another picture');
    await expect(importImageBytes(dir, 'oven.png', bytes, [])).rejects.toThrow(/take the place of another image/);
    expect(readFileSync(join(dir, first.record.file), 'utf8')).toBe('another picture');
    // Nor another's copies, whatever its own file is called.
    const large = await png(1600, 900);
    const made = await importImageBytes(dir, 'hall.png', large, []);
    const copy = made.record.variants![0].file;
    unlinkSync(join(dir, made.record.file));
    writeFileSync(join(dir, copy), 'another copy');
    await expect(importImageBytes(dir, 'hall.png', large, [])).rejects.toThrow(/take the place of another image/);
    expect(readFileSync(join(dir, copy), 'utf8')).toBe('another copy');
    expect(existsSync(join(dir, made.record.file))).toBe(false);
    // Nothing is written when the run ends as its files are compared.
    const stopped = temp('stopped');
    await expect(
      importImageBytes(stopped, 'hall.png', large, [], undefined, () => {
        throw new Error('Canceled');
      })
    ).rejects.toThrow('Canceled');
    expect(existsSync(join(stopped, 'static'))).toBe(false);
  });

  it('writes nothing when the run is stopped as its turn to write comes', async () => {
    const { s, dir, images } = await openRun({ 'https://kiln.example/oven.png': { bytes: await png(64, 64), mime: 'image/png' } });
    const stop = new AbortController();
    const whileOwner = s.whileOwner.bind(s);
    s.whileOwner = (async (fn: () => Promise<void>) => (stop.abort(), whileOwner(fn))) as typeof s.whileOwner;
    expect(await images.add('run_1', { url: 'https://kiln.example/oven.png' }, stop.signal)).toEqual({ ok: false, message: 'Canceled' });
    expect(
      existsSync(join(dir, 'static', 'assets')) ? readdirSync(join(dir, 'static', 'assets')).filter((f) => f.startsWith('oven')) : []
    ).toEqual([]);
    expect(s.state.assets.assets).toEqual({});
  });

  it('adds nothing for a run that was stopped, or one that no longer holds the project', async () => {
    const { c, s, run, images } = await openRun({});
    const revision = s.revision;
    const image = { url: 'https://kiln.example/oven.png' };
    expect(await images.add('run_other', image, live())).toEqual({ ok: false, message: 'Canceled' });
    expect(await images.add('run_1', image, AbortSignal.abort())).toEqual({ ok: false, message: 'Canceled' });
    // Stopped once it has arrived, and the run over by then.
    const stop = new AbortController();
    c.remoteImageFetch = async () => (stop.abort(), { bytes: await png(8, 8), size: 1, mime: 'image/png' });
    expect(await images.add('run_1', image, stop.signal)).toEqual({ ok: false, message: 'Canceled' });
    c.remoteImageFetch = async () => ((run.id = null), { bytes: await png(8, 8), size: 1, mime: 'image/png' });
    expect(await images.add('run_1', image, live())).toEqual({ ok: false, message: 'Canceled' });
    expect(s.revision).toBe(revision);
    expect(s.state.assets.assets).toEqual({});
  });
});
