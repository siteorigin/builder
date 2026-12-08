/**
 * What a website export does to each photo, video, recording and built file it cleans of private metadata (#4284):
 * export.ts's variantCredits, cleanWebsitePhotos, cleanWebsiteMedia and cleanBuiltSite, file by file, pure over the
 * file's bytes. In the app it runs on the main process's task threads (thread-tasks/export-clean.ts); where they would
 * not take a file, on the main process. Reading each file, and writing back what comes out of it, stay with export.ts.
 *
 * Imports only by relative path and nothing of Electron, so it loads in a task thread.
 */
import { cleanMedia } from './project/media-metadata';
import { addCredits, cleanPhoto, hasCredits, sniffImageType, type PhotoCredits } from './project/photo-metadata';
import { dedicatedBytes } from './thread-protocol';

/** One file's work: its bytes, and what is done with them. */
export type ExportCleanInput =
  /** The credits a library photo gives its responsive copies (variantCredits). */
  | { kind: 'credits'; bytes: Uint8Array }
  /** A staged photo, cleaned, with `credits` (its original's) added to a responsive copy (cleanWebsitePhotos). */
  | { kind: 'photo'; bytes: Uint8Array; credits: PhotoCredits | null }
  /**
   * A staged video or recording, cleaned (cleanWebsiteMedia). Its bytes come back even when nothing in them changed,
   * moved rather than copied, for the precompressed copies beside it to be checked against.
   */
  | { kind: 'media'; bytes: Uint8Array }
  /**
   * A file of a finished build (cleanBuiltSite): a raster image, by its name or first bytes; a video or recording, by
   * its name or first bytes; or a file that can carry them inline as data: URLs (`host`), whose first bytes say whether
   * it is a picture too. With `report`, its cleaned bytes never come back: the file is only named as one to rewrite.
   */
  | { kind: 'built'; bytes: Uint8Array; raster: boolean; media: boolean; host: boolean; report: boolean };

export type ExportCleanOutput =
  /** Null when the photo cannot be read, or gives no credits. */
  | { kind: 'credits'; credits: PhotoCredits | null }
  /** `data`, when the file is to be written: cleaned, or given credits. Null when it is right as it is. */
  | { kind: 'photo'; ok: true; location: boolean; data: Uint8Array | null }
  | { kind: 'photo'; ok: false }
  /** `data`: the cleaned bytes, the very bytes it was given when nothing in them changed. */
  | { kind: 'media'; ok: true; location: boolean; changed: boolean; data: Uint8Array }
  | { kind: 'media'; ok: false }
  /**
   * `failed`: the file is a picture, video or recording that could not be read or cleaned; `inlineFailed`: a data: URL
   * in it could not be. `rewrites`: how many times the pass changed it (its raster or media bytes, then its inline
   * ones), and `data` its bytes after the last, unless `report` asked for none.
   */
  | { kind: 'built'; failed: boolean; inlineFailed: boolean; rewrites: number; data: Uint8Array | null };

/** The views an output moves back to the main process rather than copying. */
export interface ExportCleanResult {
  value: ExportCleanOutput;
  transfer: Uint8Array[];
}

/** `view` as a Buffer over the same memory: what arrives from another thread is a plain Uint8Array. */
export const asBuffer = (view: Uint8Array): Buffer =>
  Buffer.isBuffer(view) ? view : Buffer.from(view.buffer, view.byteOffset, view.byteLength);

/**
 * `view`'s bytes in a buffer of their own, as a Buffer. A credit can be a slice of the whole photo it was read from;
 * sent to a thread, a slice copies all of the buffer it is a view of.
 */
const own = (view: Uint8Array): Buffer => asBuffer(dedicatedBytes(view));

/** `credits` with every block in a buffer of its own, as Buffers: cheap to send to a thread, whatever they came from. */
export function ownCredits(credits: PhotoCredits): PhotoCredits {
  const out: PhotoCredits = {};
  if (credits.tiff) out.tiff = own(credits.tiff);
  if (credits.xmp) out.xmp = own(credits.xmp);
  if (credits.iptc) out.iptc = own(credits.iptc);
  if (credits.text) out.text = credits.text.map(own);
  return out;
}

/** Every block of `credits`, to move with them. */
const creditViews = (credits: PhotoCredits): Uint8Array[] =>
  [credits.tiff, credits.xmp, credits.iptc, ...(credits.text ?? [])].filter((v): v is Buffer => !!v);

/** A file built to carry an image inline, as a data: URL. */
export const INLINE_HOST = /\.(html?|css|[cm]?js|json|svg|xml|webmanifest)$/i;

/** How every data: URL the inline pass looks at starts. */
const INLINE_CANDIDATE = /data(?::|&#0*58;|&#x0*3a;|&colon;)(?:image|video|audio)/i;

/**
 * Whether a built file's bytes may hold an image, video or recording inline: a quick look, so a page or script without
 * one is never sent to a task thread at all.
 */
export const mayHoldInline = (bytes: Buffer): boolean => INLINE_CANDIDATE.test(bytes.toString('latin1'));

/**
 * A raster data: URL, with its colon and slash also accepted as HTML character references. It ends at the first
 * character a URL cannot hold; what follows it is captured too when it is more of the payload after a line break,
 * which a browser joins up, so base64 broken over lines stops the export rather than being half rewritten.
 */
const INLINE_IMAGE =
  /data(?::|&#0*58;|&#x0*3a;|&colon;)image(?:\/|&#0*47;|&#x0*2f;|&sol;)(jpeg|jpg|png|webp|gif|avif|heic|heif|tiff?)([^,"'()\s]*),[\t\n\r ]*([A-Za-z0-9+/=%._~!$&*:;@-]+)([\t\n\r ]+[A-Za-z0-9+/=%])?/gi;

/** A video or recording data: URL of a kind cleanMedia reads, matched as INLINE_IMAGE is. */
const INLINE_MEDIA =
  /data(?::|&#0*58;|&#x0*3a;|&colon;)(video|audio)(?:\/|&#0*47;|&#x0*2f;|&sol;)(mp4|x-m4v|m4a|x-m4a|quicktime|webm|mpeg|mp3|ogg|opus|wav|wave|x-wav|vnd\.wave)([^,"'()\s]*),[\t\n\r ]*([A-Za-z0-9+/=%._~!$&*:;@-]+)([\t\n\r ]+[A-Za-z0-9+/=%])?/gi;

/** The bytes of a data: URL's payload: percent-decoded, then base64-decoded when it says so. */
function inlineBytes(params: string, payload: string): Buffer {
  const raw = Buffer.from(
    payload.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))),
    'latin1'
  );
  return /;base64$/i.test(params) ? Buffer.from(raw.toString('latin1'), 'base64') : raw;
}

/**
 * `bytes` with every image, video and recording held inline as a data: URL cleaned, and written back as base64: null
 * when nothing in them changes, `bad` when one of them could not be read or cleaned (and then nothing is changed).
 */
function cleanInline(bytes: Buffer): { bad: true } | { bad: false; data: Buffer | null } {
  const text = bytes.toString('latin1');
  if (!INLINE_CANDIDATE.test(text)) return { bad: false, data: null };
  let bad = false;
  const cleaned = text
    .replace(INLINE_IMAGE, (match, type: string, params: string, payload: string, more?: string) => {
      const r = more ? null : cleanPhoto(inlineBytes(params, payload));
      if (!r) {
        bad = true;
        return match;
      }
      return r.changed ? `data:image/${type.toLowerCase()};base64,${r.data.toString('base64')}` : match;
    })
    .replace(INLINE_MEDIA, (match, kind: string, type: string, params: string, payload: string, more?: string) => {
      const r = more ? null : cleanMedia(inlineBytes(params, payload));
      if (!r) {
        bad = true;
        return match;
      }
      return r.changed ? `data:${kind.toLowerCase()}/${type.toLowerCase()};base64,${r.data.toString('base64')}` : match;
    });
  if (bad) return { bad: true };
  return { bad: false, data: cleaned === text ? null : Buffer.from(cleaned, 'latin1') };
}

/** `data` to move back, in a buffer of its own; none when there is nothing to send. */
const moving = (data: Buffer | null): { data: Uint8Array | null; transfer: Uint8Array[] } => {
  if (!data) return { data: null, transfer: [] };
  const view = dedicatedBytes(data);
  return { data: view, transfer: [view] };
};

/** One file's work: what export.ts does to its bytes, on whichever thread it runs. */
export function exportCleanWork(input: ExportCleanInput): ExportCleanResult {
  const bytes = asBuffer(input.bytes);
  switch (input.kind) {
    case 'credits': {
      const r = cleanPhoto(bytes);
      if (!r || !hasCredits(r.credits)) return { value: { kind: 'credits', credits: null }, transfer: [] };
      const credits = ownCredits(r.credits);
      return { value: { kind: 'credits', credits }, transfer: creditViews(credits) };
    }
    case 'photo': {
      const r = cleanPhoto(bytes);
      if (!r) return { value: { kind: 'photo', ok: false }, transfer: [] };
      const data = input.credits ? addCredits(r.data, creditsAsBuffers(input.credits)) : r.data;
      const out = moving(data === bytes ? null : data);
      return { value: { kind: 'photo', ok: true, location: r.location, data: out.data }, transfer: out.transfer };
    }
    case 'media': {
      const r = cleanMedia(bytes);
      if (!r) return { value: { kind: 'media', ok: false }, transfer: [] };
      const data = dedicatedBytes(r.data);
      return { value: { kind: 'media', ok: true, location: r.location, changed: r.changed, data }, transfer: [data] };
    }
    case 'built':
      return builtWork(bytes, input);
  }
}

/** Credits as they arrive from another thread, with Buffers' methods again. */
export function creditsAsBuffers(credits: PhotoCredits): PhotoCredits {
  const out: PhotoCredits = {};
  if (credits.tiff) out.tiff = asBuffer(credits.tiff);
  if (credits.xmp) out.xmp = asBuffer(credits.xmp);
  if (credits.iptc) out.iptc = asBuffer(credits.iptc);
  if (credits.text) out.text = credits.text.map(asBuffer);
  return out;
}

/** cleanBuiltSite's work on a file it has read whole. */
function builtWork(bytes: Buffer, input: Extract<ExportCleanInput, { kind: 'built' }>): ExportCleanResult {
  let data = bytes;
  let failed = false;
  let inlineFailed = false;
  let rewrites = 0;
  const done = (): ExportCleanResult => {
    const out = moving(rewrites && !input.report ? data : null);
    return { value: { kind: 'built', failed, inlineFailed, rewrites, data: out.data }, transfer: out.transfer };
  };
  const picture = !!sniffImageType(bytes.subarray(0, 64));
  // A file that can hold one inline is a picture if its first bytes say so, whatever its name.
  let raster = input.host ? picture : input.raster;
  if (input.media) {
    // A picture under a video's name is cleaned as a picture.
    if (picture) raster = true;
    else {
      const r = cleanMedia(data);
      if (!r) failed = true;
      else if (r.changed) {
        data = r.data;
        rewrites++;
      }
      return done();
    }
  }
  if (raster) {
    const r = cleanPhoto(data);
    if (!r) failed = true;
    else if (r.changed) {
      data = r.data;
      rewrites++;
    }
  }
  if (input.host) {
    const r = cleanInline(data);
    if (r.bad) inlineFailed = true;
    else if (r.data) {
      data = r.data;
      rewrites++;
    }
  }
  return done();
}
