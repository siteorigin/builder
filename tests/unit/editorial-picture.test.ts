/**
 * A contributor's attached picture made safe to stage (#4329): only a JPEG, PNG or WebP that is what it says, whose
 * private metadata comes out, and whose cleaned bytes decode whole within 24 megapixels, every frame counted. Through
 * the media worker's own request handler, as the worker runs it.
 */
import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { sanitizeContributorPicture } from '../../src/main/editorial/picture';
import { handleVariantRequest } from '../../src/main/project/image-variants';
import { createVariantClient, type VariantReply, type VariantRequest, type WorkerHandle } from '../../src/main/project/media-client';
import { photoMetadata } from '../../src/main/project/photo-metadata';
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
/** An animated WebP of `frames` frames of one lossless picture, put together by hand: this build of the encoder writes one frame. */
async function animatedWebp(width: number, height: number, frames: number): Promise<Buffer> {
  const still = await sharp({ create: { width, height, channels: 4, background: '#336699ff' } })
    .webp({ lossless: true, effort: 0 })
    .toBuffer();
  const image = still.subarray(12);
  const vp8x = riffChunk('VP8X', Buffer.concat([Buffer.from([0x12, 0, 0, 0]), u24(width - 1), u24(height - 1)]));
  const anim = riffChunk('ANIM', Buffer.alloc(6));
  const frame = riffChunk('ANMF', Buffer.concat([u24(0), u24(0), u24(width - 1), u24(height - 1), u24(100), Buffer.from([0]), image]));
  const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), vp8x, anim, ...Array.from({ length: frames }, () => frame)]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body]);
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
