/**
 * The small copy of a library image a model reads to describe it (#4262): made in the media worker from the library's
 * file, at most 1024 pixels on its longest side, turned upright, its first frame if it moves, an SVG cleaned and drawn,
 * and with nothing of the original's metadata.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import {
  handleVariantRequest,
  MODEL_COPY_EDGE,
  MODEL_COPY_MAX_BYTES,
  renderModelCopy,
  smallModelCopy,
  svgSideGrowth
} from '../../src/main/project/image-variants';
import { createVariantClient, type VariantReply, type VariantRequest, type WorkerHandle } from '../../src/main/project/media-client';
import { modelCopyOfLibraryImage } from '../../src/main/project/assets';
import type { AssetRecord } from '@shared/types';

const IMAGE_WORK_MS = 120_000;
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

/** A project folder with these files in static/assets/. */
function project(files: Record<string, Buffer | string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'model-copy-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'static', 'assets'), { recursive: true });
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, 'static', 'assets', name), data);
  return dir;
}

/** The worker's answer for a library file, as main asks for it: in `folder`, the real path of its project's static/assets/. */
async function copyOf(path: string, mime: string, hash: string, folder = realpathSync(dirname(path))) {
  return handleVariantRequest({ id: 7, kind: 'model', path, folder, data: new Uint8Array(0), mime, width: 0, hash });
}
const copied = (r: VariantReply) => {
  if (!r.ok || !r.model) throw new Error(`no copy: ${JSON.stringify(r)}`);
  return Buffer.from(r.model.data);
};

async function pixel(buf: Buffer, x: number, y: number) {
  const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 4;
  return { r: data[i], g: data[i + 1], b: data[i + 2], a: data[i + 3] };
}

/**
 * A camera photo: 3000 × 2000 stored, its left third red and the rest blue, shown upright (EXIF orientation 6) as
 * 2000 × 3000 with the red across its top, with GPS, camera, XMP and a P3 profile.
 */
async function cameraPhoto(): Promise<Buffer> {
  const red = await sharp({ create: { width: 1000, height: 2000, channels: 3, background: { r: 230, g: 20, b: 20 } } })
    .png()
    .toBuffer();
  return sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 20, g: 40, b: 230 } } })
    .composite([{ input: red, left: 0, top: 0 }])
    .withMetadata({ orientation: 6 })
    .withIccProfile('p3')
    .withExif({
      IFD0: { Make: 'Acme Phones', Model: 'Pocket 9' },
      IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '33/1 52/1 1/1', GPSLongitudeRef: 'E', GPSLongitude: '151/1 12/1 1/1' }
    })
    .withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></x:xmpmeta>')
    .jpeg({ quality: 80 })
    .toBuffer();
}

describe('a model’s copy of a library image', () => {
  it(
    'is at most 1024 pixels long, upright, in sRGB and without the photo’s metadata',
    async () => {
      const photo = await cameraPhoto();
      // The fixture carries what must not travel.
      const source = await sharp(photo).metadata();
      expect([source.orientation, !!source.exif, !!source.xmp]).toEqual([6, true, true]);
      expect(source.exif!.toString('latin1')).toContain('Pocket 9');
      expect(source.icc!.toString('latin1')).toContain('P\x003');
      const dir = project({ 'photo.jpg': photo });
      const r = await copyOf(join(dir, 'static', 'assets', 'photo.jpg'), 'image/jpeg', sha(photo));
      expect(r).toMatchObject({ id: 7, ok: true, model: { mime: 'image/jpeg', width: 683, height: MODEL_COPY_EDGE } });
      const copy = copied(r);
      const m = await sharp(copy).metadata();
      expect([m.format, m.width, m.height, m.space]).toEqual(['jpeg', 683, 1024, 'srgb']);
      expect([m.orientation, m.exif, m.icc, m.xmp, m.iptc]).toEqual([undefined, undefined, undefined, undefined, undefined]);
      for (const word of ['Pocket 9', 'Acme', 'xmpmeta', 'Exif']) expect(copy.toString('latin1')).not.toContain(word);
      // Upright: the stored left third is across the top.
      const top = await pixel(copy, 341, 100);
      const below = await pixel(copy, 341, 800);
      expect([top.r > 180, top.b < 90, below.r < 90, below.b > 180]).toEqual([true, true, true, true]);
    },
    IMAGE_WORK_MS
  );

  it('keeps a small picture at its size, and see-through pixels in a PNG without its text chunks', async () => {
    const logo = await sharp({ create: { width: 200, height: 100, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 0 } } })
      .composite([
        { input: { create: { width: 100, height: 50, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } } }, left: 50, top: 25 }
      ])
      .withMetadata({ density: 300 })
      .png()
      .toBuffer();
    const tagged = Buffer.concat([logo.subarray(0, 33), textChunk('Author', 'Ana Field'), logo.subarray(33)]);
    expect(tagged.toString('latin1')).toContain('Ana Field');
    const copy = await renderModelCopy(tagged, 'image/png');
    expect([copy.mime, copy.width, copy.height]).toEqual(['image/png', 200, 100]);
    expect(copy.data.toString('latin1')).not.toContain('Ana Field');
    expect(await pixel(copy.data, 2, 2)).toMatchObject({ a: 0 });
    expect(await pixel(copy.data, 100, 50)).toEqual({ r: 255, g: 255, b: 255, a: 255 });
    // A picture with an alpha channel that hides nothing is sent as a JPEG.
    const opaque = await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 9, g: 9, b: 9, alpha: 1 } } })
      .png()
      .toBuffer();
    expect((await renderModelCopy(opaque, 'image/png')).mime).toBe('image/jpeg');
    // One half-clear pixel, the last, is reason enough to stay a PNG.
    const samples = Buffer.alloc(40 * 20 * 4, 255);
    samples[samples.length - 1] = 128;
    const almost = await sharp(samples, { raw: { width: 40, height: 20, channels: 4 } })
      .png()
      .toBuffer();
    const kept = await renderModelCopy(almost, 'image/png');
    expect(kept.mime).toBe('image/png');
    expect(await pixel(kept.data, 39, 19)).toEqual({ r: 255, g: 255, b: 255, a: 128 });
  });

  it(
    'is made smaller when its PNG would be too large to send',
    async () => {
      // A full-size picture of noise with see-through pixels: its PNG at 1024 pixels is over the limit.
      const samples = randomBytes(1024 * 1024 * 4);
      const noise = await sharp(samples, { raw: { width: 1024, height: 1024, channels: 4 } })
        .png({ compressionLevel: 0 })
        .toBuffer();
      expect((await renderModelCopy(noise, 'image/png')).data.length).toBeGreaterThan(MODEL_COPY_MAX_BYTES);
      const copy = await smallModelCopy(noise, 'image/png');
      expect([copy.mime, copy.width, copy.height]).toEqual(['image/png', 768, 768]);
      expect(copy.data.length).toBeLessThanOrEqual(MODEL_COPY_MAX_BYTES);
    },
    IMAGE_WORK_MS
  );

  it('cleans an SVG and draws it at the copy’s size', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 24 12"><script>alert(1)</script>' +
      '<rect width="24" height="12" fill="#ff0000"/></svg>';
    const dir = project({ 'mark.svg': svg });
    const r = await copyOf(join(dir, 'static', 'assets', 'mark.svg'), 'image/svg+xml', sha(Buffer.from(svg)));
    expect(r).toMatchObject({ ok: true, model: { mime: 'image/jpeg', width: 1024, height: 512 } });
    const red = await pixel(copied(r), 512, 256);
    expect([red.r > 240, red.g < 16, red.b < 16]).toEqual([true, true, true]);
    // Sized in inches, which librsvg draws at the square of the density: still drawn at the copy's size.
    const inches =
      '<svg xmlns="http://www.w3.org/2000/svg" width="1in" height="1in" viewBox="0 0 100 100"><rect width="100" height="100" fill="#0000ff"/></svg>';
    const printed = project({ 'printed.svg': inches });
    const big = await copyOf(join(printed, 'static', 'assets', 'printed.svg'), 'image/svg+xml', sha(Buffer.from(inches)));
    expect(big).toMatchObject({ ok: true, model: { mime: 'image/jpeg' } });
    const side = big.ok ? big.model!.width : 0;
    expect(side).toBeGreaterThanOrEqual(1000);
    expect(side).toBeLessThanOrEqual(1024);
    // Whatever its size and units, its longest side is the copy's, and its shape the one a browser gives it.
    const longest = (c: { width: number; height: number }) => Math.max(c.width, c.height);
    const svgOf = (attrs: string, fill = '#f00') =>
      Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><rect width="100%" height="100%" fill="${fill}"/></svg>`);
    const svgs: ReadonlyArray<readonly [attrs: string, shape: number, rounded?: 'rounded']> = [
      // In points, as a design tool writes them.
      ['width="24pt" height="12pt" viewBox="0 0 24 12"', 2],
      // Too large to read at twice its size.
      ['width="6000" height="6000"', 1],
      // A side under a pixel once drawn small: kept at one.
      ['width="1200" height="0.75"', 1024],
      // One side in points, the other taken from it through the viewBox: too large to read at twice its size.
      ['height="6000pt" viewBox="0 0 6000 6000"', 1],
      // Its sizes broken across lines.
      ['width="1in\n" height="\n2in" viewBox="0 0 1 2"', 1 / 2],
      // Physical, and so small its size at 72 dpi is rounded.
      ['width="0.021in" height="0.021in" viewBox="0 0 10 10"', 1],
      // A side in pixels beside one in inches: 40 × 24 CSS pixels, and 40 × 0.672.
      ['width="40px" height="0.25in" viewBox="0 0 160 96"', 40 / 24],
      // One under a pixel at 96 dpi, which rounds to one (the picture inside is drawn to the unrounded size).
      ['width="40px" height="0.007in" viewBox="0 0 160 3"', 40 / 0.672, 'rounded']
    ];
    for (const [attrs, shape, rounded] of svgs) {
      const copy = await renderModelCopy(svgOf(attrs), 'image/svg+xml');
      expect(Math.abs(longest(copy) - 1024), attrs).toBeLessThanOrEqual(2);
      // Within the pixel a thin side rounds to.
      expect(Math.abs(Math.log(copy.width / copy.height / shape)), attrs).toBeLessThan(0.12);
      // Filled to its edges: drawn at its own shape, with no bands from a viewport of another.
      if (rounded) continue;
      expect((await pixel(copy.data, 0, 0)).r, attrs).toBeGreaterThan(200);
      expect((await pixel(copy.data, copy.width - 1, copy.height - 1)).r, attrs).toBeGreaterThan(200);
    }
    // Markup the cleaner refuses is no picture to describe.
    const broken = '<svg xmlns="http://www.w3.org/2000/svg"><!ENTITY x "y"></svg>';
    const bad = project({ 'bad.svg': broken });
    expect(await copyOf(join(bad, 'static', 'assets', 'bad.svg'), 'image/svg+xml', sha(Buffer.from(broken)))).toMatchObject({
      ok: false,
      unreadable: true
    });
  });

  it('reads how each side of an SVG grows from the units its root gives it', () => {
    for (const [root, growth] of [
      ['<svg width="1in" height="2.5cm">', { width: 2, height: 2 }],
      ["<svg height = '12pt' width='40'>", { width: 1, height: 2 }],
      ['<svg width="100%" height="10mm" viewBox="0 0 10 10">', { width: 2, height: 2 }],
      ['<svg viewBox="0 0 10 10">', { width: 1, height: 1 }],
      // A side not given, or a percentage, is taken from the other through the viewBox.
      ['<svg height="1in" viewBox="0 0 2 1">', { width: 2, height: 2 }],
      ['<svg width="100%" height="1in" viewBox="0 0 2 1">', { width: 2, height: 2 }],
      ['<svg width="30" height="100%" viewBox="0 0 2 1">', { width: 1, height: 1 }],
      ['<svg width="1in\n" height="\n2cm">', { width: 2, height: 2 }],
      ['<svg width="3PC" height="1.5e1px">', { width: 2, height: 1 }],
      // Another attribute ending in its name is not its size, nor a size inside the picture.
      ['<svg stroke-width="2in" viewBox="0 0 10 10"><rect width="1in" height="1in"/>', { width: 1, height: 1 }]
    ] as const)
      expect(svgSideGrowth(`<?xml version="1.0"?>${root}</svg>`), root).toEqual(growth);
  });

  it('describes a moving GIF or WebP from its first frame', async () => {
    const frame = (r: number, b: number) =>
      sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 0, b } } })
        .png()
        .toBuffer();
    const frames = [await frame(255, 0), await frame(0, 255)];
    for (const [mime, name, moving] of [
      [
        'image/gif',
        'moving.gif',
        await sharp(frames, { join: { animated: true } })
          .gif()
          .toBuffer()
      ],
      [
        'image/webp',
        'moving.webp',
        await sharp(frames, { join: { animated: true } })
          .webp({ lossless: true })
          .toBuffer()
      ]
    ] as const) {
      expect((await sharp(moving).metadata()).pages, mime).toBe(2);
      const dir = project({ [name]: moving });
      const r = await copyOf(join(dir, 'static', 'assets', name), mime, sha(moving));
      expect(r, mime).toMatchObject({ ok: true, model: { width: 16, height: 16 } });
      const p = await pixel(copied(r), 8, 8);
      expect(p.r, mime).toBeGreaterThan(200);
      expect(p.b, mime).toBeLessThan(50);
    }
  });

  it('is never made from a file that is not the picture its record names', async () => {
    const photo = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#336699' } })
      .jpeg()
      .toBuffer();
    const dir = project({ 'photo.jpg': photo, 'fake.png': photo });
    const path = join(dir, 'static', 'assets', 'photo.jpg');
    // Replaced outside the app since it was added: the library's copies still show the picture the record names.
    expect(await copyOf(path, 'image/jpeg', sha(Buffer.from('another picture')))).toMatchObject({ ok: false, changed: true });
    // Bytes that are not the format the record names are never decoded.
    expect(await copyOf(join(dir, 'static', 'assets', 'fake.png'), 'image/png', sha(photo))).toMatchObject({ ok: false, unreadable: true });
    // Nothing there, or a link, is not read.
    const missing = await copyOf(join(dir, 'static', 'assets', 'gone.jpg'), 'image/jpeg', sha(photo));
    expect(missing).toMatchObject({ ok: false });
    expect(missing.ok === false && missing.unreadable).toBeFalsy();
    symlinkSync(path, join(dir, 'static', 'assets', 'link.jpg'));
    expect(await copyOf(join(dir, 'static', 'assets', 'link.jpg'), 'image/jpeg', sha(photo))).toMatchObject({ ok: false });
    // A folder that is not the project's own (one put in its place since main looked) is not read from.
    const other = project({});
    const swapped = await copyOf(path, 'image/jpeg', sha(photo), realpathSync(join(other, 'static', 'assets')));
    expect(swapped).toMatchObject({ ok: false });
    expect(swapped.ok === false && (swapped.unreadable || swapped.changed)).toBeFalsy();
    expect(await copyOf(path, 'image/jpeg', sha(photo))).toMatchObject({ ok: true });
  });
});

describe('modelCopyOfLibraryImage', () => {
  const record = (file: string, hash: string): AssetRecord =>
    ({ id: 'a1', kind: 'image', name: 'Photo', file, mime: 'image/jpeg', bytes: 1, hash, width: 30, height: 20 }) as AssetRecord;

  it('reads only an image directly in the project’s own static/assets/', async () => {
    const photo = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#336699' } })
      .jpeg()
      .toBuffer();
    // A project whose assets folder is a link to another folder: never read through it.
    const elsewhere = project({ 'photo.jpg': photo });
    const linked = mkdtempSync(join(tmpdir(), 'model-copy-linked-'));
    dirs.push(linked);
    mkdirSync(join(linked, 'static'));
    symlinkSync(join(elsewhere, 'static', 'assets'), join(linked, 'static', 'assets'));
    expect(await modelCopyOfLibraryImage(linked, record('static/assets/photo.jpg', sha(photo)))).toEqual({ ok: false, unreadable: false });
    for (const file of ['static/assets/../photo.jpg', 'static/photo.jpg', 'static/assets/sub/photo.jpg'])
      expect(await modelCopyOfLibraryImage(elsewhere, record(file, sha(photo))), file).toEqual({ ok: false, unreadable: false });
    expect(await modelCopyOfLibraryImage(elsewhere, { ...record('static/assets/photo.jpg', sha(photo)), kind: 'video' })).toEqual({
      ok: false,
      unreadable: false
    });
  });
});

/** A stand-in for the utility process that records what it is sent. */
class SilentWorker implements WorkerHandle {
  sent: VariantRequest[] = [];
  listeners: Array<(m: VariantReply) => void> = [];
  postMessage(m: VariantRequest) {
    this.sent.push(m);
  }
  on(event: string, listener: never) {
    if (event === 'message') this.listeners.push(listener);
    return this;
  }
  kill() {
    return true;
  }
  reply(m: VariantReply) {
    for (const l of this.listeners) l(m);
  }
}

describe('the media client’s model copy', () => {
  it('asks the worker for the file by path and hash, and never sends a request cancelled while it waited', async () => {
    const workers: SilentWorker[] = [];
    const client = createVariantClient(() => (workers.push(new SilentWorker()), workers[workers.length - 1]));
    const first = client.modelCopy('/p/static/assets/a.jpg', '/p/static/assets', 'image/jpeg', 'abc', 100);
    const stop = new AbortController();
    const second = client.modelCopy('/p/static/assets/b.jpg', '/p/static/assets', 'image/jpeg', 'def', 100, stop.signal);
    await new Promise((r) => setImmediate(r));
    expect(workers[0].sent.map((m) => [m.kind, m.path, m.folder, m.mime, m.hash])).toEqual([
      ['model', '/p/static/assets/a.jpg', '/p/static/assets', 'image/jpeg', 'abc']
    ]);
    stop.abort();
    workers[0].reply({
      id: workers[0].sent[0].id,
      ok: true,
      variants: [],
      model: { data: new Uint8Array([1, 2]), mime: 'image/jpeg', width: 2, height: 1 }
    });
    expect(await first).toEqual({ ok: true, copy: { data: Buffer.from([1, 2]), mime: 'image/jpeg', width: 2, height: 1 } });
    expect(await second).toEqual({ ok: false, unreadable: false });
    expect(workers[0].sent).toHaveLength(1);
    // A file changed since it was added is said to be so.
    const third = client.modelCopy('/p/static/assets/c.jpg', '/p/static/assets', 'image/jpeg', 'ghi');
    await new Promise((r) => setImmediate(r));
    workers[0].reply({ id: workers[0].sent[1].id, ok: false, error: 'changed', changed: true });
    expect(await third).toEqual({ ok: false, unreadable: false, changed: true });
    // Unless it was cancelled once sent: then what the worker said is no one's.
    const late = new AbortController();
    const fourth = client.modelCopy('/p/static/assets/d.jpg', '/p/static/assets', 'image/jpeg', 'jkl', undefined, late.signal);
    await new Promise((r) => setImmediate(r));
    late.abort();
    workers[0].reply({ id: workers[0].sent[2].id, ok: false, error: 'x', unreadable: true, changed: true });
    expect(await fourth).toEqual({ ok: false, unreadable: false });
    // Nor is a copy made for it.
    const lateCopy = new AbortController();
    const fifth = client.modelCopy('/p/static/assets/e.jpg', '/p/static/assets', 'image/jpeg', 'mno', undefined, lateCopy.signal);
    await new Promise((r) => setImmediate(r));
    lateCopy.abort();
    workers[0].reply({
      id: workers[0].sent[3].id,
      ok: true,
      variants: [],
      model: { data: new Uint8Array([3]), mime: 'image/jpeg', width: 1, height: 1 }
    });
    expect(await fifth).toEqual({ ok: false, unreadable: false });
    client.stop();
  });
});

function textChunk(keyword: string, text: string): Buffer {
  const data = Buffer.from(`${keyword}\0${text}`, 'latin1');
  const type = Buffer.from('tEXt', 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([type, data])));
  return Buffer.concat([len, type, data, crc]);
}

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
  }
  return ~c >>> 0;
}
