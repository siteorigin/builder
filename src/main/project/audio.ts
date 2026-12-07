/**
 * What an audio file's bytes are (#1945): whether a file named .mp3, .m4a, .ogg, .opus or .wav is that kind of recording, and
 * how long it plays, read from the file's own headers. Nothing is decoded and nothing is converted; a recording whose
 * length its headers don't say is still taken, without one.
 */

/** A recording the importer takes: how long it plays in seconds, when its headers say. */
export type AudioInfo = { ok: true; duration?: number } | { ok: false; problem: string };

/** A recording taken, with its length to the millisecond when that is known and more than nothing. */
const ok = (duration?: number): AudioInfo => {
  const ms = duration !== undefined && Number.isFinite(duration) ? Math.round(duration * 1000) / 1000 : 0;
  return ms > 0 ? { ok: true, duration: ms } : { ok: true };
};
const no = (problem: string): AudioInfo => ({ ok: false, problem });
/** A recording whose end is missing, as a copy or a download cut short leaves it. */
const INCOMPLETE =
  'it is incomplete: the end of the recording is missing, so the copy or download was probably cut short. Copy or download it again, then add that.';

/** Read a file's bytes as the kind of recording its extension (without the dot) names. */
export function audioInfo(buf: Buffer, ext: string): AudioInfo {
  switch (ext.toLowerCase()) {
    case 'mp3':
      return mp3Info(buf);
    case 'm4a':
      return m4aInfo(buf);
    case 'ogg':
      return oggInfo(buf, 'Ogg');
    case 'opus':
      return oggInfo(buf, 'Opus');
    case 'wav':
      return wavInfo(buf);
    default:
      return no('it is not an audio file the site can play.');
  }
}

// ---- MP3 -------------------------------------------------------------------------------------------------------------

const MP3_BITRATES: Record<string, number[]> = {
  // MPEG-1 Layer III, then MPEG-2 and 2.5 Layer III, in kbit/s by the header's bitrate index.
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
};
const MP3_RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };

export interface Mp3Frame {
  /** 3 for MPEG-1, 2 for MPEG-2, 0 for MPEG-2.5, as the header codes them. */
  version: number;
  bitrate: number;
  sampleRate: number;
  length: number;
  mono: boolean;
  samples: number;
}

/** The MPEG Layer III frame whose header starts at `at`, or null when there is none. */
export function mp3Frame(buf: Buffer, at: number): Mp3Frame | null {
  if (at + 4 > buf.length || buf[at] !== 0xff || (buf[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (buf[at + 1] >> 3) & 3;
  const layer = (buf[at + 1] >> 1) & 3;
  if (version === 1 || layer !== 1) return null;
  const bitrateIndex = buf[at + 2] >> 4;
  const rateIndex = (buf[at + 2] >> 2) & 3;
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const bitrate = MP3_BITRATES[version === 3 ? 'v1' : 'v2'][bitrateIndex] * 1000;
  const sampleRate = MP3_RATES[version][rateIndex];
  const padding = (buf[at + 2] >> 1) & 1;
  const samples = version === 3 ? 1152 : 576;
  const length = Math.floor((samples / 8) * (bitrate / sampleRate)) + padding;
  return { version, bitrate, sampleRate, length, mono: buf[at + 3] >> 6 === 3, samples };
}

/** Where the audio of an MP3 starts: past its ID3v2 tags (there may be several), or 0. */
function id3End(buf: Buffer): number {
  let at = 0;
  while (at + 10 <= buf.length && buf.toString('latin1', at, at + 3) === 'ID3') {
    const s = buf.subarray(at + 6, at + 10);
    if (s.some((b) => b & 0x80)) break;
    const size = (s[0] << 21) | (s[1] << 14) | (s[2] << 7) | s[3];
    at += 10 + size + (buf[at + 5] & 0x10 ? 10 : 0);
  }
  return at;
}

function mp3Info(buf: Buffer): AudioInfo {
  const notMp3 = 'it is not an MP3 recording, although its name says it is. Export it as MP3 from the app that made it, then add that.';
  const start = id3End(buf);
  if (start >= buf.length) return no(notMp3);
  // The first frame is the first header followed by another where its length says (or the file's end): a stray pair of
  // bytes that looks like a header seldom is followed by a second.
  let at = -1;
  let frame: Mp3Frame | null = null;
  for (let i = start; i < Math.min(buf.length - 3, start + 64 * 1024); i++) {
    const f = mp3Frame(buf, i);
    if (!f) continue;
    const next = i + f.length;
    if (next + 4 <= buf.length ? mp3Frame(buf, next) : next <= buf.length + 1 && i === start) {
      at = i;
      frame = f;
      break;
    }
  }
  if (!frame) return no(notMp3);
  // A VBR file says how many frames it has in a Xing (or Info) header after the first frame's side information, or in
  // a VBRI header 32 bytes in. That frame holds no sound of its own.
  const side = frame.version === 3 ? (frame.mono ? 17 : 32) : frame.mono ? 9 : 17;
  const xing = at + 4 + side;
  const tag = buf.toString('latin1', xing, xing + 4);
  let said = 0;
  if ((tag === 'Xing' || tag === 'Info') && xing + 12 <= buf.length && buf.readUInt32BE(xing + 4) & 1) said = buf.readUInt32BE(xing + 8);
  else if (buf.toString('latin1', at + 36, at + 40) === 'VBRI' && at + 54 <= buf.length) said = buf.readUInt32BE(at + 50);
  // The frames themselves, each from where the one before ends, until a frame is cut short or the sound stops: what
  // a player can play, whatever the header says, and how long a file without one is (its bitrate may change).
  // A tag or a damaged frame in the middle is passed over, as a player passes over it, to the next two frames in a row.
  let frames = 0;
  let samples = 0;
  for (let i = said ? at + frame.length : at; i < buf.length;) {
    const f = mp3Frame(buf, i);
    if (f && i + f.length <= buf.length) {
      frames++;
      samples += f.samples / f.sampleRate;
      i += f.length;
      continue;
    }
    if (f) break;
    const tag = id3End(buf.subarray(i));
    let next = -1;
    for (let j = i + Math.max(1, tag); j < Math.min(buf.length - 3, i + Math.max(1, tag) + 64 * 1024); j++) {
      const g = mp3Frame(buf, j);
      if (g && mp3Frame(buf, j + g.length)) {
        next = j;
        break;
      }
    }
    if (next < 0) break;
    i = next;
  }
  // A header that counts many more frames than the file has belongs to a recording whose end did not arrive.
  if (said && frames < said * 0.9) return no(INCOMPLETE);
  return ok(said ? (said * frame.samples) / frame.sampleRate : samples);
}

// ---- M4A -------------------------------------------------------------------------------------------------------------

/** Brands of ISO media files that are pictures or QuickTime movies, never M4A audio. */
const NOT_AUDIO_BRANDS = new Set(['qt  ', 'heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'mif2', 'msf1', 'avif', 'avis']);
/** Brands an MP4 video names as its own. */
const VIDEO_BRANDS = new Set(['M4V ', 'M4VH', 'M4VP']);
const VIDEO_PROBLEM = 'it is a video, although its name says M4A. Export its sound as M4A or MP3, then add that.';

/** The boxes inside `buf[from, to)`, each with its type and where its contents are. */
function* boxes(buf: Buffer, from: number, to: number): Generator<{ type: string; start: number; end: number }> {
  let at = from;
  while (at + 8 <= to) {
    let size = buf.readUInt32BE(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) return;
      const big = buf.readBigUInt64BE(at + 8);
      if (big > BigInt(to - at)) return;
      size = Number(big);
      header = 16;
    } else if (size === 0) size = to - at;
    if (size < header || at + size > to) return;
    yield { type: buf.toString('latin1', at + 4, at + 8), start: at + header, end: at + size };
    at += size;
  }
}

const child = (buf: Buffer, box: { start: number; end: number }, type: string) => {
  for (const b of boxes(buf, box.start, box.end)) if (b.type === type) return b;
  return undefined;
};

function m4aInfo(buf: Buffer): AudioInfo {
  const notM4a =
    'it is not an M4A recording, although its name says it is. Export it as M4A (AAC) or MP3 from the app that made it, then add that.';
  if (buf.length < 16 || buf.toString('latin1', 4, 8) !== 'ftyp') return no(notM4a);
  const size = buf.readUInt32BE(0);
  if (size < 16 || size > buf.length || size > 4096) return no(notM4a);
  const brands = [buf.toString('latin1', 8, 12)];
  for (let at = 16; at + 4 <= size; at += 4) brands.push(buf.toString('latin1', at, at + 4));
  if (VIDEO_BRANDS.has(brands[0])) return no(VIDEO_PROBLEM);
  if (NOT_AUDIO_BRANDS.has(brands[0]))
    return no(
      brands[0] === 'qt  '
        ? 'it is a QuickTime movie, although its name says M4A. Export it as M4A (AAC) or MP3 audio, then add that.'
        : notM4a
    );
  // The movie's tracks say what it is: a recording has a sound track and no video, wherever its movie box is.
  let moov: { start: number; end: number } | undefined;
  for (const b of boxes(buf, 0, buf.length)) if (b.type === 'moov') moov = b;
  // A recording's movie box often comes after its sound: a file cut short has none.
  if (!moov) return no(INCOMPLETE);
  let sound = false;
  let video = false;
  for (const trak of boxes(buf, moov.start, moov.end)) {
    if (trak.type !== 'trak') continue;
    const mdia = child(buf, trak, 'mdia');
    const hdlr = mdia && child(buf, mdia, 'hdlr');
    if (!hdlr || hdlr.start + 12 > hdlr.end) continue;
    const handler = buf.toString('latin1', hdlr.start + 8, hdlr.start + 12);
    if (handler === 'soun') sound = true;
    if (handler === 'vide') video = true;
  }
  if (video) return no(VIDEO_PROBLEM);
  if (!sound) return no(notM4a);
  // The sound itself: a complete media data box (the walk above leaves out one cut short), fragmented or not.
  let data = false;
  for (const b of boxes(buf, 0, buf.length)) if (b.type === 'mdat' && b.end > b.start) data = true;
  if (!data) return no(INCOMPLETE);
  const mvhd = child(buf, moov, 'mvhd');
  if (!mvhd || mvhd.start + 32 > mvhd.end) return ok();
  const v1 = buf[mvhd.start] === 1;
  const timescale = buf.readUInt32BE(mvhd.start + (v1 ? 20 : 12));
  const duration = v1 ? Number(buf.readBigUInt64BE(mvhd.start + 24)) : buf.readUInt32BE(mvhd.start + 16);
  return timescale && duration !== 0xffffffff ? ok(duration / timescale) : ok();
}

// ---- Ogg -------------------------------------------------------------------------------------------------------------

/** The Ogg page at `at`: its granule position, stream serial, and where its first packet's data is. */
function oggPage(buf: Buffer, at: number): { granule: bigint; serial: number; data: number; end: number } | null {
  if (at + 27 > buf.length || buf.toString('latin1', at, at + 4) !== 'OggS' || buf[at + 4] !== 0) return null;
  const segments = buf[at + 26];
  if (at + 27 + segments > buf.length) return null;
  let body = 0;
  for (let i = 0; i < segments; i++) body += buf[at + 27 + i];
  const data = at + 27 + segments;
  return { granule: buf.readBigInt64LE(at + 6), serial: buf.readUInt32LE(at + 14), data, end: data + body };
}

/** How a stream's samples are counted: its rate, and the samples Opus pads its start with. */
type OggStream = { codec: 'vorbis' | 'opus'; rate: number; skip: number; granule: bigint } | 'theora' | 'other';

/** What a stream's first packet says it is. */
function oggStream(head: Buffer): OggStream {
  if (head.length >= 16 && head[0] === 1 && head.toString('latin1', 1, 7) === 'vorbis')
    return { codec: 'vorbis', rate: head.readUInt32LE(12), skip: 0, granule: 0n };
  // Opus always plays at 48 kHz, whatever rate the recording was made at; its first samples are padding.
  if (head.length >= 19 && head.toString('latin1', 0, 8) === 'OpusHead')
    return { codec: 'opus', rate: 48000, skip: head.readUInt16LE(10), granule: 0n };
  if (head.length >= 7 && head.toString('latin1', 1, 7) === 'theora') return 'theora';
  return 'other';
}

/** An Ogg recording, named .ogg or (#2198) .opus: `named` is the kind its file name says, for the refusal. */
function oggInfo(buf: Buffer, named: 'Ogg' | 'Opus'): AudioInfo {
  const notOgg = `it is not an ${named} recording, although its name says it is. Export it as Ogg (Vorbis or Opus), MP3 or M4A from the app that made it, then add that.`;
  if (!oggPage(buf, 0)) return no(notOgg);
  // Every page in turn: a file may chain several recordings one after another, each a stream of its own, and plays
  // as long as all of them together. A page cut short is a file cut short.
  const streams = new Map<number, Exclude<OggStream, 'theora' | 'other'>>();
  let at = 0;
  while (at < buf.length) {
    const page = oggPage(buf, at);
    if (!page) {
      // A page whose header the file ends inside was cut short; anything else is passed over to the next page.
      const rest = buf.toString('latin1', at, Math.min(at + 4, buf.length));
      if (rest === 'OggS' && buf.length - at < 27 + 255) return no(INCOMPLETE);
      const next = buf.indexOf('OggS', at + 1);
      if (next < 0) break;
      at = next;
      continue;
    }
    if (page.end > buf.length) return no(INCOMPLETE);
    if (buf[at + 5] & 2) {
      const kind = oggStream(buf.subarray(page.data, page.end));
      if (kind === 'theora')
        return no('it is an Ogg video, although its name says it is a recording. Export its sound as Ogg, MP3 or M4A, then add that.');
      if (kind === 'other')
        return no(
          'it is not Ogg Vorbis or Opus audio, the kinds of Ogg file browsers play. Export it as Ogg (Vorbis or Opus), MP3 or M4A, then add that.'
        );
      // A file named .opus is labelled and downloaded as Opus, so a Vorbis recording renamed to it is said for what it is.
      if (named === 'Opus' && kind.codec !== 'opus')
        return no('it is Ogg Vorbis audio, although its name says Opus. Rename it to .ogg, then add that.');
      streams.set(page.serial, kind);
    } else {
      const stream = streams.get(page.serial);
      if (stream && page.granule > stream.granule) stream.granule = page.granule;
    }
    at = page.end;
  }
  if (!streams.size) return no(notOgg);
  // Headers alone, with no sound after them: a stream of the chain whose sound did not arrive.
  if ([...streams.values()].some((st) => st.granule <= 0n)) return no(INCOMPLETE);
  let seconds = 0;
  for (const st of streams.values()) if (st.rate && st.granule > 0n) seconds += Number(st.granule - BigInt(st.skip)) / st.rate;
  return ok(seconds);
}

// ---- WAV -------------------------------------------------------------------------------------------------------------

/** WAVE encodings browsers play: PCM and floating point, as themselves or inside the extensible form. */
const WAV_ENCODINGS = new Set([1, 3]);

function wavInfo(buf: Buffer): AudioInfo {
  const notWav =
    'it is not a WAV recording, although its name says it is. Export it as WAV, MP3 or M4A from the app that made it, then add that.';
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') return no(notWav);
  let byteRate = 0;
  let encoding = -1;
  let data = -1;
  for (let at = 12; at + 8 <= buf.length;) {
    const id = buf.toString('latin1', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ') {
      if (size < 16) return no(notWav);
      if (at + 8 + 16 > buf.length) return no(INCOMPLETE);
      encoding = buf.readUInt16LE(at + 8);
      byteRate = buf.readUInt32LE(at + 16);
      // The extensible form names its encoding in its sub-format, whose first two bytes are the plain form's tag.
      if (encoding === 0xfffe && size >= 40 && at + 8 + 26 <= buf.length) encoding = buf.readUInt16LE(at + 8 + 24);
    } else if (id === 'data') {
      // A recording still being written (a size of 0 or the largest there is) runs to the file's end; one that says
      // more than the file holds was cut short.
      const left = buf.length - at - 8;
      if (size !== 0 && size !== 0xffffffff && size > left + 1) return no(INCOMPLETE);
      // A size of 0 followed by another chunk (metadata after it) is a chunk with no sound, not one still being written.
      const chunkAfter =
        left >= 8 && /^[\x20-\x7e]{4}$/.test(buf.toString('latin1', at + 8, at + 12)) && buf.readUInt32LE(at + 12) <= left - 8;
      data = size === 0xffffffff || (size === 0 && !chunkAfter) ? left : Math.min(size, left);
      break;
    }
    at += 8 + size + (size & 1);
  }
  // No format said: a file shorter than a WAV header was cut short; a longer one is no WAV recording.
  if (encoding < 0) return no(buf.length < 44 ? INCOMPLETE : notWav);
  if (data < 0) return no(INCOMPLETE);
  if (!WAV_ENCODINGS.has(encoding))
    return no(
      'it is a compressed WAV file, which browsers don’t all play. Export it as an uncompressed (PCM) WAV, or as MP3 or M4A, then add that.'
    );
  if (!data) return no('the recording is empty. Export it again, then add that.');
  return ok(byteRate ? data / byteRate : undefined);
}
