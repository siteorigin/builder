/**
 * Synthetic videos and recordings carrying the private metadata phones, cameras and recorders write (#2197): built
 * byte by byte so each test knows exactly where every secret and every sample is.
 */
import { xmpPacket } from './photos';

const u32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const le32 = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const bytes = (...parts: Array<Buffer | string>) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));

// ---------------------------------------------------------------------------
// ISO base media
// ---------------------------------------------------------------------------

export const full = (type: string, ...parts: Array<Buffer | string>) => box(type, Buffer.alloc(4), ...parts);
export const box = (type: string, ...parts: Array<Buffer | string>) => {
  const body = bytes(...parts);
  return bytes(u32(8 + body.length), type, body);
};
/** An iTunes-style list item holding UTF-8 text. */
/** An iTunes-style value: its type (1, UTF-8 text), its locale, then the value. */
const data = (text: string) => box('data', u32(1), u32(0), Buffer.from(text, 'utf8'));
const item = (type: string, text: string) => box(type, data(text));
const hdlr = (handler: string, name: string) => full('hdlr', u32(0), handler, Buffer.alloc(12), name, '\0');
/** A visual sample entry (avc1) whose compressor label is `label`. */
function avc1(label: string, extra: Buffer[] = []) {
  const name = Buffer.alloc(32);
  name[0] = label.length;
  name.write(label, 1, 'latin1');
  return box('avc1', Buffer.alloc(6), Buffer.from([0, 1]), Buffer.alloc(16), Buffer.from([0, 64, 0, 48]), u32(0x480000), u32(0x480000), u32(0), Buffer.from([0, 1]), name, Buffer.from([0, 24, 0xff, 0xff]), box('avcC', Buffer.from([1, 0x64, 0, 0x1f])), ...extra);
}
/** A sample table with one chunk per sample, at `offsets`. */
function stbl(entry: Buffer, sizes: number[], offsets: number[], extra: Buffer[] = []) {
  return box(
    'stbl',
    full('stsd', u32(1), entry),
    full('stts', u32(1), u32(sizes.length), u32(1)),
    full('stsc', u32(1), u32(1), u32(1), u32(1)),
    full('stsz', u32(0), u32(sizes.length), ...sizes.map(u32)),
    full('stco', u32(offsets.length), ...offsets.map(u32)),
    ...extra
  );
}
function trak(handler: string, name: string, entry: Buffer, sizes: number[], offsets: number[], opts: { url?: string; udta?: Buffer; stbl?: Buffer[]; extra?: Buffer[] } = {}) {
  const dref = full('dref', u32(1), opts.url ? box('url ', Buffer.from([0, 0, 0, 1]), opts.url, '\0') : full('url ', ''));
  const head = handler === 'vide' ? full('vmhd', Buffer.alloc(8)) : handler === 'soun' ? full('smhd', Buffer.alloc(4)) : full('nmhd');
  return box('trak', full('tkhd', Buffer.alloc(80)), box('mdia', full('mdhd', Buffer.alloc(20)), hdlr(handler, name), box('minf', head, box('dinf', dref), stbl(entry, sizes, offsets, opts.stbl))), ...(opts.udta ? [opts.udta] : []), ...(opts.extra ?? []));
}

export const VIDEO_SAMPLES = [Buffer.from('VIDEO-FRAME-ONE-'), Buffer.from('VIDEO-FRAME-TWO--')];
export const SOUND_SAMPLES = [Buffer.from('AAC-SOUND-ONE'), Buffer.from('AAC-SOUND-TWO!')];
export const GPS_SAMPLE = Buffer.from('GPS5 +51.5074-000.1278 telemetry');
export const GPS = '+51.5074-000.1278/';
export const XMP_UUID = Buffer.from('be7acfcb97a942e89c71999491e3afac', 'hex');

export interface IsoOptions {
  /** A sound-only recording (an M4A) rather than a video. */
  audio?: boolean;
  /** Put the movie box after the media data rather than before it. */
  moovLast?: boolean;
  /** A telemetry track whose sample holds GPS_SAMPLE. */
  telemetry?: boolean;
  /** Point the first video sample at this offset instead of where it is. */
  videoOffset?: number;
  /** Point the telemetry sample at this offset instead of where it is. */
  telemetryOffset?: number;
  /** Add a movie fragment after the media data. */
  fragment?: boolean;
  /** Boxes added to the video track's sample table and sample entry, the movie, the fragment, or the file's end. */
  extra?: { stbl?: Buffer[]; entry?: Buffer[]; sound?: Buffer[]; telemetry?: Buffer[]; moov?: Buffer[]; moof?: Buffer[]; top?: Buffer[] };
}

/**
 * A phone clip: video and sound (or sound alone), user data with GPS, make and model, a title and a copyright, an
 * iTunes list with an artist, an encoder and gapless data, Apple's keyed location and model, a vendor box, an XMP
 * box with GPS and credits, and a free box holding an old copy of the location. Returns where each sample is.
 */
export function phoneClip(opts: IsoOptions = {}): { file: Buffer; samples: Array<{ at: number; bytes: Buffer }> } {
  const played = opts.audio ? SOUND_SAMPLES : [...VIDEO_SAMPLES, ...SOUND_SAMPLES];
  const all = [...played, ...(opts.telemetry ? [GPS_SAMPLE] : [])];
  const mdat = box('mdat', ...all);
  const ftyp = box('ftyp', opts.audio ? 'M4A ' : 'isom', u32(512), opts.audio ? 'M4A mp42isom' : 'isommp42');
  const xmp = box('uuid', XMP_UUID, xmpPacket('<dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li></rdf:Seq></dc:creator>', ' exif:GPSLatitude="51,30.2N" exif:GPSLongitude="0,7.65W" tiff:Model="Pixel 9"'));
  const build = (mdatAt: number) => {
    let at = mdatAt + 8;
    const place = (n: number) => {
      const o = at;
      at += n;
      return o;
    };
    const offsets = all.map((s) => place(s.length));
    const v = opts.audio ? [] : offsets.slice(0, 2);
    const a = opts.audio ? offsets.slice(0, 2) : offsets.slice(2, 4);
    if (opts.videoOffset !== undefined) (opts.audio ? a : v)[0] = opts.videoOffset;
    const t = opts.telemetry ? [opts.telemetryOffset ?? offsets[offsets.length - 1]] : [];
    const udta = box(
      'udta',
      box('\xa9xyz', u32(0x00120000), GPS),
      box('\xa9mak', u32(0x00050000), 'Apple'),
      box('\xa9mod', u32(0x00090000), 'iPhone 15'),
      box('\xa9nam', u32(0x000a0000), '12 Main St'),
      box('cprt', Buffer.alloc(6), '(c) 2026 Jane Doe\0'),
      full('meta', hdlr('mdir', ''), box('ilst', item('\xa9ART', 'Jane Doe'), item('\xa9too', 'Lavf60 on alice-macbook'), box('----', full('mean', 'com.apple.iTunes'), full('name', 'iTunSMPB'), data(' 00000000 00000840')), item('covr', 'COVER-ART-JPEG'))),
      box('free', 'old \xa9xyz +51.5074-000.1278/')
    );
    const mdta = box('meta', hdlr('mdta', ''), full('keys', u32(2), box('mdta', 'com.apple.quicktime.location.ISO6709'), box('mdta', 'com.apple.quicktime.model')), box('ilst', box(u32(1).toString('latin1'), item('data', '+51.5074-000.1278+010.000/')), box(u32(2).toString('latin1'), item('data', 'iPhone 15 Pro'))));
    const tracks = [
      ...(opts.audio ? [] : [trak('vide', 'Core Media Video', avc1('alice@studio-mac', opts.extra?.entry), VIDEO_SAMPLES.map((s) => s.length), v, { url: 'file:///Users/alice/Clinic/rec.mp4', udta: box('udta', box('\xa9xyz', u32(0), GPS)), stbl: opts.extra?.stbl })]),
      trak('soun', 'Core Media Audio', box('mp4a', Buffer.alloc(28), ...(opts.extra?.sound ?? [])), SOUND_SAMPLES.map((s) => s.length), a),
      ...(opts.telemetry ? [trak('meta', 'GoPro MET', box('gpmd', Buffer.alloc(8)), [GPS_SAMPLE.length], t, { extra: opts.extra?.telemetry })] : [])
    ];
    return box('moov', full('mvhd', Buffer.alloc(96)), ...tracks, udta, mdta, box('uuid', Buffer.alloc(16, 7), 'VENDOR SERIAL SN-99887'), ...(opts.fragment ? [box('mvex', full('trex', Buffer.alloc(20)))] : []), ...(opts.extra?.moov ?? []));
  };
  let file: Buffer;
  let mdatAt: number;
  const tail = [xmp, ...(opts.fragment ? [box('moof', full('mfhd', u32(1)), ...(opts.extra?.moof ?? []))] : []), ...(opts.extra?.top ?? [])];
  if (opts.moovLast) {
    mdatAt = ftyp.length;
    file = bytes(ftyp, mdat, build(mdatAt), ...tail);
  } else {
    mdatAt = ftyp.length + build(0).length;
    file = bytes(ftyp, build(mdatAt), mdat, ...tail);
  }
  let at = mdatAt + 8;
  const samples = all.map((s) => {
    const o = { at, bytes: s };
    at += s.length;
    return o;
  });
  return { file, samples };
}

// ---------------------------------------------------------------------------
// MP3
// ---------------------------------------------------------------------------

const syncsafe = (n: number) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
/** An ID3v2.3 or v2.4 text frame. */
const frame = (version: number, id: string, text: string) => {
  const body = bytes(Buffer.from([0]), text);
  return bytes(id, version === 4 ? syncsafe(body.length) : u32(body.length), Buffer.from([0, 0]), body);
};
export function id3(version: number, frames: Array<[string, string]>, flags = 0) {
  const body = Buffer.concat(frames.map(([id, text]) => frame(version, id, text)));
  return bytes('ID3', Buffer.from([version, 0, flags]), syncsafe(body.length), body);
}
/** One MPEG-1 Layer III frame (128 kbit/s, 44.1 kHz, 417 bytes), its body filled with `fill`. */
export const mpegFrame = (fill: number) => bytes(Buffer.from([0xff, 0xfb, 0x90, 0x00]), Buffer.alloc(413, fill));
export function id3v1(title: string, artist: string, comment: string) {
  const b = Buffer.alloc(128);
  b.write('TAG', 0, 'latin1');
  b.write(title, 3, 'latin1');
  b.write(artist, 33, 'latin1');
  b.write('Album', 63, 'latin1');
  b.write('2026', 93, 'latin1');
  b.write(comment, 97, 'latin1');
  b[127] = 12;
  return b;
}
export function apeTag(text: string) {
  const items = bytes(le32(Buffer.byteLength(text)), le32(0), 'Encoder\0', text);
  const footer = bytes('APETAGEX', le32(2000), le32(items.length + 32), le32(1), le32(0), Buffer.alloc(8));
  return bytes(items, footer);
}

// ---------------------------------------------------------------------------
// WebM
// ---------------------------------------------------------------------------

const idBytes = (id: number) => {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 0xff);
  return Buffer.from(out);
};
/** An EBML element with a size written in `width` bytes (8 by default leaves room for any size). */
export function el(id: number, ...parts: Array<Buffer | string>) {
  const body = bytes(...parts);
  const size = Buffer.alloc(8);
  size.writeBigUInt64BE(BigInt(body.length) | (1n << 56n));
  return bytes(idBytes(id), size, body);
}
export const unknownSize = (id: number, ...parts: Array<Buffer | string>) => bytes(idBytes(id), Buffer.from([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), ...parts);
const simpleTag = (name: string, value: string) => el(0x67c8, el(0x45a3, name), el(0x4487, value));
export const WEBM_FRAME = Buffer.from('VP9-KEYFRAME-BYTES');

/** A MediaRecorder-style WebM: a segment and cluster of unknown size, then tags after the cluster. */
export function recordedWebm() {
  const header = el(0x1a45dfa3, el(0x4282, 'webm'), el(0x4287, Buffer.from([4])));
  const info = el(0x1549a966, el(0x2ad7b1, Buffer.from([0x0f, 0x42, 0x40])), el(0x7ba9, '12 Main St'), el(0x4d80, 'Lavf60'), el(0x5741, 'alice@studio-mac'));
  const tracks = el(0x1654ae6b, el(0xae, el(0xd7, Buffer.from([1])), el(0x83, Buffer.from([1])), el(0x86, 'V_VP9'), el(0x536e, 'Alice’s iPhone camera'), el(0x258688, 'libvpx on alice-macbook')));
  const cluster = unknownSize(0x1f43b675, el(0xe7, Buffer.from([0])), el(0xa3, Buffer.from([0x81, 0, 0, 0x80]), WEBM_FRAME));
  const tags = el(
    0x1254c367,
    el(0x7373, el(0x63c0, el(0x68ca, Buffer.from([50]))), simpleTag('ARTIST', 'Jane Doe'), simpleTag('LOCATION', GPS), el(0xbf, Buffer.alloc(4, 9))),
    el(0x7373, el(0x63c0), simpleTag('ENCODER', 'Pixel 9 Recorder'))
  );
  const attachments = el(0x1941a469, el(0x61a7, el(0x466e, 'cover.jpg'), el(0x465c, 'COVER-ART')));
  return bytes(header, unknownSize(0x18538067, info, tracks, cluster, tags, attachments));
}

// ---------------------------------------------------------------------------
// Ogg
// ---------------------------------------------------------------------------

/** Ogg's CRC, written out independently of the cleaner's. */
export function oggCrc(page: Buffer): number {
  let crc = 0;
  for (const byte of page) {
    crc ^= byte << 24;
    for (let k = 0; k < 8; k++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
    crc >>>= 0;
  }
  return crc;
}
function oggPage(serial: number, seq: number, flags: number, granule: bigint, lacing: number[], body: Buffer) {
  const head = Buffer.alloc(27);
  head.write('OggS', 0, 'latin1');
  head[5] = flags;
  head.writeBigInt64LE(granule, 6);
  head.writeUInt32LE(serial, 14);
  head.writeUInt32LE(seq, 18);
  head[26] = lacing.length;
  const page = bytes(head, Buffer.from(lacing), body);
  page.writeUInt32LE(oggCrc(page), 22);
  return page;
}
const lacingFor = (n: number) => [...Array(Math.floor(n / 255)).fill(255), n % 255];
export function vorbisComments(comments: string[]) {
  const vendor = 'Xiph.Org libVorbis I 20200704';
  return bytes('\x03vorbis', le32(vendor.length), vendor, le32(comments.length), ...comments.flatMap((c) => [le32(Buffer.byteLength(c)), Buffer.from(c, 'utf8')]), Buffer.from([1]));
}
/** A Vorbis recording whose comment packet runs across two pages, followed by one page of sound. */
export function vorbisRecording(comments: string[]) {
  const id = bytes('\x01vorbis', le32(0), Buffer.from([1]), le32(8000), le32(0), le32(64000), le32(0), Buffer.from([0xb8, 1]));
  const packet = vorbisComments(comments);
  const setup = Buffer.from('\x05vorbis-SETUP', 'latin1');
  const laces = lacingFor(packet.length);
  // The comment packet's first 255 bytes end the second page; the rest, and the setup header, the third.
  const second = oggPage(7, 1, 0, 0n, [255], packet.subarray(0, 255));
  const third = oggPage(7, 2, 1, 0n, [...laces.slice(1), ...lacingFor(setup.length)], bytes(packet.subarray(255), setup));
  return bytes(oggPage(7, 0, 2, 0n, [id.length], id), second, third, oggPage(7, 3, 4, 8000n, [20], Buffer.alloc(20, 0x33)));
}

// ---------------------------------------------------------------------------
// WAV
// ---------------------------------------------------------------------------

const chunk = (id: string, body: Buffer | string) => {
  const b = bytes(body);
  return bytes(id, le32(b.length), b, Buffer.alloc(b.length & 1));
};
export const WAV_SOUND = Buffer.alloc(1001, 0x2a);
/** A field recorder's WAV: broadcast extension and iXML naming the device and place, INFO, sampler data and sound. */
export function fieldRecording() {
  const fmt = bytes(Buffer.from([1, 0, 1, 0]), le32(8000), le32(8000), Buffer.from([1, 0, 8, 0]));
  const info = bytes('INFO', chunk('INAM', '12 Main St\0'), chunk('IART', 'Jane Doe\0'), chunk('ICOP', '(c) 2026 Jane Doe\0'), chunk('ISFT', 'Zoom H5 v2.0\0'));
  const body = bytes(
    'WAVE',
    chunk('fmt ', fmt),
    chunk('bext', 'Recorded on Zoom H5 SN123456'),
    chunk('LIST', info),
    chunk('data', WAV_SOUND),
    chunk('iXML', '<BWFXML><LOCATION><LOCATION_NAME>Home studio</LOCATION_NAME></LOCATION></BWFXML>'),
    chunk('smpl', bytes(Buffer.alloc(36), 'serial=SN123456'))
  );
  return bytes('RIFF', le32(body.length), body);
}
