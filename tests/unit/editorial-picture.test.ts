/**
 * A contributor's attached picture made safe to stage (#4329): only a JPEG, PNG or WebP that is what it says, whose
 * private metadata comes out, and whose cleaned bytes decode whole within 24 megapixels, every frame counted. Through
 * the media worker's own request handler, as the worker runs it.
 */
import { crc32 } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import sharp from 'sharp';
import { sanitizeContributorPicture } from '../../src/main/editorial/picture';
import { handleVariantRequest } from '../../src/main/project/image-variants';
import { createVariantClient, type VariantReply, type VariantRequest, type WorkerHandle } from '../../src/main/project/media-client';
import { cleanPhoto, photoMetadata } from '../../src/main/project/photo-metadata';
import { MAX_ATTACHMENT_PIXELS } from '../../src/shared/editorial/limits';
import { cameraExif, exifSeg, SOI } from './fixtures/photos';

const solid = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 200, g: 120, b: 40 } } });
const jpeg = (w = 64, h = 48) => solid(w, h).jpeg().toBuffer();
const png = (w = 64, h = 48) => solid(w, h).png().toBuffer();
const webp = (w = 64, h = 48) => solid(w, h).webp().toBuffer();
/** A real photo carrying a camera's EXIF: its make, model, serial number and where it was taken. */
const geotagged = async () => {
  const plain = await jpeg();
  return Buffer.concat([SOI, exifSeg(cameraExif(true, 1)), plain.subarray(2)]);
};

const u24 = (n: number) => Buffer.from([n & 0xff, (n >> 8) & 0xff, (n >> 16) & 0xff]);
const riffChunk = (type: string, data: Buffer) => {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from(type, 'latin1'), size, data, Buffer.alloc(data.length % 2)]);
};
/**
 * An animated WebP of `frames` frames of one lossless picture, put together by hand: this build of the encoder writes
 * one frame. Its canvas is the frames' size unless `canvas` says otherwise.
 */
async function animatedWebp(width: number, height: number, frames: number, canvas = [width, height]): Promise<Buffer> {
  const still = await sharp({ create: { width, height, channels: 4, background: '#336699ff' } })
    .webp({ lossless: true, effort: 0 })
    .toBuffer();
  const image = still.subarray(12);
  const vp8x = riffChunk('VP8X', Buffer.concat([Buffer.from([0x12, 0, 0, 0]), u24(canvas[0] - 1), u24(canvas[1] - 1)]));
  const anim = riffChunk('ANIM', Buffer.alloc(6));
  const frame = riffChunk('ANMF', Buffer.concat([u24(0), u24(0), u24(width - 1), u24(height - 1), u24(100), Buffer.from([0]), image]));
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), vp8x, anim, ...Array.from({ length: frames }, () => frame)]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body]);
}

/** A PNG chunk, its checksum right. */
const pngChunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
/** A real PNG made an APNG by its animation control chunk: one frame, the default image, as far as a decoder of stills goes. */
async function apng(): Promise<Buffer> {
  const still = await png();
  const afterIhdr = 8 + 25;
  return Buffer.concat([still.subarray(0, afterIhdr), pngChunk('acTL', Buffer.from([0, 0, 0, 1, 0, 0, 0, 0])), still.subarray(afterIhdr)]);
}

/** A real JPEG whose Multi-Picture index lists a second real JPEG after it, as a phone's photo lists its HDR gain map. */
async function withGainMap(): Promise<{ file: Buffer; gainMap: Buffer }> {
  const primary = await jpeg();
  const gainMap = await solid(32, 24).jpeg({ quality: 50 }).toBuffer();
  const segment = (primaryLen: number, offset: number) => {
    // A little-endian TIFF: the version, the number of images and their entries, each 16 bytes.
    const tiff = Buffer.alloc(8 + 2 + 3 * 12 + 4 + 32);
    tiff.write('II', 0, 'latin1');
    tiff.writeUInt16LE(42, 2);
    tiff.writeUInt32LE(8, 4);
    tiff.writeUInt16LE(3, 8);
    const field = (k: number, tag: number, type: number, count: number, value: (at: number) => void) => {
      const at = 10 + k * 12;
      tiff.writeUInt16LE(tag, at);
      tiff.writeUInt16LE(type, at + 2);
      tiff.writeUInt32LE(count, at + 4);
      value(at + 8);
    };
    field(0, 0xb000, 7, 4, (at) => tiff.write('0100', at, 'latin1'));
    field(1, 0xb001, 4, 1, (at) => tiff.writeUInt32LE(2, at));
    field(2, 0xb002, 7, 32, (at) => tiff.writeUInt32LE(50, at));
    tiff.writeUInt32LE(0x20030000, 50);
    tiff.writeUInt32LE(primaryLen, 54);
    tiff.writeUInt32LE(gainMap.length, 70);
    tiff.writeUInt32LE(offset, 74);
    const payload = Buffer.concat([Buffer.from('MPF\0', 'latin1'), tiff]);
    const len = Buffer.alloc(2);
    len.writeUInt16BE(payload.length + 2);
    return Buffer.concat([Buffer.from([0xff, 0xe2]), len, payload]);
  };
  const primaryLen = primary.length + segment(0, 0).length;
  // The offsets count from the index's own TIFF header: after SOI, the marker, its length and 'MPF\0'.
  const file = Buffer.concat([SOI, segment(primaryLen, primaryLen - 10), primary.subarray(2), gainMap]);
  return { file, gainMap };
}

describe('a contributor’s picture', () => {
  it('stages a JPEG without where it was taken or the camera that took it', async () => {
    const input = await geotagged();
    expect(photoMetadata(input)).toEqual({ location: true, device: true });
    const r = await sanitizeContributorPicture(input, 'image/jpeg');
    if (!r.ok) throw new Error(r.reason);
    expect(r.picture).toMatchObject({ mediaType: 'image/jpeg', width: 64, height: 48, location: true, device: true });
    const text = r.picture.data.toString('latin1');
    for (const secret of ['Acme', 'Phone X', 'SERIAL-12345', 'MAKERNOTE', 'Firmware']) expect(text).not.toContain(secret);
    expect(photoMetadata(r.picture.data)).toEqual({ location: false, device: false });
    // What was decoded is what is staged: it still opens as the same picture.
    expect(await sharp(r.picture.data).metadata()).toMatchObject({ format: 'jpeg', width: 64, height: 48 });
  });

  it('stages a PNG and a WebP as they are when there is nothing to take out', async () => {
    for (const [mediaType, bytes] of [
      ['image/png', await png()],
      ['image/webp', await webp()]
    ] as const) {
      const r = await sanitizeContributorPicture(bytes, mediaType);
      if (!r.ok) throw new Error(r.reason);
      expect(r.picture).toMatchObject({ mediaType, width: 64, height: 48, location: false, device: false });
      expect(await sharp(r.picture.data).metadata()).toMatchObject({ width: 64, height: 48 });
    }
  });

  it('stages a phone’s photo as the one picture, leaving out the gain map its index lists after it', async () => {
    const { file, gainMap } = await withGainMap();
    // As a photo is cleaned for the library, the gain map is kept: the index is one the cleaner follows.
    const kept = cleanPhoto(file)!.data;
    expect(kept.indexOf(Buffer.from('MPF\0', 'latin1'))).toBeGreaterThan(0);
    expect(kept.length).toBeGreaterThan(gainMap.length + 100);
    const r = await sanitizeContributorPicture(file, 'image/jpeg');
    if (!r.ok) throw new Error(r.reason);
    expect(r.picture.data.indexOf(Buffer.from('MPF\0', 'latin1'))).toBe(-1);
    // One image start and one end: nothing after the picture the decoder read.
    expect(r.picture.data.indexOf(Buffer.from([0xff, 0xd8]), 2)).toBe(-1);
    expect(r.picture.data.subarray(-2)).toEqual(Buffer.from([0xff, 0xd9]));
    expect(await sharp(r.picture.data).metadata()).toMatchObject({ width: 64, height: 48 });
  });

  it('refuses an animated PNG, whose frames after the first a decoder of stills never reads', async () => {
    const animated = await apng();
    expect((await sharp(animated).metadata()).width).toBe(64);
    expect(await sanitizeContributorPicture(animated, 'image/png')).toEqual({ ok: false, reason: expect.stringMatching(/Animated PNG/) });
  });

  it('refuses a picture whose private details cannot be taken out', async () => {
    vi.resetModules();
    vi.doMock('../../src/main/project/photo-metadata', async (original) => ({
      ...(await original<typeof import('../../src/main/project/photo-metadata')>()),
      cleanPhoto: () => null
    }));
    try {
      const { sanitizeContributorPicture: sanitize } = await import('../../src/main/editorial/picture');
      expect(await sanitize(await geotagged(), 'image/jpeg')).toEqual({ ok: false, reason: expect.stringMatching(/private details/) });
    } finally {
      vi.doUnmock('../../src/main/project/photo-metadata');
      vi.resetModules();
    }
  });

  it('refuses a picture of another kind, or one that is not the kind it says', async () => {
    const gif = await solid(8, 8).gif().toBuffer();
    expect(await sanitizeContributorPicture(gif, 'image/gif')).toEqual({
      ok: false,
      reason: expect.stringMatching(/Only JPEG, PNG and WebP/)
    });
    expect(await sanitizeContributorPicture(gif, 'image/png')).toEqual({ ok: false, reason: expect.stringMatching(/not the kind/) });
    expect(await sanitizeContributorPicture(await png(), 'image/jpeg')).toEqual({
      ok: false,
      reason: expect.stringMatching(/not the kind/)
    });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await sanitizeContributorPicture(svg, 'image/png')).ok).toBe(false);
  });

  it('refuses a picture cut short, or whose pixels do not decode', async () => {
    const whole = await jpeg(256, 256);
    expect((await sanitizeContributorPicture(whole.subarray(0, whole.length - 400), 'image/jpeg')).ok).toBe(false);
    // A whole PNG structure whose image data is not a picture's.
    const p = await png(32, 32);
    const broken = Buffer.from(p);
    const idat = broken.indexOf('IDAT', 0, 'latin1');
    broken.fill(0x41, idat + 4, idat + 24);
    expect((await sanitizeContributorPicture(broken, 'image/png')).ok).toBe(false);
    // A JPEG whose scan stops early but which ends as a whole one does: the decoder would make the rest up.
    const noise = Buffer.alloc(300 * 200 * 3);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 2654435761) >>> 24;
    for (const progressive of [false, true]) {
      const full = await sharp(noise, { raw: { width: 300, height: 200, channels: 3 } })
        .jpeg({ progressive })
        .toBuffer();
      // Cut well before the end, and in the very last rows.
      for (const kept of [0.6, 0.995]) {
        const cut = Buffer.concat([full.subarray(0, Math.floor((full.length - 2) * kept)), Buffer.from([0xff, 0xd9])]);
        expect(await sanitizeContributorPicture(cut, 'image/jpeg'), `progressive: ${progressive}, kept: ${kept}`).toEqual({
          ok: false,
          reason: 'The picture could not be decoded.'
        });
      }
    }
  });

  it('decodes up to 24 megapixels and refuses one pixel row more, counted before anything is decoded', async () => {
    expect(MAX_ATTACHMENT_PIXELS).toBe(24_000_000);
    const at = await solid(6000, 4000).png({ compressionLevel: 1 }).toBuffer();
    expect((await sanitizeContributorPicture(at, 'image/png')).ok).toBe(true);
    const over = await solid(6000, 4001).png({ compressionLevel: 1 }).toBuffer();
    expect(await sanitizeContributorPicture(over, 'image/png')).toEqual({ ok: false, reason: expect.stringMatching(/24 megapixels/) });
  });

  it('counts every frame of an animated WebP against the ceiling', async () => {
    // Two small frames decode, every one of them.
    const small = await animatedWebp(300, 200, 2);
    expect((await sharp(small, { pages: -1 }).metadata()).pages).toBe(2);
    const r = await sanitizeContributorPicture(small, 'image/webp');
    if (!r.ok) throw new Error(r.reason);
    expect(r.picture).toMatchObject({ width: 300, height: 200 });
    // Four frames of 3000×2001: each within the ceiling, all of them together over it.
    const large = await animatedWebp(3000, 2001, 4);
    expect(await sanitizeContributorPicture(large, 'image/webp')).toEqual({ ok: false, reason: expect.stringMatching(/24 megapixels/) });
    // A small frame on the largest canvas a WebP can name: refused by its header, before the decoder sets that canvas aside.
    const vast = await animatedWebp(16, 16, 1, [16383, 16383]);
    expect(await sanitizeContributorPicture(vast, 'image/webp')).toEqual({ ok: false, reason: expect.stringMatching(/24 megapixels/) });
  });
});

describe('in the media worker', () => {
  it('answers an editorial request with the cleaned picture, and a refusal as the picture’s', async () => {
    const send = (data: Buffer, mime: string) =>
      handleVariantRequest({ id: 1, kind: 'editorial', data: new Uint8Array(data), mime, width: 0 } as VariantRequest);
    const ok = await send(await geotagged(), 'image/jpeg');
    expect(ok).toMatchObject({ ok: true, editorial: { mediaType: 'image/jpeg', width: 64, height: 48, location: true, device: true } });
    const refused = await send(await png(), 'image/webp');
    expect(refused).toMatchObject({ ok: false, unreadable: true, error: expect.stringMatching(/not the kind/) });
  });

  it('is refused when the worker fails, as nothing proves it safe', async () => {
    /** A worker that runs the real handler, or dies on every request. */
    class Worker implements WorkerHandle {
      private listeners: Record<string, Array<(m: unknown) => void>> = {};
      constructor(private readonly dies: boolean) {}
      postMessage(m: VariantRequest) {
        if (this.dies) setTimeout(() => this.listeners.exit?.forEach((l) => l(1)));
        else void handleVariantRequest(m).then((r: VariantReply) => this.listeners.message?.forEach((l) => l(r)));
      }
      on(event: string, listener: never) {
        (this.listeners[event] ??= []).push(listener);
        return this;
      }
      kill() {
        return true;
      }
    }
    const good = createVariantClient(() => new Worker(false));
    const r = await good.editorial(await geotagged(), 'image/jpeg');
    expect(r.ok && r.picture.data.toString('latin1').includes('Acme')).toBe(false);
    expect(r.ok).toBe(true);
    good.stop();
    const dead = createVariantClient(() => new Worker(true));
    expect(await dead.editorial(await geotagged(), 'image/jpeg')).toEqual({ ok: false, reason: 'The picture could not be checked.' });
    dead.stop();
  });
});
