import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { renderEdit, renderSiteIcons, renderVariants, renderWebCopy } from '../../src/main/project/image-variants';
import { cleanPhoto, copyColourProfile, pngWithProfile } from '../../src/main/project/photo-metadata';
import { iccSeg } from './fixtures/photos';

/** A green sRGB cannot show, as its Display P3 samples: converted to sRGB they read about (0, 220, 20). */
const GREEN = { r: 0, g: 220, b: 20 };
const FORMATS = ['jpeg', 'png', 'webp', 'avif'] as const;
type Format = (typeof FORMATS)[number];

const swatch = (width: number, height: number, channels: 3 | 4 = 3) =>
  sharp({ create: { width, height, channels, background: { ...GREEN, alpha: 0.5 } } });

/** A flat picture in Display P3. `withIccProfile` converts the colour into the profile, so its samples are not GREEN's. */
const p3Picture = (format: Format, width = 600, height = 400, channels: 3 | 4 = 3) =>
  swatch(width, height, channels).withIccProfile('p3')[format]({ quality: 100 }).toBuffer();

/** The first pixel as the file stores it, with no profile applied. */
async function stored(buf: Buffer): Promise<number[]> {
  return [...(await sharp(buf, { ignoreIcc: true }).raw().toBuffer()).subarray(0, 3)];
}

const near = (actual: number[], expected: number[], label: string) => {
  for (const [i, v] of actual.entries()) expect(Math.abs(v - expected[i]), `${label}: ${actual} for ${expected}`).toBeLessThanOrEqual(6);
};

const profileOf = async (buf: Buffer) => (await sharp(buf).metadata()).icc;

const shape = async (buf: Buffer) => {
  const m = await sharp(buf).metadata();
  return [m.format === 'heif' ? 'avif' : m.format, m.width, m.height];
};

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
    ...tagsOf(p3).map((t) =>
      t.sig === 'desc'
        ? { sig: t.sig, data: mluc(name) }
        : t.sig === 'cprt'
          ? { sig: t.sig, data: mluc('Calibrated by SERIAL-4471') }
          : t.sig === 'wtpt'
            ? { sig: t.sig, data: secret(t.data) }
            : t
    ),
    { sig: 'dmdd', data: mluc('Monitor SERIAL-4471') },
    { sig: 'zzzz', data: mluc('SERIAL-4471') }
  ]);
}

/** A JPEG of Display P3 samples tagged with `profile`. */
async function jpegTagged(profile: Buffer): Promise<Buffer> {
  const [r, g, b] = await stored(await p3Picture('jpeg', 8, 8));
  const plain = await sharp({ create: { width: 600, height: 400, channels: 3, background: { r, g, b } } })
    .jpeg({ quality: 100 })
    .toBuffer();
  return Buffer.concat([plain.subarray(0, 2), iccSeg(profile), plain.subarray(2)]);
}

/** Whether `text` is anywhere in a file or its profile, as bytes or as a profile's UTF-16. */
async function mentions(buf: Buffer, text: string) {
  const parts = [buf, (await profileOf(buf)) ?? Buffer.alloc(0)];
  return parts.some((p) => p.includes(Buffer.from(text, 'latin1')) || p.includes(Buffer.from(text, 'utf16le').swap16()));
}

describe('wide-gamut colour in the pictures made from a photo', () => {
  it('starts from samples a conversion to sRGB would change', async () => {
    const source = await p3Picture('png');
    expect(copyColourProfile((await profileOf(source))!)).not.toBeNull();
    const converted = [...(await sharp(source).raw().toBuffer()).subarray(0, 3)];
    near(converted, [GREEN.r, GREEN.g, GREEN.b], 'converted');
    expect((await stored(source))[0] - converted[0]).toBeGreaterThan(60);
  });

  it.each(FORMATS)(
    'keeps a Display P3 %s’s colours in every responsive copy, in each format',
    async (format) => {
      const source = await p3Picture(format);
      const mime = `image/${format}` as const;
      const all = await renderVariants(source, mime, 600);
      expect(all.length).toBeGreaterThanOrEqual(2);
      const asked = await renderVariants(
        source,
        mime,
        600,
        FORMATS.flatMap((f) => [480, 600].map((width) => ({ width, mime: `image/${f}` as const })))
      );
      expect(asked).toHaveLength(8);
      for (const v of [...all, ...asked]) {
        await keepsColours(v.data, source, `${format} to ${v.width} ${v.mime}`);
        expect(await shape(v.data)).toEqual([v.mime.slice('image/'.length), v.width, Math.round((v.width * 2) / 3)]);
      }
      expect(all.map((v) => v.width)).toContain(480);
    },
    60_000
  );

  it.each(FORMATS)('keeps a Display P3 %s’s colours when it is turned and cropped', async (format) => {
    // Green on the left, blue on the right: a quarter turn clockwise puts blue along the bottom.
    const blue = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#1414dc' } })
      .png()
      .toBuffer();
    const source = await swatch(600, 400)
      .composite([{ input: blue, left: 300, top: 0 }])
      .withIccProfile('p3')
      [format]({ quality: 100 })
      .toBuffer();
    const made = await renderEdit(source, `image/${format}`, { rotate: 90, crop: { x: 0, y: 200, width: 300, height: 200 } });
    expect([made.width, made.height]).toEqual([300, 200]);
    expect(await shape(made.data)).toEqual([format, 300, 200]);
    await keepsColours(made.data, source, format);
    const at = async (buf: Buffer, left: number, top: number) =>
      stored(await sharp(buf).keepIccProfile().extract({ left, top, width: 1, height: 1 }).png().toBuffer());
    near(await at(made.data, 150, 180), await at(source, 590, 200), `${format} bottom`);
  });

  it('keeps them in a web-sized copy, a see-through one too', async () => {
    const jpeg = await p3Picture('jpeg', 3000, 1000);
    const web = await renderWebCopy(jpeg, 1200);
    expect(await shape(web.data)).toEqual(['jpeg', 1200, 400]);
    await keepsColours(web.data, jpeg, 'jpeg');
    // See-through channel and all opaque: flattened into a JPEG.
    const solid = await swatch(3000, 1000).ensureAlpha(1).removeAlpha().ensureAlpha(1).withIccProfile('p3').png().toBuffer();
    const flat = await renderWebCopy(solid, 1200);
    expect([flat.mime, (await sharp(flat.data).metadata()).channels]).toEqual(['image/jpeg', 3]);
    await keepsColours(flat.data, solid, 'opaque alpha');
    const clear = await p3Picture('png', 3000, 1000, 4);
    const copy = await renderWebCopy(clear, 1200);
    expect(copy.mime).toBe('image/png');
    const alpha = async (buf: Buffer) => (await sharp(buf, { ignoreIcc: true }).raw().toBuffer())[3];
    expect(await shape(copy.data)).toEqual(['png', 1200, 400]);
    expect(Math.abs((await alpha(copy.data)) - (await alpha(clear)))).toBeLessThanOrEqual(2);
    await keepsColours(copy.data, clear, 'png');
  }, 30_000);

  it('keeps a 16-bit photo’s own samples, whatever its primaries', async () => {
    // P3 with its red and green primaries swapped: samples converted into any other space would not match.
    const p3 = await sharpsP3();
    const tags = tagsOf(p3);
    const of = (sig: string) => tags.find((t) => t.sig === sig)!.data;
    const swapped = profileWith(
      p3,
      tags.map((t) => (t.sig === 'rXYZ' ? { sig: t.sig, data: of('gXYZ') } : t.sig === 'gXYZ' ? { sig: t.sig, data: of('rXYZ') } : t))
    );
    const plain = await swatch(600, 400).toColourspace('rgb16').png().toBuffer();
    expect((await sharp(plain).metadata()).depth).toBe('ushort');
    const source = pngWithProfile(plain, swapped)!;
    const [copy] = await renderVariants(source, 'image/png', 600, [{ width: 480, mime: 'image/png' }]);
    await keepsColours(copy.data, source, '16-bit');
  });

  it('writes a 16-bit photo it converts in true sRGB samples: copies, crops, web copies and icons', async () => {
    const source = await swatch(600, 400).toColourspace('rgb16').withIccProfile('srgb').png().toBuffer();
    const meta = await sharp(source).metadata();
    expect([meta.depth, !!meta.icc]).toEqual(['ushort', true]);
    const copies = await renderVariants(
      source,
      'image/png',
      600,
      FORMATS.map((f) => ({ width: 480, mime: `image/${f}` as const }))
    );
    expect(copies).toHaveLength(4);
    const edited = await renderEdit(source, 'image/png', { rotate: 180 });
    const web = await renderWebCopy(source, 500);
    for (const [label, data] of [
      ...copies.map((v) => [v.mime, v.data] as const),
      ['edit', edited.data] as const,
      ['web', web.data] as const
    ]) {
      expect(await profileOf(data), label).toBeUndefined();
      near(await stored(data), [GREEN.r, GREEN.g, GREEN.b], label);
    }
    // A square icon of a wide picture has bands above and below it: the middle is the picture.
    const [icon] = await renderSiteIcons(source, 'image/png', [{ size: 60 }]);
    near(
      await stored(await sharp(icon).extract({ left: 30, top: 30, width: 1, height: 1 }).png().toBuffer()),
      [GREEN.r, GREEN.g, GREEN.b],
      'icon'
    );
  });

  it('leaves a 16-bit photo’s samples alone when no colour engine can use its profile', async () => {
    const p3 = await sharpsP3();
    const junk = profileWith(
      p3,
      tagsOf(p3).map((t) => (t.sig.endsWith('TRC') ? { sig: t.sig, data: Buffer.from('junk\0\0\0\0') } : t))
    );
    const source = pngWithProfile(await swatch(600, 400).toColourspace('rgb16').png().toBuffer(), junk)!;
    expect((await sharp(source).metadata()).icc).toBeDefined();
    const [copy] = await renderVariants(source, 'image/png', 600, [{ width: 480, mime: 'image/png' }]);
    const edited = await renderEdit(source, 'image/png', { rotate: 180 });
    for (const data of [copy.data, edited.data, (await renderWebCopy(source, 500)).data])
      near(await stored(data), [GREEN.r, GREEN.g, GREEN.b], 'unusable');
  });

  it('keeps the shadows of a 16-bit photo in linear light apart', async () => {
    const p3 = await sharpsP3();
    // A tone curve with no points is a straight line: linear light.
    const straight = Buffer.alloc(12);
    straight.write('curv', 0, 'latin1');
    const linear = profileWith(
      p3,
      tagsOf(p3).map((t) => (t.sig.endsWith('TRC') ? { sig: t.sig, data: straight } : t))
    );
    // Sixteen dark grays, each less than one 8-bit step of linear light from the last.
    const levels = 16;
    const ramp = new Uint16Array(levels * 8 * 8 * 3).map((_, i) => (Math.floor((Math.floor(i / 3) % (levels * 8)) / 8) + 1) * 32);
    const plain = await sharp(ramp, { raw: { width: levels * 8, height: 8, channels: 3 } })
      .toColourspace('rgb16')
      .png()
      .toBuffer();
    expect((await sharp(plain).metadata()).depth).toBe('ushort');
    const source = pngWithProfile(plain, linear)!;
    const distinct = async (buf: Buffer) => {
      const { data, info } = await sharp(buf, { ignoreIcc: true }).raw().toBuffer({ resolveWithObject: true });
      return new Set(Array.from({ length: levels }, (_, k) => data[(info.width * 4 + k * 8 + 4) * info.channels])).size;
    };
    expect(await distinct((await renderEdit(source, 'image/png', { rotate: 0 })).data)).toBeGreaterThan(12);
    const [icon] = await renderSiteIcons(source, 'image/png', [{ size: levels * 8 }]);
    const middle = await sharp(icon)
      .extract({ left: 0, top: levels * 4 - 4, width: levels * 8, height: 8 })
      .png()
      .toBuffer();
    expect(await distinct(middle)).toBeGreaterThan(12);
  });

  it('keeps a deep photo’s profile whose shadows are gamma-encoded, however bright its midtones', async () => {
    const p3 = await sharpsP3();
    // Gamma 2.2 through the darkest quarter, much brighter above it.
    const knee = 0.25 ** 2.2;
    const curve = Buffer.alloc(12 + 2 * 256);
    curve.write('curv', 0, 'latin1');
    curve.writeUInt32BE(256, 8);
    for (let k = 0; k < 256; k++) {
      const x = k / 255;
      curve.writeUInt16BE(Math.round(65535 * (x <= 0.25 ? x ** 2.2 : knee + (1 - knee) * ((x - 0.25) / 0.75) ** 0.7)), 12 + k * 2);
    }
    const bright = profileWith(
      p3,
      tagsOf(p3).map((t) => (t.sig.endsWith('TRC') ? { sig: t.sig, data: curve } : t))
    );
    const source = pngWithProfile(await swatch(600, 400).toColourspace('rgb16').png().toBuffer(), bright)!;
    // Turned many times over: writing a 16-bit picture's own profile after a turn fails only some of the time.
    for (const rotate of [90, 180, 270, 90, 180, 270] as const)
      await keepsColours((await renderEdit(source, 'image/png', { rotate })).data, source, `bright midtones, turned ${rotate}`);
  });

  it('fills a 16-bit photo’s icon with exactly the background asked for', async () => {
    const source = await swatch(600, 400).toColourspace('rgb16').withIccProfile('p3').png().toBuffer();
    // The picture is wider than it is tall: the top of its square icon is background.
    const [icon] = await renderSiteIcons(source, 'image/png', [{ size: 60, background: '#4bbe28' }]);
    near(await stored(icon), [75, 190, 40], 'background');
    near(
      await stored(await sharp(icon).extract({ left: 30, top: 30, width: 1, height: 1 }).png().toBuffer()),
      [GREEN.r, GREEN.g, GREEN.b],
      'picture'
    );
  });

  it('writes the credits beside the profile in WebP and AVIF copies', async () => {
    const source = await swatch(600, 400)
      .withExif({ IFD0: { Artist: 'Ana Field' } })
      .withIccProfile('p3')
      .jpeg({ quality: 100 })
      .toBuffer();
    const copies = await renderVariants(
      source,
      'image/jpeg',
      600,
      (['webp', 'avif'] as const).map((f) => ({ width: 480, mime: `image/${f}` as const }))
    );
    expect(copies).toHaveLength(2);
    for (const v of copies) {
      await keepsColours(v.data, source, v.mime);
      expect(cleanPhoto(v.data)!.credits.tiff?.toString('latin1'), v.mime).toContain('Ana Field');
    }
  });

  it('carries nothing of the profile that names a person or a device, in any format, and an export accepts the copy', async () => {
    const dirty = await personalProfile();
    const source = await jpegTagged(dirty);
    expect(await mentions(source, 'SERIAL-4471')).toBe(true);
    const copies = await renderVariants(
      source,
      'image/jpeg',
      600,
      FORMATS.map((f) => ({ width: 480, mime: `image/${f}` as const }))
    );
    const edited = await renderEdit(source, 'image/jpeg', { rotate: 180 });
    const web = await renderWebCopy(source, 500);
    expect(copies).toHaveLength(4);
    for (const [label, data] of [
      ...copies.map((v) => [v.mime, v.data] as const),
      ['edit', edited.data] as const,
      ['web', web.data] as const
    ]) {
      for (const secret of ['SERIAL-4471', 'APPLSN77', 'lcms', 'dmdd'])
        expect(await mentions(data, secret), `${label}: ${secret}`).toBe(false);
      await keepsColours(data, source, label);
      const cleaned = cleanPhoto(data);
      expect(cleaned, label).not.toBeNull();
      expect([cleaned!.device, cleaned!.location], label).toEqual([false, false]);
      await keepsColours(cleaned!.data, source, `${label} published`);
    }
  });

  it('writes a CMYK photo’s copies in sRGB, never under its CMYK profile', async () => {
    const source = await swatch(600, 400).toColourspace('cmyk').withIccProfile('cmyk').jpeg().toBuffer();
    expect((await sharp(source).metadata()).space).toBe('cmyk');
    const copies = await renderVariants(source, 'image/jpeg', 600);
    const edited = await renderEdit(source, 'image/jpeg', { rotate: 90 });
    expect(copies.map((v) => v.width)).toContain(480);
    const managed = [...(await sharp(source).toColourspace('srgb').raw().toBuffer()).subarray(0, 3)];
    for (const data of [...copies.map((v) => v.data), edited.data, (await renderWebCopy(source, 500)).data]) {
      expect(await profileOf(data)).toBeUndefined();
      expect((await sharp(data).metadata()).channels).toBe(3);
      near(await stored(data), managed, 'CMYK');
    }
  });

  it('writes an sRGB photo’s copies without a profile', async () => {
    const source = await swatch(600, 400).withIccProfile('srgb').jpeg().toBuffer();
    expect(await profileOf(source)).toBeDefined();
    const copies = await renderVariants(source, 'image/jpeg', 600);
    expect(copies.map((v) => v.width)).toContain(480);
    const edited = await renderEdit(source, 'image/jpeg', { rotate: 90 });
    for (const data of [...copies.map((v) => v.data), edited.data, (await renderWebCopy(source, 500)).data]) {
      expect(await profileOf(data)).toBeUndefined();
      near(await stored(data), [GREEN.r, GREEN.g, GREEN.b], 'sRGB');
    }
  });
});

describe('the profile a copy carries', () => {
  it('has a fixed date and cleared reserved bytes, whatever the photo’s profile put there', async () => {
    const dirty = await personalProfile();
    const header = Buffer.from(dirty.subarray(0, 128));
    header.write('ID', 10, 'latin1');
    [2031, 7, 23, 11, 5, 9].forEach((v, k) => header.writeUInt16BE(v, 24 + k * 2));
    const marked = tagsOf(dirty).map((t) => {
      const data = Buffer.from(t.data);
      if (/XYZ|wtpt|chad|TRC/.test(t.sig)) data.write('ANA!', 4, 'latin1');
      if (t.sig.endsWith('TRC')) data.write('QZ', 10, 'latin1');
      return { sig: t.sig, data };
    });
    const clean = copyColourProfile(profileWith(header, marked))!;
    for (const secret of ['ID', 'ANA!', 'QZ']) expect(clean.includes(Buffer.from(secret, 'latin1')), secret).toBe(false);
    expect(Array.from({ length: 6 }, (_, k) => clean.readUInt16BE(24 + k * 2))).toEqual([2000, 1, 1, 0, 0, 0]);
    expect(clean.equals(copyColourProfile(dirty)!)).toBe(true);
  });

  it('is judged sRGB by its primaries, never by its name', async () => {
    const srgb = (await profileOf(await swatch(8, 8).withIccProfile('srgb').jpeg().toBuffer()))!;
    const renamed = profileWith(
      srgb,
      tagsOf(srgb).map((t) => (t.sig === 'desc' ? { sig: t.sig, data: mluc('Studio proof') } : t))
    );
    expect(copyColourProfile(srgb)).toBeNull();
    expect(copyColourProfile(renamed)).toBeNull();
    expect(copyColourProfile(await personalProfile('sRGB studio'))).not.toBeNull();
  });

  it('keeps sampled tone curves whole', async () => {
    const curve = Buffer.alloc(12 + 2 * 3);
    curve.write('curv', 0, 'latin1');
    curve.writeUInt32BE(3, 8);
    [0, 20000, 65535].forEach((v, k) => curve.writeUInt16BE(v, 12 + k * 2));
    const p3 = await sharpsP3();
    const clean = copyColourProfile(
      profileWith(
        p3,
        tagsOf(p3).map((t) => (t.sig.endsWith('TRC') ? { sig: t.sig, data: Buffer.concat([curve, Buffer.from('SLACK')]) } : t))
      )
    )!;
    const curves = tagsOf(clean).filter((x) => x.sig.endsWith('TRC'));
    expect(curves).toHaveLength(3);
    for (const t of curves) expect(t.data.equals(curve)).toBe(true);
    // A finely sampled curve is as good a one.
    const fine = Buffer.alloc(12 + 2 * 16384);
    fine.write('curv', 0, 'latin1');
    fine.writeUInt32BE(16384, 8);
    expect(
      copyColourProfile(
        profileWith(
          p3,
          tagsOf(p3).map((t) => (t.sig.endsWith('TRC') ? { sig: t.sig, data: fine } : t))
        )
      )
    ).not.toBeNull();
  });

  it('is called by its neutral name only when that is all its description holds', () => {
    // A version 2 description: the ASCII name reads as neutral, the Unicode part after it does not.
    const ascii = Buffer.from('ICC profile\0', 'latin1');
    const hidden = Buffer.from('SERIAL-4471', 'utf16le').swap16();
    const be32 = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeUInt32BE(n);
      return b;
    };
    const desc = Buffer.concat([
      Buffer.from('desc', 'latin1'),
      Buffer.alloc(4),
      be32(ascii.length),
      ascii,
      Buffer.alloc(4),
      be32(hidden.length / 2),
      hidden,
      Buffer.alloc(70)
    ]);
    const header = Buffer.alloc(128);
    header.write('acsp', 36, 'latin1');
    const jpeg = Buffer.concat([
      Buffer.from([0xff, 0xd8]),
      iccSeg(profileWith(header, [{ sig: 'desc', data: desc }])),
      Buffer.from([0xff, 0xda, 0, 2, 1, 2, 0xff, 0xd9])
    ]);
    const cleaned = cleanPhoto(jpeg)!;
    expect(cleaned.data.includes(hidden)).toBe(false);
    expect(cleaned.device).toBe(true);
    expect(cleanPhoto(cleaned.data)!.device).toBe(false);
  });

  it('keeps a standard colour space’s name and drops any other', async () => {
    const nameOf = async (name: string) =>
      textOf(tagsOf(copyColourProfile(await personalProfile(name))!).find((t) => t.sig === 'desc')!.data);
    expect(await nameOf('Adobe RGB (1998)')).toBe('Adobe RGB (1998)');
    expect(await nameOf('Display P3')).toBe('Display P3');
    expect(await nameOf('Ana’s laptop')).toBe('ICC profile');
    expect(await nameOf('Rec. 2020 SERIAL-4471')).toBe('ICC profile');
  });

  it('holds only the tags that convert colour, each no longer than its contents, and is the same when made again', async () => {
    const clean = copyColourProfile(await personalProfile())!;
    expect(tagsOf(clean).map((t) => t.sig)).toEqual(['desc', 'cprt', 'wtpt', 'chad', 'rXYZ', 'gXYZ', 'bXYZ', 'rTRC', 'gTRC', 'bTRC']);
    expect(tagsOf(clean).find((t) => t.sig === 'wtpt')!.data).toHaveLength(20);
    expect(copyColourProfile(clean)!.equals(clean)).toBe(true);
  });

  it('is none for lookup tables, another colour space, a missing or damaged tag, or bytes that are no profile', async () => {
    const good = await personalProfile('Display P3');
    const header = good.subarray(0, 128);
    const tags = tagsOf(good);
    expect(copyColourProfile(good)).not.toBeNull();
    for (const sig of ['A2B0', 'B2A1', 'D2B0', 'B2D3'])
      expect(copyColourProfile(profileWith(header, [...tags, { sig, data: Buffer.alloc(32) }])), sig).toBeNull();
    const lab = Buffer.from(good);
    lab.write('Lab ', 20, 'latin1');
    expect(copyColourProfile(lab)).toBeNull();
    const cmyk = Buffer.from(good);
    cmyk.write('CMYK', 16, 'latin1');
    expect(copyColourProfile(cmyk)).toBeNull();
    expect(
      copyColourProfile(
        profileWith(
          header,
          tags.filter((t) => t.sig !== 'gTRC')
        )
      )
    ).toBeNull();
    expect(
      copyColourProfile(
        profileWith(
          header,
          tags.map((t) => (t.sig === 'rTRC' ? { sig: t.sig, data: t.data.subarray(0, 14) } : t))
        )
      )
    ).toBeNull();
    // A tone curve too long for any container, however often the tags share it.
    const long = Buffer.alloc(12 + 2 * 65537);
    long.write('curv', 0, 'latin1');
    long.writeUInt32BE(65537, 8);
    expect(
      copyColourProfile(
        profileWith(
          header,
          tags.map((t) => (t.sig.endsWith('TRC') ? { sig: t.sig, data: long } : t))
        )
      )
    ).toBeNull();
    expect(copyColourProfile(good.subarray(0, 100))).toBeNull();
    expect(copyColourProfile(Buffer.from('not a profile'))).toBeNull();
  });
});
