/**
 * A website export ships videos and recordings without where they were recorded or what recorded them (#2197): the
 * staged copy is cleaned before the build, the finished build is checked again, and the project keeps its originals.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, brotliDecompressSync, constants, gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterState } from '@catalogue/starters';
import type { AssetRecord } from '@shared/types';
import {
  cleanBuiltSite,
  cleanWebsiteMedia,
  locatedMedia,
  mediaLocationKeptNote,
  mediaLocationRemovedNote,
  uncleanableMediaMessage,
  uncleanableMessage
} from '../../src/main/export';
import { cleanMedia } from '../../src/main/project/media-metadata';
import { unpackWithin } from '../../src/main/precompressed';
import { fieldRecording, id3, mpegFrame, phoneClip, recordedWebm } from './fixtures/media';
import { geotaggedJpeg } from './fixtures/photos';

// The real unpacking, watched for the limit each copy is unpacked within.
vi.mock('../../src/main/precompressed', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/precompressed')>();
  return { ...real, unpackWithin: vi.fn(real.unpackWithin) };
});

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-export-media-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const put = (root: string, rel: string, data: Buffer | string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), data);
};
const media = (id: string, name: string, file: string, kind: 'video' | 'audio'): AssetRecord => ({
  id,
  name,
  file,
  kind,
  mime: kind === 'video' ? 'video/mp4' : 'audio/mp4',
  bytes: 1,
  hash: 'x',
  createdAt: ''
});
const SECRETS = /iPhone 15|\+51\.5074|alice|Zoom H5|Pixel 9|12 Main St/;

describe('website videos and recordings', () => {
  it('cleans every video and recording the staged website ships, by asset name or path, without touching the original', async () => {
    const state = createStarterState('blank', 'Test', false);
    const clip = media('clip', 'Studio tour', 'static/assets/tour-11111111.mp4', 'video');
    const memo = media('memo', 'Field notes', 'static/assets/notes-22222222.m4a', 'audio');
    state.assets.assets = { clip, memo };
    const dir = temp();
    const original = join(temp(), 'tour.mp4');
    writeFileSync(original, phoneClip().file);
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    // The staging copy links the project's file: the cleaned one is renamed into place, never written through.
    linkSync(original, join(dir, clip.file));
    put(dir, memo.file, phoneClip({ audio: true }).file);
    // Outside the library: a hand-added recording, a clip imported by code, and one known by its bytes alone.
    put(dir, 'static/sounds/room.wav', fieldRecording());
    put(dir, 'src/lib/siteorigin/custom/intro.webm', recordedWebm());
    put(dir, 'static/downloads/clip', phoneClip().file);
    put(dir, 'static/readme.txt', 'plain text');
    const result = await cleanWebsiteMedia(dir, state);
    expect(result).toEqual({
      located: ['Field notes', 'Studio tour', 'src/lib/siteorigin/custom/intro.webm', 'static/downloads/clip', 'static/sounds/room.wav'],
      failed: []
    });
    for (const f of [clip.file, memo.file, 'static/sounds/room.wav', 'src/lib/siteorigin/custom/intro.webm', 'static/downloads/clip']) {
      const bytes = readFileSync(join(dir, f));
      expect(bytes.toString('latin1'), f).not.toMatch(SECRETS);
      expect(cleanMedia(bytes)!.changed, f).toBe(false);
    }
    expect(readFileSync(original).equals(phoneClip().file)).toBe(true);
    expect(uncleanableMessage({ located: [], failed: [] }, result)).toBeUndefined();
  });

  it('rewrites a file with device details and no location, a precompressed copy beside it, and leaves a photo named as a video to the photo pass', async () => {
    const state = createStarterState('blank', 'Test', false);
    const dir = temp();
    const song = Buffer.concat([
      id3(3, [
        ['TPE1', 'Jane Doe'],
        ['TSSE', 'Recorder on Pixel 9']
      ]),
      mpegFrame(0x11),
      mpegFrame(0x22)
    ]);
    put(dir, 'static/song.mp3', song);
    put(dir, 'static/tour.mp4', phoneClip().file);
    put(dir, 'static/tour.mp4.gz', gzipSync(phoneClip().file));
    put(dir, 'static/portrait.mp4', geotaggedJpeg());
    const result = await cleanWebsiteMedia(dir, state);
    expect(result).toEqual({ located: ['static/tour.mp4'], failed: [] });
    expect(readFileSync(join(dir, 'static/song.mp3')).toString('latin1')).not.toContain('Pixel 9');
    expect(gunzipSync(readFileSync(join(dir, 'static/tour.mp4.gz'))).equals(readFileSync(join(dir, 'static/tour.mp4')))).toBe(true);
    expect(readFileSync(join(dir, 'static/portrait.mp4')).equals(geotaggedJpeg())).toBe(true);
    // A precompressed copy holding the original beside a file already clean is made again from the clean file.
    const clean = cleanMedia(phoneClip().file)!.data;
    put(dir, 'static/clean.mp4', clean);
    put(dir, 'static/clean.mp4.gz', gzipSync(phoneClip().file));
    await cleanWebsiteMedia(dir, state);
    expect(gunzipSync(readFileSync(join(dir, 'static/clean.mp4.gz'))).equals(clean)).toBe(true);
  });

  it('makes again a precompressed copy that would unpack to more than the clean file, by either codec', async () => {
    const state = createStarterState('blank', 'Test', false);
    const clean = cleanMedia(phoneClip().file)!.data;
    // The clean file followed by 1 MB more: each copy is small, and is never unpacked past the file's own size.
    const longer = Buffer.concat([clean, Buffer.alloc(1024 * 1024)]);
    const fast = { params: { [constants.BROTLI_PARAM_QUALITY]: 1 } };
    for (const [siblings, rebuilt] of [
      [{ '.br': brotliCompressSync(longer, fast) }, '.br'],
      [{ '.br': brotliCompressSync(clean), '.gz': gzipSync(longer, { level: 1 }) }, '.gz']
    ] as const) {
      const dir = temp();
      put(dir, 'static/clean.mp4', clean);
      for (const [ext, bytes] of Object.entries(siblings)) put(dir, `static/clean.mp4${ext}`, bytes);
      expect(await cleanWebsiteMedia(dir, state)).toEqual({ located: [], failed: [] });
      expect(readFileSync(join(dir, 'static/clean.mp4')).equals(clean)).toBe(true);
      expect(brotliDecompressSync(readFileSync(join(dir, 'static/clean.mp4.br'))).equals(clean), rebuilt).toBe(true);
      // A codec the build did not use gets no copy.
      if (rebuilt === '.gz') expect(gunzipSync(readFileSync(join(dir, 'static/clean.mp4.gz'))).equals(clean)).toBe(true);
      else expect(existsSync(join(dir, 'static/clean.mp4.gz'))).toBe(false);
    }
  });

  it('unpacks each precompressed copy beside a clean file within that file’s own size, and keeps one that holds it', async () => {
    const state = createStarterState('blank', 'Test', false);
    const dir = temp();
    const files = {
      'static/clean.mp4': cleanMedia(phoneClip().file)!.data,
      'static/song.mp3': Buffer.concat([mpegFrame(0x11), mpegFrame(0x22)])
    };
    expect(files['static/clean.mp4'].length).not.toBe(files['static/song.mp3'].length);
    const copies: Record<string, Buffer> = {};
    for (const [rel, bytes] of Object.entries(files)) {
      expect(cleanMedia(bytes)!.changed, rel).toBe(false);
      put(dir, rel, bytes);
      // Packed other than export would pack them, so a copy made again would show.
      copies[`${rel}.br`] = brotliCompressSync(bytes, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } });
      copies[`${rel}.gz`] = gzipSync(bytes, { level: 9, memLevel: 9, strategy: constants.Z_FILTERED });
      expect(copies[`${rel}.br`].equals(brotliCompressSync(bytes)), rel).toBe(false);
      expect(copies[`${rel}.gz`].equals(gzipSync(bytes)), rel).toBe(false);
    }
    for (const [rel, bytes] of Object.entries(copies)) put(dir, rel, bytes);
    vi.mocked(unpackWithin).mockClear();
    expect(await cleanWebsiteMedia(dir, state)).toEqual({ located: [], failed: [] });
    expect(
      vi
        .mocked(unpackWithin)
        .mock.calls.map(([ext, packed, max]) => [ext, packed.length, max])
        .sort()
    ).toEqual(
      Object.entries(files)
        .flatMap(([rel, bytes]) => [
          ['.br', copies[`${rel}.br`].length, bytes.length],
          ['.gz', copies[`${rel}.gz`].length, bytes.length]
        ])
        .sort()
    );
    for (const [rel, bytes] of Object.entries(copies)) expect(readFileSync(join(dir, rel)).equals(bytes), rel).toBe(true);
  });

  it('names every video or recording it could not clean, and the export stops on photos first', async () => {
    const state = createStarterState('blank', 'Test', false);
    const broken = media('broken', 'Broken clip', 'static/assets/broken-33333333.mp4', 'video');
    state.assets.assets = { broken };
    const dir = temp();
    put(dir, broken.file, phoneClip().file.subarray(0, 200));
    put(dir, 'static/song.mp3', '<html>not audio</html>');
    const result = await cleanWebsiteMedia(dir, state);
    expect(result.failed).toEqual(['Broken clip', 'static/song.mp3']);
    expect(uncleanableMediaMessage(result.failed)).toBe(
      'Location and device details couldn’t be removed from Broken clip and static/song.mp3, so the website was not exported. Replace them with a new copy exported from the app that made them, and export again.'
    );
    expect(uncleanableMessage({ located: [], failed: [] }, result)).toBe(uncleanableMediaMessage(result.failed));
    expect(uncleanableMessage({ located: [], failed: ['Scan'] }, result)).toMatch(
      /^Photo location and camera details couldn’t be removed from Scan/
    );
  });

  it('cleans videos and recordings in a finished build, standalone and inlined, and lists what a server build cannot rewrite', async () => {
    const dir = temp();
    put(dir, '_app/immutable/assets/pkg.abc123.mp4', phoneClip().file);
    put(dir, 'downloads/memo', phoneClip({ audio: true }).file);
    // A line break after the comma, which a browser ignores, does not hide the recording.
    const page = `<audio src="data:audio/mp4;base64,\n${phoneClip({ audio: true }).file.toString('base64')}"></audio>`;
    put(dir, 'index.html', page);
    put(dir, 'broken.webm', 'not a video');
    const unrewritten: string[] = [];
    expect(await cleanBuiltSite(dir, undefined, { unrewritten })).toEqual(['broken.webm']);
    expect(unrewritten.sort()).toEqual(['_app/immutable/assets/pkg.abc123.mp4', 'downloads/memo', 'index.html']);
    expect(await cleanBuiltSite(dir)).toEqual(['broken.webm']);
    for (const f of ['_app/immutable/assets/pkg.abc123.mp4', 'downloads/memo'])
      expect(readFileSync(join(dir, f)).toString('latin1'), f).not.toMatch(SECRETS);
    const html = readFileSync(join(dir, 'index.html'), 'latin1');
    const inlined = Buffer.from(/base64,([^"]+)/.exec(html)![1], 'base64');
    expect(inlined.toString('latin1')).not.toMatch(SECRETS);
    expect(inlined.length).toBe(phoneClip({ audio: true }).file.length);
    // Base64 broken over lines is never half rewritten: the export stops on it.
    const b64 = phoneClip({ audio: true }).file.toString('base64');
    put(dir, 'broken.webm', cleanMedia(recordedWebm())!.data);
    put(dir, 'lines.html', `<audio src="data:audio/mp4;base64,${b64.slice(0, 400)}\n${b64.slice(400)}"></audio>`);
    expect(await cleanBuiltSite(dir)).toEqual(['lines.html']);
  });

  it('names the library videos and recordings an editable project keeps with their location, and words the notes', async () => {
    const state = createStarterState('blank', 'Test', false);
    state.assets.assets = {
      a: media('a', 'Studio tour', 'static/assets/tour-11111111.mp4', 'video'),
      b: media('b', 'Plain', 'static/assets/plain-22222222.mp4', 'video'),
      c: media('c', 'Field notes', 'static/assets/notes-33333333.m4a', 'audio')
    };
    const dir = temp();
    put(dir, 'static/assets/tour-11111111.mp4', phoneClip().file);
    put(dir, 'static/assets/plain-22222222.mp4', cleanMedia(phoneClip().file)!.data);
    put(dir, 'static/assets/notes-33333333.m4a', phoneClip({ audio: true }).file);
    expect(await locatedMedia(dir, state)).toEqual(['Field notes', 'Studio tour']);
    expect(mediaLocationRemovedNote([])).toBeUndefined();
    expect(mediaLocationRemovedNote(['Studio tour'])).toBe(
      'The website leaves out where Studio tour was recorded. The original in your project keeps its location.'
    );
    expect(mediaLocationRemovedNote(['Field notes', 'Studio tour'])).toBe(
      'The website leaves out where these were recorded: Field notes and Studio tour. The originals in your project keep their locations.'
    );
    expect(mediaLocationKeptNote([])).toBeUndefined();
    expect(mediaLocationKeptNote(['Studio tour'])).toBe(
      'Studio tour still records where it was made. The editable project keeps videos and recordings exactly as imported; export Website files to leave locations out.'
    );
  });
});
