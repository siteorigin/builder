/**
 * Phone and camera photos (issue #230). A HEIC photo becomes an upright JPEG copy where the platform can decode it,
 * and is refused with a specific way forward where it can't. A large JPEG or PNG can be added, or replaced in the
 * library, as a web-sized copy. The review says what each file will become before anything is written, and the
 * author's own files are only ever read.
 */
import { EventEmitter } from 'node:events';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  promises,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';
import { ascii, be32, le32, short, tiff, undef, xmpPacket, type Entry } from './fixtures/photos';

/**
 * Each of these encodes and decodes several multi-megapixel images: a few seconds alone, but a busy runner runs the suite with
 * more workers than its runner has cores, and libvips's own threads then queue behind every other file's. Budgeted
 * for that, still short of anything that would hide a hang.
 */
const IMAGE_WORK_MS = 180_000;

const env = vi.hoisted(() => ({ userData: '' }));

/** The preview's worker: ready at once, holding its updates for a save when asked, gone when asked to stop. */
class FakeRuntime extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: (m as { id?: string }).id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (!this.exited) queueMicrotask(() => this.emit('exit', 0));
    this.exited = true;
    return true;
  }
}

/** While `held` is set, the copies an import makes once its pictures have landed (#979) wait for it to settle. */
const later = vi.hoisted(() => ({
  held: null as Promise<void> | null,
  asked: 0,
  requests: [] as Array<{ kind: string; bytes: number; weighed?: boolean }>,
  failLibrary: false,
  copyHeld: null as Promise<void> | null,
  releaseCopy: null as (() => void) | null
}));

/** The media worker, run in this process by the code the real worker runs. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    later.requests.push({
      kind: m.kind ?? 'variants',
      bytes: m.data.byteLength,
      ...(m.library ? { weighed: m.library.known.includes(m.library.expect) } : {})
    });
    if (m.kind === 'library' && later.failLibrary)
      return void queueMicrotask(() => this.emit('message', { id: m.id, ok: false, error: 'The worker failed.' }));
    // A picture's whole set of copies, with no check first and no copies named: what makePendingCopies asks for.
    const copies = (!m.kind || m.kind === 'variants') && !m.check && !m.targets;
    if (copies) later.asked++;
    void (copies && later.held ? later.held : Promise.resolve())
      .then(() => import('../../src/main/project/image-variants'))
      .then(({ handleVariantRequest }) => handleVariantRequest(m, (early) => this.emit('message', early)))
      // While `copyHeld` is set, a library image's copy is held back once what it says has gone ahead.
      .then(async (r) => (m.kind === 'library' && later.copyHeld && r.ok && r.web ? (await later.copyHeld, r) : r))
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

const {
  checkPixels,
  IMPORT_IMAGE_EXTENSIONS,
  importAsset,
  importAssetBatch,
  importPackageImage,
  locateAssetFile,
  makePendingCopies,
  MEDIA_PARALLEL,
  noConverterReason,
  reviewImportFile,
  isOpaquePicture,
  stopMediaWorker,
  webCopySize,
  WEB_EDGE,
  LIGHTER_SHARE
} = await import('../../src/main/project/assets');
const { PastedImages } = await import('../../src/main/pasted-images');
const { downloadUrlImages } = await import('../../src/main/url-images');
const { generateProject } = await import('../../src/generator/index');
const { heicDecoder } = await import('../../src/main/project/photo-convert');
const { WEB_EDGE: WORKER_WEB_EDGE } = await import('../../src/main/project/image-variants');
const { cleanPhoto, copyColourProfile, photoMetadata, tiffCredits } = await import('../../src/main/project/photo-metadata');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { assetUsages } = await import('@pipeline/apply');
const { createStarterState } = await import('@catalogue/starters');
const { themeSampleFiles } = await import('./theme-samples');
/** The theme's sample pictures, Foundation's: the first is its hero picture, which the Business kit shows. */
const SAMPLES = themeSampleFiles();
const { sha } = await import('../../src/main/project/fsutil');

const HEIC = readFileSync(join(import.meta.dirname, 'fixtures/portrait-rotated.heic'));
/** sips is part of macOS: the real conversion runs only there. */
const canConvert = process.platform === 'darwin' && existsSync('/usr/bin/sips');

const dirs: string[] = [];
const temp = (name = 'files') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-photo-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  // A copy held back by a test that did not finish is let go, so no later test waits behind it.
  later.releaseCopy?.();
  later.copyHeld = later.releaseCopy = null;
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

/** Write `data` as `name` in a fresh folder, and return its path. */
function sourceFile(name: string, data: Buffer): string {
  const src = temp('source');
  writeFileSync(join(src, name), data);
  return join(src, name);
}

let grain = 0;
/**
 * A photo-like picture that is large in bytes, so it is offered a web-sized copy, yet quick to resize and encode: a
 * gradient under a light grain, different every time (a library remembers the copies it has weighed by content). A
 * PNG is stored uncompressed and a JPEG at quality 95, which keeps a 3000 × 2000 one over 1.5 MB. Gaussian noise would
 * be as large, but encoding its AVIF copies takes seconds each. `alpha` adds an opaque alpha channel.
 */
const noisy = async (width: number, height: number, format: 'jpeg' | 'png', alpha = false) => {
  const channels = alpha ? 4 : 3;
  const raw = new Uint8ClampedArray(width * height * channels);
  let s = ++grain * 0x9e3779b9 || 1;
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += channels) {
      s ^= s << 13;
      s ^= s >>> 17;
      s ^= s << 5;
      const n = ((s & 0xff) - 128) / 12;
      raw[i] = (x * 255) / width + n;
      raw[i + 1] = (y * 255) / height + n;
      raw[i + 2] = 128 + n;
      if (alpha) raw[i + 3] = 255;
    }
  const img = sharp(Buffer.from(raw.buffer), { raw: { width, height, channels } });
  return (format === 'png' ? img.png({ compressionLevel: 0 }) : img.jpeg({ quality: 95 })).toBuffer();
};

/** Gaussian noise, which no encoder can make much smaller: for a web-sized copy that is itself still large. */
const incompressible = async (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 50 } } })
    .png({ compressionLevel: 1 })
    .toBuffer();

/** A record's copies in one format (by their files' extension), as their widths. */
/**
 * A picture's copies, exactly: `smaller` in its own format (`ext`), a WebP set reaching `full` (a WebP's own copies are
 * its set), and an AVIF set the same widths, which only an AVIF always has; any other picture has it or not
 * (`avif`, when the test knows). Nothing else.
 */
function expectCopies(
  r: { variants?: Array<{ width: number; file: string }> },
  ext: string,
  smaller: number[],
  full: number,
  avif?: boolean
) {
  const listed = (r.variants ?? []).map((v) => `${v.width} ${v.file.split('.').pop()}`);
  const set = (e: string) => [...smaller, full].map((w) => `${w} ${e}`);
  const own = smaller.map((w) => `${w} ${ext}`);
  const without = ext === 'webp' ? own : ext === 'avif' ? [...own, ...set('webp')] : [...own, ...set('webp')];
  const withAvif = ext === 'avif' ? without : [...without, ...set('avif')];
  const sorted = (l: string[]) => [...l].sort();
  const expected = ext === 'avif' || avif === true ? [withAvif] : avif === false ? [without] : [without, withAvif];
  expect(expected.map(sorted), `${ext} copies`).toContainEqual(sorted(listed));
  // Narrowest first.
  expect(
    (r.variants ?? []).map((v) => v.width),
    'narrowest first'
  ).toEqual([...(r.variants ?? [])].map((v) => v.width).sort((a, b) => a - b));
}

async function pixel(buf: Buffer, x: number, y: number) {
  const { data, info } = await sharp(buf).raw().toBuffer({ resolveWithObject: true });
  const at = (y * info.width + x) * info.channels;
  return { r: data[at], g: data[at + 1], b: data[at + 2] };
}

/** The fixture shows red on top, blue below and a green strip down its right edge once turned upright. */
async function expectUpright(buf: Buffer, width: number, height: number) {
  const m = await sharp(buf).metadata();
  expect([m.width, m.height, m.orientation]).toEqual([width, height, undefined]);
  const top = await pixel(buf, Math.round(width * 0.3), Math.round(height * 0.2));
  const bottom = await pixel(buf, Math.round(width * 0.3), Math.round(height * 0.8));
  const right = await pixel(buf, width - 4, Math.round(height * 0.5));
  expect(top.r).toBeGreaterThan(200);
  expect(top.b).toBeLessThan(60);
  expect(bottom.b).toBeGreaterThan(200);
  expect(bottom.r).toBeLessThan(60);
  expect(right.g).toBeGreaterThan(200);
}

/**
 * A small picture whose header says it is `width` × `height`: what a check of its size by its header alone sees, without
 * the time it takes to encode that many pixels. Only a decoder would notice.
 */
async function declaring(width: number, height: number, format: 'png' | 'jpeg' | 'webp'): Promise<Buffer> {
  const small = sharp({ create: { width: 16, height: 16, channels: 3, background: '#335577' } });
  const buf = await (format === 'png' ? small.png() : format === 'jpeg' ? small.jpeg() : small.webp()).toBuffer();
  if (format === 'png') {
    // The header chunk's width and height, and its checksum.
    buf.writeUInt32BE(width, 16);
    buf.writeUInt32BE(height, 20);
    buf.writeUInt32BE(crc32(buf.subarray(12, 29)), 29);
  } else if (format === 'jpeg') {
    // The baseline frame header: its height, then its width.
    const sof = buf.indexOf(Buffer.from([0xff, 0xc0]));
    buf.writeUInt16BE(height, sof + 5);
    buf.writeUInt16BE(width, sof + 7);
  } else {
    // A lossy WebP's key frame: 14 bits each.
    expect(buf.toString('latin1', 12, 16)).toBe('VP8 ');
    buf.writeUInt16LE(width, 26);
    buf.writeUInt16LE(height, 28);
  }
  return buf;
}

const reviewOf = (path: string, converter = canConvert) => reviewImportFile(path, { converter, opaque: isOpaquePicture });

describe('reviewing an import before anything is written', () => {
  it('says a HEIC photo becomes an upright JPEG of its displayed size, or why it cannot be added', async () => {
    const path = sourceFile('IMG_0042.HEIC', HEIC);
    const row = await reviewOf(path, true);
    expect(row).toMatchObject({
      name: 'IMG_0042.HEIC',
      action: 'convert',
      format: 'HEIC',
      width: 1200,
      height: 1600,
      copy: { format: 'JPEG', width: 1200, height: 1600 },
      bytes: HEIC.length,
      fingerprint: sha(HEIC)
    });
    const none = await reviewOf(path, false);
    expect(none).toMatchObject({ action: 'refuse', format: 'HEIC', reason: noConverterReason() });
    expect(noConverterReason('win32')).toMatch(
      /phone it came from.*Photos app .*HEIF Image Extensions and HEVC Video Extensions.*Save as.*JPEG/
    );
    expect(noConverterReason('linux')).toMatch(/Export it as a JPEG .*then add the JPEG here/);
    // What the import would say, the review says first, in the same order: a damaged photo is damaged anywhere.
    const cut = sourceFile('cut.heic', HEIC.subarray(0, HEIC.length - 100));
    expect(await reviewOf(cut, false)).toMatchObject({ action: 'refuse', reason: expect.stringMatching(/^it is incomplete/) });
    await expect(importAsset(temp('project'), cut, [], undefined, { decoder: null })).rejects.toThrow(
      /^cut\.heic was not imported because it is incomplete/
    );
  });

  it('offers a large JPEG or PNG a web-sized copy, and leaves ordinary files to import as they are', async () => {
    const big = await noisy(3000, 2000, 'png');
    expect(big.length).toBeGreaterThan(1_500_000);
    expect(await reviewOf(sourceFile('scan.png', big))).toMatchObject({
      action: 'offer',
      format: 'PNG',
      width: 3000,
      height: 2000,
      copy: { format: 'JPEG', width: 2560, height: 1707 },
      fingerprint: sha(big)
    });
    const camera = await noisy(3000, 4000, 'jpeg');
    expect(camera.length).toBeGreaterThan(1_500_000);
    expect(await reviewOf(sourceFile('camera.jpg', camera))).toMatchObject({
      action: 'offer',
      format: 'JPEG',
      copy: { format: 'JPEG', width: 1920, height: 2560 }
    });
    const small = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#808080' } })
      .jpeg()
      .toBuffer();
    expect(await reviewOf(sourceFile('ordinary.jpg', small))).toMatchObject({ action: 'import', bytes: small.length });
    expect((await reviewOf(sourceFile('ordinary.jpg', small))).format).toBeUndefined();
    // A large picture of a kind that gets no web copy (WebP, GIF, SVG) imports as it is.
    const webp = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#808080' } })
      .webp()
      .toBuffer();
    expect((await reviewOf(sourceFile('big.webp', webp))).action).toBe('import');
  });

  it(
    'refuses a picture over 100 megapixels however small its file, saying so first, and writes or decodes nothing (#1444)',
    async () => {
      // Each a small picture whose header declares the size: a refusal by size reads the header alone, so the pixels never
      // need to be there (encoding them takes seconds).
      const poster = await declaring(20_000, 6_000, 'png');
      expect(poster.length).toBeLessThan(1_500_000);
      const reason =
        'it is over 100 megapixels, too large to make web-sized copies of. Save a smaller copy of it in an image editor, then add that.';
      const path = sourceFile('poster.png', poster);
      expect(await reviewOf(path)).toMatchObject({ action: 'refuse', format: 'PNG', reason, fingerprint: sha(poster) });
      const project = temp('project');
      later.requests = [];
      const refused = new RegExp(`^poster\\.png was not imported because ${reason.replace(/\./g, '\\.')}$`);
      await expect(importAsset(project, path, [])).rejects.toThrow(refused);
      await expect(importAsset(project, path, [], undefined, { fingerprint: sha(poster) })).rejects.toThrow(refused);
      await expect(importAsset(project, path, [], undefined, { webCopy: true })).rejects.toThrow(refused);
      // The same picture as a WebP, and a JPEG named .heic, are refused alike.
      const webp = sourceFile('poster.webp', await declaring(12_000, 9_000, 'webp'));
      await expect(importAsset(project, webp, [])).rejects.toThrow(/^poster\.webp was not imported because it is over 100 megapixels/);
      const disguised = sourceFile('poster.heic', await declaring(12_000, 9_000, 'jpeg'));
      expect(await reviewOf(disguised, false)).toMatchObject({ action: 'refuse', reason });
      expect(later.requests).toEqual([]);
      expect(existsSync(join(project, 'static/assets')) ? readdirSync(join(project, 'static/assets')) : []).toEqual([]);
      // Nor can one stand in for a library image whose file is missing.
      const lost = {
        id: 'a_lost',
        name: 'Lost',
        kind: 'image',
        file: 'static/assets/lost-00000000.png',
        mime: 'image/png',
        bytes: 10,
        hash: 'other',
        createdAt: '2026-01-01T00:00:00.000Z'
      } as const;
      await expect(locateAssetFile(project, lost, path)).rejects.toThrow(/^poster\.png can't be used because it is over 100 megapixels/);
      // A sync or a package bringing one stores it as it is, with no copies, rather than hold up everything else it
      // brings: Project health names it instead.
      const synced = await importPackageImage(project, { name: 'Poster', mime: 'image/png', ext: '.png', bytes: poster }, []);
      expect(synced.record).toMatchObject({ width: 20_000, height: 6_000 });
      expect(synced.record.variants).toBeUndefined();
      expect(later.requests).toEqual([]);
      // At the cap a picture is still added, with its copies.
      const atCap = sourceFile(
        'square.png',
        await sharp({ create: { width: 10_000, height: 10_000, channels: 3, background: '#335577' } })
          .png()
          .toBuffer()
      );
      expect((await reviewOf(atCap)).action).toBe('import');
    },
    IMAGE_WORK_MS
  );

  it('counts out an ordinary-looking file that cannot be added, so the review never overcounts', async () => {
    expect(await reviewOf(sourceFile('notes.png', Buffer.from('just some text, not a picture')))).toMatchObject({
      action: 'refuse',
      format: 'PNG',
      reason: expect.any(String)
    });
    expect(await reviewOf(sourceFile('empty.jpg', Buffer.alloc(0)))).toMatchObject({
      action: 'refuse',
      format: 'JPEG',
      reason: expect.any(String)
    });
    expect(await reviewOf(sourceFile('huge.webp', Buffer.alloc(26 * 1024 * 1024)))).toMatchObject({
      action: 'refuse',
      format: 'WEBP',
      reason: 'it is larger than 25 MB.'
    });
  });

  it(
    'names the copy of a PNG by whether it really has see-through pixels, as the copy itself is made',
    async () => {
      const opaque = await noisy(1200, 800, 'png', true);
      expect(opaque.length).toBeGreaterThan(1_500_000);
      expect((await sharp(opaque).metadata()).hasAlpha).toBe(true);
      expect((await reviewOf(sourceFile('screenshot.png', opaque))).copy?.format).toBe('JPEG');
      // One see-through corner keeps it a PNG.
      const corner = await sharp({ create: { width: 50, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
        .png()
        .toBuffer();
      const clear = await sharp(opaque)
        .composite([{ input: corner, left: 0, top: 0, blend: 'dest-out' }])
        .png({ compressionLevel: 0 })
        .toBuffer();
      expect((await reviewOf(sourceFile('cutout.png', clear))).copy?.format).toBe('PNG');
      const imported = await importAsset(temp('project'), sourceFile('cutout.png', clear), [], undefined, { webCopy: true });
      expect(imported.record.mime).toBe('image/png');
      // A palette PNG declares its see-through colour in a tRNS chunk, with no alpha channel.
      const hole = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } })
        .png()
        .toBuffer();
      const small = await sharp(await noisy(1500, 1100, 'png', true))
        .composite([{ input: hole, left: 0, top: 0, blend: 'dest-out' }])
        .png()
        .toBuffer();
      const palette = await sharp(small).png({ palette: true, colours: 256, compressionLevel: 0 }).toBuffer();
      expect(palette.length).toBeGreaterThan(1_500_000);
      expect(palette[25]).toBe(3);
      expect(palette.includes(Buffer.from('tRNS'))).toBe(true);
      expect((await reviewOf(sourceFile('palette.png', palette))).copy?.format).toBe('PNG');
    },
    IMAGE_WORK_MS
  );

  it('works out the size of a copy as the resizer does, never enlarging', async () => {
    expect(WEB_EDGE).toBe(WORKER_WEB_EDGE);
    expect(webCopySize(6000, 4000)).toEqual({ width: 2560, height: 1707 });
    expect(webCopySize(3024, 4032)).toEqual({ width: 1920, height: 2560 });
    expect(webCopySize(1200, 900)).toEqual({ width: 1200, height: 900 });
    expect(webCopySize(1, 10_000)).toEqual({ width: 1, height: 2560 });
  });
});

describe('importing a HEIC photo', () => {
  it.runIf(canConvert)('stores an upright JPEG copy with its responsive copies, and leaves the photo alone', async () => {
    const project = temp('project');
    const path = sourceFile('portrait-rotated.HEIC', HEIC);
    const { record, existing } = await importAsset(project, path, [], undefined, { decoder: heicDecoder() });
    expect(existing).toBe(false);
    expect(record).toMatchObject({
      name: 'portrait rotated',
      originalName: 'portrait-rotated.HEIC',
      mime: 'image/jpeg',
      width: 1200,
      height: 1600,
      kind: 'image'
    });
    expect(record.file).toMatch(/^static\/assets\/portrait-rotated-[0-9a-f]{8}\.jpg$/);
    expectCopies(record, 'jpg', [160, 480, 800, 960], 1200);
    const stored = readFileSync(join(project, record.file));
    expect(sha(stored)).toBe(record.hash);
    await expectUpright(stored, 1200, 1600);
    // Upright pixels, so no orientation, location or device details travel with the copy.
    expect(photoMetadata(stored)).toMatchObject({ location: false, device: false });
    for (const v of record.variants!) await expectUpright(readFileSync(join(project, v.file)), v.width, Math.round((v.width * 4) / 3));
    expect(readFileSync(path).equals(HEIC)).toBe(true);
    // The same photo again is the same copy, so it is the same asset.
    const again = await importAsset(project, sourceFile('again.heic', HEIC), [record], undefined, { decoder: heicDecoder() });
    // And keeps the name it first arrived under.
    expect(again).toMatchObject({ existing: true, record: { id: record.id, originalName: 'portrait-rotated.HEIC' } });
  });

  it('refuses a HEIC photo with a way forward where there is no converter, writing nothing', async () => {
    const project = temp('project');
    await expect(importAsset(project, sourceFile('IMG_0042.heic', HEIC), [], undefined, { decoder: null })).rejects.toThrow(
      /^IMG_0042\.heic was not imported because it is a HEIC photo, which browsers can’t show, and this computer has no converter for it\. .*JPEG/
    );
    expect(existsSync(join(project, 'static'))).toBe(false);
  });

  it('says how to recover when the converter fails or the file is not a photo', async () => {
    const failing = { decode: async () => Promise.reject(new Error('sips: exit 13')) };
    await expect(importAsset(temp('project'), sourceFile('broken.heic', HEIC), [], undefined, { decoder: failing })).rejects.toThrow(
      /^broken\.heic was not imported because it could not be converted\. Open it in Preview, choose File › Export › JPEG/
    );
    await expect(
      importAsset(temp('project'), sourceFile('notes.heic', Buffer.from('not a photo at all')), [], undefined, { decoder: failing })
    ).rejects.toThrow(/^notes\.heic was not imported because it is not a HEIC photo/);
    await expect(
      importAsset(temp('project'), sourceFile('cut.heic', HEIC.subarray(0, HEIC.length - 100)), [], undefined, { decoder: failing })
    ).rejects.toThrow(/^cut\.heic was not imported because it is incomplete/);
  });

  it('imports a .heic file that really holds a JPEG or an AVIF as that picture, with no converter', async () => {
    const jpeg = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c08040' } })
      .jpeg()
      .toBuffer();
    const fromJpeg = await importAsset(temp('project'), sourceFile('exported.heic', jpeg), [], undefined, { decoder: null });
    expect(fromJpeg.record).toMatchObject({ mime: 'image/jpeg', name: 'exported', hash: sha(jpeg) });
    expect(fromJpeg.record.file).toMatch(/\/exported-[0-9a-f]{8}\.jpg$/);
    const avif = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#c08040' } })
      .avif()
      .toBuffer();
    expect((await importAsset(temp('project'), sourceFile('still.heif', avif), [], undefined, { decoder: null })).record).toMatchObject({
      mime: 'image/avif'
    });
  });
});

describe('a web-sized copy of a large photo', () => {
  it(
    'is stored instead of the original when asked for, capped and carrying the photo’s credits',
    async () => {
      const project = temp('project');
      const original = await sharp(await noisy(3200, 2400, 'jpeg'))
        .withExif({ IFD0: { Artist: 'Ana Field', Copyright: 'Field Studio 2026' } })
        .jpeg({ quality: 95 })
        .toBuffer();
      const path = sourceFile('field-visit.jpg', original);
      const { record } = await importAsset(project, path, [], undefined, { webCopy: true });
      expect(record).toMatchObject({ name: 'field visit', originalName: 'field-visit.jpg', mime: 'image/jpeg', width: 2560, height: 1920 });
      expect(record.bytes).toBeLessThan(original.length);
      expectCopies(record, 'jpg', [160, 480, 800, 960, 1440], 2560);
      const stored = readFileSync(join(project, record.file));
      const credits = cleanPhoto(stored)?.credits.tiff?.toString('latin1');
      expect(credits).toContain('Ana Field');
      expect(credits).toContain('Field Studio 2026');
      expect(readFileSync(path).equals(original)).toBe(true);
      // Without the choice the original is stored, as before.
      expect((await importAsset(temp('project'), path, [])).record).toMatchObject({ width: 3200, hash: sha(original) });
    },
    IMAGE_WORK_MS
  );

  it(
    'carries a PNG’s author and copyright text onto its JPEG copy',
    async () => {
      const png = await noisy(3000, 2000, 'png');
      const text = (keyword: string, value: string) => {
        const body = Buffer.concat([Buffer.from('tEXt', 'latin1'), Buffer.from(`${keyword}\0${value}`, 'latin1')]);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(body.length - 4);
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(crc32(body));
        return Buffer.concat([len, body, crc]);
      };
      // After the header chunk: Author and Copyright text, as some editors save them.
      const end = 8 + 25;
      const credited = Buffer.concat([
        png.subarray(0, end),
        text('Author', 'Ana Field'),
        text('Copyright', 'Field Studio 2026'),
        png.subarray(end)
      ]);
      const project = temp('project');
      const { record } = await importAsset(project, sourceFile('scan.png', credited), [], undefined, { webCopy: true });
      // Named after the PNG that was read, not the JPEG copy that is stored.
      expect(record).toMatchObject({ mime: 'image/jpeg', originalName: 'scan.png' });
      const credits = cleanPhoto(readFileSync(join(project, record.file)))?.credits.tiff?.toString('latin1');
      expect(credits).toContain('Ana Field');
      expect(credits).toContain('Field Studio 2026');
      // An artist in the PNG's EXIF and a copyright only in its text: both are carried, field by field.
      const exifPng = await sharp(png)
        .withExif({ IFD0: { Artist: 'Bo Lens' } })
        .png({ compressionLevel: 0 })
        .toBuffer();
      const both = Buffer.concat([exifPng.subarray(0, end), text('Copyright', 'Lens & Co'), exifPng.subarray(end)]);
      const mixedProject = temp('project');
      const mixed = await importAsset(mixedProject, sourceFile('mixed.png', both), [], undefined, { webCopy: true });
      expect(mixed.record.mime).toBe('image/jpeg');
      const merged = cleanPhoto(readFileSync(join(mixedProject, mixed.record.file)))?.credits.tiff?.toString('latin1');
      expect(merged).toContain('Bo Lens');
      expect(merged).toContain('Lens & Co');
    },
    IMAGE_WORK_MS
  );

  it('keeps the original, saying so, when a copy would be no smaller', async () => {
    const tiny = await sharp(await noisy(1000, 800, 'jpeg'))
      .jpeg({ quality: 20 })
      .toBuffer();
    const r = await importAsset(temp('project'), sourceFile('tight.jpg', tiny), [], undefined, { webCopy: true });
    expect(r.record.hash).toBe(sha(tiny));
    expect(r.note).toBe('tight.jpg was added as it is: a web-sized copy would be no smaller.');
  });

  it('skips a reviewed file whose content changed before the author confirmed, even at the same size and time', async () => {
    const path = sourceFile('scan.png', await noisy(3000, 2000, 'png'));
    const row = await reviewOf(path);
    const seen = statSync(path);
    const changed = readFileSync(path);
    changed[changed.length - 20] ^= 0xff;
    writeFileSync(path, changed);
    utimesSync(path, seen.atime, seen.mtime);
    expect(statSync(path).size).toBe(seen.size);
    await expect(importAsset(temp('project'), path, [], undefined, { webCopy: true, fingerprint: row.fingerprint })).rejects.toThrow(
      /^scan\.png was not imported because it changed while it was being reviewed\. Add it again\./
    );
    // An unticked offer (added as it is) is held to what the review saw as well.
    await expect(importAsset(temp('project'), path, [], undefined, { webCopy: false, fingerprint: row.fingerprint })).rejects.toThrow(
      /changed while it was being reviewed/
    );
  });
});

/** A Business site opened in the Controller, with its sample pictures in use on its pages. */
/**
 * The theme's sample pictures as a project's library holds them, with all their copies. They are the same for every project
 * here, so they are imported once for the whole file and their files copied into each project: importing them again
 * for every test encodes the same nine WebP and AVIF sets each time, which under the whole suite's load on a small CI
 * runner left too little of a test's time for the work it is about.
 */
let starterDir: string | null = null;
let starterLibrary: Promise<Record<string, Awaited<ReturnType<typeof importAsset>>['record']>> | null = null;
const starterFiles = () =>
  (starterLibrary ??= (async () => {
    const dir = (starterDir = realpathSync(mkdtempSync(join(tmpdir(), 'so-photo-starter-'))));
    const records: Record<string, Awaited<ReturnType<typeof importAsset>>['record']> = {};
    for (const a of SAMPLES) {
      const { record } = await importAsset(dir, a.path, []);
      records[a.id] = { ...record, id: a.id, name: a.name, altSuggestion: a.alt };
    }
    return records;
  })());
afterAll(() => {
  if (starterDir) rmSync(starterDir, { recursive: true, force: true });
});

async function openProject(): Promise<{ c: InstanceType<typeof Controller>; dir: string }> {
  const dir = temp('project');
  const state = createStarterState('business', 'Field Notes', true);
  const starter = await starterFiles();
  cpSync(starterDir!, dir, { recursive: true });
  for (const a of SAMPLES) state.assets.assets[a.id] = structuredClone(starter[a.id]);
  const created = await ProjectSession.create(dir, state);
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha('' + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, dir };
}

describe('importing a reviewed batch', () => {
  it(
    'adds a mixed batch in order, converting and copying what the author chose and naming what was refused',
    async () => {
      const { c } = await openProject();
      c.photoDecoder = canConvert ? heicDecoder() : { decode: async () => Promise.reject(new Error('no converter here')) };
      const heic = sourceFile('IMG_0042.heic', HEIC);
      const scan = sourceFile('scan.png', await noisy(3000, 2000, 'png'));
      const kept = sourceFile('kept.png', await noisy(3000, 2000, 'png'));
      const plain = sourceFile(
        'plain.jpg',
        await sharp({ create: { width: 640, height: 480, channels: 3, background: '#406080' } })
          .jpeg()
          .toBuffer()
      );
      const notes = sourceFile('notes.md', Buffer.from('hello'));
      const review = await c.reviewImport([heic, scan, kept, plain, notes]);
      expect(review?.rows.map((r) => r.action)).toEqual(['convert', 'offer', 'offer', 'import', 'refuse']);
      expect(review?.rows[4].reason).toMatch(/^only JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC and TIFF images/);
      const files = review!.rows
        .filter((r) => r.action === 'convert' || r.action === 'offer')
        .map((r) => ({ path: r.path, fingerprint: r.fingerprint!, webCopy: r.path !== kept }));
      const opening = c.openingKey!;
      const r = await c.importAssets(review!.paths, undefined, { opening, files });
      const assets = c.session!.state.assets.assets;
      expect(r.message).toMatch(/notes\.md: only JPEG, PNG, WebP, GIF, AVIF, SVG, HEIC and TIFF images/);
      expect(r.ok).toBe(false);
      if (!canConvert) expect(r.message).toMatch(/IMG_0042\.heic was not imported because it could not be converted/);
      const added = r.assetIds.map((id) => assets[id]);
      expect(added.map((a) => [a.name, a.mime, a.width])).toEqual([
        ...(canConvert ? [['IMG 0042', 'image/jpeg', 1200]] : []),
        ['scan', 'image/jpeg', 2560],
        ['kept', 'image/png', 3000],
        ['plain', 'image/jpeg', 640]
      ]);
      // One step adds them all, and one Undo takes them all away.
      await c.session!.undo();
      expect(r.assetIds.some((id) => id in c.session!.state.assets.assets)).toBe(false);
    },
    IMAGE_WORK_MS
  );

  it(
    'imports pictures downloaded by their web address as one step, a picture already here as that one (#3283)',
    async () => {
      const { c } = await openProject();
      const photo = await noisy(3000, 2000, 'png');
      const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><path d="M0 0h10v10z"/></svg>');
      const served: Record<string, { bytes: Buffer; mime: string }> = {
        'https://example.com/hero.png': { bytes: photo, mime: 'image/png' },
        'https://cdn.example/same.png': { bytes: photo, mime: 'image/png' },
        'https://example.com/logo.svg': { bytes: svg, mime: 'image/svg+xml' }
      };
      const pasted = new PastedImages(() => temp('downloads'));
      const got = await pasted.fill('batch', (dir, signal) =>
        downloadUrlImages(Object.keys(served), dir, signal, {
          fetchImage: async (url) => ({ ...served[url], bytes: new Uint8Array(served[url].bytes), size: served[url].bytes.length })
        })
      );
      const paths = got!.map((g) => ('path' in g ? g.path : g.problem));
      const review = await c.reviewImport(paths, 'image');
      expect(review?.rows.map((r) => r.action)).toEqual(['offer', 'offer', 'import']);
      const files = review!.rows
        .filter((r) => r.action === 'offer')
        .map((r) => ({ path: r.path, fingerprint: r.fingerprint!, webCopy: true }));
      const r = await pasted.reading(paths, () => c.importAssets(paths, 'image', { opening: c.openingKey!, files }));
      await pasted.release('batch');
      expect(r.message).toBeUndefined();
      expect(r.note).toMatch(/hero\.png and same\.png match/);
      expect(r.assetIds.map((id) => c.session!.state.assets.assets[id]).map((a) => [a.name, a.mime, a.width])).toEqual([
        ['hero', 'image/jpeg', 2560],
        ['logo', 'image/svg+xml', 10]
      ]);
      // Each file by the record it became, so a caller knows which address is which picture (#5389): the same picture
      // twice is that one record twice.
      expect(r.files).toEqual([
        { path: paths[0], assetId: r.assetIds[0] },
        { path: paths[1], assetId: r.assetIds[0] },
        { path: paths[2], assetId: r.assetIds[1] }
      ]);
      await c.session!.undo();
      expect(r.assetIds.some((id) => id in c.session!.state.assets.assets)).toBe(false);
    },
    IMAGE_WORK_MS
  );

  it(
    'refuses choices made in another opening of the project, and opens no chooser for an empty list',
    async () => {
      const { c } = await openProject();
      const scan = sourceFile('scan.png', await noisy(3000, 2000, 'png'));
      const before = Object.keys(c.session!.state.assets.assets).length;
      expect(await c.importAssets([scan], 'image', { opening: 'elsewhere#1', files: [] })).toMatchObject({
        ok: false,
        message: 'The project was closed before the files could be added.'
      });
      expect(await c.importAssets([], 'image', { opening: c.openingKey!, files: [] })).toEqual({ ok: true, assetIds: [], files: [] });
      expect(Object.keys(c.session!.state.assets.assets)).toHaveLength(before);
    },
    IMAGE_WORK_MS
  );

  it(
    'gives every image one import adds the same time, keeps the order the files came in, and leaves an image already here as it was',
    async () => {
      const { c } = await openProject();
      const png = (background: string) =>
        sharp({ create: { width: 40, height: 30, channels: 3, background } })
          .png()
          .toBuffer();
      const seven = await png('#111111');
      const earlier = (await c.importAssets([sourceFile('Swatch 7.png', seven)])).assetIds[0];
      const earlierAt = c.session!.state.assets.assets[earlier].createdAt;
      // A clock that moves on every time it is read: each file of the import reads it at a different moment.
      let tick = 0;
      const clock = vi
        .spyOn(Date.prototype, 'toISOString')
        .mockImplementation(() => `2026-11-24T10:00:00.${String(++tick).padStart(3, '0')}Z`);
      let r: Awaited<ReturnType<typeof c.importAssets>>;
      let files: string[];
      try {
        // Two different pictures with the same file name, from two folders, the swatch already in the library, and one
        // file given twice.
        const three = sourceFile('Swatch 3.png', await png('#00aa00'));
        files = [
          sourceFile('Swatch 120.png', await png('#aa0000')),
          sourceFile('Swatch 7.png', seven),
          three,
          sourceFile('Swatch 120.png', await png('#0000aa')),
          three
        ];
        r = await c.importAssets(files);
      } finally {
        clock.mockRestore();
      }
      expect(r.ok).toBe(true);
      const assets = c.session!.state.assets.assets;
      expect(r.assetIds).toHaveLength(4);
      expect(r.assetIds[1]).toBe(earlier);
      expect(r.assetIds.map((id) => assets[id].name)).toEqual(['Swatch 120', 'Swatch 7', 'Swatch 3', 'Swatch 120']);
      // The two Swatch 120s are the two pictures, in the order their files were given.
      expect(r.assetIds.map((id) => assets[id].hash)).toEqual(files!.slice(0, 4).map((f) => sha(readFileSync(f))));
      const added = r.assetIds.filter((id) => id !== earlier);
      expect(new Set(added.map((id) => assets[id].createdAt)).size).toBe(1);
      // One time for this import, not one for every import.
      expect(assets[added[0]].createdAt).toMatch(/^2026-11-24T10:00:00\.\d{3}Z$/);
      expect(assets[earlier].createdAt).toBe(earlierAt);
      // Undo takes the import away and Redo brings back the same records, time included.
      const records = added.map((id) => structuredClone(assets[id]));
      await c.session!.undo();
      expect(added.some((id) => id in c.session!.state.assets.assets)).toBe(false);
      await c.session!.redo();
      expect(added.map((id) => c.session!.state.assets.assets[id])).toEqual(records);
    },
    IMAGE_WORK_MS
  );

  it(
    'adds the same photo dropped twice at once as one asset',
    async () => {
      const { c } = await openProject();
      const photo = await noisy(1200, 900, 'jpeg');
      const [a, b] = await Promise.all([c.importAssets([sourceFile('one.jpg', photo)]), c.importAssets([sourceFile('two.jpg', photo)])]);
      expect(a.assetIds).toHaveLength(1);
      expect(b.assetIds).toEqual(a.assetIds);
    },
    IMAGE_WORK_MS
  );
});

describe('importing a batch a few files at a time', () => {
  const fence = async (write: () => Promise<void>) => (await write(), true);
  const swatch = (background: string) =>
    sharp({ create: { width: 40, height: 30, channels: 3, background } })
      .png()
      .toBuffer();
  /** Reads of the files named, held back by `delays` ms each, counting how many are under way at once. */
  async function slowReads(delays: Record<string, number>) {
    const fsp = (await import('node:fs')).promises;
    const read = fsp.readFile.bind(fsp);
    const seen = { now: 0, most: 0 };
    const spy = vi.spyOn(fsp, 'readFile').mockImplementation((async (path: string, ...rest: unknown[]) => {
      const wait = delays[String(path)];
      if (wait === undefined) return (read as (...a: unknown[]) => Promise<Buffer>)(path, ...rest);
      seen.most = Math.max(seen.most, ++seen.now);
      try {
        await new Promise((r) => setTimeout(r, wait));
        return await (read as (...a: unknown[]) => Promise<Buffer>)(path, ...rest);
      } finally {
        seen.now--;
      }
    }) as typeof fsp.readFile);
    return { seen, restore: () => spy.mockRestore() };
  }

  it(
    'stores the same picture given under two names once, named for the first file, even when the second is read first',
    async () => {
      const project = temp('project');
      const same = await swatch('#335577');
      const first = sourceFile('First.png', same);
      const second = sourceFile('Second.png', same);
      const other = sourceFile('Other.png', await swatch('#aa5500'));
      const reads = await slowReads({ [first]: 300, [second]: 10, [other]: 10 });
      let out;
      try {
        out = await importAssetBatch(
          project,
          [first, second, other].map((path) => ({ path, opts: {} })),
          [],
          fence,
          { parallel: 3, go: () => true }
        );
      } finally {
        reads.restore();
      }
      // All three were read at once.
      expect(reads.seen.most).toBe(3);
      const [a, b, c] = out.map((o) => (o && 'record' in o ? o : null));
      expect([a?.existing, a?.record.name, a?.record.originalName]).toEqual([false, 'First', 'First.png']);
      expect([b?.existing, b?.record.id]).toEqual([true, a?.record.id]);
      expect([c?.existing, c?.record.name]).toEqual([false, 'Other']);
      expect(readdirSync(join(project, 'static', 'assets')).filter((f) => f.startsWith('second'))).toEqual([]);
    },
    IMAGE_WORK_MS
  );

  it('counts an animation’s check, which decodes every frame, as the whole budget, and a still picture by its size', () => {
    const budget = MEDIA_PARALLEL * 16_000_000;
    // A WebP's extended header, with its flags: 0x02 says it moves, 0x10 that it has alpha.
    const vp8x = (flags: number) => {
      const b = Buffer.alloc(30);
      b.write('RIFF', 0, 'latin1');
      b.write('WEBP', 8, 'latin1');
      b.write('VP8X', 12, 'latin1');
      b[20] = flags;
      return b;
    };
    const size = { width: 300, height: 200 };
    expect(checkPixels(vp8x(0x02), 'image/webp', size)).toBe(budget);
    expect(checkPixels(vp8x(0x12), 'image/webp', size)).toBe(budget);
    expect(checkPixels(vp8x(0x10), 'image/webp', size)).toBe(60_000);
    expect(checkPixels(Buffer.from('GIF89a'), 'image/gif', size)).toBe(budget);
    expect(checkPixels(Buffer.alloc(30), 'image/png', size)).toBe(60_000);
    expect(checkPixels(Buffer.alloc(30), 'image/jpeg', { width: 4032, height: 3024 })).toBe(4032 * 3024);
  });

  it(
    'lets the next file with the same bytes store them when the first could not, and starts no file once told to stop',
    async () => {
      const project = temp('project');
      const same = await swatch('#123456');
      const files = ['One.png', 'Two.png', 'Three.png'].map((n) => sourceFile(n, same));
      let writes = 0;
      // The first write is refused, as for a project closed meanwhile.
      const refusing = async (write: () => Promise<void>) => (++writes === 1 ? false : (await write(), true));
      const out = await importAssetBatch(
        project,
        files.map((path) => ({ path, opts: {} })),
        [],
        refusing,
        { parallel: 3, go: () => true }
      );
      expect(out[0] && 'error' in out[0] && out[0].error.message).toMatch(/^One\.png was not imported because the project was closed/);
      const [two, three] = [out[1], out[2]].map((o) => (o && 'record' in o ? o : null));
      expect([two?.existing, two?.record.name]).toEqual([false, 'Two']);
      expect([three?.existing, three?.record.id]).toEqual([true, two?.record.id]);
      let asked = 0;
      const stopped = await importAssetBatch(
        temp('project'),
        files.map((path) => ({ path, opts: {} })),
        [],
        fence,
        { parallel: 2, go: () => ++asked <= 1 }
      );
      expect(Array.from(stopped, (o) => (o ? ('record' in o ? 'stored' : 'error') : 'not started'))).toEqual([
        'stored',
        'not started',
        'not started'
      ]);
    },
    IMAGE_WORK_MS
  );
});

/**
 * The time a test gets that adds a 3000 × 2000 photo to a project and makes a web-sized copy of it: the import's own
 * copies of the photo and the copy's, in JPEG, WebP and AVIF, take a second or two on a fast Mac (several for the one
 * of real noise), and a shared runner many times as long.
 */
const LARGE_PHOTO_MS = 120_000;

describe('making a web-sized copy of a large library image', () => {
  it(
    'shows the copy everywhere the image was used, in one step that can be undone, and keeps the original',
    async () => {
      const { c, dir } = await openProject();
      const big = await c.importAssets([sourceFile('big-hero.png', await noisy(3000, 2000, 'png'))]);
      expect(big.ok).toBe(true);
      const bigId = big.assetIds[0];
      expect(
        (
          await c.session!.apply(
            {
              // AI's words no one has checked yet (#4263): the copy still needs them checked.
              operations: [
                {
                  type: 'asset.update',
                  assetId: bigId,
                  description: 'Our front room',
                  altSuggestion: 'The front room at dusk',
                  altSuggestionUnchecked: true
                }
              ]
            },
            { label: 'Describe', source: 'user' }
          )
        ).ok
      ).toBe(true);
      const hero = SAMPLES[0].id;
      const used = assetUsages(c.session!.state)[hero];
      expect(used).toBeGreaterThan(0);
      expect(
        (
          await c.session!.apply(
            { operations: [{ type: 'asset.replace', assetId: hero, withAssetId: bigId }] },
            { label: 'Use big', source: 'user' }
          )
        ).ok
      ).toBe(true);
      expect(await c.webCopyPlan(bigId)).toEqual({ format: 'JPEG', width: 2560, height: 1707 });
      expect(await c.makeWebCopy(bigId, { replace: true, opening: 'elsewhere#1' })).toMatchObject({ ok: false });
      const r = await c.makeWebCopy(bigId, { replace: true, opening: c.openingKey! });
      expect(r.ok).toBe(true);
      const assets = c.session!.state.assets.assets;
      const copy = assets[r.assetId!];
      expect(copy).toMatchObject({
        name: 'big hero (web-sized)',
        mime: 'image/jpeg',
        width: 2560,
        height: 1707,
        description: 'Our front room',
        altSuggestion: 'The front room at dusk',
        altSuggestionUnchecked: true
      });
      expectCopies(copy, 'jpg', [160, 480, 800, 960, 1440], 2560);
      expect(existsSync(join(dir, copy.file))).toBe(true);
      const usage = assetUsages(c.session!.state);
      expect(usage[copy.id]).toBe(used);
      expect(usage[bigId] ?? 0).toBe(0);
      expect(assets[bigId]).toBeDefined();
      await c.session!.undo();
      expect(c.session!.state.assets.assets[copy.id]).toBeUndefined();
      expect(assetUsages(c.session!.state)[bigId]).toBe(used);
    },
    LARGE_PHOTO_MS
  );

  it(
    'puts back the files of a copy already in Assets before using it',
    async () => {
      const { c, dir } = await openProject();
      const bigId = (await c.importAssets([sourceFile('big.png', await noisy(1600, 1000, 'png'))])).assetIds[0];
      const first = await c.makeWebCopy(bigId, { replace: false, opening: c.openingKey! });
      const copy = c.session!.state.assets.assets[first.assetId!];
      unlinkSync(join(dir, copy.file));
      unlinkSync(join(dir, copy.variants![0].file));
      const again = await c.makeWebCopy(bigId, { replace: false, opening: c.openingKey! });
      expect(again).toMatchObject({ ok: true, assetId: copy.id });
      expect(sha(readFileSync(join(dir, copy.file)))).toBe(copy.hash);
      expect((await sharp(readFileSync(join(dir, copy.variants![0].file))).metadata()).width).toBe(copy.variants![0].width);
    },
    LARGE_PHOTO_MS
  );

  it(
    'keeps every use’s alt text when it uses a copy already in Assets, whatever that copy suggests',
    async () => {
      const { c } = await openProject();
      const bigId = (await c.importAssets([sourceFile('big.png', await noisy(1600, 1000, 'png'))])).assetIds[0];
      const describe = (assetId: string, altSuggestion: string) =>
        c.session!.apply({ operations: [{ type: 'asset.update', assetId, altSuggestion }] }, { label: 'Describe', source: 'user' });
      expect((await describe(bigId, 'The front room at dusk')).ok).toBe(true);
      const first = await c.makeWebCopy(bigId, { replace: false, opening: c.openingKey! });
      expect((await describe(first.assetId!, 'Notes for the copy')).ok).toBe(true);
      expect(
        (
          await c.session!.apply(
            { operations: [{ type: 'asset.replace', assetId: SAMPLES[0].id, withAssetId: bigId }] },
            { label: 'Use big', source: 'user' }
          )
        ).ok
      ).toBe(true);
      /** The alt text of every use of an image, in page order. */
      const altsOf = (id: string) => {
        const out: string[] = [];
        const walk = (v: unknown) => {
          if (Array.isArray(v)) return v.forEach(walk);
          if (!v || typeof v !== 'object') return;
          if ((v as { assetId?: unknown }).assetId === id) out.push(String((v as { alt?: unknown }).alt));
          Object.values(v).forEach(walk);
        };
        walk(c.session!.state.site.shell);
        walk(c.session!.state.pages);
        return out;
      };
      const before = altsOf(bigId);
      expect(before).toContain('The front room at dusk');
      const r = await c.makeWebCopy(bigId, { replace: true, opening: c.openingKey! });
      expect(r).toMatchObject({ ok: true, assetId: first.assetId });
      expect(altsOf(first.assetId!)).toEqual(before);
    },
    LARGE_PHOTO_MS
  );

  it(
    'answers both of Assets’ questions about a photo from one read, and again from none while its file is as it was (#1046)',
    async () => {
      const { c, dir } = await openProject();
      const id = (await c.importAssets([sourceFile('field.png', await noisy(3000, 2000, 'png'))])).assetIds[0];
      await c.copiesMade();
      const file = join(dir, c.session!.state.assets.assets[id].file);
      // Its stat stands for its bytes once the file has been left alone this long.
      c.session!.settleMs = 0;
      await new Promise((r) => setTimeout(r, 20));
      const opened = vi.spyOn(promises, 'open');
      const reads = () => opened.mock.calls.filter(([p]) => p === file).length;
      try {
        const [meta, plan] = await Promise.all([c.photoMetadata(id), c.webCopyPlan(id)]);
        expect(meta).toEqual(photoMetadata(readFileSync(file)));
        expect(plan).toEqual({ format: 'JPEG', width: 2560, height: 1707 });
        expect(reads()).toBe(1);
        // Shown again: the same answers, and nothing read.
        expect(await Promise.all([c.photoMetadata(id), c.webCopyPlan(id)])).toEqual([meta, plan]);
        expect(reads()).toBe(1);
        // Replaced outside the app by other bytes of the same size, its times put back: read again, and no longer the
        // picture the library recorded, so no copy is offered.
        const st = statSync(file);
        const other = readFileSync(file);
        other[other.length - 20] ^= 0xff;
        writeFileSync(file, other);
        utimesSync(file, st.atime, st.mtime);
        expect(await c.webCopyPlan(id)).toBeNull();
        expect(reads()).toBe(2);
        // A file still settling is read every time.
        c.session!.settleMs = 60_000;
        writeFileSync(file, readFileSync(file));
        await c.photoMetadata(id);
        await c.photoMetadata(id);
        expect(reads()).toBe(4);
      } finally {
        opened.mockRestore();
      }
    },
    LARGE_PHOTO_MS
  );

  it(
    'looks at a large photo in the media worker, which is sent no bytes of it, and answers its metadata though the worker fails (#1046)',
    async () => {
      const { c, dir } = await openProject();
      const photo = await noisy(3000, 2000, 'jpeg');
      const id = (await c.importAssets([sourceFile('field.jpg', photo)])).assetIds[0];
      await c.copiesMade();
      const file = join(dir, c.session!.state.assets.assets[id].file);
      // Nothing remembered by the file's stat, so every question is put to the worker, however long the import took.
      c.session!.settleMs = Infinity;
      later.requests = [];
      const [meta, plan] = await Promise.all([c.photoMetadata(id), c.webCopyPlan(id)]);
      expect(meta).toEqual(photoMetadata(readFileSync(file)));
      expect(plan).toEqual({ format: 'JPEG', width: 2560, height: 1707 });
      // One look for both questions, its copy made there: no picture crossed to the worker.
      expect(later.requests).toEqual([{ kind: 'library', bytes: 0, weighed: false }]);
      // The same picture under another record: the worker is told its copy was weighed, and the answer is the same.
      later.requests = [];
      const twin = { ...c.session!.state.assets.assets[id], id: 'a_twin', name: 'Twin' };
      expect((await c.session!.apply({ operations: [{ type: 'asset.add', asset: twin }] }, { label: 'Twin', source: 'user' })).ok).toBe(
        true
      );
      expect(await c.webCopyPlan('a_twin')).toEqual(plan);
      expect(later.requests).toEqual([{ kind: 'library', bytes: 0, weighed: true }]);
      // A worker that fails: both are answered from a read here, the copy already weighed for these bytes standing.
      later.failLibrary = true;
      try {
        writeFileSync(file, readFileSync(file));
        expect(await c.photoMetadata(id)).toEqual(meta);
        expect(await c.webCopyPlan(id)).toEqual(plan);
      } finally {
        later.failLibrary = false;
      }
    },
    LARGE_PHOTO_MS
  );

  it(
    'looks again at a large photo replaced while a look at it was under way, rather than give the old answers (#1046)',
    async () => {
      const { c, dir } = await openProject();
      const photo = await noisy(3000, 2000, 'jpeg');
      const id = (await c.importAssets([sourceFile('swap.jpg', photo)])).assetIds[0];
      await c.copiesMade();
      const file = join(dir, c.session!.state.assets.assets[id].file);
      // The same picture, now saying where it was taken, put in its place as an editor saves: a new file renamed over it.
      const xmp = Buffer.from(
        '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:City="Cape Town"/></rdf:RDF></x:xmpmeta>',
        'utf8'
      );
      const payload = Buffer.concat([Buffer.from('http://ns.adobe.com/xap/1.0/\0', 'latin1'), xmp]);
      const segment = Buffer.concat([Buffer.from([0xff, 0xe1, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload]);
      const placed = Buffer.concat([photo.subarray(0, 2), segment, photo.subarray(2)]);
      later.copyHeld = new Promise<void>((r) => (later.releaseCopy = r));
      const plan = c.webCopyPlan(id);
      expect(await c.photoMetadata(id)).toEqual(photoMetadata(photo));
      writeFileSync(`${file}.new`, placed);
      renameSync(`${file}.new`, file);
      // Asked again while the first look still holds its copy back: a look of its own, about the file now there (with one
      // worker slot it waits for the first look's copy, so that is let go before its answer is awaited).
      const again = c.photoMetadata(id);
      later.releaseCopy!();
      expect(await again).toMatchObject({ location: true });
      expect(await plan).toEqual({ format: 'JPEG', width: 2560, height: 1707 });
      // No longer the recorded picture: no copy is offered for it.
      expect(await c.webCopyPlan(id)).toBeNull();
    },
    LARGE_PHOTO_MS
  );

  it(
    'says what a large photo records as soon as the worker has read it, before its copy is made (#1046)',
    async () => {
      const { c, dir } = await openProject();
      const id = (await c.importAssets([sourceFile('later.jpg', await noisy(3000, 2000, 'jpeg'))])).assetIds[0];
      await c.copiesMade();
      const file = join(dir, c.session!.state.assets.assets[id].file);
      later.copyHeld = new Promise<void>((r) => (later.releaseCopy = r));
      later.requests = [];
      let planned = false;
      const plan = c.webCopyPlan(id).then((p) => ((planned = true), p));
      expect(await c.photoMetadata(id)).toEqual(photoMetadata(readFileSync(file)));
      expect(planned).toBe(false);
      later.releaseCopy!();
      expect(await plan).toEqual({ format: 'JPEG', width: 2560, height: 1707 });
      // Both answers came from that one look, not from a read here after the worker gave up on it.
      expect(later.requests).toEqual([{ kind: 'library', bytes: 0, weighed: false }]);
    },
    LARGE_PHOTO_MS
  );

  it(
    'never offers a lighter copy of its own web-sized copy, or of a photo a copy would hardly lighten',
    async () => {
      const { c } = await openProject();
      const bigId = (await c.importAssets([sourceFile('big.png', await incompressible(2600, 1400))])).assetIds[0];
      const made = await c.makeWebCopy(bigId, { replace: false, opening: c.openingKey! });
      const copy = c.session!.state.assets.assets[made.assetId!];
      // The copy is still large: noise does not compress.
      expect(copy.bytes).toBeGreaterThan(1_500_000);
      expect(await c.webCopyPlan(copy.id)).toEqual({ lighter: false });
      const before = c.session!.revision;
      expect(await c.makeWebCopy(copy.id, { replace: false, opening: c.openingKey! })).toEqual({
        ok: false,
        message: 'A web-sized copy of big (web-sized) would be less than a third lighter, so it was left as it is.'
      });
      expect(c.session!.revision).toBe(before);
    },
    LARGE_PHOTO_MS
  );

  it(
    'offers no copy that saves less than a third, though it would be smaller',
    async () => {
      const { c } = await openProject();
      const photo = await sharp(await noisy(1400, 1000, 'png'))
        .jpeg({ quality: 86 })
        .toBuffer();
      // As the copy would be made (JPEG at quality 82, the same size): smaller, but not by a third.
      const share = (await sharp(photo).jpeg({ quality: 82 }).toBuffer()).length / photo.length;
      expect(share).toBeGreaterThan(LIGHTER_SHARE);
      expect(share).toBeLessThan(1);
      const id = (await c.importAssets([sourceFile('grain.jpg', photo)])).assetIds[0];
      expect(await c.webCopyPlan(id)).toEqual({ lighter: false });
      expect(await c.makeWebCopy(id, { replace: false, opening: c.openingKey! })).toMatchObject({
        ok: false,
        message: 'A web-sized copy of grain would be less than a third lighter, so it was left as it is.'
      });
    },
    IMAGE_WORK_MS
  );

  it(
    'offers nothing for a picture it cannot copy, and leaves an image alone when a copy would be no smaller',
    async () => {
      const { c } = await openProject();
      const gif = await c.importAssets([
        sourceFile(
          'moving.gif',
          await sharp({ create: { width: 64, height: 48, channels: 3, background: '#000' } })
            .gif()
            .toBuffer()
        )
      ]);
      expect(await c.webCopyPlan(gif.assetIds[0])).toBeNull();
      const tight = await c.importAssets([
        sourceFile(
          'tight.jpg',
          await sharp(await noisy(1000, 800, 'jpeg'))
            .jpeg({ quality: 20 })
            .toBuffer()
        )
      ]);
      expect(await c.webCopyPlan(tight.assetIds[0])).toEqual({ lighter: false });
      // The import's own copies land after it answers (#979): the copy refused below is what must change nothing.
      await c.copiesMade();
      const before = c.session!.revision;
      expect(await c.makeWebCopy(tight.assetIds[0], { replace: false, opening: c.openingKey! })).toEqual({
        ok: false,
        message: 'A web-sized copy of tight would be less than a third lighter, so it was left as it is.'
      });
      expect(c.session!.revision).toBe(before);
    },
    IMAGE_WORK_MS
  );
});

describe('photos usable before their copies are made (#979)', () => {
  /** Hold the copies imports make after their pictures land, until the returned function is called. */
  const hold = () => {
    let release!: () => void;
    later.held = new Promise<void>((r) => (release = r));
    return () => {
      later.held = null;
      release();
    };
  };
  afterEach(() => {
    later.held = null;
  });
  /** The copies a library file has in the project folder, by their names. */
  const copiesOnDisk = (dir: string, file: string) =>
    readdirSync(join(dir, 'static/assets'))
      .filter((f) =>
        f.startsWith(
          `${file
            .split('/')
            .pop()!
            .replace(/\.[a-z]+$/, '')}-`
        )
      )
      .sort();

  it(
    'answers once the photos have landed, shown from their own files, and gives them the copies an import always made with no step of their own',
    async () => {
      const { c, dir } = await openProject();
      const bytes = await noisy(2000, 1500, 'jpeg');
      const photo = sourceFile('harbour.jpg', bytes);
      const steps = c.session!.historyInfo().entries.length;
      const release = hold();
      let r: Awaited<ReturnType<typeof c.importAssets>>;
      try {
        r = await c.importAssets([photo]);
        expect(r.ok).toBe(true);
        const rec = c.session!.state.assets.assets[r.assetIds[0]];
        // In the project with its own file, and no copy yet.
        expect(rec).toMatchObject({ kind: 'image', name: 'harbour', width: 2000, height: 1500, copiesPending: true });
        expect(rec.variants).toBeUndefined();
        expect(readFileSync(join(dir, rec.file)).equals(bytes)).toBe(true);
        expect(copiesOnDisk(dir, rec.file)).toEqual([]);
        // Placed at once, a page shows it from its own file.
        expect(
          (
            await c.session!.apply(
              { operations: [{ type: 'asset.replace', assetId: SAMPLES[0].id, withAssetId: rec.id }] },
              { label: 'Use it', source: 'user' }
            )
          ).ok
        ).toBe(true);
        const site = [...generateProject(c.session!.state, { instrument: false }).values()].join('\n');
        expect(site).toContain(rec.file.replace(/^static\//, ''));
        expect(site).not.toContain(`${rec.file.replace(/^static\/|\.jpg$/g, '')}-160w`);
      } finally {
        release();
      }
      await c.copiesMade();
      const rec = c.session!.state.assets.assets[r!.assetIds[0]];
      expect(rec.copiesPending).toBeUndefined();
      expectCopies(rec, 'jpg', [160, 480, 800, 960, 1440], 2000);
      expect(copiesOnDisk(dir, rec.file)).toEqual(rec.variants!.map((v) => v.file.split('/').pop()).sort());
      // The very copies an import made before they came later: the same set, sizes and bytes.
      const eager = temp('eager');
      const { record: before } = await importAsset(eager, photo, []);
      expect(before.variants).toEqual(rec.variants);
      for (const v of rec.variants!) expect(readFileSync(join(dir, v.file)).equals(readFileSync(join(eager, v.file)))).toBe(true);
      // Two steps: the import and the placement. Undo takes both back, the image with its copies, and Redo brings them back.
      expect(c.session!.historyInfo().entries.length).toBe(steps + 2);
      expect(c.session!.historyInfo().entries.at(-2)?.label).toBe('Import image');
      expect((await c.session!.undo()).ok).toBe(true);
      expect((await c.session!.undo()).ok).toBe(true);
      expect(rec.id in c.session!.state.assets.assets).toBe(false);
      expect((await c.session!.redo()).ok).toBe(true);
      expect(c.session!.state.assets.assets[rec.id]).toEqual(rec);
    },
    IMAGE_WORK_MS
  );

  it(
    'makes the copies of a batch a few at a time, and gives them together',
    async () => {
      const { c } = await openProject();
      const photos = await Promise.all(
        Array.from({ length: 6 }, async (_, i) => sourceFile(`photo-${i}.jpg`, await noisy(1000 + i * 10, 750, 'jpeg')))
      );
      const release = hold();
      // Copies made so far are also given every few seconds while a batch is made: the clock stands still here, so how
      // long the copies take on a busy machine can never bring one of those in, and only the last is given.
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
      const fills = vi.spyOn(c.session!, 'fillCopies');
      try {
        const asked = later.asked;
        const r = await c.importAssets(photos);
        const revision = c.session!.revision;
        expect(r.assetIds.every((id) => c.session!.state.assets.assets[id].copiesPending)).toBe(true);
        // Every photo waits its turn in the worker, a few at a time, with nothing else asked of it.
        await vi.waitFor(() => expect(later.asked - asked).toBe(Math.min(MEDIA_PARALLEL, photos.length)));
        release();
        await c.copiesMade();
        expect(later.asked - asked).toBe(photos.length);
        for (const id of r.assetIds) expect(c.session!.state.assets.assets[id].variants?.length).toBeGreaterThan(0);
        // Given together once the last is made: one fill carrying every photo, one change.
        expect(fills.mock.calls.map(([batch]) => batch.map((f) => f.assetId).sort())).toEqual([[...r.assetIds].sort()]);
        expect(c.session!.revision - revision).toBeLessThanOrEqual(2);
        expect(c.session!.historyInfo().entries.at(-1)?.label).toBe('Import 6 images');
      } finally {
        release();
        clock.mockRestore();
        fills.mockRestore();
      }
    },
    IMAGE_WORK_MS
  );

  it(
    'makes the copies a close left unmade when the project opens again, in the same window while the old ones finish',
    async () => {
      const { c, dir } = await openProject();
      const release = hold();
      const r = await c.importAssets([sourceFile('pier.jpg', await noisy(1200, 900, 'jpeg'))]);
      const id = r.assetIds[0];
      // The copies come back from the worker as the project closes: closing still ends, and leaves the image waiting.
      const closed = c.close();
      release();
      await closed;
      expect(JSON.parse(readFileSync(join(dir, 'siteorigin/assets.json'), 'utf8')).assets[id]).toMatchObject({ copiesPending: true });
      // Opened again while the closed opening's copies may still be in the worker: they are this opening's to make.
      expect((await c.trustAndOpen(dir)).ok).toBe(true);
      await vi.waitFor(() => expect(c.session!.state.assets.assets[id].copiesPending).toBeUndefined(), { timeout: 30_000 });
      expectCopies(c.session!.state.assets.assets[id], 'jpg', [160, 480, 800, 960], 1200);
      // Folded into the import's step, which Undo takes back whole.
      expect(c.session!.historyInfo().entries.at(-1)?.label).toBe('Import image');
    },
    IMAGE_WORK_MS
  );

  it(
    'keeps the copies written before the app stopped, and gives them to the image when the project opens again',
    async () => {
      const { c, dir } = await openProject();
      const bytes = await noisy(1200, 900, 'jpeg');
      // The app stops after the copies are written, before the image is given them.
      const stop = vi.spyOn(ProjectSession.prototype, 'fillCopies').mockRejectedValue(new Error('the app stopped'));
      const r = await c.importAssets([sourceFile('quay.jpg', bytes)]);
      await c.copiesMade();
      const id = r.assetIds[0];
      const rec = c.session!.state.assets.assets[id];
      expect(rec.copiesPending).toBe(true);
      const written = copiesOnDisk(dir, rec.file);
      expect(written.length).toBeGreaterThan(0);
      const before = new Map(written.map((f) => [f, statSync(join(dir, 'static/assets', f)).mtimeMs]));
      await c.close();
      stop.mockRestore();
      const again = new Controller(() => null);
      again.send = () => undefined;
      controllers.push(again);
      expect((await again.trustAndOpen(dir)).ok).toBe(true);
      await vi.waitFor(() => expect(again.session!.state.assets.assets[id].copiesPending).toBeUndefined(), { timeout: 30_000 });
      const filled = again.session!.state.assets.assets[id];
      expectCopies(filled, 'jpg', [160, 480, 800, 960], 1200);
      // The very files written before, left as they were.
      expect(filled.variants!.map((v) => v.file.split('/').pop()).sort()).toEqual(written);
      for (const [f, at] of before) expect(statSync(join(dir, 'static/assets', f)).mtimeMs).toBe(at);
      expect((await again.session!.undo()).ok).toBe(true);
      expect(id in again.session!.state.assets.assets).toBe(false);
    },
    IMAGE_WORK_MS
  );

  it(
    'flushes a set of pending copies before leaving the fence and spares files returned during a write or retry',
    async () => {
      const dir = temp('project');
      const bytes = await noisy(800, 600, 'jpeg');
      const { record } = await importAsset(dir, sourceFile('copies.jpg', bytes), [], undefined, { copiesLater: true });
      const fence = async (write: () => Promise<void>) => (await write(), true);
      const copies = (await makePendingCopies(dir, record, fence))!;
      expect(copies.length).toBeGreaterThan(3);
      const files = copies.map((c) => join(dir, c.file));
      for (const file of files) unlinkSync(file);
      const folder = join(dir, 'static', 'assets');
      const outside = Buffer.from('saved in another app');
      let started = false;
      let busy = false;
      let held = false;
      const events: string[] = [];
      const open = promises.open.bind(promises);
      const rename = promises.rename.bind(promises);
      const opened = vi.spyOn(promises, 'open').mockImplementation((async (...args: Parameters<typeof promises.open>) => {
        const [path, flags] = args;
        if (!started && flags === 'wx' && String(path).startsWith(folder)) {
          started = true;
          writeFileSync(files[0], outside);
        }
        if (path === folder && flags === 'r') events.push(held ? 'sync' : 'late');
        return open(...args);
      }) as typeof promises.open);
      const renamed = vi.spyOn(promises, 'rename').mockImplementation(async (from, to) => {
        if (!busy && to === files[1]) {
          busy = true;
          writeFileSync(files[1], outside);
          throw Object.assign(new Error('occupied'), { code: 'EBUSY' });
        }
        await rename(from, to);
        if (String(to).startsWith(folder)) events.push(String(to));
      });
      try {
        const result = await makePendingCopies(dir, record, async (write) => {
          held = true;
          try {
            await write();
            return true;
          } finally {
            held = false;
          }
        });
        expect(result).toEqual(copies);
        expect(started).toBe(true);
        expect(busy).toBe(true);
        for (const p of files.slice(0, 2)) expect(readFileSync(p)).toEqual(outside);
        expect(events).toEqual([...files.slice(2), 'sync']);
        expect(readdirSync(folder).some((f) => f.endsWith('.tmp'))).toBe(false);
      } finally {
        renamed.mockRestore();
        opened.mockRestore();
      }
    },
    IMAGE_WORK_MS
  );

  it(
    'makes no copies of a file that is no longer the picture recorded, and lands no picture that cannot be decoded',
    async () => {
      const dir = temp('project');
      const bytes = await noisy(800, 600, 'jpeg');
      const { record } = await importAsset(dir, sourceFile('gone.jpg', bytes), [], undefined, { copiesLater: true });
      expect(record).toMatchObject({ copiesPending: true });
      expect(record.variants).toBeUndefined();
      const fence = async (write: () => Promise<void>) => (await write(), true);
      writeFileSync(join(dir, record.file), await noisy(800, 600, 'jpeg'));
      expect(await makePendingCopies(dir, record, fence)).toBeNull();
      unlinkSync(join(dir, record.file));
      expect(await makePendingCopies(dir, record, fence)).toBeNull();
      writeFileSync(join(dir, record.file), bytes);
      expectCopies({ variants: (await makePendingCopies(dir, record, fence))! }, 'jpg', [160, 480], 800);
      // A picture whose data cannot be decoded is refused before it lands, as when its copies were made first.
      const png = Buffer.from(
        await sharp({ create: { width: 1, height: 1, channels: 3, background: '#808080' } })
          .png()
          .toBuffer()
      );
      for (let i = 8; i < png.length;) {
        const len = png.readUInt32BE(i);
        if (png.toString('latin1', i + 4, i + 8) === 'IDAT') {
          png[i + 8] = 0x00;
          png[i + 9] = 0x00;
          png.writeUInt32BE(crc32(png.subarray(i + 4, i + 8 + len)), i + 8 + len);
          break;
        }
        i += 12 + len;
      }
      const project = temp('project');
      await expect(importAsset(project, sourceFile('broken.png', png), [], undefined, { copiesLater: true })).rejects.toThrow(
        /^broken\.png was not imported because it is damaged/
      );
      expect(existsSync(join(project, 'static'))).toBe(false);
    },
    IMAGE_WORK_MS
  );
});

/** The colours of the upright picture expectUpright looks for, stored turned a quarter so orientation 6 rights them. */
async function turnedPixels(width: number, height: number): Promise<Buffer> {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      raw.set(x >= width - 20 ? [0, 255, 0] : y < height / 2 ? [255, 0, 0] : [0, 0, 255], (y * width + x) * 3);
  return sharp(raw, { raw: { width, height, channels: 3 } })
    .rotate(270)
    .raw()
    .toBuffer();
}

/** An uncompressed TIFF of one strip, written by hand: `tags` add to or replace the ones its pixels need. */
function tiffImage(
  { width, height, channels = 3, data }: { width: number; height: number; channels?: number; data?: Buffer },
  tags: Entry[] = [],
  { le = true, nextPage }: { le?: boolean; nextPage?: Entry[] } = {}
): Buffer {
  const pixels = data ?? Buffer.alloc(width * height * channels, 128);
  const long = (tag: number, n: number): Entry => ({ tag, type: 4, count: 1, value: le ? le32(n) : be32(n) });
  const bits = Buffer.alloc(channels * 2);
  for (let k = 0; k < channels; k++) le ? bits.writeUInt16LE(8, k * 2) : bits.writeUInt16BE(8, k * 2);
  const build = (at: number) => {
    const own: Entry[] = [
      long(0x0100, width),
      long(0x0101, height),
      { tag: 0x0102, type: 3, count: channels, value: bits },
      short(le, 0x0103, 1),
      short(le, 0x0106, channels < 3 ? 1 : 2),
      long(0x0111, at),
      short(le, 0x0115, channels),
      long(0x0116, height),
      long(0x0117, pixels.length),
      ...(channels === 2 || channels === 4 ? [short(le, 0x0152, 2)] : [])
    ];
    const replaced = new Set(tags.map((t) => t.tag));
    return tiff(le, { ifd0: [...own.filter((e) => !replaced.has(e.tag)), ...tags], ...(nextPage ? { ifd1: nextPage } : {}) });
  };
  return Buffer.concat([build(build(0).length), pixels]);
}

/** IPTC datasets of record 2: the by-line (80), a city (90) and the copyright notice (116). */
const iptcTag = (artist: string, city: string, copyright: string): Entry =>
  undef(
    0x83bb,
    Buffer.concat(
      (
        [
          [80, artist],
          [90, city],
          [116, copyright]
        ] as const
      ).map(([id, v]) => Buffer.concat([Buffer.from([0x1c, 2, id, 0, v.length]), Buffer.from(v, 'latin1')]))
    )
  );

/** Import a file and read back what the project stored for it. */
async function importedBytes(project: string, path: string) {
  const { record } = await importAsset(project, path, []);
  return { record, bytes: readFileSync(join(project, record.file)) };
}

describe('importing a TIFF image (#4639)', () => {
  it('is offered by the chooser and reviewed as a conversion with its displayed size, in either byte order', async () => {
    expect(IMPORT_IMAGE_EXTENSIONS).toEqual(expect.arrayContaining(['tif', 'tiff']));
    for (const [name, le, orientation] of [
      ['scan.tif', true, 6],
      ['SCAN.TIFF', false, 5],
      ['scan.tif', false, 7],
      ['scan.tif', true, 8]
    ] as const) {
      const bytes = tiffImage({ width: 3000, height: 200 }, [short(le, 0x0112, orientation)], { le });
      expect(bytes.toString('latin1', 0, 4)).toBe(le ? 'II*\0' : 'MM\0*');
      // No system decoder is needed, unlike a HEIC photo.
      expect(await reviewOf(sourceFile(name, bytes), false)).toEqual({
        path: expect.any(String),
        name,
        bytes: bytes.length,
        action: 'convert',
        format: 'TIFF',
        fingerprint: sha(bytes),
        width: 200,
        height: 3000,
        copy: { format: 'JPEG', width: 171, height: 2560 }
      });
    }
  });

  it(
    'stores an upright JPEG with the author’s credits and nothing else the file said',
    async () => {
      const stored = await turnedPixels(300, 400);
      const packed = (tag: number, value: string): Entry => undef(tag, Buffer.from(value, 'utf8'));
      const bytes = tiffImage({ width: 400, height: 300, data: stored }, [
        short(true, 0x0112, 6),
        ascii(0x010f, 'Acme'),
        ascii(0x0110, 'Phone X'),
        ascii(0x013b, 'Jane Doe Photography'),
        ascii(0x8298, '(c) 2026 Jane Doe'),
        packed(
          0x02bc,
          xmpPacket(
            '<dc:creator><rdf:Seq><rdf:li>Jane from XMP</rdf:li></rdf:Seq></dc:creator><exif:GPSLatitude>51,30N</exif:GPSLatitude><aux:SerialNumber>SERIAL-12345</aux:SerialNumber>'
          )
        ),
        iptcTag('Jane from IPTC', 'Cape Town', '(c) Jane')
      ]);
      const project = temp('project');
      const path = sourceFile('Studio scan.tiff', bytes);
      const { record, bytes: written } = await importedBytes(project, path);
      expect(record).toMatchObject({ mime: 'image/jpeg', width: 300, height: 400, originalName: 'Studio scan.tiff' });
      expect(record.file).toMatch(/\.jpg$/);
      await expectUpright(written, 300, 400);
      expect(written.includes('Jane Doe Photography')).toBe(true);
      expect(written.includes('(c) 2026 Jane Doe')).toBe(true);
      expect(written.includes('Jane from XMP')).toBe(true);
      expect(written.includes('Jane from IPTC')).toBe(true);
      for (const secret of ['Acme', 'Phone X', 'Cape Town', '51,30N', 'SERIAL-12345']) expect(written.includes(secret), secret).toBe(false);
      expect(photoMetadata(written)).toEqual({ location: false, device: false });
      expect(readFileSync(path).equals(bytes)).toBe(true);
    },
    IMAGE_WORK_MS
  );

  it(
    'keeps a see-through TIFF a PNG, with its IPTC credits written where a PNG has them, and makes an opaque one a JPEG',
    async () => {
      // The top rows see-through by `alpha`, the rest solid.
      const rgba = (alpha: number) =>
        Buffer.from(Array.from({ length: 64 * 48 }, (_, i) => [200, 40, 40, i < 64 * 24 ? alpha : 255]).flat());
      const clear = tiffImage({ width: 64, height: 48, channels: 4, data: rgba(0) }, [iptcTag('Ana Field', 'Cape Town', '(c) Ana')]);
      expect(await reviewOf(sourceFile('cutout.tif', clear))).toMatchObject({ action: 'convert', copy: { format: 'JPEG or PNG' } });
      const png = await importedBytes(temp('project'), sourceFile('cutout.tif', clear));
      expect(png.record.mime).toBe('image/png');
      const { data } = await sharp(png.bytes).raw().toBuffer({ resolveWithObject: true });
      expect([data[3], data[64 * 40 * 4 + 3]]).toEqual([0, 255]);
      const half = tiffImage({ width: 64, height: 48, channels: 4, data: rgba(100) });
      const soft = (await importedBytes(temp('project'), sourceFile('soft.tif', half))).bytes;
      expect((await sharp(soft).raw().toBuffer())[3]).toBe(100);
      expect(png.bytes.includes('Ana Field')).toBe(true);
      expect(png.bytes.includes('(c) Ana')).toBe(true);
      expect(png.bytes.includes('Cape Town')).toBe(false);
      const opaque = tiffImage({ width: 64, height: 48, channels: 4, data: rgba(255) });
      expect((await importedBytes(temp('project'), sourceFile('flat.tif', opaque))).record.mime).toBe('image/jpeg');
    },
    IMAGE_WORK_MS
  );

  it(
    'converts a compressed TIFF as an image editor writes one, keeping a wide-gamut profile',
    async () => {
      const bytes = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#c83232' } })
        .withIccProfile('p3')
        .tiff({ compression: 'lzw' })
        .toBuffer();
      const { record, bytes: written } = await importedBytes(temp('project'), sourceFile('wide.tif', bytes));
      expect(record).toMatchObject({ mime: 'image/jpeg', width: 120, height: 80 });
      // The source's own profile as a copy carries one: its colours, with nothing about who or what made it.
      const source = (await sharp(bytes).metadata()).icc!;
      const kept = (await sharp(written).metadata()).icc;
      expect(kept).toEqual(copyColourProfile(source));
      expect(kept).not.toEqual(source);
      const shown = await pixel(written, 60, 40);
      expect(Math.abs(shown.r - 200) + Math.abs(shown.g - 50) + Math.abs(shown.b - 50)).toBeLessThan(15);
    },
    IMAGE_WORK_MS
  );

  it('finds short credits in a long packet, and leaves out a block of credits made to be enormous', () => {
    const creator = '<dc:creator><rdf:Seq><rdf:li>Long Packet</rdf:li></rdf:Seq></dc:creator>';
    const packet = xmpPacket(`${creator}<dc:description>${'x'.repeat(2_000_000)}</dc:description>`);
    const found = tiffCredits(tiffImage({ width: 8, height: 8 }, [undef(0x02bc, Buffer.from(packet, 'utf8'))])).xmp;
    expect(found?.includes('Long Packet')).toBe(true);
    // By-lines of 100 bytes each, enough of them to pass the limit, or few enough not to.
    const byLine = Buffer.concat([Buffer.from([0x1c, 2, 80, 0, 100]), Buffer.alloc(100, 'a')]);
    const many = (n: number) => tiffImage({ width: 8, height: 8 }, [undef(0x83bb, Buffer.concat(Array<Buffer>(n).fill(byLine)))]);
    expect(tiffCredits(many(2_000)).iptc?.length).toBeGreaterThan(200_000);
    expect(tiffCredits(many(11_000))).toEqual({});
  });

  it(
    'reads IPTC credits a writer stored as little-endian words',
    async () => {
      const bare = (iptcTag('Word Packed', 'Cape Town', '(c) Words') as { value: Buffer }).value;
      const words = Buffer.concat([bare, Buffer.alloc((4 - (bare.length % 4)) % 4)]).swap32();
      const bytes = tiffImage({ width: 8, height: 8 }, [{ tag: 0x83bb, type: 4, count: words.length / 4, value: words }]);
      const { bytes: written } = await importedBytes(temp('project'), sourceFile('words.tif', bytes));
      expect(written.includes('Word Packed')).toBe(true);
      expect(written.includes('Cape Town')).toBe(false);
    },
    IMAGE_WORK_MS
  );

  it('refuses what it cannot convert in the review and the import alike, writing nothing', async () => {
    const one = tiffImage({ width: 8, height: 8 });
    const pages = tiffImage({ width: 8, height: 8 }, [], { nextPage: [short(true, 0x0100, 8), short(true, 0x0101, 8)] });
    const dangling = tiffImage({ width: 8, height: 8 }, [], { nextPage: [] });
    const looped = Buffer.from(one);
    looped.writeUInt32LE(8, 10 + looped.readUInt16LE(8) * 12);
    const cases: Array<[string, Buffer, RegExp]> = [
      ['pages.tif', pages, /^it is a TIFF with more than one page\. Export the page you want/],
      ['loop.tif', looped, /^it is damaged/],
      ['dangling.tif', dangling, /^it is damaged/],
      ['stub.tif', one.subarray(0, 20), /^it is incomplete/],
      ['renamed.tif', await noisy(20, 20, 'jpeg'), /^it is not a TIFF image/],
      ['empty.tif', Buffer.alloc(0), /^the file is empty/],
      ['poster.tif', tiffImage({ width: 20_000, height: 6_000, data: Buffer.alloc(4) }), /^it is over 100 megapixels/],
      ['raw.tif', tiffImage({ width: 8, height: 8 }, [short(true, 0x00fe, 1)]), /^its first image is only a small preview/],
      ['spot.tif', tiffImage({ width: 8, height: 8, channels: 4 }, [short(true, 0x0152, 0)]), /^it has extra channels/],
      [
        'spots.tif',
        tiffImage({ width: 8, height: 8, channels: 4 }, [{ tag: 0x0152, type: 3, count: 2, value: Buffer.from([2, 0, 0, 0]) }]),
        /^it has extra channels/
      ],
      ['float.tif', tiffImage({ width: 8, height: 8 }, [short(true, 0x0153, 3)]), /^it stores its colors as 32-bit/],
      ['deep.tif', tiffImage({ width: 8, height: 8, channels: 1 }, [short(true, 0x0102, 32)]), /^it stores its colors as 32-bit/]
    ];
    later.requests = [];
    for (const [name, bytes, reason] of cases) {
      const path = sourceFile(name, bytes);
      const row = await reviewOf(path);
      expect(row, name).toMatchObject({ action: 'refuse', format: 'TIFF', reason: expect.stringMatching(reason) });
      const project = temp('project');
      await expect(importAsset(project, path, []), name).rejects.toThrow(`${name} was not imported because ${row.reason}`);
      expect(readdirSync(project)).toEqual([]);
    }
    expect(later.requests).toEqual([]);
    const huge = sourceFile('huge.tif', Buffer.alloc(64 * 1024 * 1024 + 1));
    expect(await reviewOf(huge)).toMatchObject({ action: 'refuse', format: 'TIFF', reason: 'it is larger than 64 MB.' });
    await expect(importAsset(temp('project'), huge, [])).rejects.toThrow('huge.tif is larger than 64 MB.');
  });

  it('says how to recover when the decoder cannot read a TIFF its header allows', async () => {
    const whole = tiffImage({ width: 8, height: 8 });
    for (const [name, bytes] of [
      ['odd.tif', tiffImage({ width: 8, height: 8 }, [short(true, 0x0103, 34712)])],
      // Its directory is whole, but the end of its pixels is missing.
      ['cut.tif', whole.subarray(0, whole.length - 10)]
    ] as const) {
      const path = sourceFile(name, bytes);
      expect(await reviewOf(path)).toMatchObject({ action: 'convert' });
      const project = temp('project');
      await expect(importAsset(project, path, [])).rejects.toThrow(
        `${name} was not imported because it could not be converted. Open it in an image editor and save it as JPEG or PNG`
      );
      expect(readdirSync(project)).toEqual([]);
    }
  });
});
