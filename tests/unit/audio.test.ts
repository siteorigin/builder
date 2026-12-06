/**
 * Audio (#1945). An author imports an MP3, M4A, Ogg, Opus or WAV recording into Assets, where it shows how long it plays,
 * plays it in an Audio player section or a compact audio block, and the website ships the file. A file is taken only
 * when its bytes are the recording its name says, a player takes only a recording, and a recording stays while a
 * player plays it.
 */
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, realpathSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

/** The preview's worker: ready at once, gone when asked to stop. */
class FakeRuntime extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  postMessage() {}
  kill() {
    queueMicrotask(() => this.emit('exit', 0));
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
  utilityProcess: { fork: () => new FakeRuntime() }
}));

const { importAsset, locateAssetFile, reviewAudioFile, stopMediaWorker } = await import('../../src/main/project/assets');
const { audioValuesIn } = await import('@shared/audio');
const { headingOutline } = await import('@generator/checks');
const { pageMarkdown } = await import('@generator/markdown');
const { audioInfo } = await import('../../src/main/project/audio');
const { IMPORTED_WHOLE_FILE } = await import('../../src/main/project/asset-files');
const { StaticPreviews, byteRange } = await import('../../src/main/static-preview');
const { applyOperations, assetUsages } = await import('@pipeline/apply');
const { validateState } = await import('@pipeline/validate');
const { createStarterState } = await import('@catalogue/starters');
const { generateProject, resolveAudio, downloadName } = await import('@generator/index');
const { sha } = await import('../../src/main/project/fsutil');
const { audioTypeLabel, formatDuration } = await import('@shared/audio-files');
const { assetSummary } = await import('@agent/tools');
const { AUDIO_SCHEMA } = await import('@agent/propschema');
type AssetRecord = import('@shared/types').AssetRecord;
type ProjectState = import('@shared/types').ProjectState;
type EditOperation = import('@shared/ops').EditOperation;

const FIXTURES = join(__dirname, 'fixtures', 'audio');
const fixture = (name: string) => readFileSync(join(FIXTURES, name));

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-audio-${name}-`)));
  dirs.push(d);
  return d;
};
const previews: Array<InstanceType<typeof StaticPreviews>> = [];
afterEach(async () => {
  for (const p of previews.splice(0)) await p.stopAll();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

function sourceFile(name: string, data: Buffer): string {
  const src = temp('source');
  writeFileSync(join(src, name), data);
  return join(src, name);
}
const importFile = (name: string, data: Buffer, project = temp('project'), existing: AssetRecord[] = []) =>
  importAsset(project, sourceFile(name, data), existing);

describe('reading a recording’s bytes', () => {
  it('takes MP3 (CBR and VBR), M4A, Ogg Vorbis and Opus, and WAV, each with how long it plays', () => {
    const cases: Array<[string, string]> = [
      ['tone.mp3', 'mp3'],
      ['tone-vbr.mp3', 'mp3'],
      ['tone.m4a', 'm4a'],
      ['tone.ogg', 'ogg'],
      ['tone-opus.ogg', 'ogg'],
      ['tone.wav', 'wav']
    ];
    for (const [file, ext] of cases) {
      const info = audioInfo(fixture(file), ext);
      expect(info.ok, file).toBe(true);
      // Each fixture is a second and a half of tone; an MP3 counts the encoder's padding frames too.
      expect(info.ok && info.duration, file).toBeCloseTo(1.5, 0);
      expect(info.ok && Math.abs(info.duration! - 1.5), file).toBeLessThan(0.1);
    }
  });

  it('takes a phone’s M4A: a generic MP4 brand, cover art, and its movie box after the sound', () => {
    const buf = fixture('interview.m4a');
    expect(buf.toString('latin1', 8, 12)).toBe('isom');
    // The movie box comes last in this file, after the sound data.
    expect(buf.lastIndexOf('moov')).toBeGreaterThan(buf.indexOf('mdat'));
    expect(audioInfo(buf, 'm4a')).toEqual({ ok: true, duration: 1.5 });
  });

  it('refuses a file that is not the recording its name says, saying what it is instead', () => {
    expect(audioInfo(fixture('video.m4a'), 'm4a')).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/^it is a video, although its name says M4A/)
    });
    expect(audioInfo(fixture('tone.wav'), 'mp3')).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/^it is not an MP3 recording/)
    });
    expect(audioInfo(fixture('tone.mp3'), 'ogg')).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/^it is not an Ogg recording/)
    });
    expect(audioInfo(fixture('tone.ogg'), 'wav')).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/^it is not a WAV recording/)
    });
    expect(audioInfo(Buffer.from('%PDF-1.7\n'), 'm4a')).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/^it is not an M4A recording/)
    });
    // A tag with no sound after it is no MP3.
    const tagOnly = Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, 10]), Buffer.alloc(10)]);
    expect(audioInfo(tagOnly, 'mp3').ok).toBe(false);
    // A WAV cut short before its sound starts, and one in an encoding browsers don't all play.
    expect(audioInfo(fixture('tone.wav').subarray(0, 30), 'wav')).toMatchObject({
      ok: false,
      problem: expect.stringContaining('incomplete')
    });
    const adpcm = Buffer.from(fixture('tone.wav'));
    adpcm.writeUInt16LE(2, adpcm.indexOf('fmt ') + 8);
    expect(audioInfo(adpcm, 'wav')).toMatchObject({ ok: false, problem: expect.stringMatching(/compressed WAV/) });
  });

  it('measures an MP3 with no frame count by its frames, whose bitrate may change', () => {
    // A VBR file without a Xing or VBRI header: its first frame's bitrate says nothing of the rest.
    const buf = fixture('tone-vbr-noinfo.mp3');
    expect(buf.includes('Xing') || buf.includes('Info') || buf.includes('VBRI')).toBe(false);
    const info = audioInfo(buf, 'mp3');
    expect(info.ok && Math.abs(info.duration! - 1.5)).toBeLessThan(0.1);
  });

  it('refuses a recording cut short, whatever its headers say of the whole', () => {
    const incomplete = { ok: false, problem: expect.stringMatching(/^it is incomplete: the end of the recording is missing/) };
    // An MP3 whose Xing header counts the frames that never arrived.
    expect(audioInfo(fixture('tone-vbr.mp3').subarray(0, 500), 'mp3')).toEqual(incomplete);
    // An M4A with its movie box but none of its sound, or cut off inside it.
    const m4a = fixture('interview.m4a');
    const mdat = m4a.indexOf('mdat') - 4;
    expect(audioInfo(Buffer.concat([m4a.subarray(0, mdat), m4a.subarray(mdat + m4a.readUInt32BE(mdat))]), 'm4a')).toEqual(incomplete);
    expect(audioInfo(m4a.subarray(0, mdat + 100), 'm4a')).toEqual(incomplete);
    // An Ogg file missing its last page's sound, or holding only its first page.
    const opus = fixture('tone-opus.ogg');
    expect(audioInfo(opus.subarray(0, opus.length - 50), 'ogg')).toEqual(incomplete);
    expect(audioInfo(opus.subarray(0, 47), 'ogg')).toEqual(incomplete);
    // An M4A whose sound is only a fragment's header, with no media data.
    const fragment = Buffer.from(m4a);
    fragment.write('moof', mdat + 4, 'latin1');
    expect(audioInfo(fragment, 'm4a')).toEqual(incomplete);
    // An Ogg file that ends inside the header of a page after its sound.
    expect(audioInfo(Buffer.concat([opus, Buffer.from('OggS\0')]), 'ogg')).toEqual(incomplete);
    // A WAV whose sound chunk says more than the file holds.
    const wav = fixture('tone.wav');
    expect(audioInfo(wav.subarray(0, wav.length - 6000), 'wav')).toEqual(incomplete);
  });

  it('passes over a tag or a damaged frame in the middle of an MP3, and junk between Ogg pages, as a player does', () => {
    const near = (info: ReturnType<typeof audioInfo>) => info.ok && Math.abs(info.duration! - 1.5) < 0.1;
    for (const file of ['tone-vbr.mp3', 'tone-vbr-noinfo.mp3']) {
      const mp3 = fixture(file);
      const middle = Math.floor(mp3.length / 3);
      // A frame's sync word in the middle: from there to the next frame.
      let at = middle;
      while (!(mp3[at] === 0xff && (mp3[at + 1] & 0xe0) === 0xe0)) at++;
      const tag = Buffer.concat([Buffer.from('ID3'), Buffer.from([4, 0, 0, 0, 0, 0, 20]), Buffer.alloc(20)]);
      expect(near(audioInfo(Buffer.concat([mp3.subarray(0, at), tag, mp3.subarray(at)]), 'mp3')), `${file} with a tag`).toBe(true);
      const damaged = Buffer.from(mp3);
      damaged[at] = 0;
      expect(audioInfo(damaged, 'mp3').ok, `${file} with a damaged frame`).toBe(true);
    }
    const ogg = fixture('tone.ogg');
    const second = ogg.indexOf('OggS', 1);
    expect(audioInfo(Buffer.concat([ogg.subarray(0, second), Buffer.from('junk'), ogg.subarray(second)]), 'ogg')).toEqual({
      ok: true,
      duration: 1.5
    });
  });

  it('plays a chain of Ogg recordings as long as all of them, and refuses a video whatever its brand', () => {
    expect(audioInfo(fixture('chained.ogg'), 'ogg')).toEqual({ ok: true, duration: 3 });
    // A generic MP4 brand: only its video track says what it is.
    const clip = fixture('clip.m4a');
    expect(clip.toString('latin1', 8, 12)).toBe('isom');
    expect(audioInfo(clip, 'm4a')).toMatchObject({ ok: false, problem: expect.stringMatching(/^it is a video/) });
  });

  it('reads a WAV’s encoding inside the extensible form, and takes one too short to measure without a length', () => {
    const wav = fixture('tone.wav');
    const fmt = wav.indexOf('fmt ');
    // The fixture's 16-byte format chunk, grown to the extensible form's 40 bytes, naming PCM, then ADPCM, inside it.
    const extensible = (code: number) => {
      const chunk = Buffer.alloc(48);
      chunk.write('fmt ', 0, 'latin1');
      chunk.writeUInt32LE(40, 4);
      wav.copy(chunk, 8, fmt + 8, fmt + 24);
      chunk.writeUInt16LE(0xfffe, 8);
      chunk.writeUInt16LE(22, 24);
      chunk.writeUInt16LE(code, 32);
      const rest = wav.subarray(fmt + 8 + wav.readUInt32LE(fmt + 4));
      const out = Buffer.concat([wav.subarray(0, fmt), chunk, rest]);
      out.writeUInt32LE(out.length - 8, 4);
      return out;
    };
    expect(audioInfo(extensible(1), 'wav')).toEqual({ ok: true, duration: 1.5 });
    expect(audioInfo(extensible(2), 'wav')).toMatchObject({ ok: false, problem: expect.stringMatching(/compressed WAV/) });
    // Two samples at 8 kHz: less than a millisecond, which no record keeps as a length.
    const data = wav.indexOf('data');
    const tiny = Buffer.from(wav.subarray(0, data + 10));
    tiny.writeUInt32LE(2, data + 4);
    expect(audioInfo(tiny, 'wav')).toEqual({ ok: true });
    // A sound chunk of no length with metadata after it holds no recording.
    const silent = Buffer.concat([wav.subarray(0, data + 8), Buffer.from('JUNK'), Buffer.from([4, 0, 0, 0]), Buffer.alloc(4)]);
    silent.writeUInt32LE(0, data + 4);
    expect(audioInfo(silent, 'wav')).toMatchObject({ ok: false, problem: expect.stringMatching(/^the recording is empty/) });
    // A complete recording with a stray byte after it is still the recording.
    expect(audioInfo(Buffer.concat([fixture('tone-opus.ogg'), Buffer.from('O')]), 'ogg')).toEqual({ ok: true, duration: 1.5 });
  });

  it('keeps a recording whose headers don’t say how long it is, without a length', () => {
    // An M4A whose movie header is cut away still has its sound track.
    const buf = Buffer.from(fixture('interview.m4a'));
    const mvhd = buf.indexOf('mvhd');
    buf.write('free', mvhd, 'latin1');
    expect(audioInfo(buf, 'm4a')).toEqual({ ok: true });
  });

  it('says a length as a player does', () => {
    expect([
      formatDuration(1.5),
      formatDuration(42),
      formatDuration(185),
      formatDuration(3729),
      formatDuration(undefined),
      formatDuration(-1)
    ]).toEqual(['0:02', '0:42', '3:05', '1:02:09', '', '']);
  });
});

describe('importing a recording', () => {
  it('copies it byte for byte, named for its file, with its length, size and the name it downloads under', async () => {
    const project = temp('project');
    const data = fixture('interview.m4a');
    const { record, existing } = await importFile('Interview.m4a', data, project);
    expect(existing).toBe(false);
    expect(record).toMatchObject({
      kind: 'audio',
      mime: 'audio/mp4',
      name: 'Interview',
      originalName: 'Interview.m4a',
      bytes: data.length,
      hash: sha(data),
      duration: 1.5
    });
    expect(record.file).toBe(`static/assets/interview-${sha(data).slice(0, 8)}.m4a`);
    expect(record.width).toBeUndefined();
    expect(record.variants).toBeUndefined();
    expect(readFileSync(join(project, record.file)).equals(data)).toBe(true);
    // Named as the importer names a document, so Storage can tell it from an author's own file once it is removed.
    expect(IMPORTED_WHOLE_FILE.test(record.file.split('/').pop()!)).toBe(true);
    for (const [name, mime] of [
      ['Song.MP3', 'audio/mpeg'],
      ['hymn.ogg', 'audio/ogg'],
      ['say-hello.wav', 'audio/wav']
    ] as const)
      expect(
        (
          await importFile(
            name,
            fixture(name.toLowerCase().endsWith('.mp3') ? 'tone.mp3' : name.endsWith('.ogg') ? 'tone.ogg' : 'tone.wav')
          )
        ).record,
        name
      ).toMatchObject({ kind: 'audio', mime, originalName: name });
  });

  it('takes an .opus recording as the Ogg Opus file it is, and says it is Opus audio (#2198)', async () => {
    const project = temp('project');
    const data = fixture('tone-opus.ogg');
    const { record } = await importFile('Voice note.opus', data, project);
    expect(record).toMatchObject({ kind: 'audio', mime: 'audio/ogg', originalName: 'Voice note.opus', bytes: data.length });
    expect(record.file).toBe(`static/assets/voice-note-${sha(data).slice(0, 8)}.opus`);
    expect(IMPORTED_WHOLE_FILE.test(record.file.split('/').pop()!)).toBe(true);
    expect(Math.abs(record.duration! - 1.5)).toBeLessThan(0.1);
    expect(audioTypeLabel(record.mime, record.file)).toBe('Opus audio');
    expect(audioTypeLabel('audio/ogg', 'hymn.ogg')).toBe('Ogg audio');
    expect(await reviewAudioFile(sourceFile('Voice note.opus', data))).toMatchObject({ action: 'import', format: 'Opus audio' });
    await expect(importFile('fake.opus', fixture('tone.mp3'), project)).rejects.toThrow(
      /^fake\.opus was not imported because it is not an Opus recording, although its name says it is\./
    );
    await expect(importFile('renamed.opus', fixture('tone.ogg'), project)).rejects.toThrow(
      /^renamed\.opus was not imported because it is Ogg Vorbis audio, although its name says Opus\./
    );
    expect(audioInfo(fixture('tone-opus.ogg'), 'ogg').ok).toBe(true);
  });

  it('refuses a disguised or empty file, and a recording over 25 MB with what to do instead', async () => {
    const project = temp('project');
    await expect(importFile('clip.m4a', fixture('video.m4a'), project)).rejects.toThrow(
      /^clip\.m4a was not imported because it is a video, although its name says M4A\./
    );
    await expect(importFile('empty.mp3', Buffer.alloc(0), project)).rejects.toThrow(
      /^empty\.mp3 was not imported because the file is empty\./
    );
    await expect(importFile('notes.flac', fixture('tone.wav'), project)).rejects.toThrow(
      /MP3, M4A, Ogg, Opus or WAV audio can be imported/
    );
    // Too large to read at all: refused from its size, with a WAV's own remedy.
    const big = sourceFile('Sermon.wav', fixture('tone.wav'));
    truncateSync(big, 26 * 1024 * 1024);
    await expect(importAsset(project, big, [])).rejects.toThrow(
      /^Sermon\.wav is larger than 25 MB, the most a recording in Assets can be\. Export it as MP3 or M4A/
    );
  });

  it('says in the import review, before anything is added, what a recording is and why one can’t be added', async () => {
    const good = sourceFile('Interview.m4a', fixture('interview.m4a'));
    expect(await reviewAudioFile(good)).toMatchObject({ action: 'import', bytes: fixture('interview.m4a').length, format: 'M4A audio' });
    expect(await reviewAudioFile(sourceFile('clip.m4a', fixture('clip.m4a')))).toMatchObject({
      action: 'refuse',
      format: 'M4A audio',
      reason: expect.stringMatching(/^it is a video/),
      fingerprint: expect.any(String)
    });
    const big = sourceFile('Sermon.wav', fixture('tone.wav'));
    truncateSync(big, 26 * 1024 * 1024);
    expect(await reviewAudioFile(big)).toMatchObject({
      action: 'refuse',
      bytes: 26 * 1024 * 1024,
      reason: expect.stringMatching(/^it is larger than 25 MB.*Export it as MP3 or M4A/)
    });
  });

  it('gives a recording a new file from any recording, and refuses anything else', async () => {
    const project = temp('project');
    const { record } = await importFile('Interview.m4a', fixture('interview.m4a'), project);
    await expect(locateAssetFile(project, record, sourceFile('guide.pdf', Buffer.from('%PDF-1.7\n')))).rejects.toThrow(
      /it is not a recording\. Choose an MP3, M4A, Ogg, Opus or WAV file\./
    );
    const other = await locateAssetFile(project, record, sourceFile('Take 2.mp3', fixture('tone.mp3')));
    expect(other).toMatchObject({ same: false, stored: { mime: 'audio/mpeg', originalName: 'Take 2.mp3' } });
    if (!other.same) expect(other.stored.duration).toBeCloseTo(1.5, 0);
  });
});

/** A Business site with a recording and a picture in its library, and an Audio player section on its home page. */
function withPlayer(audio: unknown = { assetId: 'a_rec' }): { s: ProjectState; nodeId: string } {
  const rec: AssetRecord = {
    id: 'a_rec',
    name: 'Interview',
    file: 'static/assets/interview-1a2b3c4d.m4a',
    mime: 'audio/mp4',
    bytes: 5729,
    hash: 'h1',
    kind: 'audio',
    duration: 1.5,
    originalName: 'Interview.m4a',
    createdAt: ''
  };
  const take: AssetRecord = {
    ...rec,
    id: 'a_take',
    name: 'Take 2',
    file: 'static/assets/take-2-5e6f7a8b.mp3',
    mime: 'audio/mpeg',
    hash: 'h2',
    originalName: 'Take 2.mp3'
  };
  const pic: AssetRecord = {
    id: 'a_pic',
    name: 'Hall photo',
    file: 'static/assets/hall-5d6e7f80.jpg',
    mime: 'image/jpeg',
    bytes: 100,
    width: 10,
    height: 10,
    hash: 'h0',
    kind: 'image',
    createdAt: ''
  };
  let s = applyOperations(
    createStarterState('business', 'Mill Museum', false),
    [rec, take, pic].map((asset) => ({ type: 'asset.add', asset }) as EditOperation)
  ).state;
  const home = s.site.homePageId;
  const r = applyOperations(s, [
    { type: 'node.insert', owner: { kind: 'page', id: home }, componentId: 'media.audio', index: 0, props: { audio } } as EditOperation
  ]);
  s = r.state;
  return { s, nodeId: (r.results[0] as { nodeId: string }).nodeId };
}
const setAudio = (s: ProjectState, nodeId: string, value: unknown) =>
  applyOperations(s, [{ type: 'instance.setProp', owner: { kind: 'page', id: s.site.homePageId }, nodeId, prop: 'audio', value }]).state;
const placed = (s: ProjectState, nodeId: string) =>
  (s.pages[s.site.homePageId].nodes[nodeId] as { props: Record<string, unknown> }).props.audio;

describe('an audio property', () => {
  it('holds a library recording or an address, and refuses anything that is not a recording', () => {
    const { s, nodeId } = withPlayer();
    expect(placed(s, nodeId)).toEqual({ assetId: 'a_rec' });
    expect(placed(setAudio(s, nodeId, { url: ' https://cdn.example.org/ep.mp3 ' }), nodeId)).toEqual({
      url: 'https://cdn.example.org/ep.mp3'
    });
    expect(placed(setAudio(s, nodeId, 'https://cdn.example.org/ep.mp3'), nodeId)).toEqual({ url: 'https://cdn.example.org/ep.mp3' });
    // The shape the assistant sends, both keys always present.
    expect(placed(setAudio(s, nodeId, { assetId: 'a_take', url: '' }), nodeId)).toEqual({ assetId: 'a_take' });
    expect(placed(setAudio(s, nodeId, { assetId: null, url: '' }), nodeId)).toEqual({ url: '' });
    expect(() => setAudio(s, nodeId, { assetId: 'a_pic' })).toThrow(/"Hall photo" is not a recording/);
    expect(() => setAudio(s, nodeId, { assetId: 'a_missing' })).toThrow(/asset "a_missing" does not exist/);
    expect(() => setAudio(s, nodeId, { assetId: 'a_rec', url: 'https://cdn.example.org/ep.mp3' })).toThrow(
      /either a library recording \(assetId\) or an address \(url\), not both/
    );
    expect(() => setAudio(s, nodeId, { assetId: 'a_rec', alt: '' })).toThrow(/takes only assetId or url/);
    // An address no page can play is refused rather than leaving the player empty on the site.
    expect(() => setAudio(s, nodeId, { url: 'http://cdn.example.org/ep.mp3' })).toThrow(/Use an https:\/\/ address of a recording/);
    expect(() => setAudio(s, nodeId, 'not an address')).toThrow(/Use an https:\/\/ address/);
  });

  it('counts as a use of the recording, which stays while a player plays it, and moves to another recording whole', () => {
    const { s } = withPlayer();
    expect(assetUsages(s).a_rec).toBe(1);
    expect(() => applyOperations(s, [{ type: 'asset.remove', assetId: 'a_rec' }])).toThrow(
      /This recording is used 1 time\. Choose another recording/
    );
    expect(() => applyOperations(s, [{ type: 'asset.replace', assetId: 'a_rec', withAssetId: 'a_pic' }])).toThrow(
      /Only a recording can replace a recording/
    );
    const moved = applyOperations(s, [{ type: 'asset.replace', assetId: 'a_rec', withAssetId: 'a_take' }]).state;
    expect(assetUsages(moved).a_rec ?? 0).toBe(0);
    expect(assetUsages(moved).a_take).toBe(1);
    expect(applyOperations(moved, [{ type: 'asset.remove', assetId: 'a_rec' }]).state.assets.assets.a_rec).toBeUndefined();
    // Only an audio value moves: a picture's value naming the recording (a hand edit) is left as it is.
    const odd = structuredClone(s);
    const home = odd.pages[odd.site.homePageId];
    const other = Object.values(home.nodes).find((n) => n.kind === 'instance' && !('audio' in n.props)) as {
      props: Record<string, unknown>;
    };
    other.props.picture = { assetId: 'a_rec', alt: 'A recording' };
    expect(
      (
        applyOperations(odd, [{ type: 'asset.replace', assetId: 'a_rec', withAssetId: 'a_take' }]).state.pages[odd.site.homePageId]
          .nodes as Record<string, { props: Record<string, unknown> }>
      )[Object.keys(home.nodes).find((k) => home.nodes[k] === (other as unknown))!].props.picture
    ).toEqual({ assetId: 'a_rec', alt: 'A recording' });
  });

  it('is checked as a recording, never as a picture: no alt text asked for, and a wrong or missing asset said as a player', () => {
    const { s, nodeId } = withPlayer();
    const codes = (state: ProjectState) =>
      validateState(state)
        .filter((d) => d.nodeId === nodeId)
        .map((d) => [d.code, d.message]);
    expect(codes(s)).toEqual([]);
    // A hand-edited project: the player names a picture, then a recording that has gone.
    const pictured = structuredClone(s);
    (pictured.pages[s.site.homePageId].nodes[nodeId] as { props: Record<string, unknown> }).props.audio = { assetId: 'a_pic' };
    // Nothing it can play, either: the section is said to be empty too.
    expect(codes(pictured)).toEqual([
      ['ASSET_NOT_AUDIO', expect.stringMatching(/an audio player plays “Hall photo”, which is a image, not a recording/)],
      ['SECTION_EMPTY', expect.stringMatching(/has no recording to show visitors/)]
    ]);
    const gone = structuredClone(s);
    delete gone.assets.assets.a_rec;
    expect(codes(gone)).toEqual([
      ['ASSET_MISSING', expect.stringMatching(/an audio player plays a recording that is no longer in Assets/)],
      ['SECTION_EMPTY', expect.stringMatching(/has no recording to show visitors/)]
    ]);
    // A picture's value naming the recording is still a picture that shows no picture.
    const imaged = structuredClone(s);
    const nodes = Object.values(imaged.pages[s.site.homePageId].nodes);
    const hero = nodes.find(
      (n) => n.kind === 'instance' && Object.values(imaged.components[n.definitionId]?.properties ?? {}).some((p) => p.type === 'image')
    ) as { id: string; definitionId: string; props: Record<string, unknown> };
    const prop = Object.entries(imaged.components[hero.definitionId].properties).find(([, p]) => p.type === 'image')![0];
    hero.props[prop] = { assetId: 'a_rec', alt: 'A recording' };
    expect(validateState(imaged).some((d) => d.code === 'ASSET_NOT_IMAGE' && d.nodeId === hero.id)).toBe(true);
  });

  it('finds no recording in a hand-edited list schema without fields', () => {
    expect([
      ...audioValuesIn({ type: 'list', label: 'L', itemLabel: 'I', default: [] } as never, [{ id: 'x', audio: { assetId: 'a' } }])
    ]).toEqual([]);
  });

  it('says when an Audio player has nothing to play, and lists its heading in the page’s outline and Markdown', () => {
    const { s: empty } = withPlayer({ url: '' });
    expect(
      validateState(empty)
        .filter((d) => d.code === 'SECTION_EMPTY')
        .map((d) => d.message)
    ).toContainEqual(expect.stringMatching(/the Audio player “Listen” has no recording to show visitors\. Choose a recording from Assets/));
    const { s, nodeId } = withPlayer();
    expect(validateState(s).some((d) => d.code === 'SECTION_EMPTY' && d.nodeId === nodeId)).toBe(false);
    const titled = applyOperations(s, [
      { type: 'instance.setProp', owner: { kind: 'page', id: s.site.homePageId }, nodeId, prop: 'headingLevel', value: 'h3' },
      {
        type: 'instance.setProp',
        owner: { kind: 'page', id: s.site.homePageId },
        nodeId,
        prop: 'transcript',
        value: 'We started at the mill in 1952.'
      }
    ]).state;
    expect(headingOutline(titled, titled.site.homePageId).find((h) => h.nodeId === nodeId)).toMatchObject({ level: 3, text: 'Listen' });
    const md = pageMarkdown(
      { state: titled, route: '/', listedPage: () => true, listedEntry: () => true, href: (p) => p },
      titled.pages[titled.site.homePageId]
    );
    expect(md).toContain('### Listen');
    expect(md).toContain('Episode 12: Building with light');
    expect(md).toContain('We started at the mill in 1952.');
  });

  it('reaches the component as the file the site ships and the name a download is saved under', () => {
    const { s } = withPlayer();
    expect(resolveAudio({ assetId: 'a_rec' }, { state: s })).toEqual({ src: '/assets/interview-1a2b3c4d.m4a', download: 'Interview.m4a' });
    expect(resolveAudio({ url: 'https://cdn.example.org/ep.mp3' }, { state: s })).toEqual({ src: 'https://cdn.example.org/ep.mp3' });
    for (const v of [
      { url: '' },
      { url: 'http://cdn.example.org/ep.mp3' },
      { url: '/assets/other.mp3' },
      { assetId: 'a_pic' },
      { assetId: 'a_gone' },
      null
    ])
      expect(resolveAudio(v, { state: s }), JSON.stringify(v)).toBeNull();
    expect(downloadName({ ...s.assets.assets.a_rec, originalName: undefined, name: '' })).toBe('recording.m4a');
    // A download name never holds a stored file's name, which would keep that file in the website.
    expect(downloadName({ ...s.assets.assets.a_rec, originalName: 'interview-12345678.mp3 (edited).m4a' })).toBe(
      'interview 12345678.mp3 (edited).m4a'
    );
    // Stored names one inside another are each broken, the second as well as the first.
    expect(downloadName({ ...s.assets.assets.a_rec, originalName: 'mix-deadbeef-b42af92e.mp3 (edited).m4a' })).toBe(
      'mix deadbeef b42af92e.mp3 (edited).m4a'
    );
    // Nor where a long name is cut: the cut end is checked as the rest is.
    expect(downloadName({ ...s.assets.assets.a_rec, originalName: `${'a'.repeat(108)}pod-deadbeefX more.m4a` })).toBe(
      `${'a'.repeat(108)}pod deadbeef.m4a`
    );
    // The generated page names the recording's file, so the website export keeps it.
    const files = generateProject(s);
    expect([...files.values()].some((text) => text.includes('/assets/interview-1a2b3c4d.m4a'))).toBe(true);
  });

  it('records a recording with its length, and refuses picture details or a document’s file on one', () => {
    const s = createStarterState('blank', 'Studio', false);
    const rec = {
      id: 'a_r',
      name: 'R',
      file: 'static/assets/r-1a2b3c4d.mp3',
      mime: 'audio/mpeg',
      bytes: 10,
      hash: 'h',
      kind: 'audio',
      duration: 12.5,
      createdAt: ''
    } as AssetRecord;
    expect(applyOperations(s, [{ type: 'asset.add', asset: rec }]).state.assets.assets.a_r.duration).toBe(12.5);
    expect(() => applyOperations(s, [{ type: 'asset.add', asset: { ...rec, width: 10, height: 10 } }])).toThrow(
      /is not an MP3, M4A, Ogg, Opus or WAV recording/
    );
    expect(() =>
      applyOperations(s, [{ type: 'asset.add', asset: { ...rec, file: 'static/assets/r-1a2b3c4d.pdf', mime: 'application/pdf' } }])
    ).toThrow(/is not an MP3, M4A, Ogg, Opus or WAV recording/);
    expect(() => applyOperations(s, [{ type: 'asset.add', asset: { ...rec, mime: 'audio/wav' } }])).toThrow(
      /is not an MP3, M4A, Ogg, Opus or WAV recording/
    );
    // Nothing else may be stored as a recording's file or type.
    expect(() => applyOperations(s, [{ type: 'asset.add', asset: { ...rec, kind: 'image' } }])).toThrow(/"R" is not an image/);
    expect(() => applyOperations(s, [{ type: 'asset.add', asset: { ...rec, kind: 'document' } }])).toThrow(
      /not a document the library takes/
    );
    // A new file replaces the old one's length, and a new file without one says none.
    const added = applyOperations(s, [{ type: 'asset.add', asset: rec }]).state;
    const relinked = applyOperations(added, [
      { type: 'asset.relink', assetId: 'a_r', file: 'static/assets/r2-5e6f7a8b.wav', mime: 'audio/wav', bytes: 20, hash: 'h2', duration: 3 }
    ]).state.assets.assets.a_r;
    expect(relinked).toMatchObject({ file: 'static/assets/r2-5e6f7a8b.wav', mime: 'audio/wav', duration: 3 });
    expect(
      applyOperations(added, [
        { type: 'asset.relink', assetId: 'a_r', file: 'static/assets/r2-5e6f7a8b.wav', mime: 'audio/wav', bytes: 20, hash: 'h2' }
      ]).state.assets.assets.a_r.duration
    ).toBeUndefined();
    expect(() =>
      applyOperations(added, [
        { type: 'asset.relink', assetId: 'a_r', file: 'static/assets/r2-5e6f7a8b.pdf', mime: 'application/pdf', bytes: 20, hash: 'h2' }
      ])
    ).toThrow(/is not an MP3, M4A, Ogg, Opus or WAV recording/);
    // Nor does a picture take a recording's file under a picture's type.
    const pic = {
      id: 'a_p',
      name: 'P',
      file: 'static/assets/p-1a2b3c4d.jpg',
      mime: 'image/jpeg',
      bytes: 10,
      width: 1,
      height: 1,
      hash: 'h',
      kind: 'image',
      createdAt: ''
    } as AssetRecord;
    expect(() =>
      applyOperations(applyOperations(s, [{ type: 'asset.add', asset: pic }]).state, [
        {
          type: 'asset.relink',
          assetId: 'a_p',
          file: 'static/assets/p2-5e6f7a8b.mp3',
          mime: 'image/jpeg',
          bytes: 20,
          hash: 'h2',
          width: 1,
          height: 1
        }
      ])
    ).toThrow(/"P" is not an image/);
  });
});

describe('the assistant', () => {
  it('is told what a recording is and how long it plays, and sends an audio value in a shape the property takes', () => {
    const { s, nodeId } = withPlayer({ url: '' });
    expect(assetSummary(s.assets.assets.a_rec)).toEqual({
      kind: 'audio',
      assetId: 'a_rec',
      name: 'Interview',
      originalName: 'Interview.m4a',
      format: 'M4A audio',
      seconds: 2,
      description: undefined
    });
    // Constrained decoding sends both keys, the one not used empty.
    expect(AUDIO_SCHEMA.required).toEqual(['assetId', 'url']);
    expect(placed(setAudio(s, nodeId, { assetId: 'a_rec', url: '' }), nodeId)).toEqual({ assetId: 'a_rec' });
    expect(placed(setAudio(s, nodeId, { assetId: null, url: 'https://cdn.example.org/ep.mp3' }), nodeId)).toEqual({
      url: 'https://cdn.example.org/ep.mp3'
    });
  });
});

describe('the exported website’s preview', () => {
  it('reads the one range a player asks for, as a static host does', () => {
    expect(byteRange(undefined, 100)).toBeNull();
    expect(byteRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(byteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
    expect(byteRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(byteRange('bytes=-0', 100)).toBe('unsatisfiable');
    // Several ranges, a backwards one, or another unit: the whole file.
    for (const h of ['bytes=0-1,5-6', 'bytes=9-0', 'items=0-1']) expect(byteRange(h, 100), h).toBeNull();
  });

  it('serves a recording’s bytes in part, so a player can seek, and whole', async () => {
    const root = temp('site');
    const data = fixture('tone.mp3');
    writeFileSync(join(root, 'index.html'), '<title>Home</title>');
    writeFileSync(join(root, 'ep.mp3'), data);
    const p = new StaticPreviews();
    previews.push(p);
    const at = new URL('ep.mp3', await p.serve(root)).href;
    const whole = await fetch(at);
    expect([whole.status, whole.headers.get('content-type'), whole.headers.get('accept-ranges')]).toEqual([200, 'audio/mpeg', 'bytes']);
    expect(Buffer.from(await whole.arrayBuffer()).equals(data)).toBe(true);
    const part = await fetch(at, { headers: { range: 'bytes=100-199' } });
    expect([part.status, part.headers.get('content-range'), part.headers.get('content-length')]).toEqual([
      206,
      `bytes 100-199/${data.length}`,
      '100'
    ]);
    expect(Buffer.from(await part.arrayBuffer()).equals(data.subarray(100, 200))).toBe(true);
    const past = await fetch(at, { headers: { range: `bytes=${data.length}-` } });
    expect([past.status, past.headers.get('content-range')]).toEqual([416, `bytes */${data.length}`]);
    // A HEAD request is answered for the whole file, whatever range it names.
    const head = await fetch(at, { method: 'HEAD', headers: { range: 'bytes=0-0' } });
    expect([head.status, head.headers.get('content-length')]).toEqual([200, String(data.length)]);
  });
});
