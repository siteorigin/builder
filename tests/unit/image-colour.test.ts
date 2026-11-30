import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { renderEdit, renderVariants, renderWebCopy } from '../../src/main/project/image-variants';
import { cleanPhoto, copyColourProfile } from '../../src/main/project/photo-metadata';
import { iccSeg } from './fixtures/photos';

/** A green sRGB cannot show, as its Display P3 samples: converted to sRGB they read about (0, 220, 20). */
const GREEN = { r: 0, g: 220, b: 20 };
const FORMATS = ['jpeg', 'png', 'webp', 'avif'] as const;
type Format = (typeof FORMATS)[number];

const swatch = (width: number, height: number, channels: 3 | 4 = 3) => sharp({ create: { width, height, channels, background: { ...GREEN, alpha: 0.5 } } });

/** A flat picture in Display P3. `withIccProfile` converts the colour into the profile, so its samples are not GREEN's. */
const p3Picture = (format: Format, width = 600, height = 400, channels: 3 | 4 = 3) => swatch(width, height, channels).withIccProfile('p3')[format]({ quality: 100 }).toBuffer();

/** The first pixel as the file stores it, with no profile applied. */
async function stored(buf: Buffer): Promise<number[]> {
  return [...(await sharp(buf, { ignoreIcc: true }).raw().toBuffer()).subarray(0, 3)];
}

const near = (actual: number[], expected: number[], label: string) => {
  for (const [i, v] of actual.entries()) expect(Math.abs(v - expected[i]), `${label}: ${actual} for ${expected}`).toBeLessThanOrEqual(6);
};

const profileOf = async (buf: Buffer) => (await sharp(buf).metadata()).icc;

/** A copy keeps its source's colours: the same samples, under the source's profile as cleaned. */
async function keepsColours(copy: Buffer, source: Buffer, label: string) {
  const icc = await profileOf(copy);
  expect(icc, label).toBeDefined();
  expect(icc!.equals(copyColourProfile((await profileOf(source))!)!), label).toBe(true);
  near(await stored(copy), await stored(source), label);
}

interface Tag {
  sig: string;
  data: Buffer;
}
const tagsOf = (p: Buffer): Tag[] =>
  Array.from({ length: p.readUInt32BE(128) }, (_, k) => {
    const e = 132 + k * 12;
    const at = p.readUInt32BE(e + 4);
    return { sig: p.toString('latin1', e, e + 4), data: p.subarray(at, at + p.readUInt32BE(e + 8)) };
  });
function profileWith(header: Buffer, tags: Tag[]): Buffer {
  const table = Buffer.alloc(4 + tags.length * 12);
  table.writeUInt32BE(tags.length, 0);
  let at = 128 + table.length;
  const blocks = tags.map((t, k) => {
    table.write(t.sig, 4 + k * 12, 'latin1');
    table.writeUInt32BE(at, 8 + k * 12);
    table.writeUInt32BE(t.data.length, 12 + k * 12);
    const block = Buffer.alloc((t.data.length + 3) & ~3);
    t.data.copy(block);
    at += block.length;
    return block;
  });
  const out = Buffer.concat([header.subarray(0, 128), table, ...blocks]);
  out.writeUInt32BE(out.length, 0);
  return out;
}
const mluc = (text: string) => {
  const utf16 = Buffer.from(text, 'utf16le').swap16();
  const head = Buffer.alloc(28);
  head.write('mluc', 0, 'latin1');
  head.writeUInt32BE(1, 8);
  head.writeUInt32BE(12, 12);
  head.write('enUS', 16, 'latin1');
  head.writeUInt32BE(utf16.length, 20);
  head.writeUInt32BE(28, 24);
  return Buffer.concat([head, utf16]);
};
const textOf = (tag: Buffer) => Buffer.from(tag.subarray(28)).swap16().toString('utf16le');

const sharpsP3 = async () => (await profileOf(await p3Picture('jpeg', 8, 8)))!;

/** Display P3's own colour tags, under text, tags and header fields that name a person and their devices. */
async function personalProfile(name = 'Studio monitor SERIAL-4471'): Promise<Buffer> {
  const p3 = await sharpsP3();
  const header = Buffer.from(p3.subarray(0, 128));
  header.write('APPLSN77', 48, 'latin1');
  const secret = (tag: Buffer) => Buffer.concat([tag, Buffer.from('SERIAL-4471', 'latin1')]);
  return profileWith(header, [
    ...tagsOf(p3).map((t) => (t.sig === 'desc' ? { sig: t.sig, data: mluc(name) } : t.sig === 'cprt' ? { sig: t.sig, data: mluc('Calibrated by SERIAL-4471') } : t.sig === 'wtpt' ? { sig: t.sig, data: secret(t.data) } : t)),
    { sig: 'dmdd', data: mluc('Monitor SERIAL-4471') },
    { sig: 'zzzz', data: mluc('SERIAL-4471') }
  ]);
}

/** A JPEG of Display P3 samples tagged with `profile`. */
async function jpegTagged(profile: Buffer): Promise<Buffer> {
  const [r, g, b] = await stored(await p3Picture('jpeg', 8, 8));
  const plain = await sharp({ create: { width: 600, height: 400, channels: 3, background: { r, g, b } } }).jpeg({ quality: 100 }).toBuffer();
  return Buffer.concat([plain.subarray(0, 2), iccSeg(profile), plain.subarray(2)]);
}

/** Whether `text` is anywhere in a file or its profile, as bytes or as a profile's UTF-16. */
async function mentions(buf: Buffer, text: string) {
  const parts = [buf, (await profileOf(buf)) ?? Buffer.alloc(0)];
  return parts.some((p) => p.includes(Buffer.from(text, 'latin1')) || p.includes(Buffer.from(text, 'utf16le').swap16()));
}

describe('wide-gamut colour in the pictures made from a photo', () => {
  it('starts from samples a conversion to sRGB would change', async () => {
    const samples = await stored(await p3Picture('jpeg'));
    expect(samples[0]).toBeGreaterThan(60);
  });

  it.each(FORMATS)('keeps a Display P3 %s’s colours in every responsive copy, in each format', async (format) => {
    const source = await p3Picture(format);
    const mime = `image/${format}` as const;
    const all = await renderVariants(source, mime, 600);
    expect(all.length).toBeGreaterThanOrEqual(2);
    const asked = await renderVariants(source, mime, 600, FORMATS.flatMap((f) => [480, 600].map((width) => ({ width, mime: `image/${f}` as const }))));
    expect(asked).toHaveLength(8);
    for (const v of [...all, ...asked]) await keepsColours(v.data, source, `${format} to ${v.width} ${v.mime}`);
  }, 60_000);

  it.each(FORMATS)('keeps a Display P3 %s’s colours when it is turned and cropped', async (format) => {
    const source = await p3Picture(format);
    const made = await renderEdit(source, `image/${format}`, { rotate: 90, crop: { x: 10, y: 20, width: 300, height: 200 } });
    expect([made.width, made.height]).toEqual([300, 200]);
    await keepsColours(made.data, source, format);
  });

  it('keeps them in a web-sized copy, a see-through one too', async () => {
    const jpeg = await p3Picture('jpeg', 3000, 1000);
    await keepsColours((await renderWebCopy(jpeg, 1200)).data, jpeg, 'jpeg');
    const clear = await p3Picture('png', 3000, 1000, 4);
    const copy = await renderWebCopy(clear, 1200);
    expect(copy.mime).toBe('image/png');
    expect((await sharp(copy.data).metadata()).hasAlpha).toBe(true);
    await keepsColours(copy.data, clear, 'png');
  }, 30_000);

  it('keeps them for a 16-bit photo', async () => {
    const source = await swatch(600, 400).toColourspace('rgb16').withIccProfile('p3').png().toBuffer();
    expect((await sharp(source).metadata()).depth).toBe('ushort');
    const [copy] = await renderVariants(source, 'image/png', 600, [{ width: 480, mime: 'image/png' }]);
    await keepsColours(copy.data, source, '16-bit');
  });

  it('carries nothing of the profile that names a person or a device, in any format, and an export accepts the copy', async () => {
    const dirty = await personalProfile();
    const source = await jpegTagged(dirty);
    expect(await mentions(source, 'SERIAL-4471')).toBe(true);
    const copies = await renderVariants(source, 'image/jpeg', 600, FORMATS.map((f) => ({ width: 480, mime: `image/${f}` as const })));
    const edited = await renderEdit(source, 'image/jpeg', { rotate: 180 });
    const web = await renderWebCopy(source, 500);
    expect(copies).toHaveLength(4);
    for (const [label, data] of [...copies.map((v) => [v.mime, v.data] as const), ['edit', edited.data] as const, ['web', web.data] as const]) {
      for (const secret of ['SERIAL-4471', 'APPLSN77', 'lcms', 'dmdd']) expect(await mentions(data, secret), `${label}: ${secret}`).toBe(false);
      await keepsColours(data, source, label);
      const cleaned = cleanPhoto(data);
      expect(cleaned, label).not.toBeNull();
      expect([cleaned!.device, cleaned!.location], label).toEqual([false, false]);
    }
  });

  it('writes a CMYK photo’s copies in sRGB, never under its CMYK profile', async () => {
    const source = await swatch(600, 400).toColourspace('cmyk').withIccProfile('cmyk').jpeg().toBuffer();
    expect((await sharp(source).metadata()).space).toBe('cmyk');
    const copies = await renderVariants(source, 'image/jpeg', 600);
    const edited = await renderEdit(source, 'image/jpeg', { rotate: 90 });
    for (const data of [...copies.map((v) => v.data), edited.data, (await renderWebCopy(source, 500)).data]) {
      expect(await profileOf(data)).toBeUndefined();
      expect((await sharp(data).metadata()).channels).toBe(3);
    }
  });

  it('writes an sRGB photo’s copies without a profile', async () => {
    const source = await swatch(600, 400).withIccProfile('srgb').jpeg().toBuffer();
    expect(await profileOf(source)).toBeDefined();
    for (const v of await renderVariants(source, 'image/jpeg', 600)) expect(await profileOf(v.data)).toBeUndefined();
    expect(await profileOf((await renderEdit(source, 'image/jpeg', { rotate: 90 })).data)).toBeUndefined();
  });
});

describe('the profile a copy carries', () => {
  it('keeps a standard colour space’s name and drops any other', async () => {
    const nameOf = async (name: string) => textOf(tagsOf(copyColourProfile(await personalProfile(name))!).find((t) => t.sig === 'desc')!.data);
    expect(await nameOf('Adobe RGB (1998)')).toBe('Adobe RGB (1998)');
    expect(await nameOf('Display P3')).toBe('Display P3');
    expect(await nameOf('Ana’s laptop')).toBe('ICC profile');
  });

  it('holds only the tags that convert colour, each no longer than its contents, and is the same when made again', async () => {
    const clean = copyColourProfile(await personalProfile())!;
    expect(tagsOf(clean).map((t) => t.sig)).toEqual(['desc', 'cprt', 'wtpt', 'chad', 'rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC']);
    expect(tagsOf(clean).find((t) => t.sig === 'wtpt')!.data).toHaveLength(20);
    expect(copyColourProfile(clean)!.equals(clean)).toBe(true);
  });

  it('is none for sRGB, lookup tables, another colour space, a missing or damaged tag, or bytes that are no profile', async () => {
    const good = await personalProfile('Display P3');
    const header = good.subarray(0, 128);
    const tags = tagsOf(good);
    expect(copyColourProfile(good)).not.toBeNull();
    expect(copyColourProfile(await personalProfile('sRGB IEC61966-2.1'))).toBeNull();
    expect(copyColourProfile(profileWith(header, [...tags, { sig: 'A2B0', data: Buffer.alloc(32) }]))).toBeNull();
    const cmyk = Buffer.from(good);
    cmyk.write('CMYK', 16, 'latin1');
    expect(copyColourProfile(cmyk)).toBeNull();
    expect(copyColourProfile(profileWith(header, tags.filter((t) => t.sig !== 'gTRC')))).toBeNull();
    expect(copyColourProfile(profileWith(header, tags.map((t) => (t.sig === 'rTRC' ? { sig: t.sig, data: t.data.subarray(0, 14) } : t))))).toBeNull();
    expect(copyColourProfile(good.subarray(0, 100))).toBeNull();
    expect(copyColourProfile(Buffer.from('not a profile'))).toBeNull();
  });
});
