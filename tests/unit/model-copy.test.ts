/**
 * The small copy of a library image a model reads to describe it (#4262): made in the media worker from the library's
 * file, at most 1024 pixels on its longest side, turned upright, its first frame if it moves, an SVG cleaned and drawn,
 * and with nothing of the original's metadata.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { handleVariantRequest, MODEL_COPY_EDGE, renderModelCopy } from '../../src/main/project/image-variants';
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

/** The worker's answer for a library file, as main asks for it. */
async function copyOf(path: string, mime: string, hash: string) {
  const r = await handleVariantRequest({ id: 7, kind: 'model', path, data: new Uint8Array(0), mime, width: 0, hash });
  return r;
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

/** A camera photo: 3000 × 2000 stored, shown upright (EXIF orientation 6) as 2000 × 3000, with GPS, camera, XMP and a P3 profile. */
async function cameraPhoto(): Promise<Buffer> {
  return sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 40, g: 120, b: 200 } } })
    .withIccProfile('p3')
    .withMetadata({ orientation: 6 })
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
      expect([source.orientation, !!source.exif, !!source.icc, !!source.xmp]).toEqual([6, true, true, true]);
      expect(source.exif!.toString('latin1')).toContain('Pocket 9');
      const dir = project({ 'photo.jpg': photo });
      const r = await copyOf(join(dir, 'static', 'assets', 'photo.jpg'), 'image/jpeg', sha(photo));
      expect(r).toMatchObject({ id: 7, ok: true, model: { mime: 'image/jpeg', width: 683, height: MODEL_COPY_EDGE } });
      const copy = copied(r);
      const m = await sharp(copy).metadata();
      expect([m.format, m.width, m.height, m.space]).toEqual(['jpeg', 683, 1024, 'srgb']);
      expect([m.orientation, m.exif, m.icc, m.xmp, m.iptc]).toEqual([undefined, undefined, undefined, undefined, undefined]);
      for (const word of ['Pocket 9', 'Acme', 'xmpmeta', 'Exif']) expect(copy.toString('latin1')).not.toContain(word);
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
  });

  it('cleans an SVG and draws it at the copy’s size', async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="120" viewBox="0 0 24 12"><script>alert(1)</script>' +
      '<rect width="24" height="12" fill="#ff0000"/></svg>';
    const dir = project({ 'mark.svg': svg });
    const r = await copyOf(join(dir, 'static', 'assets', 'mark.svg'), 'image/svg+xml', sha(Buffer.from(svg)));
    expect(r).toMatchObject({ ok: true, model: { mime: 'image/jpeg', width: 1024, height: 512 } });
    const red = await pixel(copied(r), 512, 256);
    expect([red.r > 240, red.g < 16, red.b < 16]).toEqual([true, true, true]);
    // Markup the cleaner refuses is no picture to describe.
    const broken = '<svg xmlns="http://www.w3.org/2000/svg"><!ENTITY x "y"></svg>';
    const bad = project({ 'bad.svg': broken });
    expect(await copyOf(join(bad, 'static', 'assets', 'bad.svg'), 'image/svg+xml', sha(Buffer.from(broken)))).toMatchObject({
      ok: false,
      unreadable: true
    });
  });

  it('describes a moving GIF or WebP from its first frame', async () => {
    const frame = (r: number, b: number) =>
      sharp({ create: { width: 16, height: 16, channels: 3, background: { r, g: 0, b } } })
        .png()
        .toBuffer();
    const frames = [await frame(255, 0), await frame(0, 255)];
    for (const [mime, moving] of [
      [
        'image/gif',
        await sharp(frames, { join: { animated: true } })
          .gif()
          .toBuffer()
      ],
      [
        'image/webp',
        await sharp(frames, { join: { animated: true } })
          .webp({ lossless: true })
          .toBuffer()
      ]
    ] as const) {
      expect((await sharp(moving).metadata()).pages, mime).toBe(2);
      const copy = await renderModelCopy(moving, mime);
      expect([copy.width, copy.height], mime).toEqual([16, 16]);
      const p = await pixel(copy.data, 8, 8);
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
    const first = client.modelCopy('/p/static/assets/a.jpg', 'image/jpeg', 'abc', 100);
    const stop = new AbortController();
    const second = client.modelCopy('/p/static/assets/b.jpg', 'image/jpeg', 'def', 100, stop.signal);
    await new Promise((r) => setImmediate(r));
    expect(workers[0].sent.map((m) => [m.kind, m.path, m.mime, m.hash])).toEqual([
      ['model', '/p/static/assets/a.jpg', 'image/jpeg', 'abc']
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
    const third = client.modelCopy('/p/static/assets/c.jpg', 'image/jpeg', 'ghi');
    await new Promise((r) => setImmediate(r));
    workers[0].reply({ id: workers[0].sent[1].id, ok: false, error: 'changed', changed: true });
    expect(await third).toEqual({ ok: false, unreadable: false, changed: true });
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
