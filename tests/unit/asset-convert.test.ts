/**
 * Converting a library image in place to AVIF or WebP in Assets (#4635). The same picture, at its full size and the way
 * it shows, with its credits and colour profile, replaces the file every use shows, in one step that can be undone; the
 * old file stays for Undo. A picture that moves or holds more than one, one already in the format, one the conversion
 * would not make lighter, and one that changed meanwhile are left exactly as they were.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantReply, VariantRequest, WorkerHandle } from '../../src/main/project/media-client';

const env = vi.hoisted(() => ({ userData: '' }));

/** The preview's worker: ready at once, gone when asked to stop. */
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

const { importAsset, storeImageConversion, stopMediaWorker } = await import('../../src/main/project/assets');
const { handleVariantRequest, holdsMorePictures, renderConvert } = await import('../../src/main/project/image-variants');
const { contentModeRefusal } = await import('@pipeline/content-mode');
const { CONVERT_NOT_STILL, CONVERT_MORE_PICTURES, createVariantClient } = await import('../../src/main/project/media-client');
const { cleanPhoto, copyColourProfile } = await import('../../src/main/project/photo-metadata');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { applyOperations } = await import('@pipeline/apply');
const { validateOperation } = await import('@shared/ops');
const { convertTargets } = await import('@shared/picture-formats');
const { createStarterState } = await import('@catalogue/starters');
const { sampleId, themeSampleFiles } = await import('./theme-samples');
const { sha } = await import('../../src/main/project/fsutil');
/** Foundation's hero picture (a WebP), which the Business kit shows. */
const HERO = sampleId('hero');
type AssetRecord = import('@shared/types').AssetRecord;
type ProjectState = import('@shared/types').ProjectState;
type EditOperation = import('@shared/ops').EditOperation;

const dirs: string[] = [];
const temp = (name = 'files') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-convert-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

type Colour = 'red' | 'green' | 'blue' | 'white';
const RGB: Record<Colour, [number, number, number]> = {
  red: [220, 20, 20],
  green: [20, 200, 20],
  blue: [20, 20, 220],
  white: [250, 250, 250]
};

/** Four coloured quarters as they show (red top left, green top right, blue bottom left, white bottom right), `w` × `h`. */
function quarters(w: number, h: number): Buffer {
  const data = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c: Colour = y < h / 2 ? (x < w / 2 ? 'red' : 'green') : x < w / 2 ? 'blue' : 'white';
      data.set(RGB[c], (y * w + x) * 3);
    }
  return data;
}

/**
 * The quarters as a JPEG 96 wide and 64 high as it shows, its pixels stored turned, with the EXIF orientation that shows
 * them upright, and `exif` beside it.
 */
async function sidewaysJpeg(exif: Record<string, string> = {}): Promise<Buffer> {
  // Stored a quarter turn anticlockwise; orientation 6 tells a viewer to turn it clockwise to show it.
  const stored = await sharp(quarters(96, 64), { raw: { width: 96, height: 64, channels: 3 } })
    .rotate(270)
    .png()
    .toBuffer();
  return sharp(stored).jpeg({ quality: 100 }).withExif({ IFD0: exif }).withMetadata({ orientation: 6 }).toBuffer();
}

/** The colour nearest a pixel of a picture as it shows. */
async function colourAt(buf: Buffer, x: number, y: number): Promise<Colour> {
  const { data, info } = await sharp(buf).autoOrient().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  const px = [data[at], data[at + 1], data[at + 2]];
  const dist = (c: Colour) => RGB[c].reduce((n, v, i) => n + (v - px[i]) ** 2, 0);
  return (Object.keys(RGB) as Colour[]).sort((a, b) => dist(a) - dist(b))[0];
}

/** Write `data` as `name` in a fresh folder, and return its path. */
function sourceFile(name: string, data: Buffer): string {
  const src = temp('source');
  writeFileSync(join(src, name), data);
  return join(src, name);
}

/** A JPEG with a Multi-Picture Format index after its start, as an Ultra HDR photo has for its gain map. */
function withMpf(jpeg: Buffer): Buffer {
  const payload = Buffer.concat([Buffer.from('MPF\0', 'latin1'), Buffer.alloc(16)]);
  const len = Buffer.alloc(2);
  len.writeUInt16BE(payload.length + 2);
  return Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xff, 0xe2]), len, payload, jpeg.subarray(2)]);
}

describe('making the converted picture', () => {
  it('keeps the picture as it shows, at its full size, with its credits and no orientation left to turn it again', async () => {
    const jpeg = await sidewaysJpeg({ Artist: 'Ana Field', Copyright: 'Studio North' });
    for (const target of ['image/avif', 'image/webp'] as const) {
      const made = await renderConvert(jpeg, 'image/jpeg', target);
      expect(made).toMatchObject({ width: 96, height: 64 });
      const meta = await sharp(made.data).metadata();
      expect(meta.format).toBe(target === 'image/avif' ? 'heif' : 'webp');
      expect(meta.orientation ?? 1).toBe(1);
      expect(await colourAt(made.data, 8, 8)).toBe('red');
      expect(await colourAt(made.data, 88, 8)).toBe('green');
      expect(await colourAt(made.data, 8, 56)).toBe('blue');
      const credits = cleanPhoto(made.data)!.credits;
      expect(credits.tiff?.toString('latin1')).toContain('Ana Field');
      expect(credits.tiff?.toString('latin1')).toContain('Studio North');
    }
  });

  it('keeps a wide-gamut picture in its own colours, with its profile', async () => {
    const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: 0, g: 220, b: 20 } } })
      .withIccProfile('p3')
      .jpeg({ quality: 100 })
      .toBuffer();
    const source = (await sharp(jpeg).metadata()).icc!;
    for (const target of ['image/avif', 'image/webp'] as const) {
      const made = await renderConvert(jpeg, 'image/jpeg', target);
      const profile = (await sharp(made.data).metadata()).icc;
      // The source's own profile, cleaned as every copy's is: its pixels are still in its colours.
      expect(profile?.equals(copyColourProfile(source)!)).toBe(true);
    }
  });

  it('keeps see-through pixels, a PNG with them becoming a lossless WebP', async () => {
    const png = await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 0.5 } } })
      .png()
      .toBuffer();
    const webp = await renderConvert(png, 'image/png', 'image/webp');
    const { data } = await sharp(webp.data).raw().toBuffer({ resolveWithObject: true });
    // Lossless: the very pixels.
    expect([...data.subarray(0, 4)]).toEqual([0, 0, 255, 128]);
    const avif = await renderConvert(png, 'image/png', 'image/avif');
    expect((await sharp(avif.data).metadata()).hasAlpha).toBe(true);
  });

  it('refuses a picture that moves, one holding more than one picture, and one already in the format', async () => {
    const frame = (r: number, b: number) =>
      sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 0, b } } })
        .png()
        .toBuffer();
    const animatedWebp = await sharp([await frame(200, 0), await frame(0, 200)], { join: { animated: true } })
      .webp({ loop: 0 })
      .toBuffer();
    await expect(renderConvert(animatedWebp, 'image/webp', 'image/avif')).rejects.toThrow(CONVERT_MORE_PICTURES);
    const gif = await sharp([await frame(200, 0), await frame(0, 200)], { join: { animated: true } })
      .gif()
      .toBuffer();
    await expect(renderConvert(gif, 'image/gif', 'image/avif')).rejects.toThrow(CONVERT_NOT_STILL);
    // An animated PNG: an animation control chunk before its image data.
    const still = await frame(200, 0);
    const actl = Buffer.concat([Buffer.from([0, 0, 0, 8]), Buffer.from('acTL', 'ascii'), Buffer.alloc(12)]);
    const apng = Buffer.concat([still.subarray(0, 33), actl, still.subarray(33)]);
    await expect(renderConvert(apng, 'image/png', 'image/webp')).rejects.toThrow(CONVERT_NOT_STILL);
    // An AVIF image sequence.
    const sequence = Buffer.from(await sharp(still).avif().toBuffer());
    sequence.write('avis', 8, 'latin1');
    await expect(renderConvert(sequence, 'image/avif', 'image/webp')).rejects.toThrow(CONVERT_NOT_STILL);
    // A JPEG with a gain map or depth map after it, which a browser on an HDR screen draws with.
    const jpeg = await sharp(still).jpeg().toBuffer();
    expect(holdsMorePictures(jpeg, 'image/jpeg')).toBe(false);
    expect(holdsMorePictures(withMpf(jpeg), 'image/jpeg')).toBe(true);
    await expect(renderConvert(withMpf(jpeg), 'image/jpeg', 'image/avif')).rejects.toThrow(CONVERT_MORE_PICTURES);
    await expect(renderConvert(await sharp(still).webp().toBuffer(), 'image/webp', 'image/webp')).rejects.toThrow(/already/);
  });
});

describe('pictures that hold more than the one a conversion keeps', () => {
  it('reads a WebP marked as an animation by its flag, even with one frame, and refuses it in the worker before decoding', async () => {
    // An extended WebP (its credits make it one), still: the flag is off.
    const still = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#c03' } })
      .withExif({ IFD0: { Artist: 'Ana Field' } })
      .webp()
      .toBuffer();
    expect(still.toString('latin1', 12, 16)).toBe('VP8X');
    expect(holdsMorePictures(still, 'image/webp')).toBe(false);
    const flagged = Buffer.from(still);
    flagged[20] |= 0x02;
    expect(holdsMorePictures(flagged, 'image/webp')).toBe(true);
    // The worker says why from the bytes, before the decoder can call the picture unreadable for some other reason.
    const bytes = (b: Buffer) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
    expect(
      await handleVariantRequest({ id: 7, kind: 'convert', data: bytes(flagged), mime: 'image/webp', width: 0, target: 'image/avif' })
    ).toEqual({ id: 7, ok: false, error: CONVERT_MORE_PICTURES });
    const reply = await handleVariantRequest({
      id: 8,
      kind: 'convert',
      data: bytes(still),
      mime: 'image/webp',
      width: 0,
      target: 'image/avif'
    });
    expect(reply).toMatchObject({ id: 8, ok: true, converted: { width: 16, height: 16 } });
  });
});

describe('which images can be converted', () => {
  const image = (over: Partial<AssetRecord> = {}): AssetRecord => ({
    id: 'a_photo',
    name: 'Team photo',
    file: 'static/assets/team-1a2b3c4d.jpg',
    mime: 'image/jpeg',
    bytes: 1000,
    hash: '1'.repeat(64),
    width: 400,
    height: 300,
    kind: 'image',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...over
  });

  it('offers AVIF first, and never the format the image is already in', () => {
    expect(convertTargets(image())).toEqual(['image/avif', 'image/webp']);
    expect(convertTargets(image({ mime: 'image/png', file: 'static/assets/logo-1a2b3c4d.png' }))).toEqual(['image/avif', 'image/webp']);
    expect(convertTargets(image({ mime: 'image/webp', file: 'static/assets/a-1a2b3c4d.webp' }))).toEqual(['image/avif']);
    expect(convertTargets(image({ mime: 'image/avif', file: 'static/assets/a-1a2b3c4d.avif' }))).toEqual(['image/webp']);
  });

  it('offers nothing for an SVG, a GIF, a picture of unknown size or too many pixels, or a file outside the library folder', () => {
    expect(convertTargets(image({ mime: 'image/svg+xml', file: 'static/assets/a-1a2b3c4d.svg' }))).toEqual([]);
    expect(convertTargets(image({ mime: 'image/gif', file: 'static/assets/a-1a2b3c4d.gif' }))).toEqual([]);
    expect(convertTargets(image({ width: undefined, height: undefined }))).toEqual([]);
    expect(convertTargets(image({ width: 20_000, height: 10_000 }))).toEqual([]);
    expect(convertTargets(image({ file: 'static/other/team.jpg' }))).toEqual([]);
    // Each part on its own.
    expect(convertTargets(image({ kind: 'video' }))).toEqual([]);
    expect(convertTargets(image({ height: 0 }))).toEqual([]);
    // A WebP is at most 16,383 pixels on a side: a long panorama can only become an AVIF.
    expect(convertTargets(image({ width: 16_384, height: 100 }))).toEqual(['image/avif']);
    expect(convertTargets(image({ width: 16_383, height: 100 }))).toEqual(['image/avif', 'image/webp']);
    expect(convertTargets(image({ width: 100, height: 16_384 }))).toEqual(['image/avif']);
    expect(convertTargets(image({ kind: 'document', mime: 'application/pdf', file: 'static/assets/a-1a2b3c4d.pdf' }))).toEqual([]);
  });
});

describe('the asset.convert operation', () => {
  const state = (over: Partial<AssetRecord> = {}): ProjectState => {
    const s = createStarterState('blank', 'Convert', true);
    s.assets.assets.a_photo = {
      id: 'a_photo',
      name: 'Team photo',
      file: 'static/assets/team-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 1000,
      hash: '1'.repeat(64),
      width: 400,
      height: 300,
      kind: 'image',
      originalName: 'Team photo.jpg',
      description: 'The team outside the studio, in May.',
      altSuggestion: 'The team outside the studio',
      variants: [{ width: 160, file: 'static/assets/team-1a2b3c4d-160w.jpg' }],
      createdAt: '2026-01-01T00:00:00.000Z',
      ...over
    };
    return s;
  };
  const op = (over: Partial<Extract<EditOperation, { type: 'asset.convert' }>> = {}): EditOperation => ({
    type: 'asset.convert',
    assetId: 'a_photo',
    file: 'static/assets/team-5e6f7a8b.avif',
    mime: 'image/avif',
    bytes: 400,
    hash: '2'.repeat(64),
    width: 400,
    height: 300,
    copiesPending: true,
    ...over
  });

  it('gives the image its new file and keeps everything the author gave it', () => {
    const before = state({
      edit: {
        rotate: 90,
        source: { file: 'static/assets/team-0a0b0c0d.jpg', mime: 'image/jpeg', bytes: 2000, hash: '3'.repeat(64), width: 300, height: 400 }
      }
    });
    expect(validateOperation(op())).toMatchObject({ ok: true });
    const { state: after } = applyOperations(before, [op()]);
    const { variants: _v, edit: _e, ...kept } = before.assets.assets.a_photo;
    void [_v, _e];
    expect(after.assets.assets.a_photo).toEqual({
      ...kept,
      file: 'static/assets/team-5e6f7a8b.avif',
      mime: 'image/avif',
      bytes: 400,
      hash: '2'.repeat(64),
      copiesPending: true
    });
  });

  it('waits for copies only when the op says so, leaves the project it was given alone, and is design in Content mode', () => {
    const before = state({ copiesPending: true });
    const was = structuredClone(before.assets.assets.a_photo);
    const { state: after } = applyOperations(before, [op({ copiesPending: undefined })]);
    expect(after.assets.assets.a_photo.copiesPending).toBeUndefined();
    expect(before.assets.assets.a_photo).toEqual(was);
    // A lossy copy of a design's picture, or a crop made permanent, is the site's design: Content mode refuses it.
    const content = state();
    content.manifest.editingMode = 'content';
    expect(contentModeRefusal(content, [op()])).toMatchObject({ operationIndex: 0 });
  });

  it('refuses the same format, another size, a file named for another format, and anything but an image', () => {
    const fails = (o: EditOperation, message: RegExp, s = state()) => expect(() => applyOperations(s, [o])).toThrow(message);
    fails(op(), /already in that format/, state({ mime: 'image/avif', file: 'static/assets/team-1a2b3c4d.avif' }));
    fails(op({ width: 401 }), /must keep its size/);
    fails(op({ height: 299 }), /must keep its size/);
    fails(op({ file: 'static/assets/team-5e6f7a8b.webp' }), /named for its format/);
    fails(op(), /can't be converted/, state({ kind: 'document', mime: 'application/pdf', file: 'static/assets/team-1a2b3c4d.pdf' }));
    expect(validateOperation({ ...op(), mime: 'image/png' } as EditOperation)).toMatchObject({ ok: false });
  });
});

/** A media worker that reads requests and never answers them. */
class SilentWorker implements WorkerHandle {
  sent: VariantRequest[] = [];
  listeners: Array<(m: VariantReply) => void> = [];
  killed = false;
  postMessage(m: VariantRequest) {
    this.sent.push(m);
  }
  on(event: string, listener: never) {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  kill() {
    this.killed = true;
    return true;
  }
}

describe('the media client’s conversion', () => {
  it('stops the worker when the conversion takes too long, and says no more than that it failed', async () => {
    const workers: SilentWorker[] = [];
    const client = createVariantClient(() => (workers.push(new SilentWorker()), workers[workers.length - 1]), { convertTimeoutMs: 50 });
    const r = await client.convert(Buffer.from([1, 2, 3]), 'image/jpeg', 'image/avif', 100);
    expect(r).toEqual({ ok: false, unreadable: false });
    expect(workers[0].sent.map((m) => [m.kind, m.target])).toEqual([['convert', 'image/avif']]);
    expect(workers[0].killed).toBe(true);
    client.stop();
  });
});

describe('storing the converted picture', () => {
  it('writes it beside the old file, named as it is, and leaves the old file for Undo', async () => {
    const dir = temp('project');
    const jpeg = await sidewaysJpeg({ Artist: 'Ana Field' });
    const { record } = await importAsset(dir, sourceFile('team.jpg', jpeg), []);
    expect(record).toMatchObject({ mime: 'image/jpeg', width: 96, height: 64 });
    const stored = await storeImageConversion(dir, record, 'image/webp');
    if ('lighter' in stored) throw new Error('expected a lighter file');
    expect(stored).toMatchObject({ mime: 'image/webp', width: 96, height: 64, copiesPending: true });
    expect(stored.file).toMatch(/^static\/assets\/team-[a-f0-9]{8}\.webp$/);
    expect(stored.bytes).toBeLessThan(record.bytes);
    expect(sha(readFileSync(join(dir, stored.file)))).toBe(stored.hash);
    expect(readFileSync(join(dir, record.file)).equals(jpeg)).toBe(true);
  });

  it('writes nothing for a file that changed, went missing, would be no lighter, or is not the picture recorded', async () => {
    const dir = temp('project');
    const jpeg = await sidewaysJpeg();
    const { record } = await importAsset(dir, sourceFile('team.jpg', jpeg), []);
    const files = () => readdirSync(join(dir, 'static/assets')).sort();
    const was = files();
    // Changed on disk after it was read, before the new file is written: the old file would no longer be what Undo shows.
    const swap = async (write: () => Promise<void>) => {
      // The same length: only its stamp says it is another file.
      const other = Buffer.from(jpeg);
      other[other.length - 3] ^= 0xff;
      writeFileSync(join(dir, record.file), other);
      await write();
      return true;
    };
    await expect(storeImageConversion(dir, record, 'image/avif', swap)).rejects.toThrow(/changed while it was being converted/);
    expect(files()).toEqual(was);
    await expect(storeImageConversion(dir, record, 'image/avif')).rejects.toThrow(/is not the picture the library recorded/);
    rmSync(join(dir, record.file));
    await expect(storeImageConversion(dir, record, 'image/avif')).rejects.toThrow(/is missing from the project folder/);
    // The project could not be written: nothing is.
    writeFileSync(join(dir, record.file), jpeg);
    await expect(storeImageConversion(dir, record, 'image/avif', async () => false)).rejects.toThrow(
      /was not converted because the project was closed/
    );
    expect(files()).toEqual(was);
    // A tiny picture: AVIF's own container outweighs it.
    const tiny = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#808080' } })
      .png()
      .toBuffer();
    const small = (await importAsset(dir, sourceFile('dot.png', tiny), [])).record;
    const before = files();
    expect(await storeImageConversion(dir, small, 'image/avif')).toEqual({ lighter: false, bytes: expect.any(Number) });
    expect(files()).toEqual(before);
    await expect(storeImageConversion(dir, { ...record, mime: 'image/gif' }, 'image/avif')).rejects.toThrow(/can't be converted to AVIF/);
  });
});

async function openProject(): Promise<{ c: InstanceType<typeof Controller>; dir: string }> {
  const dir = temp('project');
  const state = createStarterState('business', 'Convert Room', true);
  for (const a of themeSampleFiles()) {
    if (!state.assets.assets[a.id]) continue;
    const { record } = await importAsset(dir, a.path, []);
    state.assets.assets[a.id] = { ...record, id: a.id, name: a.name, altSuggestion: a.alt };
  }
  const created = await ProjectSession.create(dir, state);
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  const lock = JSON.stringify({ name: 'site', lockfileVersion: 3, requires: true, packages: { '': { name: 'site' } } }, null, 2) + '\n';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'package-lock.json'), lock);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha(lock + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, dir };
}

async function until(check: () => boolean, what: string, ms = 30_000) {
  for (let i = 0; i < ms / 20 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
  if (!check()) throw new Error(`Timed out waiting for ${what}`);
}

describe('converting in Assets', () => {
  it('converts an image everywhere it is used in one step, which Undo takes back to the old file', async () => {
    const { c, dir } = await openProject();
    const s = c.session!;
    const opening = c.snapshot()!.workspaceKey;
    const hero = s.state.assets.assets[HERO];
    expect(hero.mime).toBe('image/webp');
    const uses = c.snapshot()!.assetUsage[HERO];
    expect(uses).toBeGreaterThan(0);
    const places = JSON.stringify(s.state).match(new RegExp(`"assetId":"${HERO}"[^}]*`, 'g'));
    const steps = c.snapshot()!.history.entries.length;

    // Already that format: nothing to do.
    expect(await c.convertImage(HERO, { target: 'image/webp', expected: { file: hero.file, hash: hero.hash }, opening })).toEqual({
      ok: true,
      message: 'Hero interior is already WebP.'
    });
    // A dialog opened on another picture is too late.
    expect(await c.convertImage(HERO, { target: 'image/avif', expected: { file: hero.file, hash: '0'.repeat(64) }, opening })).toEqual({
      ok: false,
      message: 'Hero interior changed while it was being converted, so it was left as it is. Try again.'
    });
    // A project opened again since.
    expect(
      await c.convertImage(HERO, { target: 'image/avif', expected: { file: hero.file, hash: hero.hash }, opening: 'other' })
    ).toMatchObject({
      ok: false
    });
    expect(s.state.assets.assets[HERO]).toEqual(hero);

    const r = await c.convertImage(HERO, { target: 'image/avif', expected: { file: hero.file, hash: hero.hash }, opening });
    expect(r).toMatchObject({ ok: true, entryId: expect.any(String), revision: s.revision, before: hero.bytes });
    expect(r.after).toBeLessThan(hero.bytes);
    expect(c.snapshot()!.history.entries.length).toBe(steps + 1);
    expect(c.snapshot()!.history.entries.find((e) => e.id === r.entryId)).toMatchObject({
      applied: true,
      label: 'Convert Hero interior to AVIF'
    });
    const converted = s.state.assets.assets[HERO];
    expect(converted).toMatchObject({
      id: HERO,
      name: hero.name,
      altSuggestion: hero.altSuggestion,
      mime: 'image/avif',
      width: hero.width,
      height: hero.height,
      bytes: r.after
    });
    expect(converted.file).toMatch(/\.avif$/);
    expect(sha(readFileSync(join(dir, converted.file)))).toBe(converted.hash);
    // Every use still shows the image, with the alt text it had.
    expect(c.snapshot()!.assetUsage[HERO]).toBe(uses);
    expect(JSON.stringify(s.state).match(new RegExp(`"assetId":"${HERO}"[^}]*`, 'g'))).toEqual(places);
    // Its responsive copies are made of the new file once it lands, with no step of their own.
    await until(() => !s.state.assets.assets[HERO].copiesPending && !!s.state.assets.assets[HERO].variants?.length, 'the copies');
    for (const v of s.state.assets.assets[HERO].variants!) expect(existsSync(join(dir, v.file))).toBe(true);
    expect(c.snapshot()!.history.entries.length).toBe(steps + 1);

    // Undo puts the old file back in every place, its copies with it.
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets[HERO]).toEqual(hero);
    expect(sha(readFileSync(join(dir, hero.file)))).toBe(hero.hash);
    for (const v of hero.variants ?? []) expect(existsSync(join(dir, v.file))).toBe(true);
    expect((await s.redo()).ok).toBe(true);
    expect(s.state.assets.assets[HERO]).toMatchObject({ file: converted.file, hash: converted.hash, mime: 'image/avif' });
  }, 120_000);

  it('is the editor’s alone: an AI request cannot convert an image', async () => {
    const { c } = await openProject();
    const s = c.session!;
    const hero = s.state.assets.assets[HERO];
    const r = await s.apply(
      {
        operations: [
          {
            type: 'asset.convert',
            assetId: HERO,
            file: 'static/assets/hero-1a2b3c4d.avif',
            mime: 'image/avif',
            bytes: 10,
            hash: '2'.repeat(64),
            width: hero.width!,
            height: hero.height!
          }
        ]
      },
      { label: 'Convert', source: 'ai' }
    );
    expect(r).toMatchObject({
      ok: false,
      error: { code: 'SCOPE_MISMATCH', message: expect.stringMatching(/Only the editor can convert an image/) }
    });
    expect(s.state.assets.assets[HERO]).toEqual(hero);
  }, 60_000);

  it('leaves a read-only project as it is', async () => {
    const { c } = await openProject();
    const s = c.session!;
    const hero = s.state.assets.assets[HERO];
    (s as unknown as { readOnly: { reason: string } | null }).readOnly = { reason: 'Another app has this project open.' };
    expect(
      await c.convertImage(HERO, {
        target: 'image/avif',
        expected: { file: hero.file, hash: hero.hash },
        opening: c.snapshot()!.workspaceKey
      })
    ).toEqual({ ok: false, message: 'Another app has this project open.' });
    (s as unknown as { readOnly: null }).readOnly = null;
    // Content mode protects how pictures look: refused before anything is made.
    expect((await c.setEditingMode(c.snapshot()!.workspaceKey, 'content')).ok).toBe(true);
    expect(
      await c.convertImage(HERO, {
        target: 'image/avif',
        expected: { file: hero.file, hash: hero.hash },
        opening: c.snapshot()!.workspaceKey
      })
    ).toEqual({ ok: false, message: expect.stringMatching(/^Converting an image changes how it looks\. Content mode protects/) });
    expect((await c.setEditingMode(c.snapshot()!.workspaceKey, 'full')).ok).toBe(true);
    expect(s.state.assets.assets[HERO]).toEqual(hero);
  }, 60_000);
});
