/**
 * Private metadata in videos and recordings (#2197): a website export publishes a phone's clip or a recorder's file
 * without where it was made or what made it, and plays exactly as before.
 */
import { describe, expect, it } from 'vitest';
import { audioInfo } from '../../src/main/project/audio';
import { mp4Tracks, webmTracks } from '../../src/main/project/assets';
import { cleanMedia, mediaMetadata, sniffMediaType } from '../../src/main/project/media-metadata';
import { GPS, GPS_SAMPLE, WAV_SOUND, WEBM_FRAME, apeTag, box, el, fieldRecording, id3, id3v1, mpegFrame, oggCrc, phoneClip, recordedWebm, unknownSize, vorbisRecording } from './fixtures/media';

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
  for (const s of secrets) expect(text(out), s).not.toContain(s);
};

describe('MP4 and M4A', () => {
  const SECRETS = [GPS, '+51.5074', '51,30.2N', 'iPhone 15', 'Apple', 'Pixel 9', '12 Main St', 'alice', 'Lavf60', 'COVER-ART', 'VENDOR SERIAL', 'Core Media', 'quicktime.location', 'Clinic'];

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
    const plain = Buffer.concat([box('ftyp', 'isom', Buffer.alloc(4), 'isom'), box('moov', box('mvhd', Buffer.alloc(100))), box('mdat', 'x')]);
    expect(cleanMedia(plain)).toMatchObject({ changed: false, location: false, device: false, data: plain });
  });
});

describe('MP3', () => {
  it('keeps credits and every audio frame, and drops titles, private frames, encoders and tags between frames', () => {
    const frames = [mpegFrame(0x11), mpegFrame(0x22), mpegFrame(0x33)];
    const front = id3(3, [['TIT2', '12 Main St'], ['TPE1', 'Jane Doe'], ['TCOP', '2026 Jane Doe'], ['PRIV', 'owner@example.com'], ['TSSE', 'Recorder on Pixel 9'], ['COMM', 'recorded at home']]);
    const middle = id3(4, [['PRIV', `GPS ${GPS}`]]);
    const file = Buffer.concat([front, frames[0], frames[1], middle, frames[2], apeTag('Recorder on Pixel 9'), id3v1('12 Main St', 'Jane Doe', 'recorded at home')]);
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
    const v22 = Buffer.concat([Buffer.from('ID3\x02\x00\x00', 'latin1'), Buffer.from([0, 0, 0, 30]), Buffer.from('TT2\x00\x00\x0c\x0012 Main St.TP1\x00\x00\x06\x00Jane\x00', 'latin1').subarray(0, 30), mpegFrame(0x44)]);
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
    const comments = ['ARTIST=Jane Doe', 'COPYRIGHT=2026 Jane Doe', 'TITLE=12 Main St', `LOCATION=${GPS}`, 'ENCODER=Pixel 9 Recorder', `DESCRIPTION=${'notes '.repeat(50)}`, 'REPLAYGAIN_TRACK_GAIN=-3.2 dB'];
    const file = vorbisRecording(comments);
    const before = audioInfo(file, 'ogg');
    expect(before.ok).toBe(true);
    const r = clean(file);
    expect(r).toMatchObject({ changed: true, location: true, device: true });
    expect(r.data.length).toBe(file.length);
    expectGone(r.data, ['12 Main St', GPS, 'Pixel 9', 'notes']);
    for (const kept of ['ARTIST=Jane Doe', 'COPYRIGHT=2026 Jane Doe', 'REPLAYGAIN_TRACK_GAIN=-3.2 dB', 'libVorbis']) expect(text(r.data)).toContain(kept);
    // Every page's checksum is right.
    for (let at = 0; at < r.data.length; ) {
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
    const file = vorbisRecording(['ARTIST=Jane']);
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
