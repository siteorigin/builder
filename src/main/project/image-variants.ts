/**
 * Responsive copies of an imported picture. Runs in the media worker (a utility process), never on the
 * editor's main process: decoding and resizing a large photo takes long enough to freeze the window.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import sharp, { type Metadata, type Sharp } from 'sharp';
import {
  CONVERT_MORE_PICTURES,
  CONVERT_NOT_STILL,
  COVER_COPY_EDGE,
  COVER_COPY_MAX_BYTES,
  COVER_COPY_MAX_PIXELS,
  MAX_VARIANT_PIXELS,
  WEB_EDGE,
  webCopySize,
  type IconSpec,
  type LibraryReply,
  type MediaStats,
  type VariantReply,
  type VariantRequest
} from './media-client';
import { imageInfo, imageProblem, isAnimatedPng } from './media';
import {
  cleanPhoto,
  copyColourProfile,
  creditText,
  pngWithProfile,
  tiffCredits,
  type CreditText,
  type PhotoCredits
} from './photo-metadata';
import { MAX_LIBRARY_FILE, readLibraryFile } from './library-image';
import { stampOf } from './stable-read';
import { sanitizeSvg } from './svg';
import { handleFileCheck } from './file-checks';
import { sanitizeContributorPicture } from '../editorial/picture';
import { isCopyMime, type CopyMime } from '@shared/picture-formats';
import type { ImageEdit } from '@shared/image-edit';

/**
 * Widths of the smaller copies, each made only when it is meaningfully smaller than the picture. The 160px copy
 * serves a logo or avatar on high-density screens. The 800px copy covers a phone up to 400 CSS pixels wide at
 * 2x without fetching the 960px copy or the full picture when the original is just over 960px.
 */
export const VARIANT_WIDTHS = [160, 480, 800, 960, 1440];

/** One copy to make: its width and format. */
export interface VariantTarget {
  width: number;
  mime: CopyMime;
}

export interface Variant extends VariantTarget {
  data: Buffer;
}

// Requests own their resized pixels. The worker need not keep them after the request.
sharp.cache(false);

/** What a request's pictures cost, counted as they are made (for MediaStats). */
export type Tally = Pick<MediaStats, 'decodes' | 'encodes' | 'decodeMs' | 'webCopyMs' | 'formatMs' | 'readBytes'>;
export const newTally = (): Tally => ({ decodes: 0, encodes: 0, decodeMs: 0, webCopyMs: 0, formatMs: {}, readBytes: 0 });

/** `work`, timed into `tally` (when there is one) by `into`, as one decode of an encoded picture. */
async function tallied<T>(tally: Tally | undefined, into: (t: Tally, ms: number) => void, work: () => Promise<T>): Promise<T> {
  if (!tally) return work();
  const start = performance.now();
  try {
    return await work();
  } finally {
    tally.decodes++;
    into(tally, performance.now() - start);
  }
}
const asDecode = (t: Tally, ms: number) => void (t.decodeMs += ms);

/**
 * AVIF copies are made one at a time, whichever requests they belong to: the encoder is threaded already, so several
 * at once are hardly faster, and each holds about 150 MB for a 2560-pixel copy. The worker's other encodes go on beside it.
 */
let avifTurn: Promise<unknown> = Promise.resolve();
function inAvifTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = avifTurn.then(work, work);
  // Only the turn is shared. A settled queue must not keep the last encoded image alive.
  avifTurn = mine.then(
    () => undefined,
    () => undefined
  );
  return mine;
}

/**
 * How each format is written: JPEG and PNG as they always were, WebP and AVIF at qualities that look like the JPEG
 * copies. AVIF's effort trades import time for size: on the starter photos, effort 2 makes copies about half the size
 * of the WebP ones in a fifth of the time effort 4 takes, which saves only 5% more.
 */
const ENCODE: Record<CopyMime, (img: Sharp) => Sharp> = {
  'image/jpeg': (img) => img.jpeg({ quality: 82 }),
  'image/png': (img) => img.png(),
  'image/webp': (img) => img.webp({ quality: 80 }),
  'image/avif': (img) => img.avif({ quality: 50, effort: 2 })
};

/** The largest picture whose copies are made from pixels decoded once per width: a slot of the media worker's budget. */
const SHARED_PIXELS = 16_000_000;

/** Formats in the order a record lists copies of one width: the picture's own first, then the modern ones. */
const rank = (mime: CopyMime, own: CopyMime) => (mime === own ? 0 : mime === 'image/webp' ? 1 : 2);

/** Whether an AVIF set is worth offering: at least 10% smaller than the WebP set of the same widths. */
export const keepsAvif = (avifBytes: number, webpBytes: number) => avifBytes * 10 <= webpBytes * 9;

/** The type note libvips writes after EXIF text when it reads it back, which it drops again when it writes the text. */
const EXIF_TEXT_NOTE = '(ASCII, 1 components, 1 bytes)';

/** A WebP or AVIF written with a photo's credits (author, copyright, XMP), which an export cannot add to them, and nothing else. */
function withCredits(img: Sharp, credits: CreditText): Sharp {
  // libvips reads a trailing " (…)" in EXIF text as its own type note and drops it: one is added for it to drop, so a
  // credit such as "Ana Field (Studio)" keeps its own.
  const exif = (v: string) => `${v} ${EXIF_TEXT_NOTE}`;
  if (credits.artist || credits.copyright)
    img = img.withExif({
      IFD0: {
        ...(credits.artist ? { Artist: exif(credits.artist) } : {}),
        ...(credits.copyright ? { Copyright: exif(credits.copyright) } : {})
      }
    });
  if (credits.xmp) img = img.withXmp(credits.xmp);
  return img;
}

/**
 * The colour profile the copies of a picture keep (copyColourProfile), or null for one whose copies are converted to
 * sRGB: an sRGB or untagged picture, a CMYK or gray one, or a profile that cannot be carried. One the decoder would
 * not read back is not carried: the pixels it describes would be shown as sRGB, in the wrong colours. Nor is one in or
 * near linear light on a picture deeper than the copies' 8 bits, which would leave its shadows a few steps apart.
 */
async function keptProfile(meta: Metadata): Promise<Buffer | null> {
  const profile = meta.icc && (meta.space === 'srgb' || meta.space === 'rgb16') ? copyColourProfile(meta.icc) : null;
  if (!profile) return null;
  const dot = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#202020' } })
    .png()
    .toBuffer();
  const tagged = pngWithProfile(dot, profile);
  const read =
    tagged &&
    (
      await sharp(tagged)
        .metadata()
        .catch(() => null)
    )?.icc;
  if (!tagged || !read?.equals(profile)) return null;
  // A dark gray (32) stays dark under a curve made for 8 bits (43 for gamma 1.8, 26 for 2.2); linear light makes it 99.
  if (meta.depth !== 'uchar' && (await sharp(tagged).raw().toBuffer())[0] > 64) return null;
  return profile;
}

/** Whether a picture is one the decoder would not bring to sRGB itself (see toSrgb). */
const needsConverting = (meta: Metadata) =>
  meta.icc?.toString('latin1', 16, 20) === 'RGB ' && meta.depth === 'ushort' && meta.space === 'rgb16';

/**
 * `img`, of a picture whose profile is not kept, set to come out in sRGB. The decode of an 8-bit one sees to that
 * itself, but a 16-bit RGB one with a profile of its own is worked on in Display P3 and would be written in those
 * samples with nothing to say so: it is converted as it is written, at its full depth, so a profile in linear light
 * keeps its shadows apart.
 */
function toSrgb(img: Sharp, meta: Metadata): Sharp {
  return needsConverting(meta) ? img.withIccProfile('srgb', { attach: false }) : img;
}

/**
 * `img`'s pixels, as its picture stores them rather than converted to sRGB, tagged with `profile` (keptProfile): what
 * is encoded from the result carries both. An encoder copies a picture's own profile byte for byte, whatever it says
 * of the device and person behind it, and takes no other for the same pixels, so they are taken out raw and made a
 * lossless PNG given the cleaned one. (libvips never writes the original here: writing a 16-bit picture's, turned,
 * into a PNG fails at random.) 8 bits a channel, as the copies are written. Returns an opener, for a pipeline of its
 * own for each copy.
 */
async function inProfile(img: Sharp, profile: Buffer): Promise<() => Sharp> {
  const { data: samples, info } = await img.keepIccProfile().raw().toBuffer({ resolveWithObject: true });
  const png = await sharp(samples, {
    raw: { width: info.width, height: info.height, channels: info.channels },
    limitInputPixels: MAX_VARIANT_PIXELS
  })
    .png({ compressionLevel: 0 })
    .toBuffer();
  const data = pngWithProfile(png, profile);
  if (!data) throw new Error('The picture could not be written with its color profile.');
  return () => sharp(data, { limitInputPixels: MAX_VARIANT_PIXELS }).keepIccProfile();
}

/**
 * Deterministic responsive copies of a still JPEG, PNG, WebP or AVIF. `width` is the displayed width; the copies are
 * turned the way the picture's EXIF orientation says. A picture gets three sets of copies, one per format a page offers:
 *
 * - its own format at each of VARIANT_WIDTHS meaningfully smaller than it, the original serving its full width;
 * - WebP at those widths and its full width (none for a WebP, whose own set is that);
 * - AVIF the same way, kept only when the whole set is at least 10% smaller than the WebP one (keepsAvif; an AVIF's
 *   own set is always kept). AVIF is not always the smaller: flat graphics and small pictures often favour WebP.
 *
 * Every copy of a wide-gamut picture keeps its colours and its cleaned profile (keptProfile); any other is written in
 * sRGB. Beyond that profile, JPEG and PNG copies are written without metadata (an export gives them the original's
 * credits); WebP and AVIF ones carry the original's credits, which an export cannot add to them, and nothing else. A
 * modern set that cannot be made is left out whole, so a page never offers a set missing its widest copy. A moving
 * picture (animated PNG or WebP, an AVIF sequence) gets none: a resized copy would be a single frame, and its srcset would mix the moving
 * original with stills. `targets` asks for exactly those copies (making again the ones a library image already
 * lists), each never wider than the picture, with no choosing between sets; one that fails is left out alone.
 */
export async function renderVariants(
  buf: Buffer,
  mime: string,
  width: number,
  targets?: VariantTarget[],
  tally?: Tally
): Promise<Variant[]> {
  if (!isCopyMime(mime)) return [];
  if (mime === 'image/png' && isAnimatedPng(buf)) return [];
  if (mime === 'image/avif' && avifBrands(buf).includes('avis')) return [];
  // The decoder's own reading of the displayed width wins over the header's: a copy is never labelled wider
  // than the picture it was made from.
  const meta = await sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS }).metadata();
  if ((meta.pages ?? 1) > 1) return [];
  const displayed = Math.min(width, meta.autoOrient?.width ?? meta.width ?? width);
  let credits: CreditText | undefined;
  // Each width is decoded, turned and resized once, and the copies at that width are encoded from those pixels (#979):
  // the same bytes as a pipeline of its own for each copy. Only for an RGB picture that keeps its profile, or an 8-bit
  // one (whose profile, if any, the decode applies), of at most a slot of the worker's pixel budget (the pixels of each
  // width are held until its last copy), whose copies carry no credits (the encoder writes credits onto pixels with no metadata of their own with
  // more EXIF fields than onto the picture's own); and never a PNG copy, which keeps the picture's resolution only when
  // made from the picture.
  credits = creditText(cleanPhoto(buf)?.credits ?? {});
  const profile = await keptProfile(meta);
  const shared =
    (profile !== null || (meta.depth === 'uchar' && meta.space === 'srgb')) &&
    (meta.channels === 3 || meta.channels === 4) &&
    (meta.width ?? Infinity) * (meta.height ?? Infinity) <= SHARED_PIXELS &&
    !targets &&
    !credits.artist &&
    !credits.copyright &&
    !credits.xmp;
  // Never enlarged: a picture smaller than its header claimed keeps the size it has.
  const sizedTo = (w: number) => {
    const img = sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS }).autoOrient().resize({ width: w, withoutEnlargement: true });
    return profile ? img : toSrgb(img, meta);
  };
  /** What a copy `w` wide is encoded from, ready to be opened once for each. */
  const pixels = async (w: number): Promise<() => Sharp> => {
    if (profile) return inProfile(sizedTo(w), profile);
    const { data, info } = await sizedTo(w).raw().toBuffer({ resolveWithObject: true });
    return () => sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } });
  };
  // The encoders visit all formats of one width before moving on. Keep only that width's pixels,
  // including a failed decode so another format cannot try the same broken source again.
  let sized: Promise<() => Sharp> | undefined;
  const encode = async (t: VariantTarget): Promise<Variant> => {
    let img =
      shared && t.mime !== 'image/png'
        ? (await (sized ??= pixels(t.width)))()
        : // A profile is carried by those pixels, whoever asks; without one, the picture itself is the source.
          profile
          ? (await pixels(t.width))()
          : sizedTo(t.width);
    if (t.mime === 'image/webp' || t.mime === 'image/avif')
      img = withCredits(img, (credits ??= creditText(cleanPhoto(buf)?.credits ?? {})));
    const made = () =>
      tallied(
        tally,
        (n, ms) => (n.encodes++, (n.formatMs[t.mime] = (n.formatMs[t.mime] ?? 0) + ms)),
        () => ENCODE[t.mime](img).toBuffer()
      );
    const data = await (t.mime === 'image/avif' ? inAvifTurn(made) : made());
    return { ...t, data };
  };
  const out: Variant[] = [];
  if (targets) {
    // Each copy on its own: one that cannot be made is left out (and reported missing), never the others with it.
    for (const t of targets)
      if (isCopyMime(t.mime) && Number.isInteger(t.width) && t.width > 0 && t.width <= displayed)
        out.push(
          ...(await encode(t).then(
            (v) => [v],
            () => []
          ))
        );
    return out;
  }
  const smaller = VARIANT_WIDTHS.filter((w) => w < displayed * 0.9);
  // Own copies are required. Either modern format is optional, but only as a complete set.
  let webp: Variant[] | null = mime === 'image/webp' ? null : [];
  let avif: Variant[] | null = mime === 'image/avif' ? null : [];
  for (const w of [...smaller, displayed]) {
    sized = undefined;
    if (w !== displayed) out.push(await encode({ width: w, mime }));
    if (webp) {
      try {
        webp.push(await encode({ width: w, mime: 'image/webp' }));
      } catch {
        webp = null;
        // Without a WebP set there is nothing to compare the optional AVIF set to.
        // For an AVIF original its own required copies still run above.
        avif = null;
      }
    }
    if (avif) {
      try {
        avif.push(await encode({ width: w, mime: 'image/avif' }));
      } catch {
        avif = null;
      }
    }
  }
  const bytes = (list: Variant[]) => list.reduce((n, v) => n + v.data.length, 0);
  const webpBytes = mime === 'image/webp' ? bytes(out) + buf.length : webp && bytes(webp);
  if (webp) out.push(...webp);
  if (avif && webpBytes !== null && keepsAvif(bytes(avif), webpBytes)) out.push(...avif);
  return out.sort((a, b) => a.width - b.width || rank(a.mime, mime) - rank(b.mime, mime));
}

export { WEB_EDGE };

export interface WebCopy {
  data: Buffer;
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  /** A TIFF's author and copyright, read with its copy: no caller can read them without parsing it (tiffCredits). */
  credits?: PhotoCredits;
}

/**
 * A copy of a photo a browser can show and a page can carry: turned the way its orientation says, no larger than
 * WEB_EDGE on its longest side (never enlarged), without metadata, in sRGB or, for a wide-gamut photo, in its own
 * colours with its cleaned profile (keptProfile). A picture with see-through pixels stays a PNG; any other becomes a JPEG at the quality of the responsive copies. Deterministic.
 */
export async function renderWebCopy(buf: Buffer | string, maxEdge = WEB_EDGE, tally?: Tally): Promise<WebCopy> {
  const open = () => sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error' });
  // An alpha channel that is fully opaque everywhere (screenshots, many exported photos) is no reason to stay a PNG.
  const clear = !(await isOpaque(buf, tally));
  const meta = await open().metadata();
  const shown = { width: meta.autoOrient?.width ?? meta.width ?? 0, height: meta.autoOrient?.height ?? meta.height ?? 0 };
  // Exactly the size webCopySize gives (as an import review shows it), never enlarged.
  const size = webCopySize(shown.width, shown.height, maxEdge);
  const turnedAndSized = () => {
    const img = open().autoOrient();
    return size.width !== shown.width || size.height !== shown.height
      ? img.resize({ width: size.width, height: size.height, fit: 'fill' })
      : img;
  };
  const profile = await keptProfile(meta);
  const { data, info } = await tallied(
    tally,
    (t, ms) => (t.encodes++, (t.webCopyMs += ms)),
    async () => {
      const img = profile ? (await inProfile(turnedAndSized(), profile))() : toSrgb(turnedAndSized(), meta);
      return (clear ? img.png() : img.flatten({ background: '#ffffff' }).jpeg({ quality: 82 })).toBuffer({ resolveWithObject: true });
    }
  );
  return { data, mime: clear ? 'image/png' : 'image/jpeg', width: info.width, height: info.height };
}

/** The longest side of the copy of a library image a model reads to describe it (#4262). */
export const MODEL_COPY_EDGE = 1024;

/** A length in physical units (inches, centimetres, millimetres, points, picas). */
const PHYSICAL_LENGTH = /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?\s*(?:in|cm|mm|pt|pc)$/i;

/**
 * How each side of an SVG grows with the density libvips draws it at, read from its root element: with it (1) for a
 * side in pixels or none (its viewBox's), with its square (2) for one in physical units, which librsvg draws at the
 * density before libvips scales it again.
 */
export function svgSideGrowth(markup: string): { width: 1 | 2; height: 1 | 2 } {
  const root = /<svg\b[^>]*>/i.exec(markup)?.[0] ?? '';
  const side = (name: string): 1 | 2 | null => {
    const value = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i')
      .exec(root)
      ?.slice(1)
      .find((v) => v !== undefined)
      ?.trim();
    // None, or a percentage: libvips takes it from the other side through the viewBox's shape.
    return !value || value.endsWith('%') ? null : PHYSICAL_LENGTH.test(value) ? 2 : 1;
  };
  const width = side('width');
  const height = side('height');
  return { width: width ?? height ?? 1, height: height ?? width ?? 1 };
}

/** A small copy of a picture for a model to read: its bytes, its format and its size. */
export interface ModelCopy {
  data: Buffer;
  mime: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
}

/**
 * A small copy of a library image for a model to read (#4262): at most `maxEdge` on its longest side (never enlarged
 * past it, an SVG drawn to it), turned the way its orientation says, its first frame if it moves, in sRGB, and with
 * nothing of the original's metadata (EXIF, GPS location, camera details, XMP, its colour profile): the pixels are
 * taken out raw and written again. An SVG is cleaned first, as an import cleans one, since the file may have been
 * replaced outside the app. A picture with see-through pixels stays a PNG, so a light logo meant for a dark ground keeps
 * its shape; any other is a JPEG.
 */
export async function renderModelCopy(buf: Buffer, mime: string, maxEdge = MODEL_COPY_EDGE): Promise<ModelCopy> {
  let density: number | undefined;
  /** An SVG drawn at the shape a browser gives it, then scaled to the copy's size: enlarged too. */
  let fitDrawn = false;
  if (mime === 'image/svg+xml') {
    const markup = sanitizeSvg(buf);
    buf = Buffer.from(markup);
    const svg = buf;
    const sizeAt = async (d: number) => {
      const meta = await sharp(svg, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error', density: d }).metadata();
      return { width: meta.width ?? 0, height: meta.height ?? 0 };
    };
    // 72 dpi draws the SVG at its own size; it is drawn at the copy's size instead, so a small icon is read sharp.
    const own = await sizeAt(72);
    const grows = svgSideGrowth(markup);
    if (own.width > 0 && own.height > 0 && grows.width === grows.height) {
      // Each side grows as the density does, or as its square: solved for the copy's longest side, and solved once more
      // from what that drew, since the size at 72 dpi is rounded. librsvg takes no more than 2400.
      let p = grows.width;
      const solve = (d: number, edge: number) => Math.min(2400, Math.max(1, d * (maxEdge / edge) ** (1 / p)));
      density = solve(72, Math.max(own.width, own.height));
      let drawn = await sizeAt(density).catch(() => null);
      // Over the pixel limit there: its sides grow the other way than their units said. Solved for that instead.
      if (!drawn) {
        p = p === 1 ? 2 : 1;
        density = solve(72, Math.max(own.width, own.height));
        drawn = await sizeAt(density).catch(() => null);
      }
      const edge = drawn ? Math.max(drawn.width, drawn.height) : 0;
      if (edge > 0 && Math.abs(edge - maxEdge) > 2) density = solve(density, edge);
    } else if (own.width > 0 && own.height > 0) {
      // A side of each kind has the shape a browser draws only at 96 dpi (96 pixels to the inch): drawn there (at 72 when
      // that is over the pixel limit) and scaled to the copy's size.
      density = (await sizeAt(96).catch(() => null)) ? 96 : 72;
      fitDrawn = true;
    }
  }
  const open = () =>
    sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error', pages: 1, page: 0, ...(density ? { density } : {}) });
  const meta = await open().metadata();
  const shown = { width: meta.autoOrient?.width ?? meta.width ?? 0, height: meta.autoOrient?.height ?? meta.height ?? 0 };
  if (!shown.width || !shown.height) throw new Error('The picture has no size.');
  const scale = maxEdge / Math.max(shown.width, shown.height);
  const size = fitDrawn
    ? { width: Math.max(1, Math.round(shown.width * scale)), height: Math.max(1, Math.round(shown.height * scale)) }
    : webCopySize(shown.width, shown.height, maxEdge);
  let img = open().autoOrient();
  if (size.width !== shown.width || size.height !== shown.height) img = img.resize({ width: size.width, height: size.height, fit: 'fill' });
  // 8 bits a channel in sRGB, as plain samples: nothing of the file's own travels with them.
  const { data, info } = await toSrgb(img, meta).toColourspace('srgb').raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: info.channels } };
  let clear = false;
  if (info.channels === 4 || info.channels === 2)
    for (let i = info.channels - 1; i < data.length && !clear; i += info.channels) clear = data[i] < 255;
  const out = clear
    ? await sharp(data, raw).png().toBuffer({ resolveWithObject: true })
    : await sharp(data, raw).removeAlpha().jpeg({ quality: 85 }).toBuffer({ resolveWithObject: true });
  return { data: out.data, mime: clear ? 'image/png' : 'image/jpeg', width: out.info.width, height: out.info.height };
}

/**
 * The most bytes a model's copy may have: its base64 stays under the 5 MB a provider takes for one picture. A photo's
 * JPEG is far smaller; only a large, busy picture with see-through pixels, kept a PNG, comes near it.
 */
export const MODEL_COPY_MAX_BYTES = 3_750_000;

/** renderModelCopy at MODEL_COPY_EDGE, or smaller when its copy would be over MODEL_COPY_MAX_BYTES. */
export async function smallModelCopy(buf: Buffer, mime: string): Promise<ModelCopy> {
  for (const edge of [MODEL_COPY_EDGE, 768, 512]) {
    const copy = await renderModelCopy(buf, mime, edge);
    if (copy.data.length <= MODEL_COPY_MAX_BYTES) return copy;
  }
  throw new Error('The picture’s copy is too large to send.');
}

/** A theme cover's small JPEG for a model to look at: its bytes and its size. */
export interface CoverCopy {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * The sizes and qualities a cover's copy is tried at, in turn, until one is no heavier than COVER_COPY_MAX_BYTES: a
 * busy cover is made again smaller and coarser once.
 */
const COVER_COPY_TRIES = [
  { edge: COVER_COPY_EDGE, quality: 80 },
  { edge: 768, quality: 68 }
] as const;

/**
 * A theme cover's small copy for a model to look at (#5338): a JPEG at most COVER_COPY_EDGE on its longest side (never
 * enlarged), turned the way its orientation says, its first frame if it moves, in sRGB, any see-through part on white,
 * and with nothing of the original's metadata, no heavier than COVER_COPY_MAX_BYTES (COVER_COPY_TRIES). A picture over
 * COVER_COPY_MAX_PIXELS is refused before it is decoded. Throws when it can't be read, or made that light.
 */
export async function renderCoverCopy(buf: Buffer, tally?: Tally): Promise<CoverCopy> {
  const open = () => sharp(buf, { limitInputPixels: COVER_COPY_MAX_PIXELS, failOn: 'error', pages: 1, page: 0 });
  const meta = await open().metadata();
  const shown = { width: meta.autoOrient?.width ?? meta.width ?? 0, height: meta.autoOrient?.height ?? meta.height ?? 0 };
  if (!shown.width || !shown.height) throw new Error('The picture has no size.');
  if (shown.width * shown.height > COVER_COPY_MAX_PIXELS) throw new Error('The picture is too large.');
  for (const { edge, quality } of COVER_COPY_TRIES) {
    const size = webCopySize(shown.width, shown.height, edge);
    const { data, info } = await tallied(
      tally,
      (t, ms) => (t.encodes++, (t.webCopyMs += ms)),
      async () => {
        let img = open().autoOrient();
        if (size.width !== shown.width || size.height !== shown.height)
          img = img.resize({ width: size.width, height: size.height, fit: 'fill' });
        // 8 bits a channel in sRGB, as plain samples, before see-through parts go on white: flattened in the picture's own
        // colours (a wide-gamut one's), they would come out shifted. Nothing of the file's own travels with them.
        const samples = await toSrgb(img, meta).toColourspace('srgb').raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
        const { width, height, channels } = samples.info;
        return sharp(samples.data, { raw: { width, height, channels } })
          .flatten({ background: '#ffffff' })
          .jpeg({ quality })
          .toBuffer({ resolveWithObject: true });
      }
    );
    if (data.length <= COVER_COPY_MAX_BYTES) return { data, width: info.width, height: info.height };
  }
  throw new Error('The picture’s copy is too large to send.');
}

/**
 * How a cropped or turned picture (#1932) is written: in its source's format, at a quality its responsive copies,
 * made from it in turn, lose little more from. A PNG stays lossless.
 */
const EDIT_ENCODE: Record<CopyMime, (img: Sharp) => Sharp> = {
  'image/jpeg': (img) => img.jpeg({ quality: 92 }),
  'image/png': (img) => img.png(),
  'image/webp': (img) => img.webp({ quality: 92 }),
  'image/avif': (img) => img.avif({ quality: 72, effort: 4 })
};

/** What a crop and turn made of a picture: its bytes, its size, and the size of the picture it was made from as it shows. */
export interface EditedPicture {
  data: Buffer;
  width: number;
  height: number;
  source: { width: number; height: number };
}

/**
 * A library image cropped and turned (#1932): turned the way its orientation says, then clockwise by the edit's turn,
 * then cut to its crop (in the turned picture's pixels), and written in its own format without metadata, in sRGB or,
 * for a wide-gamut picture, in its own colours with its cleaned profile (keptProfile). A WebP or AVIF carries its source's credits from here; a JPEG's or PNG's are added after, as a web-sized copy's are. Still
 * pictures only: a moving one is refused, as is a crop outside the turned picture. Deterministic.
 */
export async function renderEdit(buf: Buffer, mime: string, edit: ImageEdit, tally?: Tally): Promise<EditedPicture> {
  if (!isCopyMime(mime) || (mime === 'image/png' && isAnimatedPng(buf)) || (mime === 'image/avif' && avifBrands(buf).includes('avis')))
    throw new Error('Only a still JPEG, PNG, WebP or AVIF picture can be cropped or turned.');
  const open = () => sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error' });
  const meta = await open().metadata();
  if ((meta.pages ?? 1) > 1) throw new Error('Only a still JPEG, PNG, WebP or AVIF picture can be cropped or turned.');
  const source = { width: meta.autoOrient?.width ?? meta.width ?? 0, height: meta.autoOrient?.height ?? meta.height ?? 0 };
  const turned = edit.rotate % 180 ? { width: source.height, height: source.width } : source;
  const c = edit.crop;
  if (c && (c.x < 0 || c.y < 0 || c.width < 1 || c.height < 1 || c.x + c.width > turned.width || c.y + c.height > turned.height))
    throw new Error('The crop goes outside the picture.');
  let img = open().autoOrient();
  if (edit.rotate) img = img.rotate(edit.rotate);
  if (c) img = img.extract({ left: c.x, top: c.y, width: c.width, height: c.height });
  const profile = await keptProfile(meta);
  img = profile ? (await inProfile(img, profile))() : toSrgb(img, meta);
  if (mime === 'image/webp' || mime === 'image/avif') img = withCredits(img, creditText(cleanPhoto(buf)?.credits ?? {}));
  const { data, info } = await tallied(
    tally,
    (t, ms) => (t.encodes++, (t.formatMs[mime] = (t.formatMs[mime] ?? 0) + ms)),
    () => EDIT_ENCODE[mime](img).toBuffer({ resolveWithObject: true })
  );
  return { data, width: info.width, height: info.height, source };
}

/** A library image converted in place (#4635): its bytes and size, which are the source's as it shows. */
export interface ConvertedPicture {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * Why a picture can't be converted to `target`, read from its bytes without decoding them (#4635), or null: one that
 * moves, one holding more than one picture, or one already in that format. Asked before the decoder, which may refuse
 * such a picture for another reason and hide this one.
 */
export function convertRefusal(buf: Buffer, mime: string, target: string): string | null {
  if (!isCopyMime(mime) || (mime === 'image/png' && isAnimatedPng(buf)) || (mime === 'image/avif' && avifBrands(buf).includes('avis')))
    return CONVERT_NOT_STILL;
  if (holdsMorePictures(buf, mime)) return CONVERT_MORE_PICTURES;
  return mime === target ? 'The picture is already in that format.' : null;
}

/**
 * A library image converted in place to AVIF or WebP (#4635): the same picture at its full size, turned the way its
 * orientation says, in sRGB or, for a wide-gamut picture, in its own colours with its cleaned profile (keptProfile),
 * with its credits (author, copyright, XMP) and no other metadata. See-through pixels stay see-through: a PNG that has
 * them becomes a lossless WebP, so a logo's edges stay crisp. Written at the qualities a crop is (EDIT_ENCODE), since
 * the responsive copies are made from it in turn. Still pictures only. Deterministic.
 */
/**
 * Whether a picture's file holds more than the one still picture a conversion keeps, though the decoder reads a single
 * page of it: a JPEG with a Multi-Picture Format index (an Ultra HDR photo's gain map, which a browser on an HDR screen
 * draws its highlights with, or a depth map), or a WebP marked as an animation (a browser ignores its colour profile, so
 * even one frame would show in other colours once converted).
 */
export function holdsMorePictures(buf: Buffer, mime: string): boolean {
  if (mime === 'image/webp')
    return (
      buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 12, 16) === 'VP8X' && buf.length > 20 && (buf[20] & 0x02) !== 0
    );
  if (mime !== 'image/jpeg' || buf[0] !== 0xff || buf[1] !== 0xd8) return false;
  // The markers before the image data: an APP2 segment starting "MPF\0" is the index of the pictures after it.
  for (let i = 2; i + 4 <= buf.length;) {
    if (buf[i] !== 0xff) return false;
    const marker = buf[i + 1];
    if (marker === 0xff) {
      i++;
      continue;
    }
    if (marker === 0xda || marker === 0xd9) return false;
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      i += 2;
      continue;
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2) return false;
    if (marker === 0xe2 && len >= 6 && buf.toString('latin1', i + 4, i + 8) === 'MPF\0') return true;
    i += 2 + len;
  }
  return false;
}

export async function renderConvert(
  buf: Buffer,
  mime: string,
  target: 'image/avif' | 'image/webp',
  tally?: Tally
): Promise<ConvertedPicture> {
  const refused = convertRefusal(buf, mime, target);
  if (refused) throw new Error(refused);
  const open = () => sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error' });
  const meta = await open().metadata();
  if ((meta.pages ?? 1) > 1) throw new Error(CONVERT_NOT_STILL);
  const shown = { width: meta.autoOrient?.width ?? meta.width ?? 0, height: meta.autoOrient?.height ?? meta.height ?? 0 };
  const profile = await keptProfile(meta);
  let img = open().autoOrient();
  img = profile ? (await inProfile(img, profile))() : toSrgb(img, meta);
  img = withCredits(img, creditText(cleanPhoto(buf)?.credits ?? {}));
  const lossless = target === 'image/webp' && mime === 'image/png' && !(await isOpaque(buf, tally));
  const encode = () => (lossless ? img.webp({ lossless: true }) : EDIT_ENCODE[target](img)).toBuffer({ resolveWithObject: true });
  const { data, info } = await tallied(
    tally,
    (t, ms) => (t.encodes++, (t.formatMs[target] = (t.formatMs[target] ?? 0) + ms)),
    () => (target === 'image/avif' ? inAvifTurn(encode) : encode())
  );
  if (info.width !== shown.width || info.height !== shown.height) throw new Error('The converted picture is not the size of the original.');
  return { data, width: info.width, height: info.height };
}

/**
 * Whether the decoder can read the picture's image data, not just its header: a file whose structure is whole can
 * still hold pixel data no browser can decode. Decoded small, so a large photo costs little.
 */
export async function isReadable(buf: Buffer | string, mime?: string, tally?: Tally): Promise<boolean> {
  const decode = (pages?: number) =>
    tallied(tally, asDecode, () =>
      sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error', ...(pages ? { pages } : {}) })
        .resize(16, 16, { fit: 'inside' })
        .raw()
        .toBuffer()
    );
  // Too many pixels to decode here says nothing about the file. Nor does an AVIF the decoder does not recognise (an
  // image sequence, an unusual major brand); a file declaring no AVIF brand is not the picture it claimed to be.
  const unknown = (e: unknown) =>
    /pixel limit/i.test((e as Error).message) ||
    (/unsupported image format/i.test((e as Error).message) &&
      mime === 'image/avif' &&
      typeof buf !== 'string' &&
      avifBrands(buf).some((b) => b === 'avif' || b === 'avis'));
  // Every frame of an animation, so a damaged later frame is found too. Frames that are too many pixels together
  // are checked by the first alone.
  if (mime === 'image/gif' || mime === 'image/webp') {
    try {
      await decode(-1);
      return true;
    } catch (e) {
      if (!/pixel limit/i.test((e as Error).message)) return unknown(e);
    }
  }
  try {
    await decode();
    return true;
  } catch (e) {
    return unknown(e);
  }
}

/** The brands an AVIF's file-type box declares: its major brand and the compatible ones. */
function avifBrands(buf: Buffer): string[] {
  if (buf.length < 16 || buf.toString('latin1', 4, 8) !== 'ftyp') return [];
  const end = Math.min(buf.readUInt32BE(0), buf.length);
  const brands = [buf.toString('latin1', 8, 12)];
  for (let p = 16; p + 4 <= end; p += 4) brands.push(buf.toString('latin1', p, p + 4));
  return brands;
}

/** Whether every pixel is opaque: a picture without an alpha channel always is. */
export async function isOpaque(buf: Buffer | string, tally?: Tally): Promise<boolean> {
  const img = sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error' });
  if (!(await img.metadata()).hasAlpha) return true;
  return (await tallied(tally, asDecode, () => img.stats())).isOpaque;
}

/**
 * The website's square icons from a picture (the favicon, or the monogram's SVG), one for each of `icons`, a PNG or
 * an ICO of PNGs: turned
 * the way its orientation says, its first frame if it moves, fitted whole inside the square (enlarged when it is
 * smaller) and centred. An icon with a background has every see-through pixel filled with it, as the one iOS shows
 * must be; the others keep their transparency. An SVG is drawn at the size of the largest icon, never enlarged from a
 * small raster. Written as sRGB without metadata; the same picture always makes the same bytes here. An `untrusted`
 * SVG (a file of the project's, maybe replaced outside the app since it was imported) is cleaned first, as an import
 * cleans one: here, in the worker, so a file that takes long to clean never holds up the editor.
 */
export async function renderSiteIcons(buf: Buffer, mime: string, icons: IconSpec[], opts: { untrusted?: boolean } = {}): Promise<Buffer[]> {
  if (opts.untrusted && mime === 'image/svg+xml') buf = Buffer.from(sanitizeSvg(buf));
  let density: number | undefined;
  if (mime === 'image/svg+xml') {
    const meta = await sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error' }).metadata();
    const edge = Math.max(meta.width ?? 0, meta.height ?? 0);
    const largest = Math.max(...icons.map((i) => i.size));
    // 72 dpi draws the SVG at its own size; librsvg takes no more than this.
    if (edge > 0) density = Math.min(2400, Math.max(72, Math.ceil((72 * largest) / edge)));
  }
  const clear = { r: 0, g: 0, b: 0, alpha: 0 };
  // A picture that needs converting (toSrgb) is converted before it is fitted and filled, so the background asked for
  // is never taken for the picture's colours.
  if (mime !== 'image/svg+xml') {
    const open = () => sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error', pages: 1, page: 0 });
    const meta = await open().metadata();
    if (needsConverting(meta)) buf = await toSrgb(open().autoOrient(), meta).png().toBuffer();
  }
  const square = (size: number, background?: string) => {
    const img = sharp(buf, { limitInputPixels: MAX_VARIANT_PIXELS, failOn: 'error', pages: 1, page: 0, ...(density ? { density } : {}) })
      .autoOrient()
      .resize(size, size, { fit: 'contain', position: 'centre', background: background ?? clear });
    return (background ? img.flatten({ background }) : img).toColourspace('srgb');
  };
  // The PNGs in an ICO are 32-bit RGBA (Windows reads no others), whatever channels the picture has.
  const draw = (size: number, icon: IconSpec) =>
    (icon.ico ? square(size, icon.background).ensureAlpha() : square(size, icon.background)).png().toBuffer();
  // Every image is drawn from the picture on its own, so the bytes are the same however many are drawn at a time. An
  // SVG (the monogram, a logo) is drawn at the largest icon's density for each of them: all at once, the set takes as
  // long as its slowest image rather than all of them together. A photo is decoded once per image, so one at a time.
  const at = density
    ? <T>(items: readonly T[], fn: (item: T) => Promise<Buffer>) => Promise.all(items.map(fn))
    : async <T>(items: readonly T[], fn: (item: T) => Promise<Buffer>) => {
        const out: Buffer[] = [];
        for (const item of items) out.push(await fn(item));
        return out;
      };
  return at(icons, async (icon) => {
    if (!icon.ico) return draw(icon.size, icon);
    const sizes = icon.ico;
    const pngs = await at(sizes, (size) => draw(size, icon));
    return packIco(sizes.map((size, n) => ({ size, png: pngs[n] })));
  });
}

/** An ICO file of square PNG images of at most 256 pixels: a header, one directory entry for each, then the images. */
function packIco(images: ReadonlyArray<{ size: number; png: Buffer }>): Buffer {
  const directory = Buffer.alloc(6 + 16 * images.length);
  directory.writeUInt16LE(1, 2); // an icon, not a cursor
  directory.writeUInt16LE(images.length, 4);
  let offset = directory.length;
  images.forEach(({ size, png }, n) => {
    const at = 6 + 16 * n;
    // A side of 256 is written as 0.
    directory.writeUInt8(size % 256, at);
    directory.writeUInt8(size % 256, at + 1);
    directory.writeUInt16LE(1, at + 4); // colour planes
    directory.writeUInt16LE(32, at + 6); // bits per pixel
    directory.writeUInt32LE(png.length, at + 8);
    directory.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([directory, ...images.map((i) => i.png)]);
}

/**
 * A library image's bytes, read here at `path`: only a regular file, never through a link, and nothing implausibly
 * large. A file that changes while it is read is read again (readLibraryFile): bytes read meanwhile are no picture's.
 * `stamp` is the path as it was looked at, as the main process looks at it. Null when it could not be read.
 */
async function readLibraryPicture(path: string, tally?: Tally): Promise<{ buf: Buffer; stamp: string } | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const looked = await fs.lstat(path, { bigint: true }).catch(() => null);
    if (!looked?.isFile() || looked.size > BigInt(MAX_LIBRARY_FILE)) return null;
    const read = await readLibraryFile(path, looked, (n) => tally && (tally.readBytes += n));
    if (read === null) return null;
    if (read !== 'changed') return { buf: read, stamp: stampOf(looked) };
  }
  return null;
}

/**
 * A library image's file read here, so the editor's main process never holds it (#1046): what Assets asks about the
 * picture it shows, its private metadata and credits, and with `ask.plan` its web-sized copy, made as libraryWebCopyPlan
 * makes one (assets.ts), when its bytes are the picture the library recorded and no copy of them has been weighed yet.
 * Only a regular file is read, never through a link, and nothing implausibly large.
 */
async function lookAtLibraryImage(
  m: VariantRequest & { path: string; library: NonNullable<VariantRequest['library']> },
  post?: (early: VariantReply) => void,
  tally?: Tally
): Promise<{ library?: LibraryReply; web?: { data: Uint8Array; mime: 'image/jpeg' | 'image/png'; width: number; height: number } }> {
  const { path, mime, library: ask } = m;
  const read = await readLibraryPicture(path, tally);
  if (!read) return {};
  const { buf, stamp } = read;
  const hash = createHash('sha256').update(buf).digest('hex');
  const cleaned = cleanPhoto(buf);
  const info = mime === 'image/jpeg' || mime === 'image/png' ? imageInfo(buf, mime) : null;
  // libraryWebCopyPlan's checks, in its order.
  const checked =
    !!info && !(mime === 'image/png' && isAnimatedPng(buf)) && !imageProblem(buf, mime) && info.width * info.height <= MAX_VARIANT_PIXELS;
  const found: LibraryReply = {
    hash,
    bytes: buf.length,
    stamp,
    metadata: cleaned && { location: cleaned.location, device: cleaned.device },
    ...(cleaned ? { credits: cleaned.credits } : {}),
    checked
  };
  if (!ask.plan || !checked || hash !== ask.expect || ask.known.includes(hash)) return { library: found };
  // What the file says goes ahead of its copy, which takes a decode and an encode.
  post?.({ id: m.id, ok: true, early: true, variants: [], library: found });
  try {
    if (!(await isReadable(buf, mime, tally))) return { library: { ...found, unreadable: true } };
    const web = await renderWebCopy(buf, m.maxEdge, tally);
    return { library: found, web: { ...web, data: new Uint8Array(web.data.buffer, web.data.byteOffset, web.data.byteLength) } };
  } catch {
    // The copy failing is no reason to lose what the file says.
    return { library: found };
  }
}

/**
 * What the media worker does with one request; the worker process only carries messages to and from it. With `stats`
 * asked for, the reply says what the request cost (MediaStats).
 */
export async function handleVariantRequest(m: VariantRequest, post?: (early: VariantReply) => void): Promise<VariantReply> {
  if (!m.stats) return handle(m, undefined, post);
  const tally = newTally();
  const start = performance.now();
  const cpu = process.cpuUsage();
  const reply = await handle(m, tally, post);
  const used = process.cpuUsage();
  const ms = (u: NodeJS.CpuUsage) => (u.user + u.system) / 1000;
  const stats = {
    pid: process.pid,
    ms: performance.now() - start,
    cpuMs: ms(used) - ms(cpu),
    cpuStartMs: ms(cpu),
    cpuEndMs: ms(used),
    peakRss: process.resourceUsage().maxRSS * 1024,
    ...tally
  };
  return { ...reply, stats };
}

async function handle(m: VariantRequest, tally?: Tally, post?: (early: VariantReply) => void): Promise<VariantReply> {
  try {
    const checked = await handleFileCheck(m);
    if (checked) return checked;
    if (m.kind === 'library' && m.path && m.library)
      return { id: m.id, ok: true, variants: [], ...(await lookAtLibraryImage({ ...m, path: m.path, library: m.library }, post, tally)) };
    if (m.kind === 'web' && m.path) {
      // A converted photo's lossless intermediate, a TIFF the size of its pixels, is decoded from its file: never held
      // whole here as well as by the decoder.
      if (tally) tally.readBytes += (await stat(m.path)).size;
      if (!(await isReadable(m.path, 'image/tiff', tally)))
        return { id: m.id, ok: false, error: 'The picture could not be decoded.', unreadable: true };
      const web = await renderWebCopy(m.path, m.maxEdge, tally);
      return {
        id: m.id,
        ok: true,
        variants: [],
        web: { ...web, data: new Uint8Array(web.data.buffer, web.data.byteOffset, web.data.byteLength) }
      };
    }
    if (m.kind === 'model' && m.path) {
      // The library file is read here, never by the editor's main process. It may have been replaced outside the app
      // since it was imported, whatever its record says, so its bytes must be the picture its type names before
      // anything decodes them; an SVG is cleaned as it is drawn. Whatever stops the copy after the read is the picture's.
      // The folder the file is in is the project's own before and after it is read: never one put in its place meanwhile.
      const inFolder = async () => !!m.folder && (await fs.realpath(dirname(m.path!)).catch(() => null)) === m.folder;
      const read = (await inFolder()) ? await readLibraryPicture(m.path, tally) : null;
      if (!read || !(await inFolder())) return { id: m.id, ok: false, error: 'The picture’s file could not be read.' };
      // Another picture in its file is not the one the library's copies and the record show: never described for it.
      if (createHash('sha256').update(read.buf).digest('hex') !== m.hash)
        return { id: m.id, ok: false, error: 'The picture’s file has changed since it was added.', changed: true };
      const unreadable = { id: m.id, ok: false as const, error: 'The picture could not be decoded.', unreadable: true };
      if (m.mime !== 'image/svg+xml' && imageProblem(read.buf, m.mime)) return unreadable;
      const copy = await smallModelCopy(read.buf, m.mime).catch(() => null);
      if (!copy) return unreadable;
      return {
        id: m.id,
        ok: true,
        variants: [],
        model: { ...copy, data: new Uint8Array(copy.data.buffer, copy.data.byteOffset, copy.data.byteLength) }
      };
    }
    if (m.kind === 'editorial') {
      // A stranger's picture: only ever from the bytes sent, never a file named by path. A refusal is the picture's.
      const r = await sanitizeContributorPicture(Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength), m.mime);
      if (!r.ok) return { id: m.id, ok: false, error: r.reason, unreadable: true };
      const p = r.picture;
      return {
        id: m.id,
        ok: true,
        variants: [],
        editorial: { ...p, data: new Uint8Array(p.data.buffer, p.data.byteOffset, p.data.byteLength) }
      };
    }
    const buf = m.path ? await readFile(m.path) : Buffer.from(m.data.buffer, m.data.byteOffset, m.data.byteLength);
    if (tally && m.path) tally.readBytes += buf.length;
    if (m.kind === 'opaque') return { id: m.id, ok: true, variants: [], opaque: await isOpaque(buf, tally) };
    if (m.kind === 'cover') {
      // A cover from a theme release or the catalogue, checked against its digest before it was sent: anything that stops
      // its copy (a picture too large, or one the decoder refuses) is the picture's.
      const copy = await renderCoverCopy(buf, tally).catch(() => null);
      if (!copy) return { id: m.id, ok: false, error: 'The cover could not be made into a small copy.', unreadable: true };
      return {
        id: m.id,
        ok: true,
        variants: [],
        cover: { ...copy, data: new Uint8Array(copy.data.buffer, copy.data.byteOffset, copy.data.byteLength) }
      };
    }
    if (m.kind === 'edit' && m.edit) {
      // A picture the decoder refuses is said to be unreadable; anything failing after that (a crop outside it) is the edit's.
      if (!(await isReadable(buf, m.mime, tally)))
        return { id: m.id, ok: false, error: 'The picture could not be decoded.', unreadable: true };
      const made = await renderEdit(buf, m.mime, m.edit, tally);
      return {
        id: m.id,
        ok: true,
        variants: [],
        edited: { ...made, data: new Uint8Array(made.data.buffer, made.data.byteOffset, made.data.byteLength) }
      };
    }
    if (m.kind === 'convert' && m.target) {
      // What the bytes alone say first; then a picture the decoder refuses is said to be unreadable, and anything failing
      // after that (one with several pages, the encoder) is the conversion's.
      const refused = convertRefusal(buf, m.mime, m.target);
      if (refused) return { id: m.id, ok: false, error: refused };
      if (!(await isReadable(buf, m.mime, tally)))
        return { id: m.id, ok: false, error: 'The picture could not be decoded.', unreadable: true };
      const made = await renderConvert(buf, m.mime, m.target, tally);
      return {
        id: m.id,
        ok: true,
        variants: [],
        converted: { ...made, data: new Uint8Array(made.data.buffer, made.data.byteOffset, made.data.byteLength) }
      };
    }
    if (m.kind === 'icons') {
      // Whatever stops the drawing here (a picture the decoder refuses, or too many pixels to decode) is the picture's
      // doing, and would be the same every time: the icons are then made from the monogram instead.
      const unreadable = (e?: unknown) => ({
        id: m.id,
        ok: false as const,
        error: e ? (e as Error).message : 'The picture could not be decoded.',
        unreadable: true
      });
      // An SVG is cleaned before anything decodes it, so it is checked as it is drawn.
      if (!(m.untrusted && m.mime === 'image/svg+xml') && !(await isReadable(buf, m.mime))) return unreadable();
      const icons = await renderSiteIcons(buf, m.mime, m.icons ?? [], { untrusted: m.untrusted }).catch((e: unknown) => e as Error);
      if (icons instanceof Error) return unreadable(icons);
      return { id: m.id, ok: true, variants: [], icons: icons.map((d) => new Uint8Array(d.buffer, d.byteOffset, d.byteLength)) };
    }
    if (m.kind === 'web') {
      // A picture the decoder refuses is said to be unreadable; anything failing after that is the copy failing.
      if (!(await isReadable(buf, m.mime, tally)))
        return { id: m.id, ok: false, error: 'The picture could not be decoded.', unreadable: true };
      const web = await renderWebCopy(buf, m.maxEdge, tally);
      return {
        id: m.id,
        ok: true,
        variants: [],
        web: {
          ...web,
          data: new Uint8Array(web.data.buffer, web.data.byteOffset, web.data.byteLength),
          // Read here, where a packet made to be slow to filter ends with the request's time limit, not the editor.
          ...(m.mime === 'image/tiff' ? { credits: tiffCredits(buf) } : {})
        }
      };
    }
    if (m.check && !(await isReadable(buf, m.mime, tally)))
      return { id: m.id, ok: false, error: 'The picture could not be decoded.', unreadable: true };
    const variants = await renderVariants(buf, m.mime, m.width, m.targets, tally);
    return {
      id: m.id,
      ok: true,
      variants: variants.map((v) => ({
        width: v.width,
        mime: v.mime,
        data: new Uint8Array(v.data.buffer, v.data.byteOffset, v.data.byteLength)
      }))
    };
  } catch (e) {
    return { id: m.id, ok: false, error: (e as Error).message };
  }
}
