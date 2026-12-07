/**
 * Keeping private metadata out of the videos and recordings a website publishes (#2197): where a clip was recorded
 * (GPS coordinates, place names), the phone, camera or software that recorded it, and its owner's account. Phones
 * write these into MP4 and M4A files as a matter of course; field recorders write them into WAV files.
 *
 * What a player needs is never touched: the sound and pictures, their timing and codec settings, rotation and
 * colour. Credit and rights statements (artist, author, composer, copyright) stay. Titles, comments and cover art go:
 * a recording app may title a recording after where it was made, and a browser shows none of them.
 *
 * Container files (MP4, M4A, WebM, Ogg) are cleaned in place, so no offset that points into the file moves: a removed
 * box or element becomes padding of the same length, with its bytes zeroed. MP3 tags and WAV chunks are rebuilt,
 * since nothing in those files points at them. Pure functions over bytes, so they are tested without Electron.
 */
import { mp3Frame } from './audio';
import { sniffImageType, xmpInPlace } from './photo-metadata';

export interface MediaMetadata {
  /** The file recorded where it was made: GPS coordinates or a place. */
  location: boolean;
  /** The file named the device, software or account that made it. */
  device: boolean;
}

export interface CleanedMedia extends MediaMetadata {
  /** The bytes to publish. The input buffer itself when there was nothing to remove. */
  data: Buffer;
  /** Whether anything was removed. */
  changed: boolean;
}

export type MediaType = 'iso' | 'mp3' | 'webm' | 'ogg' | 'wav';

/** File names that promise a video or a recording, whatever their bytes turn out to be. */
export const MEDIA_NAME = /\.(mp4|m4v|m4a|mov|webm|mp3|ogg|oga|opus|wav)$/i;

/**
 * The kind of media file going by its first bytes, or null. Only signatures nothing else starts with are taken; an MP3
 * without a tag (which starts with a frame header) is known by its name instead.
 */
export function sniffMediaType(head: Buffer): MediaType | null {
  if (head.length >= 12 && head.toString('latin1', 4, 8) === 'ftyp') return sniffImageType(head) ? null : 'iso';
  if (head.length >= 10 && head.toString('latin1', 0, 3) === 'ID3') return 'mp3';
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return 'webm';
  if (head.length >= 27 && head.toString('latin1', 0, 4) === 'OggS') return 'ogg';
  if (head.length >= 12 && head.toString('latin1', 0, 4) === 'RIFF' && head.toString('latin1', 8, 12) === 'WAVE') return 'wav';
  return null;
}

/**
 * A copy of the video or recording without location, device and account metadata, or null when the file is not one
 * this understands or its structure cannot be followed safely. Null never means "nothing to remove": the caller must
 * not publish the file as it is on the strength of it. The input buffer is never changed.
 */
export function cleanMedia(buf: Buffer): CleanedMedia | null {
  try {
    const r = cleanByType(buf);
    if (!r) return null;
    if (r.data.equals(buf)) return { ...r, data: buf, changed: false };
    return { ...r, changed: true };
  } catch {
    return null;
  }
}

function cleanByType(buf: Buffer): Omit<CleanedMedia, 'changed'> | null {
  switch (sniffMediaType(buf) ?? (mpegSync(buf, 0) ? 'mp3' : null)) {
    case 'iso':
      return cleanIso(buf);
    case 'mp3':
      return cleanMp3(buf);
    case 'webm':
      return cleanWebm(buf);
    case 'ogg':
      return cleanOgg(buf);
    case 'wav':
      return cleanWav(buf);
    default:
      return null;
  }
}

/** What private metadata a video or recording carries; null when it cannot be read. */
export function mediaMetadata(buf: Buffer): MediaMetadata | null {
  const r = cleanMedia(buf);
  return r && { location: r.location, device: r.device };
}

const none = (): MediaMetadata => ({ location: false, device: false });
type Range = [number, number];

/** Whether any range of `a` overlaps any of `b`. */
function overlaps(a: Range[], b: Range[]): boolean {
  const x = [...a].sort((p, q) => p[0] - q[0]);
  const y = [...b].sort((p, q) => p[0] - q[0]);
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i][0] < y[j][1] && y[j][0] < x[i][1]) return true;
    if (x[i][1] <= y[j][1]) i++;
    else j++;
  }
  return false;
}

// ---------------------------------------------------------------------------
// ISO base media (MP4, M4A, MOV)
// ---------------------------------------------------------------------------

interface Box {
  type: string;
  /** Where the box's header starts. */
  at: number;
  /** Where its contents start, past the size and type (and a 64-bit size). */
  body: number;
  end: number;
}

/**
 * The boxes between `start` and `end`. Only a top-level box may run to the end of the file (size 0), and only a
 * user-data list may end in up to seven zero bytes, as QuickTime ends one.
 */
function isoBoxes(buf: Buffer, start: number, end: number, opts: { top?: boolean; tail?: boolean } = {}): Box[] {
  const out: Box[] = [];
  let p = start;
  while (p < end) {
    if (p + 8 > end) {
      if (opts.tail && buf.subarray(p, end).every((b) => b === 0)) break;
      throw new Error('truncated box');
    }
    let size = buf.readUInt32BE(p);
    let body = p + 8;
    if (size === 1) {
      if (p + 16 > end) throw new Error('truncated box');
      size = Number(buf.readBigUInt64BE(p + 8));
      body = p + 16;
    } else if (size === 0) {
      if (!opts.top) throw new Error('bad box');
      size = end - p;
    }
    if (size < body - p || p + size > end) throw new Error('bad box');
    out.push({ type: buf.toString('latin1', p + 4, p + 8), at: p, body, end: p + size });
    p += size;
  }
  return out;
}

const child = (buf: Buffer, box: Box, type: string, skip = 0) => isoBoxes(buf, box.body + skip, box.end).find((b) => b.type === type);

/** The registered UUID of an XMP box. */
const XMP_UUID = Buffer.from('be7acfcb97a942e89c71999491e3afac', 'hex');
/** Top-level boxes a player reads, kept as they are. */
const ISO_TOP = new Set(['ftyp', 'mdat', 'mfra', 'styp', 'sidx', 'ssix', 'pdin', 'prft']);
/** Children of moov, trak and mdia that playback reads, kept as they are. Descriptive boxes are handled apart. */
const MOOV_KEEP = new Set(['mvhd', 'mvex', 'iods', 'pssh']);
const TRAK_KEEP = new Set(['tkhd', 'edts', 'tref', 'tapt', 'clip', 'matt', 'load', 'imap', 'txas', 'kmat']);
const MDIA_KEEP = new Set(['mdhd', 'minf', 'elng']);
/** Children of a kept track's sample table: where its samples are and how they decode. */
const STBL_KEEP = new Set([
  'stsd',
  'stts',
  'ctts',
  'cslg',
  'stsc',
  'stsz',
  'stz2',
  'stco',
  'co64',
  'stss',
  'stps',
  'stsh',
  'sdtp',
  'stdp',
  'padb',
  'sbgp',
  'sgpd',
  'subs',
  'saiz',
  'saio'
]);
/** Children of a movie fragment and its track fragments that say where its samples are and how they play. */
const MOOF_KEEP = new Set(['mfhd', 'traf', 'tfhd', 'tfdt', 'trun', 'sbgp', 'sgpd', 'subs', 'saiz', 'saio', 'senc', 'sdtp']);
/** What makes a metadata box describe items at places in the media data, which removing the box would leave behind. */
const ITEM_BOXES = new Set(['iloc', 'iinf', 'idat', 'pitm', 'iref']);
/** Tracks that hold the pictures and sound. Any other track (timed metadata, telemetry, text, timecode) is removed. */
const PLAYED_TRACKS = new Set(['vide', 'soun']);
/** Removed tracks that may hold where the clip was recorded: timed metadata, camera motion and text (a drone's GPS). */
const LOCATED_TRACKS = new Set(['meta', 'camm', 'text', 'sbtl', 'subt']);
/** User data and iTunes-style list items that credit the work or state its rights. */
const CREDIT_ATOMS = new Set(['cprt', '\xa9cpy', '\xa9ART', 'aART', '\xa9aut', '\xa9wrt', '\xa9com', '\xa9dir', '\xa9prd', 'auth', 'perf']);
const LOCATION_ATOMS = new Set(['\xa9xyz', 'loci', '\xa9loc']);
const DEVICE_ATOMS = new Set(['\xa9mak', '\xa9mod', '\xa9swr', '\xa9too', '\xa9enc', 'apID', 'ownr', 'manu', 'modl', 'smta', 'SDLN']);

/**
 * MP4, M4A and QuickTime files, cleaned in place. Descriptive boxes (user data, metadata, XMP, vendor boxes) are
 * filtered, and what they lose becomes a 'free' box of the same size with its bytes zeroed. Tracks other than video and
 * sound are removed the same way, and the bytes their samples occupy are zeroed: a phone's or action camera's GPS
 * track lives there. Before anything is written, every sample of the kept tracks is located, and a file where a kept
 * sample lies in anything to be rewritten is refused rather than guessed at.
 */
function cleanIso(buf: Buffer): Omit<CleanedMedia, 'changed'> | null {
  const found = none();
  const out = Buffer.from(buf);
  const writes: Range[] = [];
  const free = (b: Box) => {
    out.write('free', b.at + 4, 'latin1');
    out.fill(0, b.body, b.end);
    writes.push([b.at, b.end]);
  };
  const zero = (start: number, end: number) => {
    if (end <= start || buf.subarray(start, end).every((x) => x === 0)) return;
    out.fill(0, start, end);
    writes.push([start, end]);
  };
  const top = isoBoxes(buf, 0, buf.length, { top: true });
  if (top[0]?.type !== 'ftyp' || top.filter((b) => b.type === 'moov').length !== 1) return null;
  const fragmented = top.some((b) => b.type === 'moof');
  const mdats = top.filter((b) => b.type === 'mdat');

  // An XMP packet, rebuilt in place from its credits; any other vendor box is removed.
  const uuid = (b: Box) => {
    if (b.body + 16 > b.end) return free(b);
    if (!buf.subarray(b.body, b.body + 16).equals(XMP_UUID)) return free(b);
    xmp(b.body + 16, b.end);
  };
  const xmp = (start: number, end: number) => {
    const r = xmpInPlace(buf.subarray(start, end));
    found.location ||= r.location;
    found.device ||= r.device;
    if (!r.data.equals(buf.subarray(start, end))) {
      r.data.copy(out, start);
      writes.push([start, end]);
    }
  };
  const note = (type: string) => {
    if (LOCATION_ATOMS.has(type)) found.location = true;
    if (DEVICE_ATOMS.has(type)) found.device = true;
  };
  const userData = (udta: Box) => {
    for (const c of isoBoxes(buf, udta.body, udta.end, { tail: true })) {
      if (CREDIT_ATOMS.has(c.type)) continue;
      if (c.type === 'meta') meta(c);
      else if (c.type === 'uuid') uuid(c);
      else if (c.type === 'XMP_') xmp(c.body, c.end);
      else if (c.type === 'free' || c.type === 'skip') zero(c.body, c.end);
      else {
        note(c.type);
        free(c);
      }
    }
  };
  // A metadata box. iTunes-style lists ('mdir') keep their credit items; any other kind (Apple's keyed metadata,
  // where a phone puts its location, make and model, or an ID3 block) is removed whole.
  const meta = (m: Box) => {
    // QuickTime's has no version and flags before its children, the ISO form does.
    const skip = m.body + 8 <= m.end && buf.toString('latin1', m.body + 4, m.body + 8) === 'hdlr' ? 0 : 4;
    const children = isoBoxes(buf, m.body + skip, m.end, { tail: true });
    // Items at places in the media data would stay behind when the box goes: the file is refused, wherever it is.
    if (children.some((c) => ITEM_BOXES.has(c.type))) throw new Error('item metadata');
    const hdlr = children.find((c) => c.type === 'hdlr');
    const handler = hdlr && hdlr.body + 12 <= hdlr.end ? buf.toString('latin1', hdlr.body + 8, hdlr.body + 12) : '';
    if (handler !== 'mdir') {
      const text = buf.toString('latin1', m.body, m.end);
      if (/location|\xa9xyz|ISO6709/i.test(text)) found.location = true;
      if (/\.(make|model|software)\b|\xa9(mak|mod|swr)/.test(text)) found.device = true;
      return free(m);
    }
    for (const c of children) {
      if (c.type === 'hdlr') handlerName(c);
      else if (c.type === 'ilst') list(c);
      else if (c.type === 'free' || c.type === 'skip') zero(c.body, c.end);
      else free(c);
    }
  };
  const list = (ilst: Box) => {
    for (const item of isoBoxes(buf, ilst.body, ilst.end, { tail: true })) {
      if (CREDIT_ATOMS.has(item.type)) continue;
      // Gapless playback of AAC: the encoder's delay and padding, as numbers and nothing else.
      if (item.type === '----') {
        const parts = isoBoxes(buf, item.body, item.end);
        const text = (type: string, from: number) => {
          const p = parts.find((x) => x.type === type);
          return p && p.body + from <= p.end ? buf.toString('latin1', p.body + from, p.end) : '';
        };
        const types = parts
          .map((x) => x.type)
          .sort()
          .join(' ');
        if (
          types === 'data mean name' &&
          text('mean', 4) === 'com.apple.iTunes' &&
          text('name', 4) === 'iTunSMPB' &&
          /^[ 0-9A-Fa-f]+$/.test(text('data', 8))
        )
          continue;
      }
      if (item.type === 'free' || item.type === 'skip') {
        zero(item.body, item.end);
        continue;
      }
      note(item.type);
      free(item);
    }
  };
  // The handler's name is free text.
  const handlerName = (hdlr: Box) => zero(Math.min(hdlr.body + 24, hdlr.end), hdlr.end);

  const moov = top.find((b) => b.type === 'moov')!;
  const tracks: Array<{ trak: Box; handler: string; played: boolean; samples: Range[] }> = [];
  // In a kept track's media information: the data handler's name, the paths of data references (the media is in this
  // file, so they name nothing it needs, but an editor may leave its own path there), and a video encoder's label,
  // which an encoder may fill with its user's name.
  const mediaInfo = (minf: Box, video: boolean) => {
    for (const m of isoBoxes(buf, minf.body, minf.end)) {
      if (m.type === 'hdlr') handlerName(m);
      else if (m.type === 'dinf') {
        const dref = child(buf, m, 'dref');
        if (!dref || dref.body + 8 > dref.end) continue;
        for (const entry of isoBoxes(buf, dref.body + 8, dref.end)) zero(Math.min(entry.body + 4, entry.end), entry.end);
      } else if (m.type === 'stbl') {
        for (const k of isoBoxes(buf, m.body, m.end)) {
          if (k.type !== 'stsd') {
            if (!STBL_KEEP.has(k.type)) free(k);
            continue;
          }
          if (k.body + 8 > k.end) continue;
          for (const entry of isoBoxes(buf, k.body + 8, k.end)) {
            if (video && entry.body + 74 <= entry.end) zero(entry.body + 42, entry.body + 74);
            sampleEntryBoxes(entry, video);
          }
        }
      }
    }
  };
  // A vendor's box among a sample entry's own (after its fixed fields), which a decoder never reads. Entries whose
  // layout this does not know are left as they are.
  const sampleEntryBoxes = (entry: Box, video: boolean) => {
    const version = entry.body + 10 <= entry.end ? buf.readUInt16BE(entry.body + 8) : 0;
    const from = entry.body + (video ? 78 : version === 1 ? 44 : version === 2 ? 64 : 28);
    let kids: Box[];
    try {
      kids = isoBoxes(buf, from, entry.end, { tail: true });
    } catch {
      return;
    }
    for (const b of kids) {
      if (b.type === 'uuid' || b.type === 'udta' || b.type === 'meta') free(b);
      // QuickTime sound keeps its decoder settings in a 'wave' box, which may hold a vendor's box too.
      else if (b.type === 'wave')
        for (const w of isoBoxes(buf, b.body, b.end, { tail: true }))
          if (w.type === 'uuid' || w.type === 'udta' || w.type === 'meta') free(w);
    }
  };
  // Whether a track holds metadata that places items in the media data, which removing the track would leave behind.
  const holdsItems = (trak: Box): boolean =>
    isoBoxes(buf, trak.body, trak.end).some((c) => {
      const metas =
        c.type === 'meta' ? [c] : c.type === 'udta' ? isoBoxes(buf, c.body, c.end, { tail: true }).filter((u) => u.type === 'meta') : [];
      return metas.some((m) => {
        const skip = m.body + 8 <= m.end && buf.toString('latin1', m.body + 4, m.body + 8) === 'hdlr' ? 0 : 4;
        return isoBoxes(buf, m.body + skip, m.end, { tail: true }).some((k) => ITEM_BOXES.has(k.type));
      });
    });
  for (const c of isoBoxes(buf, moov.body, moov.end)) {
    if (MOOV_KEEP.has(c.type)) continue;
    // A compressed movie holds its tracks inside: freeing it would leave nothing to play.
    if (c.type === 'cmov') return null;
    if (c.type === 'trak') {
      const mdia = child(buf, c, 'mdia');
      const hdlr = mdia && child(buf, mdia, 'hdlr');
      if (!mdia || !hdlr || hdlr.body + 12 > hdlr.end) return null;
      const handler = buf.toString('latin1', hdlr.body + 8, hdlr.body + 12);
      const samples = trackSamples(buf, mdia);
      if (!samples) return null;
      tracks.push({ trak: c, handler, played: PLAYED_TRACKS.has(handler), samples });
    } else if (c.type === 'udta') userData(c);
    else if (c.type === 'meta') meta(c);
    else if (c.type === 'uuid') uuid(c);
    else if (c.type === 'free' || c.type === 'skip') zero(c.body, c.end);
    else free(c);
  }
  if (!tracks.some((t) => t.played)) return null;
  for (const t of tracks) {
    if (!t.played) {
      // A removed track's samples in a fragmented file are found in its fragments, which are not followed here.
      if (fragmented) return null;
      // Its samples must lie in media data, never in a header.
      if (t.samples.some(([s, e]) => !mdats.some((m) => s >= m.body && e <= m.end)) || holdsItems(t.trak)) return null;
      if (LOCATED_TRACKS.has(t.handler)) found.location = true;
      free(t.trak);
      for (const [s, e] of t.samples) zero(s, e);
      continue;
    }
    for (const c of isoBoxes(buf, t.trak.body, t.trak.end)) {
      if (TRAK_KEEP.has(c.type)) continue;
      if (c.type === 'mdia') {
        for (const m of isoBoxes(buf, c.body, c.end)) {
          if (m.type === 'minf') mediaInfo(m, t.handler === 'vide');
          else if (MDIA_KEEP.has(m.type)) continue;
          else if (m.type === 'hdlr') handlerName(m);
          else if (m.type === 'udta') userData(m);
          else if (m.type === 'free' || m.type === 'skip') zero(m.body, m.end);
          else free(m);
        }
      } else if (c.type === 'udta') userData(c);
      else if (c.type === 'meta') meta(c);
      else if (c.type === 'uuid') uuid(c);
      else if (c.type === 'free' || c.type === 'skip') zero(c.body, c.end);
      else free(c);
    }
  }
  // A movie fragment keeps what says where its samples are; a vendor's or descriptive box in it goes.
  const fragment = (box: Box) => {
    for (const c of isoBoxes(buf, box.body, box.end)) {
      if (c.type === 'traf') fragment(c);
      else if (c.type === 'free' || c.type === 'skip') zero(c.body, c.end);
      else if (!MOOF_KEEP.has(c.type)) free(c);
    }
  };
  for (const b of top) {
    if (ISO_TOP.has(b.type) || b.type === 'moov') continue;
    if (b.type === 'moof') fragment(b);
    else if (b.type === 'free' || b.type === 'skip' || b.type === 'wide') zero(b.body, b.end);
    else if (b.type === 'uuid' && b.body + 16 <= b.end && buf.subarray(b.body, b.body + 16).equals(XMP_UUID)) xmp(b.body + 16, b.end);
    // An event message is timed metadata a player hands to the page: it may say anything.
    else if (b.type === 'emsg') free(b);
    else if (b.type === 'meta') meta(b);
    // A vendor's box after the media (a phone maker's trailer) may hold anything; in a fragmented file, where samples
    // are not located here, it may hold media.
    else if (fragmented) return null;
    else free(b);
  }
  // No kept sample may lie in anything rewritten.
  if (
    overlaps(
      tracks.filter((t) => t.played).flatMap((t) => t.samples),
      writes
    )
  )
    return null;
  return { ...found, data: out };
}

/**
 * Where a track's samples are, as byte ranges, from its sample table: one range per chunk. An empty list for a track
 * with no samples (a fragmented file's tracks have theirs in fragments). Null when the table cannot be followed.
 */
function trackSamples(buf: Buffer, mdia: Box): Range[] | null {
  const minf = child(buf, mdia, 'minf');
  const stbl = minf && child(buf, minf, 'stbl');
  if (!stbl) return null;
  const kids = isoBoxes(buf, stbl.body, stbl.end);
  const get = (type: string) => kids.find((k) => k.type === type);
  const howMany = (...types: string[]) => kids.filter((k) => types.includes(k.type)).length;
  // Exactly one of each table: with two, a player may read the one this does not.
  if (howMany('stsc') !== 1 || howMany('stco', 'co64') !== 1 || howMany('stsz', 'stz2') !== 1) return null;
  const stsc = get('stsc')!;
  const stco = (get('stco') ?? get('co64'))!;
  const stsz = get('stsz');
  const stz2 = get('stz2');
  // Sample sizes.
  let fixed = 0;
  let count: number;
  let sizeAt: (i: number) => number;
  if (stsz) {
    if (stsz.body + 12 > stsz.end) return null;
    fixed = buf.readUInt32BE(stsz.body + 4);
    count = buf.readUInt32BE(stsz.body + 8);
    if (fixed ? fixed * count > buf.length : stsz.body + 12 + count * 4 > stsz.end) return null;
    sizeAt = (i) => fixed || buf.readUInt32BE(stsz.body + 12 + i * 4);
  } else {
    const z = stz2!;
    if (z.body + 12 > z.end) return null;
    const bits = buf[z.body + 7];
    count = buf.readUInt32BE(z.body + 8);
    if (![4, 8, 16].includes(bits) || z.body + 12 + Math.ceil((count * bits) / 8) > z.end) return null;
    const base = z.body + 12;
    sizeAt = (i) =>
      bits === 16 ? buf.readUInt16BE(base + i * 2) : bits === 8 ? buf[base + i] : (buf[base + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15;
  }
  // Chunk offsets.
  const wide = stco.type === 'co64';
  if (stco.body + 8 > stco.end) return null;
  const chunks = buf.readUInt32BE(stco.body + 4);
  if (stco.body + 8 + chunks * (wide ? 8 : 4) > stco.end) return null;
  const offset = (i: number) => (wide ? Number(buf.readBigUInt64BE(stco.body + 8 + i * 8)) : buf.readUInt32BE(stco.body + 8 + i * 4));
  // Samples per chunk, as runs from a first chunk on.
  if (stsc.body + 8 > stsc.end) return null;
  const runs = buf.readUInt32BE(stsc.body + 4);
  if (stsc.body + 8 + runs * 12 > stsc.end || (!runs && (chunks || count))) return null;
  const out: Range[] = [];
  let sample = 0;
  for (let r = 0; r < runs; r++) {
    const first = buf.readUInt32BE(stsc.body + 8 + r * 12);
    const per = buf.readUInt32BE(stsc.body + 12 + r * 12);
    const next = r + 1 < runs ? buf.readUInt32BE(stsc.body + 8 + (r + 1) * 12) : chunks + 1;
    // Runs start at the first chunk and go up; every chunk holds samples.
    if ((r === 0 && first !== 1) || next <= first || next > chunks + 1 || per < 1) return null;
    for (let c = first; c < next; c++) {
      if (sample + per > count) return null;
      let size = fixed * per;
      if (!fixed) for (let k = 0; k < per; k++) size += sizeAt(sample + k);
      sample += per;
      const start = offset(c - 1);
      if (start + size > buf.length) return null;
      if (size) out.push([start, start + size]);
    }
  }
  if (sample !== count) return null;
  return out;
}

// ---------------------------------------------------------------------------
// MP3 (ID3 and APE tags)
// ---------------------------------------------------------------------------

/** Whether an MPEG audio frame header starts at `at`. */
function mpegSync(buf: Buffer, at: number): boolean {
  if (at + 4 > buf.length || buf[at] !== 0xff || (buf[at + 1] & 0xe0) !== 0xe0) return false;
  const layer = (buf[at + 1] >> 1) & 3;
  const bitrate = buf[at + 2] >> 4;
  return ((buf[at + 1] >> 3) & 3) !== 1 && layer !== 0 && bitrate !== 15 && ((buf[at + 2] >> 2) & 3) !== 3;
}

const syncsafe = (buf: Buffer, at: number) => (buf[at] << 21) | (buf[at + 1] << 14) | (buf[at + 2] << 7) | buf[at + 3];
const syncsafeBytes = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

/** ID3v2 frames that credit the work or state its rights, by tag version (2.2 has three-letter names). */
const ID3_KEEP = new Set([
  'TPE1',
  'TPE2',
  'TPE3',
  'TCOM',
  'TEXT',
  'TOPE',
  'TOLY',
  'TCOP',
  'WCOP',
  'TP1',
  'TP2',
  'TP3',
  'TCM',
  'TXT',
  'TOA',
  'TOL',
  'TCR',
  'WCP'
]);
const ID3_DEVICE = new Set(['TSSE', 'TENC', 'PRIV', 'TSS', 'TEN']);

const isId3 = (buf: Buffer, at: number) => buf[at] === 0x49 && buf[at + 1] === 0x44 && buf[at + 2] === 0x33 && at + 10 <= buf.length;

/** The length of a whole ID3v2 tag of a version this reads at `at`, between frames, or -1 for bytes that only look like one. */
function midTag(buf: Buffer, at: number, end: number): number {
  if (!isId3(buf, at) || buf[at + 3] < 2 || buf[at + 3] > 4 || buf.subarray(at + 6, at + 10).some((b) => b & 0x80)) return -1;
  const n = id3Length(buf, at);
  return at + n <= end ? n : -1;
}

/** The length of the ID3v2 tag at `at` (header, body and footer), or -1 when there is none. */
function id3Length(buf: Buffer, at: number): number {
  if (at + 10 > buf.length || buf.toString('latin1', at, at + 3) !== 'ID3') return -1;
  if (buf.subarray(at + 6, at + 10).some((b) => b & 0x80)) throw new Error('bad tag size');
  return 10 + syncsafe(buf, at + 6) + (buf[at + 3] === 4 && buf[at + 5] & 0x10 ? 10 : 0);
}

/**
 * An ID3v2 tag rebuilt from its credit frames, in its own version, or null when none is kept. A tag that is
 * unsynchronised or compressed as a whole, and a frame that is compressed, encrypted or grouped, keep nothing.
 */
function rebuildId3(tag: Buffer, found: MediaMetadata): Buffer | null {
  const version = tag[3];
  if (version < 2 || version > 4) throw new Error('unknown tag version');
  const flags = tag[5];
  const body = tag.subarray(10, 10 + syncsafe(tag, 6));
  const head = version === 2 ? 6 : 10;
  const kept: Buffer[] = [];
  let p = 0;
  if (version >= 3 && flags & 0x40) p = version === 3 ? 4 + body.readUInt32BE(0) : syncsafe(body, 0);
  const whole = flags & 0x80 || (version === 2 && flags & 0x40);
  while (p + head <= body.length && body[p] !== 0) {
    const id = body.toString('latin1', p, p + (version === 2 ? 3 : 4));
    if (!/^[A-Z0-9]+$/.test(id)) break;
    const size = version === 2 ? body.readUIntBE(p + 3, 3) : version === 3 ? body.readUInt32BE(p + 4) : syncsafe(body, p + 4);
    if (p + head + size > body.length) break;
    const frameFlags = version === 2 ? 0 : body.readUInt16BE(p + 8);
    const packed = version === 3 ? frameFlags & 0x00e0 : version === 4 ? frameFlags & 0x004f : 0;
    if (ID3_DEVICE.has(id)) found.device = true;
    if (!whole && !packed && ID3_KEEP.has(id)) {
      const frame = Buffer.from(body.subarray(p, p + head + size));
      if (version > 2) frame.writeUInt16BE(0, 8);
      kept.push(frame);
    }
    p += head + size;
  }
  if (!kept.length) return null;
  const frames = Buffer.concat(kept);
  return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, version, 0, 0]), syncsafeBytes(frames.length), frames]);
}

/**
 * MP3 recordings, rebuilt from what a player plays: the ID3v2 tags in front keep their credit frames, then come the
 * audio frames one after another, then an ID3v1 tag that keeps its artist, album, year and genre and loses its title
 * and comment. Everything else goes: a tag between frames (two recordings joined leave the second one's there), an
 * APE or Lyrics3 tag, an ID3v2 tag appended at the end, and any other bytes a player would pass over to reach the
 * next frame. Only MPEG Layer III audio is taken, the kind the importer takes.
 */
function cleanMp3(buf: Buffer): Omit<CleanedMedia, 'changed'> | null {
  const found = none();
  const front: Buffer[] = [];
  let start = 0;
  for (let n = id3Length(buf, start); n >= 0; n = id3Length(buf, start)) {
    if (start + n > buf.length) return null;
    const tag = rebuildId3(buf.subarray(start, start + n), found);
    if (tag) front.push(tag);
    start += n;
  }
  // The audio starts at a whole frame, after at most a little padding a tag left out of its size.
  let first = start;
  while (first < Math.min(buf.length, start + 4096) && !mp3Frame(buf, first)) first++;
  const head = mp3Frame(buf, first);
  if (!head || first + head.length > buf.length || buf.subarray(start, first).some((b) => b !== 0)) return null;
  // An APE tag at the end (before any ID3v1 tag), found by its footer: passed over whole, like a tag between frames.
  // Zero padding after it is passed over to find it: each end the padding allows is tried, the file's own first.
  let apeAt = -1;
  let apeEnd = -1;
  for (let end = buf.length; apeAt < 0 && end > first && buf.length - end < 4096; end--) {
    const v1At = end - 128 >= first && buf.toString('latin1', end - 128, end - 125) === 'TAG' ? end - 128 : end;
    if (v1At - 32 >= first && buf.toString('latin1', v1At - 32, v1At - 24) === 'APETAGEX') {
      const size = buf.readUInt32LE(v1At - 20);
      const total = size + (buf.readUInt32LE(v1At - 12) & 0x80000000 ? 32 : 0);
      if (size >= 32 && v1At - total >= first) {
        apeAt = v1At - total;
        apeEnd = v1At;
      }
    }
    if (buf[end - 1] !== 0) break;
  }
  // Where a tag starts, so a frame just before it counts as followed by something a player reads.
  const tagAt = (at: number) =>
    at === buf.length ||
    at === apeAt ||
    (at + 128 === buf.length && buf.toString('latin1', at, at + 3) === 'TAG') ||
    midTag(buf, at, buf.length) > 0;
  const audio: Buffer[] = [];
  let v1: Buffer | null = null;
  let from = first;
  let dropped = 0;
  for (let i = first; i < buf.length;) {
    const f = mp3Frame(buf, i);
    if (f && i + f.length <= buf.length) {
      i += f.length;
      continue;
    }
    // Not a frame: the frames so far are kept, and what follows up to the next frame is looked at.
    if (i > from) audio.push(buf.subarray(from, i));
    if (i + 128 === buf.length && buf.toString('latin1', i, i + 3) === 'TAG') {
      v1 = Buffer.from(buf.subarray(i));
      v1.fill(0, 3, 33);
      v1.fill(0, 97, 127);
      from = i = buf.length;
      break;
    }
    if (i === apeAt) {
      found.device ||= /encoder|tool/i.test(buf.toString('latin1', apeAt, apeEnd));
      from = i = apeEnd;
      continue;
    }
    const tag = midTag(buf, i, buf.length);
    if (tag > 0) {
      rebuildId3(buf.subarray(i, i + tag), found);
      from = i += tag;
      continue;
    }
    let next = i + 1;
    for (; next < buf.length; next++) {
      if (next < buf.length && tagAt(next)) break;
      const g = buf[next] === 0xff ? mp3Frame(buf, next) : null;
      if (g && next + g.length <= buf.length && (tagAt(next + g.length) || mp3Frame(buf, next + g.length))) break;
    }
    const skipped = buf.toString('latin1', i, next);
    if (/APETAGEX|LYRICS|encoder|software/i.test(skipped)) found.device = true;
    dropped += next - i;
    from = i = next;
  }
  if (from < buf.length) audio.push(buf.subarray(from));
  // An APE tag the walk took for frames is not audio: refused rather than published.
  if (audio.some((a) => a.includes('APETAGEX'))) return null;
  // Passed-over bytes that outweigh the frames are not a recording this reads, whatever its first frame said.
  if (dropped > (buf.length - start) / 2) return null;
  return { ...found, data: Buffer.concat([...front, ...audio, ...(v1 ? [v1] : [])]) };
}

// ---------------------------------------------------------------------------
// WebM (EBML)
// ---------------------------------------------------------------------------

interface Element {
  id: number;
  at: number;
  /** Where its contents start. */
  data: number;
  end: number;
}

const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const VOID = 0xec;
const CRC32 = 0xbf;
/** What a Cluster of unknown size may hold: it ends at the first element that is none of these. */
const CLUSTER_CHILDREN = new Set([0xe7, 0xa3, 0xa0, 0xa7, 0xab, 0xaf, 0x5854, VOID, CRC32]);

/** An EBML variable-length number at `at`: an element ID keeps its length marker, a size does not. */
function vint(buf: Buffer, at: number, id: boolean): { value: number; length: number; unknown: boolean } {
  if (at >= buf.length || buf[at] === 0) throw new Error('bad number');
  const length = Math.clz32(buf[at]) - 23;
  if (at + length > buf.length || (id && length > 4)) throw new Error('bad number');
  let value = id ? buf[at] : buf[at] & (0xff >> length);
  let ones = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    value = value * 256 + buf[at + i];
    ones &&= buf[at + i] === 0xff;
  }
  return { value, length, unknown: !id && ones };
}

/** The elements between `start` and `end`. Only a Segment or a Cluster may have an unknown size. */
function ebmlElements(buf: Buffer, start: number, end: number): Element[] {
  const out: Element[] = [];
  let p = start;
  while (p < end) {
    const id = vint(buf, p, true);
    const size = vint(buf, p + id.length, false);
    const data = p + id.length + size.length;
    let stop: number;
    if (size.unknown) {
      if (id.value === SEGMENT) stop = end;
      else if (id.value === CLUSTER) {
        stop = data;
        while (stop < end && CLUSTER_CHILDREN.has(vint(buf, stop, true).value)) stop = firstEnd(buf, stop, end);
      } else throw new Error('unknown size');
    } else stop = data + size.value;
    if (stop > end) throw new Error('bad element');
    out.push({ id: id.value, at: p, data, end: stop });
    p = stop;
  }
  return out;
}

/** Where the single element at `at` ends (its size known). */
function firstEnd(buf: Buffer, at: number, end: number): number {
  const id = vint(buf, at, true);
  const size = vint(buf, at + id.length, false);
  if (size.unknown) throw new Error('unknown size');
  const stop = at + id.length + size.length + size.value;
  if (stop > end) throw new Error('bad element');
  return stop;
}

/** Overwrite an element with a Void element of exactly its length. */
function writeVoid(out: Buffer, at: number, end: number) {
  const length = end - at;
  const width = Math.min(8, length - 1);
  out.fill(0, at, end);
  out[at] = VOID;
  let v = (BigInt(length - 1 - width) | (1n << BigInt(7 * width))) as bigint;
  for (let i = width; i >= 1; i--) {
    out[at + i] = Number(v & 0xffn);
    v >>= 8n;
  }
}

const TAGS = 0x1254c367;
const ATTACHMENTS = 0x1941a469;
const CHAPTERS = 0x1043a770;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
/** Tag names that credit the work or state its rights, kept with their text. */
const WEBM_CREDIT_TAGS = new Set([
  'ARTIST',
  'LEAD_PERFORMER',
  'ACCOMPANIMENT',
  'COMPOSER',
  'ARRANGER',
  'LYRICIST',
  'WRITTEN_BY',
  'DIRECTOR',
  'PRODUCER',
  'PUBLISHER',
  'COPYRIGHT',
  'PRODUCTION_COPYRIGHT',
  'LICENSE',
  'TERMS_OF_USE'
]);
/** What a kept SimpleTag keeps: its name, text, language and default flag. */
const SIMPLE_TAG_KEEP = new Set([0x45a3, 0x4487, 0x447a, 0x447b, 0x4484]);
/** What a kept tag's targets keep: the level it applies at and the UIDs of what it applies to, never free text. */
const TARGET_KEEP = new Set([0x68ca, 0x63c5, 0x63c9, 0x63c4, 0x63c6]);

/**
 * WebM videos, cleaned in place: tags other than credits, attachments (cover art and other files), chapters, the
 * title and track names become Void elements of the same length, so the cue points and seek positions that say
 * where the clusters are stay right. The muxing and writing apps, and each track's codec name, which an encoder may
 * fill with its user's name, are emptied. A changed element's CRC is voided too.
 */
function cleanWebm(buf: Buffer): Omit<CleanedMedia, 'changed'> | null {
  const found = none();
  const out = Buffer.from(buf);
  const top = ebmlElements(buf, 0, buf.length);
  if (top[0]?.id !== 0x1a45dfa3 || !top.some((e) => e.id === SEGMENT)) return null;
  const voided = (e: Element) => {
    writeVoid(out, e.at, e.end);
    return true;
  };
  // A string emptied where it is: Matroska strings may be padded with zero bytes.
  const emptied = (e: Element) => {
    if (buf.subarray(e.data, e.end).every((b) => b === 0)) return false;
    found.device = true;
    out.fill(0, e.data, e.end);
    return true;
  };
  // Padding is zeroed wherever it is: a Void may hold whatever an editor left in it.
  const wiped = (e: Element) => {
    if (buf.subarray(e.data, e.end).every((b) => b === 0)) return false;
    out.fill(0, e.data, e.end);
    return true;
  };
  // Change the children `change` picks (it says whether it changed one), then void the master's CRC if any changed.
  const filter = (master: Element, change: (e: Element) => boolean): boolean => {
    const kids = ebmlElements(buf, master.data, master.end);
    let changed = false;
    for (const k of kids) if (k.id === VOID ? wiped(k) : k.id !== CRC32 && change(k)) changed = true;
    if (changed) for (const k of kids) if (k.id === CRC32) voided(k);
    return changed;
  };
  const tagName = (st: Element) => {
    const name = ebmlElements(buf, st.data, st.end).find((k) => k.id === 0x45a3);
    return name ? buf.toString('utf8', name.data, name.end).replace(/\0+$/, '').toUpperCase() : '';
  };
  const credit = (st: Element) => {
    const name = tagName(st);
    if (/LOCATION|GPS|COORDINATES|ISO6709/.test(name)) found.location = true;
    if (/ENCODER|ENCODED_BY|DEVICE|MAKE|MODEL|SOFTWARE/.test(name)) found.device = true;
    return WEBM_CREDIT_TAGS.has(name);
  };
  for (const segment of top.filter((e) => e.id === SEGMENT)) {
    for (const e of ebmlElements(buf, segment.data, segment.end)) {
      // A second document joined on, inside a segment of unknown size: not followed.
      if (e.id === 0x1a45dfa3 || e.id === SEGMENT) return null;
      if (e.id === ATTACHMENTS || e.id === CHAPTERS) voided(e);
      else if (e.id === VOID) wiped(e);
      else if (e.id === CLUSTER) filter(e, () => false);
      else if (e.id === INFO) filter(e, (k) => (k.id === 0x7ba9 ? voided(k) : k.id === 0x4d80 || k.id === 0x5741 ? emptied(k) : false));
      else if (e.id === TRACKS)
        filter(
          e,
          (entry) => entry.id === 0xae && filter(entry, (k) => (k.id === 0x536e ? voided(k) : k.id === 0x258688 ? emptied(k) : false))
        );
      else if (e.id === TAGS) {
        // A tag left with no credit goes whole, and so do the tags when none is left.
        let left = 0;
        const changed = filter(e, (tag) => {
          if (tag.id !== 0x7373) return tag.id === VOID ? false : voided(tag);
          const simple = ebmlElements(buf, tag.data, tag.end).filter((k) => k.id === 0x67c8);
          const credits = simple.filter(credit);
          if (!credits.length) return voided(tag);
          left++;
          return filter(tag, (k) => {
            if (k.id === 0x63c0) return filter(k, (t) => !TARGET_KEEP.has(t.id) && voided(t));
            if (k.id !== 0x67c8) return voided(k);
            return credits.some((c) => c.at === k.at) ? filter(k, (c) => !SIMPLE_TAG_KEEP.has(c.id) && voided(c)) : voided(k);
          });
        });
        if (changed && !left) voided(e);
      }
    }
  }
  return { ...found, data: out };
}

// ---------------------------------------------------------------------------
// Ogg (Vorbis and Opus comments)
// ---------------------------------------------------------------------------

const OGG_CRC = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
    t[i] = r >>> 0;
  }
  return t;
})();

function oggCrc(page: Buffer): number {
  let crc = 0;
  for (let i = 0; i < page.length; i++) crc = ((crc << 8) ^ OGG_CRC[((crc >>> 24) ^ page[i]) & 0xff]) >>> 0;
  return crc;
}

/** Comments that credit the work or state its rights, and the gain a player applies. */
const OGG_KEEP =
  /^(ARTIST|PERFORMER|COMPOSER|LYRICIST|COPYRIGHT|LICENSE|REPLAYGAIN_(TRACK|ALBUM)_(GAIN|PEAK)|REPLAYGAIN_REFERENCE_LOUDNESS|R128_(TRACK|ALBUM)_GAIN)$/;

/**
 * Ogg Vorbis and Opus recordings: each stream's comment packet is rebuilt from its credit and gain comments at the
 * same length, so no page's lacing changes; the vendor string, which names the encoder, becomes the padding. Each
 * page it touches gets its checksum again. Chained streams are cleaned one by one; any stream that is not Vorbis or Opus is refused.
 */
function cleanOgg(buf: Buffer): Omit<CleanedMedia, 'changed'> | null {
  const found = none();
  const out = Buffer.from(buf);
  type Piece = { page: number; start: number; end: number };
  const streams = new Map<number, { packet: number; partial: boolean; head: Piece[]; comments: Piece[] }>();
  const pages: number[] = [];
  let at = 0;
  while (at < buf.length) {
    if (at + 27 > buf.length || buf.toString('latin1', at, at + 4) !== 'OggS' || buf[at + 4] !== 0) return null;
    const flags = buf[at + 5];
    const serial = buf.readUInt32LE(at + 14);
    const count = buf[at + 26];
    if (at + 27 + count > buf.length) return null;
    let body = at + 27 + count;
    let st = streams.get(serial);
    // A stream starting again under a serial already used is no valid chain.
    if (st && flags & 2) return null;
    if (!st) {
      if (!(flags & 2)) return null;
      st = { packet: 0, partial: false, head: [], comments: [] };
      streams.set(serial, st);
    }
    if (!!(flags & 1) !== st.partial) return null;
    const page = pages.length;
    pages.push(at);
    for (let i = 0; i < count; i++) {
      const lace = buf[at + 27 + i];
      const piece = { page, start: body, end: body + lace };
      if (st.packet === 0) st.head.push(piece);
      else if (st.packet === 1) st.comments.push(piece);
      body += lace;
      st.partial = lace === 255;
      if (!st.partial) st.packet++;
    }
    if (body > buf.length) return null;
    at = body;
  }
  if ([...streams.values()].some((st) => st.partial)) return null;
  const touched = new Set<number>();
  const join = (pieces: Piece[]) => Buffer.concat(pieces.map((p) => buf.subarray(p.start, p.end)));
  for (const st of streams.values()) {
    if (st.packet < 2) return null;
    const head = join(st.head);
    const vorbis = head.length >= 7 && head[0] === 1 && head.toString('latin1', 1, 7) === 'vorbis';
    const opus = head.toString('latin1', 0, 8) === 'OpusHead';
    if (!vorbis && !opus) return null;
    const packet = join(st.comments);
    const magic = vorbis ? '\x03vorbis' : 'OpusTags';
    if (packet.toString('latin1', 0, magic.length) !== magic) return null;
    let p = magic.length;
    const vendorLength = packet.readUInt32LE(p);
    const vendor = packet.subarray(p + 4, p + 4 + vendorLength);
    p += 4 + vendorLength;
    const n = packet.readUInt32LE(p);
    p += 4;
    const kept: Buffer[] = [];
    for (let i = 0; i < n; i++) {
      const len = packet.readUInt32LE(p);
      if (p + 4 + len > packet.length) return null;
      const comment = packet.subarray(p, p + 4 + len);
      const key = packet
        .toString('utf8', p + 4, p + 4 + len)
        .split('=')[0]
        .toUpperCase();
      if (/LOCATION|GPS|COORDINATES|ISO6709/.test(key)) found.location = true;
      if (/ENCODER|ENCODED_BY|DEVICE|MAKE|MODEL|SOFTWARE/.test(key)) found.device = true;
      if (OGG_KEEP.test(key)) kept.push(comment);
      p += 4 + len;
    }
    // Vorbis ends its comments with a framing bit, which must stay.
    const framing = vorbis ? 1 : 0;
    if (vorbis && (p >= packet.length || !(packet[p] & 1))) return null;
    const used = magic.length + 4 + vendor.length + 4 + kept.reduce((s, c) => s + c.length, 0) + framing;
    const slack = packet.length - used;
    if (slack < 0) return null;
    const count = Buffer.alloc(4);
    count.writeUInt32LE(kept.length);
    // The vendor string names the encoder, which an app may fill with anything: it becomes the padding.
    if (vendor.some((b) => b !== 0x20)) found.device = true;
    const vendorOut = Buffer.alloc(vendor.length + slack, 0x20);
    const vendorLen = Buffer.alloc(4);
    vendorLen.writeUInt32LE(vendorOut.length);
    const rebuilt = Buffer.concat([
      Buffer.from(magic, 'latin1'),
      vendorLen,
      vendorOut,
      count,
      ...kept,
      ...(vorbis ? [Buffer.from([1])] : [])
    ]);
    if (rebuilt.equals(packet)) continue;
    let k = 0;
    for (const piece of st.comments) {
      rebuilt.copy(out, piece.start, k, k + piece.end - piece.start);
      k += piece.end - piece.start;
      touched.add(piece.page);
    }
  }
  for (const page of touched) {
    const start = pages[page];
    const end = page + 1 < pages.length ? pages[page + 1] : buf.length;
    out.writeUInt32LE(0, start + 22);
    out.writeUInt32LE(oggCrc(out.subarray(start, end)), start + 22);
  }
  return { ...found, data: out };
}

// ---------------------------------------------------------------------------
// WAV (RIFF)
// ---------------------------------------------------------------------------

/** Chunks a player reads, kept as they are. */
const WAV_KEEP = new Set(['fmt ', 'fact', 'data', 'cue ']);
/** INFO entries that credit the work or state its rights. */
const WAV_INFO_KEEP = new Set(['IART', 'ICOP']);

/**
 * WAV recordings, rebuilt from the chunks a player reads and the artist and copyright of their INFO list. A field
 * recorder's broadcast extension (originator, device) and iXML (which can hold where it was), XMP and ID3 chunks go.
 */
function cleanWav(buf: Buffer): Omit<CleanedMedia, 'changed'> | null {
  const found = none();
  const kept: Buffer[] = [];
  let fmt = false;
  let data = false;
  // The file as its header measures it; bytes after that are no part of it. A recording still being written says no
  // size (0, or the largest there is), and then its sound runs to the file's end.
  const riff = buf.readUInt32LE(4);
  const streaming = riff === 0 || riff === 0xffffffff || 8 + riff > buf.length;
  const end = streaming ? buf.length : 8 + riff;
  for (let at = 12; at < end;) {
    if (at + 8 > end) {
      if (buf.subarray(at, end).every((b) => b === 0)) break;
      return null;
    }
    const id = buf.toString('latin1', at, at + 4);
    let size = buf.readUInt32LE(at + 4);
    const left = end - at - 8;
    // A measured file whose sound says no size cannot say where its sound ends and the next chunk begins.
    if (id === 'data' && size === 0xffffffff && !streaming) return null;
    if (id === 'data' && (size === 0xffffffff || (size === 0 && streaming))) size = left;
    if (size > left) return null;
    const chunk = buf.subarray(at + 8, at + 8 + size);
    const next = at + 8 + size + (size & 1);
    if (id === 'fmt ') fmt = true;
    if (id === 'data' && size > 0) data = true;
    const write = (type: string, body: Buffer) => {
      const head = Buffer.alloc(8);
      head.write(type, 0, 'latin1');
      head.writeUInt32LE(body.length, 4);
      kept.push(head, body, ...(body.length & 1 ? [Buffer.alloc(1)] : []));
    };
    if (WAV_KEEP.has(id)) write(id, chunk);
    else if (id === 'LIST' && chunk.toString('latin1', 0, 4) === 'INFO') {
      const entries: Buffer[] = [];
      for (let p = 4; p + 8 <= chunk.length;) {
        const sub = chunk.toString('latin1', p, p + 4);
        const len = chunk.readUInt32LE(p + 4);
        if (p + 8 + len > chunk.length) break;
        if (sub === 'ISFT' || sub === 'IENG' || sub === 'ISRC') found.device = true;
        if (WAV_INFO_KEEP.has(sub)) entries.push(chunk.subarray(p, p + 8 + len), ...(len & 1 ? [Buffer.alloc(1)] : []));
        p += 8 + len + (len & 1);
      }
      if (entries.length) write('LIST', Buffer.concat([Buffer.from('INFO', 'latin1'), ...entries]));
    } else {
      if (id === 'bext') found.device = true;
      if (id === 'iXML') {
        const text = chunk.toString('utf8');
        found.device = true;
        if (/<LOCATION/i.test(text)) found.location = true;
      }
      if (id === '_PMX') {
        const r = xmpInPlace(chunk);
        found.location ||= r.location;
        found.device ||= r.device;
      }
    }
    at = Math.min(next, end);
  }
  if (!fmt || !data) return null;
  const body = Buffer.concat([Buffer.from('WAVE', 'latin1'), ...kept]);
  const head = Buffer.alloc(8);
  head.write('RIFF', 0, 'latin1');
  head.writeUInt32LE(body.length, 4);
  return { ...found, data: Buffer.concat([head, body]) };
}
