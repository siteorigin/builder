/**
 * Private metadata in videos and recordings (#2197): a website export publishes a phone's clip or a recorder's file
 * without where it was made or what made it, and plays exactly as before.
 */
import { describe, expect, it } from 'vitest';
import { audioInfo } from '../../src/main/project/audio';
import { mp4Tracks, webmTracks } from '../../src/main/project/assets';
import { cleanMedia, mediaMetadata, sniffMediaType } from '../../src/main/project/media-metadata';
import {
  GPS,
  GPS_SAMPLE,
  WAV_SOUND,
  WEBM_FRAME,
  apeTag,
  box,
  el,
  fieldRecording,
  full,
  id3,
  id3v1,
  mpegFrame,
  oggCrc,
  phoneClip,
  recordedWebm,
  unknownSize,
  vorbisRecording,
  XMP_UUID
} from './fixtures/media';

/** Clean `input`, checking the input is untouched and a second pass finds nothing more. */
function clean(input: Buffer) {
  const copy = Buffer.from(input);
  const r = cleanMedia(input);
  expect(r).not.toBeNull();
  expect(input.equals(copy)).toBe(true);
  const again = cleanMedia(r!.data);
  expect(again?.changed).toBe(false);
  expect(again?.data).toBe(r!.data);
  return r!;
}
const text = (b: Buffer) => b.toString('latin1');
const expectGone = (out: Buffer, secrets: string[]) => {
  for (const s of secrets) {
    expect(text(out), s).not.toContain(s);
    expect(out.toString('utf8'), s).not.toContain(s);
  }
};

describe('MP4 and M4A', () => {
  const SECRETS = [
    GPS,
    '+51.5074',
    '51,30.2N',
    'iPhone 15',
    'Apple',
    'Pixel 9',
    '12 Main St',
    'alice',
    'Lavf60',
    'COVER-ART',
    'VENDOR SERIAL',
    'Core Media',
    'quicktime.location',
    'Clinic'
  ];

  it('removes location, device and account details in place and keeps every sample, credit and offset', () => {
    for (const moovLast of [false, true]) {
      const { file, samples } = phoneClip({ moovLast });
      const r = clean(file);
      expect(r).toMatchObject({ changed: true, location: true, device: true });
      const out = r.data;
      expect(out.length).toBe(file.length);
      expectGone(out, SECRETS);
      // Credits stay, as does the encoder's delay for gapless playback.
      expect(text(out)).toContain('Jane Doe');
      expect(text(out)).toContain('(c) 2026 Jane Doe');
      expect(text(out)).toContain('iTunSMPB');
      expect(out.toString('utf8')).toContain('<rdf:li>Jane Doe</rdf:li>');
      for (const s of samples) expect(out.subarray(s.at, s.at + s.bytes.length).equals(s.bytes)).toBe(true);
      expect(mp4Tracks(out)).toBe('video');
    }
  });

  it('cleans a voice memo the same way, and it still reads as a recording with its length', () => {
    const { file } = phoneClip({ audio: true });
    expect(audioInfo(file, 'm4a').ok).toBe(true);
    const r = clean(file);
    expect(r.location).toBe(true);
    expectGone(r.data, SECRETS);
    expect(audioInfo(r.data, 'm4a')).toEqual(audioInfo(file, 'm4a'));
  });

  it('removes a telemetry track and zeroes the GPS its samples hold', () => {
    const { file, samples } = phoneClip({ telemetry: true });
    expect(text(file)).toContain(text(GPS_SAMPLE));
    const r = clean(file);
    expectGone(r.data, [text(GPS_SAMPLE), 'GoPro', 'gpmd']);
    for (const s of samples.slice(0, 4)) expect(r.data.subarray(s.at, s.at + s.bytes.length).equals(s.bytes)).toBe(true);
    const gps = samples[4];
    expect(r.data.subarray(gps.at, gps.at + gps.bytes.length).every((b) => b === 0)).toBe(true);
    expect(mp4Tracks(r.data)).toBe('video');
  });

  it('refuses a file whose samples lie where metadata would be rewritten, rather than damage it', () => {
    const { file } = phoneClip();
    const located = text(file).indexOf('iPhone 15');
    // A video sample said to be inside the user data's model string.
    expect(cleanMedia(phoneClip({ videoOffset: located }).file)).toBeNull();
    // A telemetry sample outside the media data.
    expect(cleanMedia(phoneClip({ telemetry: true, telemetryOffset: located }).file)).toBeNull();
    // A telemetry track whose samples are in fragments, which are not followed.
    expect(cleanMedia(phoneClip({ telemetry: true, fragment: true }).file)).toBeNull();
    // A fragmented file without one is cleaned.
    expect(cleanMedia(phoneClip({ fragment: true }).file)?.changed).toBe(true);
  });

  it('refuses damaged files and leaves an already clean one as it is', () => {
    const { file } = phoneClip();
    expect(cleanMedia(file.subarray(0, file.length - 3))).toBeNull();
    expect(cleanMedia(Buffer.concat([box('ftyp', 'isom', Buffer.alloc(4)), box('mdat', 'x')]))).toBeNull();
    // A movie with nothing to play is no video this follows.
    expect(
      cleanMedia(
        Buffer.concat([box('ftyp', 'isom', Buffer.alloc(4), 'isom'), box('moov', box('mvhd', Buffer.alloc(100))), box('mdat', 'x')])
      )
    ).toBeNull();
    const plain = cleanMedia(file)!.data;
    expect(cleanMedia(plain)).toMatchObject({ changed: false, location: false, device: false, data: plain });
  });
});

describe('MP3', () => {
  it('keeps credits and every audio frame, and drops titles, private frames, encoders and tags between frames', () => {
    const frames = [mpegFrame(0x11), mpegFrame(0x22), mpegFrame(0x33)];
    const front = id3(3, [
      ['TIT2', '12 Main St'],
      ['TPE1', 'Jane Doe'],
      ['TCOP', '2026 Jane Doe'],
      ['PRIV', 'owner@example.com'],
      ['TSSE', 'Recorder on Pixel 9'],
      ['COMM', 'recorded at home']
    ]);
    const middle = id3(4, [['PRIV', `GPS ${GPS}`]]);
    const file = Buffer.concat([
      front,
      frames[0],
      frames[1],
      middle,
      frames[2],
      apeTag('Recorder on Pixel 9'),
      id3v1('12 Main St', 'Jane Doe', 'recorded at home')
    ]);
    expect(audioInfo(file, 'mp3').ok).toBe(true);
    const r = clean(file);
    expect(r).toMatchObject({ changed: true, device: true });
    expectGone(r.data, ['12 Main St', 'owner@example.com', 'Pixel 9', 'recorded at home', GPS, 'APETAGEX']);
    expect(text(r.data)).toContain('Jane Doe');
    expect(text(r.data)).toContain('2026 Jane Doe');
    expect(r.data.includes(Buffer.concat(frames))).toBe(true);
    // The ID3v1 tag keeps its artist, album, year and genre.
    const v1 = r.data.subarray(r.data.length - 128);
    expect(text(v1.subarray(0, 3))).toBe('TAG');
    expect(text(v1.subarray(33, 41))).toBe('Jane Doe');
    expect(v1[127]).toBe(12);
    // All three frames play: the tags between and after them, which hid the last one, are gone.
    expect(audioInfo(r.data, 'mp3')).toEqual({ ok: true, duration: 0.078 });
  });

  it('cleans a v2.2 tag and an MP3 without tags, and refuses one that is not audio', () => {
    const v22 = Buffer.concat([
      Buffer.from('ID3\x02\x00\x00', 'latin1'),
      Buffer.from([0, 0, 0, 30]),
      Buffer.from('TT2\x00\x00\x0c\x0012 Main St.TP1\x00\x00\x06\x00Jane\x00', 'latin1').subarray(0, 30),
      mpegFrame(0x44)
    ]);
    const r = clean(v22);
    expectGone(r.data, ['12 Main St']);
    expect(text(r.data)).toContain('Jane');
    const bare = Buffer.concat([mpegFrame(0x55), mpegFrame(0x66)]);
    expect(cleanMedia(bare)).toMatchObject({ changed: false, data: bare });
    expect(cleanMedia(Buffer.concat([id3(3, [['TPE1', 'Jane']]), Buffer.from('<html>not audio</html>')]))).toBeNull();
  });
});

describe('WebM', () => {
  it('voids tags other than credits, attachments, the title and track names in place, and still plays', () => {
    const file = recordedWebm();
    expect(webmTracks(file)).toBe('video');
    const r = clean(file);
    expect(r).toMatchObject({ changed: true, location: true, device: true });
    expect(r.data.length).toBe(file.length);
    expectGone(r.data, ['12 Main St', GPS, 'Pixel 9', 'alice', 'Alice’s', 'COVER-ART', 'cover.jpg', 'Lavf60']);
    expect(r.data.toString('utf8')).toContain('Jane Doe');
    expect(text(r.data)).toContain('ARTIST');
    expect(r.data.indexOf(WEBM_FRAME)).toBe(file.indexOf(WEBM_FRAME));
    expect(webmTracks(r.data)).toBe('video');
  });

  it('refuses an element of unknown size that may not have one', () => {
    const header = el(0x1a45dfa3, el(0x4282, 'webm'));
    expect(cleanMedia(Buffer.concat([header, unknownSize(0x18538067, unknownSize(0x1254c367, 'x'))]))).toBeNull();
  });
});

describe('Ogg', () => {
  it('rebuilds the comment packet at the same length across pages, with fresh checksums', () => {
    const comments = [
      'ARTIST=Jane Doe',
      'COPYRIGHT=2026 Jane Doe',
      'TITLE=12 Main St',
      `LOCATION=${GPS}`,
      'ENCODER=Pixel 9 Recorder',
      `DESCRIPTION=${'notes '.repeat(50)}`,
      'REPLAYGAIN_TRACK_GAIN=-3.2 dB'
    ];
    const file = vorbisRecording(comments);
    const before = audioInfo(file, 'ogg');
    expect(before.ok).toBe(true);
    const r = clean(file);
    expect(r).toMatchObject({ changed: true, location: true, device: true });
    expect(r.data.length).toBe(file.length);
    expectGone(r.data, ['12 Main St', GPS, 'Pixel 9', 'notes']);
    for (const kept of ['ARTIST=Jane Doe', 'COPYRIGHT=2026 Jane Doe', 'REPLAYGAIN_TRACK_GAIN=-3.2 dB'])
      expect(text(r.data)).toContain(kept);
    // Every page's checksum is right.
    for (let at = 0; at < r.data.length;) {
      const page = r.data.subarray(at);
      const segments = page[26];
      const length = 27 + segments + [...page.subarray(27, 27 + segments)].reduce((s, n) => s + n, 0);
      const copy = Buffer.from(page.subarray(0, length));
      const crc = copy.readUInt32LE(22);
      copy.writeUInt32LE(0, 22);
      expect(oggCrc(copy)).toBe(crc);
      at += length;
    }
    expect(audioInfo(r.data, 'ogg')).toEqual(before);
  });

  it('refuses a stream that is neither Vorbis nor Opus', () => {
    const file = vorbisRecording([`ARTIST=${'Jane '.repeat(60)}`]);
    expect(cleanMedia(file)).not.toBeNull();
    const theora = Buffer.from(file);
    theora.write('theora', 28 + 1, 'latin1');
    expect(cleanMedia(theora)).toBeNull();
  });
});

describe('WAV', () => {
  it('keeps the sound, artist and copyright, and drops the recorder, the place and sampler data', () => {
    const file = fieldRecording();
    const before = audioInfo(file, 'wav');
    expect(before.ok).toBe(true);
    const r = clean(file);
    expect(r).toMatchObject({ changed: true, location: true, device: true });
    expectGone(r.data, ['Zoom', 'SN123456', 'Home studio', '12 Main St', 'LOCATION']);
    expect(text(r.data)).toContain('Jane Doe');
    expect(text(r.data)).toContain('(c) 2026 Jane Doe');
    expect(r.data.includes(WAV_SOUND)).toBe(true);
    expect(r.data.readUInt32LE(4)).toBe(r.data.length - 8);
    expect(audioInfo(r.data, 'wav')).toEqual(before);
  });

  it('refuses a WAV with no sound in it', () => {
    const file = fieldRecording();
    const at = file.indexOf('data');
    const broken = Buffer.from(file);
    broken.write('dat_', at, 'latin1');
    expect(cleanMedia(broken)).toBeNull();
  });
});

describe('sniffing', () => {
  it('knows media by its first bytes and never a photo or a page', () => {
    expect(sniffMediaType(phoneClip().file)).toBe('iso');
    expect(sniffMediaType(recordedWebm())).toBe('webm');
    expect(sniffMediaType(vorbisRecording([]))).toBe('ogg');
    expect(sniffMediaType(fieldRecording())).toBe('wav');
    expect(sniffMediaType(id3(3, []))).toBe('mp3');
    expect(sniffMediaType(Buffer.concat([box('ftyp', 'avif', Buffer.alloc(4), 'avifmif1')]))).toBeNull();
    expect(sniffMediaType(Buffer.from('<!doctype html><html></html>'))).toBeNull();
    expect(mediaMetadata(phoneClip().file)).toEqual({ location: true, device: true });
  });
});

describe('structures the cleaner refuses or follows further (#2197 review)', () => {
  it('refuses a sample table with two chunk-offset tables, a run not starting at the first chunk, or an impossible count', () => {
    expect(cleanMedia(phoneClip({ extra: { stbl: [full('co64', Buffer.alloc(4))] } }).file)).toBeNull();
    const { file } = phoneClip();
    const stsc = file.indexOf('stsc') + 8;
    const shifted = Buffer.from(file);
    shifted.writeUInt32BE(2, stsc + 4);
    expect(cleanMedia(shifted)).toBeNull();
    // A fixed sample size of 1 with four billion samples is refused at once, not counted out.
    const stsz = file.indexOf('stsz') + 8;
    const huge = Buffer.from(file);
    huge.writeUInt32BE(1, stsz);
    huge.writeUInt32BE(0xffffffff, stsz + 4);
    const t = Date.now();
    expect(cleanMedia(huge)).toBeNull();
    expect(Date.now() - t).toBeLessThan(1000);
  });

  it('removes vendor boxes from a sample table, a sample entry, a fragment and event messages', () => {
    const vendor = (label: string) => box('uuid', Buffer.alloc(16, 3), label);
    const extra = {
      stbl: [vendor('STBL-SECRET')],
      entry: [vendor('ENTRY-SECRET')],
      moof: [vendor('MOOF-SECRET')],
      top: [full('emsg', 'urn:x\0GPS-EVENT\0')]
    };
    const r = clean(phoneClip({ fragment: true, extra }).file);
    expectGone(r.data, ['STBL-SECRET', 'ENTRY-SECRET', 'MOOF-SECRET', 'GPS-EVENT']);
    expect(text(r.data)).toContain('avcC');
  });

  it('refuses metadata that places items in the media data, and a compressed movie', () => {
    expect(
      cleanMedia(
        phoneClip({
          extra: { moov: [full('meta', full('hdlr', Buffer.alloc(4), 'pict', Buffer.alloc(13)), full('iloc', Buffer.alloc(4)))] }
        }).file
      )
    ).toBeNull();
    expect(
      cleanMedia(
        phoneClip({
          extra: {
            moov: [box('udta', full('meta', full('hdlr', Buffer.alloc(4), 'pict', Buffer.alloc(13)), full('iloc', Buffer.alloc(4))))]
          }
        }).file
      )
    ).toBeNull();
    expect(cleanMedia(phoneClip({ extra: { moov: [box('cmov', box('dcom', 'zlib'))] } }).file)).toBeNull();
    // Nor may a removed track carry such metadata away and leave its items behind.
    const items = box('udta', full('meta', full('hdlr', Buffer.alloc(4), 'pict', Buffer.alloc(13)), full('iloc', Buffer.alloc(4))));
    expect(cleanMedia(phoneClip({ telemetry: true, extra: { telemetry: [items] } }).file)).toBeNull();
  });

  it('removes a vendor box from a QuickTime sound entry’s decoder settings', () => {
    const r = clean(
      phoneClip({ extra: { sound: [box('wave', box('frma', 'mp4a'), box('uuid', Buffer.alloc(16, 5), 'WAVE-SECRET'))] } }).file
    );
    expectGone(r.data, ['WAVE-SECRET']);
    expect(text(r.data)).toContain('frma');
  });

  it('refuses a nested box that claims to run to the end, and leaves an XMP box’s credits in place', () => {
    const { file } = phoneClip();
    const stts = file.indexOf('stts') - 4;
    const zeroSize = Buffer.from(file);
    zeroSize.writeUInt32BE(0, stts);
    expect(cleanMedia(zeroSize)).toBeNull();
    const r = clean(file);
    const at = r.data.indexOf(XMP_UUID);
    expect(r.data.subarray(at + 16, at + 400).toString('utf8')).toContain('Jane Doe');
  });

  it('drops anything between and after MP3 frames that is not a frame or a tag, and never a frame that ends in TAG', () => {
    const last = mpegFrame(0x77);
    last.write('TAG', last.length - 128, 'latin1');
    const file = Buffer.concat([
      mpegFrame(0x11),
      Buffer.from(`home at ${GPS}`),
      mpegFrame(0x22),
      last,
      Buffer.from('LYRICSBEGININD00002LYRICS200'),
      apeTag('Pixel 9'),
      Buffer.alloc(4)
    ]);
    const r = clean(file);
    expectGone(r.data, [GPS, 'LYRICS', 'Pixel 9', 'APETAGEX']);
    expect(r.data.equals(Buffer.concat([mpegFrame(0x11), mpegFrame(0x22), last]))).toBe(true);
  });

  it('keeps an MP3 with a large APE cover image, and a frame after a gap just before the ID3v1 tag', () => {
    const picture = Buffer.concat([
      Buffer.alloc(4),
      Buffer.alloc(4),
      Buffer.from('Cover Art (Front)\0', 'latin1'),
      Buffer.alloc(20000, 0x5a)
    ]);
    const items = Buffer.concat([
      Buffer.from([(picture.length - 8) & 0xff, ((picture.length - 8) >> 8) & 0xff, 0, 0]),
      picture.subarray(4)
    ]);
    const footer = Buffer.alloc(32);
    footer.write('APETAGEX', 0, 'latin1');
    footer.writeUInt32LE(2000, 8);
    footer.writeUInt32LE(items.length + 32, 12);
    footer.writeUInt32LE(1, 16);
    const frames = [mpegFrame(0x11), mpegFrame(0x22), mpegFrame(0x33)];
    const r = clean(Buffer.concat([...frames, items, footer]));
    expect(r.data.equals(Buffer.concat(frames))).toBe(true);
    // An APE tag holding bytes that look like frames, with padding after its footer, still goes whole.
    const hidden = Buffer.concat([
      Buffer.from([0, 0, 0, 0, 0, 0, 0, 0]),
      Buffer.from('Cover\0', 'latin1'),
      mpegFrame(0x44),
      Buffer.from(`GPS ${GPS}`),
      mpegFrame(0x55),
      mpegFrame(0x66)
    ]);
    const hiddenFooter = Buffer.from(footer);
    hiddenFooter.writeUInt32LE(hidden.length + 32, 12);
    const padded = clean(Buffer.concat([...frames, hidden, hiddenFooter, Buffer.alloc(4)]));
    expectGone(padded.data, [GPS, 'APETAGEX']);
    expect(padded.data.subarray(0, 3 * frames[0].length).equals(Buffer.concat(frames))).toBe(true);
    const gap = clean(Buffer.concat([frames[0], frames[1], Buffer.from([0]), frames[2], id3v1('Home', 'Jane Doe', '')]));
    expect(gap.data.includes(frames[2])).toBe(true);
    expect(gap.data.length).toBe(3 * frames[0].length + 128);
  });

  it('refuses a second WebM joined onto one of unknown size, and zeroes padding and free-text targets it keeps', () => {
    expect(cleanMedia(Buffer.concat([recordedWebm(), recordedWebm()]))).toBeNull();
    const header = el(0x1a45dfa3, el(0x4282, 'webm'));
    const tags = el(
      0x1254c367,
      el(
        0x7373,
        el(0x63c0, el(0x68ca, Buffer.from([50])), el(0x63ca, 'HOME-STUDIO')),
        el(0x67c8, el(0x45a3, 'ARTIST'), el(0x4487, 'Jane Doe'))
      )
    );
    const cluster = unknownSize(
      0x1f43b675,
      el(0xe7, Buffer.from([0])),
      el(0xec, `void ${GPS}`),
      el(0xa3, Buffer.from([0x81, 0, 0, 0x80]), WEBM_FRAME)
    );
    const tracks = el(0x1654ae6b, el(0xae, el(0xd7, Buffer.from([1])), el(0x83, Buffer.from([1])), el(0x86, 'V_VP9')));
    const r = clean(Buffer.concat([header, unknownSize(0x18538067, tracks, cluster, tags)]));
    expectGone(r.data, [GPS, 'HOME-STUDIO']);
    expect(text(r.data)).toContain('Jane Doe');
    expect(webmTracks(r.data)).toBe('video');
  });

  it('empties an Ogg encoder’s vendor string and refuses a serial that starts again', () => {
    const file = vorbisRecording([`ARTIST=${'Jane '.repeat(60)}`]);
    const r = clean(file);
    expect(r.device).toBe(true);
    expectGone(r.data, ['libVorbis']);
    expect(audioInfo(r.data, 'ogg')).toEqual(audioInfo(file, 'ogg'));
    expect(cleanMedia(Buffer.concat([file, file]))).toBeNull();
  });

  it('never takes a WAV’s metadata after an empty sound chunk for sound', () => {
    const le = (n: number) => {
      const b = Buffer.alloc(4);
      b.writeUInt32LE(n);
      return b;
    };
    const ixml = Buffer.from(`<BWFXML><LOCATION>${GPS}</LOCATION></BWFXML>`);
    const body = Buffer.concat([
      Buffer.from('WAVEfmt ', 'latin1'),
      le(16),
      Buffer.from([1, 0, 1, 0]),
      le(8000),
      le(8000),
      Buffer.from([1, 0, 8, 0]),
      Buffer.from('data', 'latin1'),
      le(0),
      Buffer.from('iXML', 'latin1'),
      le(ixml.length),
      ixml
    ]);
    expect(cleanMedia(Buffer.concat([Buffer.from('RIFF', 'latin1'), le(body.length), body]))).toBeNull();
    // Nor after one whose size says only "to the end", in a file that measures itself.
    const open = Buffer.from(body);
    open.writeUInt32LE(0xffffffff, open.indexOf('data') + 4);
    expect(cleanMedia(Buffer.concat([Buffer.from('RIFF', 'latin1'), le(body.length), open]))).toBeNull();
    // Nor after the end the file's header measures.
    const short = Buffer.concat([
      Buffer.from('WAVEfmt ', 'latin1'),
      le(16),
      Buffer.from([1, 0, 1, 0]),
      le(8000),
      le(8000),
      Buffer.from([1, 0, 8, 0]),
      Buffer.from('data', 'latin1'),
      le(0)
    ]);
    expect(
      cleanMedia(
        Buffer.concat([
          Buffer.from('RIFF', 'latin1'),
          le(short.length),
          short,
          Buffer.alloc(8),
          Buffer.from('iXML', 'latin1'),
          le(ixml.length),
          ixml
        ])
      )
    ).toBeNull();
    // A recording still being written, measured nowhere, plays to its end.
    const sound = Buffer.alloc(800, 0x2a);
    const streaming = Buffer.concat([
      Buffer.from('RIFF', 'latin1'),
      le(0xffffffff),
      short.subarray(0, short.length - 4),
      le(0xffffffff),
      sound
    ]);
    const r = clean(streaming);
    expect(r.data.includes(sound)).toBe(true);
    expect(audioInfo(r.data, 'wav')).toEqual(audioInfo(streaming, 'wav'));
  });
});
