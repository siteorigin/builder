/**
 * Videos in Assets (#1899). An author imports an MP4 or WebM clip, chooses it in a Video section, and the website
 * plays it from its own folder. The importer takes only what its bytes say is an MP4 or a WebM, stored as it is; the
 * library keeps a video while anything plays it, swaps in a new file every use follows, and moves its uses to another
 * video. The export ships a video that plays and leaves out one that doesn't, and its preview serves ranges to seek in.
 */
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ userData: '' }));

/** The preview's worker: ready at once, holding its updates for a save when asked, gone when asked to stop. */
class FakeRuntime extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  exited = false;
  postMessage(m: { type: string; id?: string }) {
    if (m.type === 'start') queueMicrotask(() => this.emit('message', { type: 'ready', url: 'http://127.0.0.1:1' }));
    if (m.type === 'hold') queueMicrotask(() => this.emit('message', { type: 'held', id: m.id }));
    if (m.type === 'stop') this.kill();
  }
  kill() {
    if (!this.exited) queueMicrotask(() => this.emit('exit', 0));
    this.exited = true;
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => env.userData, getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  BrowserWindow: class {},
  shell: { showItemInFolder: () => undefined },
  nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }), showSaveDialog: async () => ({ canceled: true }) },
  utilityProcess: { fork: () => new FakeRuntime() }
}));

const { importAsset, mp4Kind, mp4Tracks, webmKind, webmTracks, stopMediaWorker } = await import('../../src/main/project/assets');
const { findMissingAssetFiles, missingFileDiagnostics } = await import('../../src/main/project/asset-files');
const { assetSizeWarnings, missingAssetsStop, missingWebsiteAssets, pruneWebsiteAssets } = await import('../../src/main/export');
const { StaticPreviews, byteRange } = await import('../../src/main/static-preview');
const { ProjectSession } = await import('../../src/main/project/session');
const { Controller } = await import('../../src/main/controller');
const { applyOperations, assetUsages, captureClipboard } = await import('@pipeline/apply');
const { validateState } = await import('@pipeline/validate');
const { createStarterState } = await import('@catalogue/starters');
const { generateProject, resolveVideo } = await import('@generator/index');
const { executeTool } = await import('@agent/tools');
const { sha } = await import('../../src/main/project/fsutil');
type AssetRecord = import('@shared/types').AssetRecord;
type ProjectState = import('@shared/types').ProjectState;
type EditOperation = import('@shared/ops').EditOperation;

const dirs: string[] = [];
const temp = (name = 'files') => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-video-${name}-`)));
  dirs.push(d);
  return d;
};
const controllers: Array<InstanceType<typeof Controller>> = [];
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(async () => {
  for (const c of controllers.splice(0)) await c.close();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
afterAll(() => stopMediaWorker());

/** An ISO media box: its size, its type, then what it holds. */
function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
}
const word = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n, 0);
  return b;
};
/** A track's handler box: version and flags, a reserved word, its type ("vide", "soun"), then its reserved words and name. */
const handler = (kind: string) => box('hdlr', word(0), word(0), Buffer.from(kind, 'latin1'), Buffer.alloc(13));
/**
 * An ISO media file: its type box (its brand, version and compatible brands), a movie box with a track of each kind
 * given, then its media.
 */
function isoMedia(major: string, compatible: string[], body = 'mdat payload', tracks: string[] = ['vide']): Buffer {
  const type = box('ftyp', Buffer.from(major, 'latin1'), word(512), ...compatible.map((b) => Buffer.from(b, 'latin1')));
  return Buffer.concat([type, box('moov', ...tracks.map((k) => box('trak', box('mdia', handler(k))))), box('mdat', Buffer.from(body))]);
}
/** An MP4 as an editor exports one: a video track and a sound track. */
const mp4 = (body = 'mdat payload') => isoMedia('isom', ['isom', 'iso2', 'avc1', 'mp41'], body, ['vide', 'soun']);
/** An EBML element: its ID, its size (in one byte), then what it holds. */
const element = (id: number[], ...parts: Buffer[]) => {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from(id), Buffer.from([0x80 | body.length]), body]);
};
/**
 * A Matroska file: its EBML header naming its DocType ("webm" for a WebM), then a segment whose Tracks hold one track of
 * each type given (1 video, 2 sound), then a cluster of media.
 */
function ebml(doc = 'webm', body = 'cluster', types: number[] = [1, 2]): Buffer {
  const header = element(
    [0x1a, 0x45, 0xdf, 0xa3],
    element([0x42, 0x86], Buffer.from([1])),
    element([0x42, 0x82], Buffer.from(doc, 'latin1'))
  );
  const tracks = element(
    [0x16, 0x54, 0xae, 0x6b],
    ...types.map((t, i) => element([0xae], element([0xd7], Buffer.from([i + 1])), element([0x83], Buffer.from([t]))))
  );
  // A segment of unknown size, as a recorder writes it.
  return Buffer.concat([
    header,
    Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    tracks,
    element([0x1f, 0x43, 0xb6, 0x75], Buffer.from(body))
  ]);
}

function sourceFile(name: string, data: Buffer): string {
  const src = temp('source');
  writeFileSync(join(src, name), data);
  return join(src, name);
}
const importFile = (name: string, data: Buffer, project = temp('project'), existing: AssetRecord[] = []) =>
  importAsset(project, sourceFile(name, data), existing);

describe('telling a video file by its bytes', () => {
  it('knows an MP4 from a QuickTime movie, a picture or audio in the same kind of box', () => {
    expect(mp4Kind(mp4())).toBe('mp4');
    expect(mp4Kind(isoMedia('mp42', ['mp42', 'isom']))).toBe('mp4');
    expect(mp4Kind(isoMedia('M4V ', ['M4V ', 'M4A ', 'mp42', 'isom']))).toBe('mp4');
    // An unknown brand of its own counts by the brands it is compatible with.
    expect(mp4Kind(isoMedia('abcd', ['isom']))).toBe('mp4');
    expect(mp4Kind(isoMedia('qt  ', ['qt  ']))).toBe('quicktime');
    // A QuickTime movie stays one even when it lists an MP4 brand.
    expect(mp4Kind(isoMedia('qt  ', ['qt  ', 'isom']))).toBe('quicktime');
    for (const picture of ['heic', 'mif1', 'avif', 'avis', 'M4A '])
      expect(mp4Kind(isoMedia(picture, [picture, 'isom', 'mp41'])), picture).toBeNull();
    expect(mp4Kind(Buffer.from('not a video at all'))).toBeNull();
    // A type box that says it is larger than the file, or whose brands don't come whole, is not read.
    const cut = mp4();
    cut.writeUInt32BE(9000, 0);
    expect(mp4Kind(cut)).toBeNull();
    const odd = mp4();
    odd.writeUInt32BE(18, 0);
    expect(mp4Kind(odd)).toBeNull();
    // A word right after the type box is no compatible brand.
    expect(mp4Kind(Buffer.concat([box('ftyp', Buffer.from('abcd', 'latin1'), word(0)), Buffer.from('isom')]))).toBeNull();
  });

  it('takes an MP4 only with a video track, whole: not sound alone, nor a file cut short', () => {
    expect(mp4Tracks(mp4())).toBe('video');
    expect(mp4Tracks(isoMedia('M4V ', ['M4V ', 'isom'], 'x', ['soun', 'vide']))).toBe('video');
    expect(mp4Tracks(isoMedia('isom', ['isom'], 'x', ['soun']))).toBe('no-video');
    // The movie box at the end, as a file not made for the web has it.
    const type = box('ftyp', Buffer.from('isom', 'latin1'), word(512), Buffer.from('isom', 'latin1'));
    expect(mp4Tracks(Buffer.concat([type, box('mdat', Buffer.from('x')), box('moov', box('trak', box('mdia', handler('vide'))))]))).toBe(
      'video'
    );
    // Cut short: its movie box never came, or its media runs past the end.
    expect(mp4Tracks(Buffer.concat([type, box('mdat', Buffer.from('x'))]))).toBe('incomplete');
    const cut = mp4('a long stretch of media');
    expect(mp4Tracks(cut.subarray(0, cut.length - 5))).toBe('incomplete');
    // A 64-bit size that says more than the file holds.
    const large = Buffer.concat([type, word(1), Buffer.from('mdat', 'latin1'), Buffer.from([0, 0, 0, 1, 0, 0, 0, 0])]);
    expect(mp4Tracks(large)).toBe('incomplete');
    // Only its start, as a download cut right after the movie box: no media to play, or none in its media box.
    expect(mp4Tracks(Buffer.concat([type, box('moov', box('trak', box('mdia', handler('vide'))))]))).toBe('incomplete');
    expect(mp4Tracks(Buffer.concat([type, box('moov', box('trak', box('mdia', handler('vide')))), box('mdat')]))).toBe('incomplete');
    // A track's handler is read where its box says, never from bytes that only look like one (a free box in the movie).
    const fake = Buffer.concat([Buffer.from('hdlr', 'latin1'), word(0), word(0), Buffer.from('vide', 'latin1')]);
    expect(
      mp4Tracks(
        Buffer.concat([type, box('moov', box('free', fake), box('trak', box('mdia', handler('soun')))), box('mdat', Buffer.from('x'))])
      )
    ).toBe('no-video');
    // A video handler inside a media box that isn't whole is no video track.
    const broken = box('mdia', handler('vide'), Buffer.from([0, 0, 0, 99]), Buffer.from('free', 'latin1'));
    expect(mp4Tracks(Buffer.concat([type, box('moov', box('trak', broken)), box('mdat', Buffer.from('x'))]))).toBe('no-video');
    // A second movie box later in the file doesn't stand in for the first.
    expect(
      mp4Tracks(
        Buffer.concat([
          type,
          box('moov', box('trak', box('mdia', handler('vide')))),
          box('mdat', Buffer.from('x')),
          box('moov', box('trak', box('mdia', handler('soun'))))
        ])
      )
    ).toBe('video');
    // A movie box written with a 64-bit size is read like any other.
    const moov = box('moov', box('trak', box('mdia', handler('vide'))));
    const wide = Buffer.concat([
      word(1),
      Buffer.from('moov', 'latin1'),
      Buffer.from([0, 0, 0, 0, 0, 0, 0, moov.length + 8]),
      moov.subarray(8)
    ]);
    expect(mp4Tracks(Buffer.concat([type, wide, box('mdat', Buffer.from('x'))]))).toBe('video');
  });

  it('knows a WebM from another Matroska file by its DocType, and only there', () => {
    expect(webmKind(ebml('webm'))).toBe('webm');
    expect(webmKind(ebml('matroska'))).toBe('matroska');
    expect(webmKind(ebml('webmx'))).toBeNull();
    // The word elsewhere in the file is not the DocType.
    expect(webmKind(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x86, 0x81, 0x01]), Buffer.from('webm')]))).toBeNull();
    expect(webmKind(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).toBeNull();
    // A header that says it runs past the file is not read.
    const cut = ebml();
    cut[4] = 0x80 | 0x7f;
    expect(webmKind(cut)).toBeNull();
    // A DocType that runs past the header's end borrows nothing from what follows.
    const short = ebml();
    short[4] -= 1;
    expect(webmKind(short)).toBeNull();
  });

  it('takes a WebM only with a video track and media, read element by element', () => {
    expect(webmTracks(ebml())).toBe('video');
    expect(webmTracks(ebml('webm', 'x', [2]))).toBe('no-video');
    expect(webmTracks(ebml('webm', 'x', []))).toBe('no-video');
    const cluster = element([0x1f, 0x43, 0xb6, 0x75], Buffer.from('frames'));
    const header = element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], Buffer.from('webm', 'latin1')));
    const segment = (...children: Buffer[]) =>
      Buffer.concat([header, Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), ...children]);
    const track = (typeField: Buffer) => element([0x16, 0x54, 0xae, 0x6b], element([0xae], element([0xd7], Buffer.from([1])), typeField));
    // A seek table naming the Tracks element (its ID as a value) before a long run of padding is no Tracks element.
    const seek = element(
      [0x11, 0x4d, 0x9b, 0x74],
      element([0x4d, 0xbb], element([0x53, 0xab], Buffer.from([0x16, 0x54, 0xae, 0x6b])), element([0x53, 0xac], Buffer.from([0x20])))
    );
    const padding = Buffer.concat([Buffer.from([0xec, 0x40, 0x7f]), Buffer.alloc(127)]);
    expect(webmTracks(segment(seek, padding, track(Buffer.from([0x83, 0x81, 0x01])), cluster))).toBe('video');
    // A track type written in more bytes than it needs is still read as its value.
    expect(webmTracks(segment(track(Buffer.from([0x83, 0x82, 0x00, 0x01])), cluster))).toBe('video');
    // Sound only, with a video track's bytes in what comes after the Tracks element.
    expect(
      webmTracks(segment(track(Buffer.from([0x83, 0x81, 0x02])), element([0x1f, 0x43, 0xb6, 0x75], Buffer.from([0x83, 0x81, 0x01]))))
    ).toBe('no-video');
    // Tracks written after the first clusters, found by stepping over them.
    expect(webmTracks(segment(cluster, cluster, track(Buffer.from([0x83, 0x81, 0x01]))))).toBe('video');
    // Cut right after its Tracks: no media to play.
    expect(webmTracks(segment(track(Buffer.from([0x83, 0x81, 0x01]))))).toBe('incomplete');
    // An empty cluster before the media hides nothing.
    expect(webmTracks(segment(track(Buffer.from([0x83, 0x81, 0x01])), element([0x1f, 0x43, 0xb6, 0x75]), cluster))).toBe('video');
    // A segment with no EBML header before it is no WebM.
    expect(
      webmTracks(
        Buffer.concat([
          Buffer.from([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
          track(Buffer.from([0x83, 0x81, 0x01])),
          cluster
        ])
      )
    ).toBe('incomplete');
  });
});

describe('importing a video', () => {
  it('copies an MP4 or a WebM byte for byte, named for its file, with no picture details', async () => {
    const project = temp('project');
    const data = mp4();
    const { record, existing } = await importFile('Studio Tour.MP4', data, project);
    expect(existing).toBe(false);
    expect(record).toMatchObject({
      kind: 'video',
      mime: 'video/mp4',
      name: 'Studio Tour',
      originalName: 'Studio Tour.MP4',
      bytes: data.length,
      hash: sha(data)
    });
    expect(record.file).toBe(`static/assets/studio-tour-${sha(data).slice(0, 8)}.mp4`);
    for (const k of ['width', 'height', 'variants', 'copiesPending'] as const) expect(record[k]).toBeUndefined();
    expect(readFileSync(join(project, record.file)).equals(data)).toBe(true);
    const loop = await importFile('loop.webm', ebml(), project, [record]);
    expect(loop.record).toMatchObject({ kind: 'video', mime: 'video/webm', name: 'loop' });
    expect(loop.record.file).toMatch(/^static\/assets\/loop-[a-f0-9]{8}\.webm$/);
    // The same clip again is the one the library has.
    expect(await importFile('Copy of tour.mp4', data, project, [record, loop.record])).toMatchObject({
      existing: true,
      record: { id: record.id }
    });
  });

  it('refuses a file that is not what its name says, an empty one or one too large, before writing anything', async () => {
    const project = temp('project');
    await expect(importFile('holiday.mp4', isoMedia('qt  ', ['qt  ']), project)).rejects.toThrow(
      /^holiday\.mp4 was not imported because it is a QuickTime movie, which not every browser plays, although its name says MP4\. Export it as an MP4 \(H\.264\)/
    );
    await expect(importFile('photo.mp4', isoMedia('heic', ['mif1', 'heic']), project)).rejects.toThrow(
      /it is not an MP4 video, although its name says it is/
    );
    await expect(importFile('film.webm', ebml('matroska'), project)).rejects.toThrow(
      /it is a Matroska \(MKV\) video, which browsers don’t play, although its name says WebM/
    );
    await expect(importFile('notes.webm', Buffer.from('plain text'), project)).rejects.toThrow(
      /it is not a WebM video, although its name says it is/
    );
    await expect(importFile('voice.mp4', isoMedia('isom', ['isom', 'mp41'], 'x', ['soun']), project)).rejects.toThrow(
      /it has no picture, only sound/
    );
    await expect(importFile('voice.webm', ebml('webm', 'x', [2]), project)).rejects.toThrow(/it has no picture, only sound/);
    const whole = mp4('a long stretch of media');
    await expect(importFile('cut.mp4', whole.subarray(0, whole.length - 5), project)).rejects.toThrow(
      /it is incomplete: the end of the video is missing/
    );
    await expect(importFile('empty.mp4', Buffer.alloc(0), project)).rejects.toThrow(/the file is empty/);
    await expect(importFile('long.mp4', Buffer.concat([mp4(), Buffer.alloc(25 * 1024 * 1024)]), project)).rejects.toThrow(
      /^long\.mp4 is larger than 25 MB, the most a video in Assets can be\. .*paste its address instead\.$/
    );
    await expect(importFile('holiday.mov', isoMedia('qt  ', ['qt  ']), project)).rejects.toThrow(
      /MP4 or WebM videos, and MP3, M4A, Ogg, Opus or WAV audio can be imported/
    );
    expect(existsSync(join(project, 'static'))).toBe(false);
  });
});

const TOUR: AssetRecord = {
  id: 'a_tour',
  name: 'Studio tour',
  file: 'static/assets/studio-tour-1a2b3c4d.mp4',
  mime: 'video/mp4',
  bytes: 4096,
  hash: 'h1',
  kind: 'video',
  originalName: 'Studio tour.mp4',
  createdAt: '2026-11-29T00:00:00.000Z'
};
const LOOP: AssetRecord = {
  ...TOUR,
  id: 'a_loop',
  name: 'Kiln loop',
  file: 'static/assets/kiln-loop-5e6f7a8b.webm',
  mime: 'video/webm',
  hash: 'h2',
  originalName: 'Kiln loop.webm'
};
const PHOTO: AssetRecord = {
  id: 'a_pic',
  name: 'Studio photo',
  file: 'static/assets/studio-photo-9a8b7c6d.jpg',
  mime: 'image/jpeg',
  bytes: 100,
  width: 10,
  height: 10,
  hash: 'h0',
  kind: 'image',
  createdAt: '2026-11-29T00:00:00.000Z'
};

/** The business starter with two videos and a picture in its library. */
function withVideos(): ProjectState {
  return applyOperations(
    createStarterState('business', 'Kloof', false),
    [TOUR, LOOP, PHOTO].map((asset): EditOperation => ({ type: 'asset.add', asset }))
  ).state;
}

/** A Compact video on the home page, playing `url`. */
function placed(
  s: ProjectState,
  url: unknown,
  props: Record<string, unknown> = {}
): { state: ProjectState; nodeId: string; owner: { kind: 'page'; id: string } } {
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const r = applyOperations(s, [
    { type: 'node.insert', owner, componentId: 'media.video', props: { title: 'Tour of the studio', url, ...props } }
  ]);
  return { state: r.state, nodeId: r.results[0].nodeId as string, owner };
}
const propsOf = (s: ProjectState, owner: { id: string }, nodeId: string) =>
  (s.pages[owner.id].nodes[nodeId] as { props: Record<string, unknown> }).props;

describe('a library video in the project', () => {
  it('takes only an MP4 or WebM file whose name and type agree as a video, and no video file as anything else', () => {
    const s = createStarterState('business', 'Kloof', false);
    const add = (asset: AssetRecord) => applyOperations(s, [{ type: 'asset.add', asset }]);
    expect(add(TOUR).state.assets.assets.a_tour).toEqual(TOUR);
    expect(() => add({ ...TOUR, mime: 'video/webm' })).toThrow(/is not an MP4 or WebM video/);
    expect(() => add({ ...TOUR, mime: 'image/jpeg', file: 'static/assets/studio-tour-1a2b3c4d.jpg' })).toThrow(
      /is not an MP4 or WebM video/
    );
    expect(() => add({ ...TOUR, width: 1920, height: 1080 })).toThrow(/is not an MP4 or WebM video/);
    expect(() => add({ ...TOUR, kind: 'image' })).toThrow(/"Studio tour" is not an image/);
    expect(() => add({ ...TOUR, kind: 'document' })).toThrow(/is not a document the library takes/);
  });

  it('plays where a video property chooses it, by its ID, and is never both a library video and an address', () => {
    const s = withVideos();
    const { state, owner, nodeId } = placed(s, { assetId: 'a_tour' });
    expect(propsOf(state, owner, nodeId).url).toEqual({ assetId: 'a_tour' });
    // The shape a schema that sends every key gives: the empty key says nothing.
    const sent = placed(s, { assetId: 'a_tour', url: null });
    expect(propsOf(sent.state, owner, sent.nodeId).url).toEqual({ assetId: 'a_tour' });
    // Written as text, as the assistant writes a video: a library asset's ID, else an address.
    const byId = placed(s, ' a_loop ');
    expect(propsOf(byId.state, owner, byId.nodeId).url).toEqual({ assetId: 'a_loop' });
    expect(() => placed(s, 'a_pic')).toThrow(/"Studio photo" is not a video/);
    const text = placed(s, 'https://youtu.be/dQw4w9WgXcQ');
    expect(propsOf(text.state, owner, text.nodeId).url).toEqual({ url: 'https://youtu.be/dQw4w9WgXcQ' });
    const typed = placed(s, { assetId: null, url: ' https://media.example.com/tour.mp4 ' });
    expect(propsOf(typed.state, owner, typed.nodeId).url).toEqual({ url: 'https://media.example.com/tour.mp4' });
    expect(() => placed(s, { assetId: 'a_tour', url: 'https://media.example.com/tour.mp4' })).toThrow(
      /either a library video \(assetId\) or an address \(url\), not both/
    );
    expect(() => placed(s, { assetId: 'a_pic' })).toThrow(/"Studio photo" is not a video/);
    expect(() => placed(s, { assetId: 'a_gone' })).toThrow(/asset "a_gone" does not exist/);
    expect(() => placed(s, { src: 'x' })).toThrow(/takes only assetId or url/);
    // Nothing chosen is no edit of the video, and a list is no video.
    expect(() => placed(s, {})).toThrow(/expected a video/);
    expect(() => placed(s, [])).toThrow(/expected a video/);
    // A library ID that is gone is refused, never kept as an address.
    expect(() => placed(s, 'a_removed')).toThrow(
      /"a_removed" is not a video in the library or a whole address\. Use the assetId search_assets gives, or the video's whole address\./
    );
    // A video's ID on its host alone is no address.
    expect(() => placed(s, 'dQw4w9WgXcQ')).toThrow(/is not a video in the library or a whole address/);
    const folded = placed(s, { url: 'https://media.example.com/\n  tour.mp4' });
    expect(propsOf(folded.state, owner, folded.nodeId).url).toEqual({ url: 'https://media.example.com/ tour.mp4' });
    expect(() => placed(s, `https://media.example.com/${'a'.repeat(8200)}.mp4`)).toThrow(/longer than 8192 characters/);
  });

  it('counts each place it plays as a use, and is kept while anything plays it', () => {
    const { state } = placed(withVideos(), { assetId: 'a_tour' });
    expect(assetUsages(state).a_tour).toBe(1);
    expect(() => applyOperations(state, [{ type: 'asset.remove', assetId: 'a_tour' }])).toThrow(
      /This video is used 1 time\. Choose another video for those places first, or give the video a new file instead\./
    );
    expect(applyOperations(state, [{ type: 'asset.remove', assetId: 'a_loop' }]).state.assets.assets.a_loop).toBeUndefined();
    // A library video is a video, not a picture: it needs no description, and is not reported as one.
    const codes = validateState(state).map((d) => d.code);
    expect(codes).not.toContain('ALT_MISSING');
    expect(codes).not.toContain('ASSET_NOT_IMAGE');
    expect(codes).not.toContain('ASSET_MISSING');
  });

  it('moves every use to another video, and to nothing else', () => {
    const { state, owner, nodeId } = placed(withVideos(), { assetId: 'a_tour' });
    const moved = applyOperations(state, [{ type: 'asset.replace', assetId: 'a_tour', withAssetId: 'a_loop' }]).state;
    expect(propsOf(moved, owner, nodeId).url).toEqual({ assetId: 'a_loop' });
    expect(assetUsages(moved).a_tour ?? 0).toBe(0);
    expect(() => applyOperations(state, [{ type: 'asset.replace', assetId: 'a_tour', withAssetId: 'a_pic' }])).toThrow(
      /Only a video can replace a video/
    );
    expect(() => applyOperations(state, [{ type: 'asset.replace', assetId: 'a_pic', withAssetId: 'a_tour' }])).toThrow(
      /Only an image can replace an image/
    );
  });

  it('takes a new file of either format, which every use plays from then on', () => {
    const { state } = placed(withVideos(), { assetId: 'a_tour' });
    expect(resolveVideo({ assetId: 'a_tour' }, { state })).toBe('/assets/studio-tour-1a2b3c4d.mp4');
    const relinked = applyOperations(state, [
      {
        type: 'asset.relink',
        assetId: 'a_tour',
        file: 'static/assets/studio-tour-2c3d4e5f.webm',
        mime: 'video/webm',
        bytes: 10,
        hash: 'h3',
        originalName: 'Studio tour v2.webm'
      }
    ]).state;
    expect(relinked.assets.assets.a_tour).toMatchObject({
      id: 'a_tour',
      name: 'Studio tour v2',
      mime: 'video/webm',
      originalName: 'Studio tour v2.webm'
    });
    expect(resolveVideo({ assetId: 'a_tour' }, { state: relinked })).toBe('/assets/studio-tour-2c3d4e5f.webm');
    expect(() =>
      applyOperations(state, [
        { type: 'asset.relink', assetId: 'a_tour', file: 'static/assets/studio-1a2b3c4d.jpg', mime: 'image/jpeg', bytes: 10, hash: 'h4' }
      ])
    ).toThrow(/is not an MP4 or WebM video/);
    expect(() =>
      applyOperations(state, [
        {
          type: 'asset.relink',
          assetId: 'a_tour',
          file: 'static/assets/studio-tour-2c3d4e5f.webm',
          mime: 'video/mp4',
          bytes: 10,
          hash: 'h4'
        }
      ])
    ).toThrow(/is not an MP4 or WebM video/);
    // A picture never takes a video's file.
    expect(() =>
      applyOperations(state, [
        { type: 'asset.relink', assetId: 'a_pic', file: 'static/assets/tour-12345678.mp4', mime: 'image/jpeg', bytes: 10, hash: 'h5' }
      ])
    ).toThrow(/"Studio photo" is not an image/);
  });

  it('reaches the code as its file in the site, and a pasted address as written', () => {
    const s = withVideos();
    expect(resolveVideo({ assetId: 'a_tour' }, { state: s })).toBe('/assets/studio-tour-1a2b3c4d.mp4');
    expect(resolveVideo({ assetId: 'a_pic' }, { state: s })).toBe('');
    expect(resolveVideo({ assetId: 'a_gone' }, { state: s })).toBe('');
    expect(resolveVideo({ url: ' https://youtu.be/dQw4w9WgXcQ ' }, { state: s })).toBe('https://youtu.be/dQw4w9WgXcQ');
    // An address it can't play still reaches the editor's player, which says why; a path in the site never does.
    expect(resolveVideo({ url: 'https://example.com/tour.html' }, { state: s })).toBe('https://example.com/tour.html');
    expect(resolveVideo({ url: '/assets/studio-tour-1a2b3c4d.mp4' }, { state: s })).toBe('');
    // The generated page passes the file to the player.
    const { state } = placed(s, { assetId: 'a_tour' }, { playback: 'loop' });
    const page = generateProject(state).get('src/routes/+page.svelte')!;
    expect(page).toContain('/assets/studio-tour-1a2b3c4d.mp4');
    expect(page).toContain('"loop"');
  });

  it('carries a copy that plays a library video only while that video is still there to paste', () => {
    const { state, owner, nodeId } = placed(withVideos(), { assetId: 'a_loop' });
    const clip = captureClipboard(state, owner.id, nodeId);
    expect(clip.videos).toEqual({ a_loop: 'Kiln loop' });
    expect(clip.assets.a_loop).toBeUndefined();
    const pasted = applyOperations(state, [{ type: 'node.paste', clipboardId: clip.id, toOwner: owner }], { clipboards: [clip] }).state;
    expect(assetUsages(pasted).a_loop).toBe(2);
    const freed = applyOperations(state, [
      { type: 'instance.setProp', owner, nodeId, prop: 'url', value: { url: '' } },
      { type: 'asset.remove', assetId: 'a_loop' }
    ]).state;
    expect(() => applyOperations(freed, [{ type: 'node.paste', clipboardId: clip.id, toOwner: owner }], { clipboards: [clip] })).toThrow(
      /plays the video "Kiln loop", which has been removed since it was copied/
    );
  });
});

describe('a picture shaped like a library video (#1899 review)', () => {
  it('is copied and pasted as the picture it is', () => {
    const { state, owner, nodeId } = placed(withVideos(), { assetId: 'a_tour' });
    // A background picture at its default size and place is stored as a lone { assetId }, as a library video is.
    const node = state.pages[owner.id].nodes[nodeId] as unknown as { styles?: Record<string, unknown> };
    node.styles = { base: { backgroundImage: { assetId: 'a_pic' } } };
    const clip = captureClipboard(state, owner.id, nodeId);
    expect(clip.videos).toEqual({ a_tour: 'Studio tour' });
    expect(clip.assets).toEqual({ a_pic: 'Studio photo' });
    expect(() =>
      applyOperations(state, [{ type: 'node.paste', clipboardId: clip.id, toOwner: owner }], { clipboards: [clip] })
    ).not.toThrow();
  });

  it('is never reported as a video, and a list item’s video field is never reported as a picture', () => {
    const s = withVideos();
    const owner = { kind: 'page' as const, id: s.site.homePageId };
    const r = applyOperations(s, [
      { type: 'node.insert', owner, componentId: 'media.video', props: { title: 'Tour', url: { url: 'https://youtu.be/dQw4w9WgXcQ' } } }
    ]);
    const node = r.state.pages[owner.id].nodes[r.results[0].nodeId as string] as unknown as { props: Record<string, unknown> };
    // A lone { assetId } that names a picture, in content.
    node.props.extra = { assetId: 'a_pic' };
    expect(validateState(r.state).filter((d) => d.code === 'ASSET_NOT_IMAGE')).toEqual([]);
    // A project component whose list's video field starts on a library video.
    const def = Object.values(r.state.components).find((d) => d.componentId === 'media.video')!;
    r.state.components.c_reel = {
      ...def,
      id: 'c_reel',
      owner: 'project',
      provenance: undefined,
      properties: {
        clips: {
          type: 'list',
          label: 'Clips',
          itemLabel: 'Clip',
          fields: { clip: { type: 'video', label: 'Clip', default: { url: '' } } },
          default: [{ id: 'r1', clip: { assetId: 'a_tour' } }]
        }
      }
    } as typeof def;
    expect(validateState(r.state).filter((d) => d.code === 'ASSET_NOT_IMAGE')).toEqual([]);
  });
});

describe('a website export with videos', () => {
  /** A project folder holding the generated files, and the library's videos in static/assets/. */
  function staged(s: ProjectState): string {
    const dir = temp('staged');
    for (const [path, content] of generateProject(s, { instrument: false })) {
      mkdirSync(join(dir, path, '..'), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    mkdirSync(join(dir, 'static/assets'), { recursive: true });
    for (const a of Object.values(s.assets.assets))
      if (a.kind === 'video') writeFileSync(join(dir, a.file), a.mime === 'video/mp4' ? mp4(a.name) : ebml('webm', a.name));
    return dir;
  }

  it('ships a video a page plays and leaves out one nothing plays', async () => {
    const { state } = placed(withVideos(), { assetId: 'a_tour' });
    const dir = staged(state);
    const omitted = await pruneWebsiteAssets(dir, state);
    expect(omitted.map((a) => a.id)).toContain('a_loop');
    expect(omitted.map((a) => a.id)).not.toContain('a_tour');
    expect(existsSync(join(dir, TOUR.file))).toBe(true);
    expect(existsSync(join(dir, LOOP.file))).toBe(false);
  });

  it('stops for a video a page plays whose file is missing, naming it', async () => {
    const { state } = placed(withVideos(), { assetId: 'a_tour' });
    const dir = staged(state);
    rmSync(join(dir, TOUR.file));
    expect((await findMissingAssetFiles(dir, state.assets.assets)).map((m) => m.assetId)).toContain('a_tour');
    const missing = (await missingWebsiteAssets(dir, state)).filter((m) => m.asset.kind === 'video');
    expect(missing).toEqual([
      { asset: state.assets.assets.a_tour, missing: { assetId: 'a_tour', original: true, variants: [], damaged: [] }, used: true }
    ]);
    expect(missingAssetsStop(missing).message).toBe(
      'Studio tour is missing its original file in the project folder, and the website uses it. Locate the file in Assets, then export again.'
    );
    expect(
      missingFileDiagnostics(
        state,
        missing.map((m) => m.missing)
      )[0]
    ).toMatchObject({
      severity: 'error',
      message:
        'Studio tour is missing its original file in the project folder. Locate its file in Assets, or choose another video where it is used.'
    });
  });

  it('says a large video is a large video, and nothing of a short clip', () => {
    const s = withVideos();
    s.assets.assets.a_tour = { ...s.assets.assets.a_tour, bytes: 2_000_000 };
    s.assets.assets.a_loop = { ...s.assets.assets.a_loop, bytes: 12_000_000 };
    expect(assetSizeWarnings(s, [], new Set()).filter((w) => /Studio tour|Kiln loop/.test(w))).toEqual([
      'Kiln loop is 11.4 MB. Consider a shorter clip, or one exported at a lower quality or size, so it starts playing sooner.'
    ]);
    expect(
      validateState(s)
        .filter((d) => d.code === 'ASSET_LARGE')
        .map((d) => d.message)
    ).toContain('Kiln loop is 11.4 MB. Consider a shorter clip, or one exported at a lower quality or size, so it starts playing sooner.');
  });
});

describe('the export preview, for a video player', () => {
  it('reads the one range a request asks for', () => {
    expect(byteRange(undefined, 100)).toBeNull();
    expect(byteRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(byteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(byteRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 });
    expect(byteRange('bytes=50-500', 100)).toEqual({ start: 50, end: 99 });
    expect(byteRange('bytes=100-', 100)).toBe('unsatisfiable');
    expect(byteRange('bytes=-0', 100)).toBe('unsatisfiable');
    expect(byteRange('bytes=-1', 0)).toBe('unsatisfiable');
    // Several ranges, another unit or a backwards range: the whole file, as a static host may answer.
    for (const header of ['bytes=0-1,5-6', 'items=0-1', 'bytes=9-2', 'bytes=-', 'nonsense'])
      expect(byteRange(header, 100), header).toBeNull();
  });

  it('serves a clip whole or in part, with its type, so a visitor can seek in it', async () => {
    const root = temp('export');
    mkdirSync(join(root, 'assets'));
    const clip = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
    writeFileSync(join(root, 'assets/tour-1a2b3c4d.mp4'), clip);
    writeFileSync(join(root, 'index.html'), '<!doctype html>');
    const previews = new StaticPreviews();
    try {
      const url = await previews.serve(root);
      const whole = await fetch(`${url}assets/tour-1a2b3c4d.mp4`);
      expect(whole.status).toBe(200);
      expect(whole.headers.get('content-type')).toBe('video/mp4');
      expect(whole.headers.get('accept-ranges')).toBe('bytes');
      expect(Buffer.from(await whole.arrayBuffer()).equals(clip)).toBe(true);
      const part = await fetch(`${url}assets/tour-1a2b3c4d.mp4`, { headers: { range: 'bytes=100-199' } });
      expect(part.status).toBe(206);
      expect(part.headers.get('content-range')).toBe('bytes 100-199/1000');
      expect(part.headers.get('content-length')).toBe('100');
      expect(Buffer.from(await part.arrayBuffer()).equals(clip.subarray(100, 200))).toBe(true);
      // A HEAD (answered from the file's size), and a range asked for only if the file is unchanged, are the whole file.
      const head = await fetch(`${url}assets/tour-1a2b3c4d.mp4`, { method: 'HEAD', headers: { range: 'bytes=-10' } });
      expect(head.status).toBe(200);
      expect(head.headers.get('content-length')).toBe('1000');
      const conditional = await fetch(`${url}assets/tour-1a2b3c4d.mp4`, { headers: { range: 'bytes=0-9', 'if-range': '"old"' } });
      expect(conditional.status).toBe(200);
      expect((await conditional.arrayBuffer()).byteLength).toBe(1000);
      writeFileSync(join(root, 'assets/loop-5e6f7a8b.webm'), clip);
      const webm = await fetch(`${url}assets/loop-5e6f7a8b.webm`, { headers: { range: 'bytes=0-9' } });
      expect(webm.status).toBe(206);
      expect(webm.headers.get('content-type')).toBe('video/webm');
      expect(Buffer.from(await webm.arrayBuffer()).equals(clip.subarray(0, 10))).toBe(true);
      // A folder named like a page's file is no page, to a HEAD as to a GET.
      mkdirSync(join(root, 'about/index.html'), { recursive: true });
      expect((await fetch(`${url}about/`, { method: 'HEAD' })).status).toBe(404);
      const past = await fetch(`${url}assets/tour-1a2b3c4d.mp4`, { headers: { range: 'bytes=5000-' } });
      expect(past.status).toBe(416);
      expect(past.headers.get('content-range')).toBe('bytes */1000');
    } finally {
      previews.stopAll();
    }
  });
});

describe('the assistant and library videos', () => {
  it('finds a video by its name or format, with its uses, and is told how to play it', async () => {
    const { state } = placed(withVideos(), { assetId: 'a_tour' });
    const host = { state: () => state, revision: () => 1 } as unknown as Parameters<typeof executeTool>[2];
    const r = await executeTool('search_assets', JSON.stringify({ query: 'webm' }), host, 'c1');
    const content = r.content as unknown as { assets: Array<Record<string, unknown>>; note: string };
    expect(content.assets).toEqual([
      expect.objectContaining({ kind: 'video', assetId: 'a_loop', name: 'Kiln loop', format: 'WebM video', uses: 0 })
    ]);
    expect(content.note).toMatch(
      /A video is an MP4 or WebM file the site plays: set a video property \(the url of a Video section or a Compact video\) to its assetId\./
    );
    const tour = (
      (await executeTool('search_assets', JSON.stringify({ query: 'studio tour' }), host, 'c2')).content as unknown as {
        assets: Array<Record<string, unknown>>;
      }
    ).assets;
    expect(tour).toEqual([expect.objectContaining({ kind: 'video', assetId: 'a_tour', format: 'MP4 video', uses: 1 })]);
  });
});

/** A blank site opened in the Controller, its preview tools in place. */
async function openProject(): Promise<{ c: InstanceType<typeof Controller>; dir: string }> {
  const dir = temp('project');
  const created = await ProjectSession.create(dir, createStarterState('business', 'Kloof', false));
  await created.close();
  const pkg = '{"name":"site","type":"module"}';
  writeFileSync(join(dir, 'package.json'), pkg);
  writeFileSync(join(dir, 'vite.config.js'), 'export default {};');
  mkdirSync(join(dir, 'node_modules/@sveltejs/kit'), { recursive: true });
  writeFileSync(join(dir, 'node_modules/@sveltejs/kit/package.json'), '{"name":"@sveltejs/kit"}');
  writeFileSync(
    join(dir, '.siteorigin/cache/deps.json'),
    JSON.stringify({ lockHash: sha('' + pkg), preparedAt: '2026-01-01T00:00:00.000Z' })
  );
  const c = new Controller(() => null);
  c.send = () => undefined;
  controllers.push(c);
  expect((await c.trustAndOpen(dir)).ok).toBe(true);
  return { c, dir };
}

describe('videos in an open project', () => {
  it('imports a video for a Video section, gives it a new file every use plays, and undoes it', async () => {
    const { c, dir } = await openProject();
    const s = c.session!;
    const review = await c.reviewImport([sourceFile('Tour.mp4', mp4()), sourceFile('Holiday.mov', isoMedia('qt  ', ['qt  ']))]);
    expect(review?.rows.map((row) => row.action)).toEqual(['import', 'refuse']);
    expect((await c.reviewImport([sourceFile('photo.png', Buffer.from('x'))], 'video'))?.rows[0]).toMatchObject({
      action: 'refuse',
      reason: 'it is not a video.'
    });
    const r = await c.importAssets([sourceFile('Studio Tour.mp4', mp4()), sourceFile('photo.png', Buffer.from('x'))], 'video');
    expect(r).toMatchObject({ ok: false, message: '1 file was skipped because it is not a video.' });
    const id = r.assetIds[0];
    const before = s.state.assets.assets[id];
    expect(before).toMatchObject({ kind: 'video', mime: 'video/mp4', originalName: 'Studio Tour.mp4' });
    const owner = { kind: 'page' as const, id: s.state.site.homePageId };
    expect(
      (
        await s.apply(
          { operations: [{ type: 'node.insert', owner, componentId: 'block.video', props: { title: 'Tour', url: { assetId: id } } }] },
          { label: 'Add a video', source: 'user' }
        )
      ).ok
    ).toBe(true);
    expect(c.snapshot()!.assetUsage[id]).toBe(1);
    expect(readFileSync(join(dir, 'src/routes/+page.svelte'), 'utf8')).toContain(before.file.replace(/^static/, ''));

    const next = sourceFile('Studio Tour 2027.webm', ebml('webm', 'new cut'));
    expect(await c.locateAsset(id, next)).toEqual({
      ok: true,
      message: 'Studio Tour 2027.webm now plays wherever Studio Tour 2027 is used.'
    });
    const after = s.state.assets.assets[id];
    expect(after).toMatchObject({ id, name: 'Studio Tour 2027', mime: 'video/webm', originalName: 'Studio Tour 2027.webm' });
    expect(readFileSync(join(dir, after.file)).equals(ebml('webm', 'new cut'))).toBe(true);
    expect(readFileSync(join(dir, 'src/routes/+page.svelte'), 'utf8')).toContain(after.file.replace(/^static/, ''));
    expect((await s.undo()).ok).toBe(true);
    expect(s.state.assets.assets[id]).toEqual(before);
    // A link downloads the video too: the result names it beside the player (#5986).
    const hero = Object.values(s.state.pages[owner.id].nodes).find(
      (n) => n.kind === 'instance' && s.state.components[n.definitionId]?.properties.primaryLink
    )!;
    const linked = await s.apply(
      {
        operations: [{ type: 'instance.setProp', owner, nodeId: hero.id, prop: 'primaryLink', value: { type: 'document', target: id } }]
      },
      { label: 'Add a download', source: 'user' }
    );
    expect(linked.error).toBeUndefined();
    expect((await c.locateAsset(id, next)).message).toBe('1 player and 1 link of Studio Tour 2027 now use Studio Tour 2027.webm.');
    // Not a video: refused, and nothing changes.
    expect(await c.locateAsset(id, sourceFile('photo.png', Buffer.from('x')))).toMatchObject({
      ok: false,
      message: expect.stringMatching(/it is not a video\. Choose an MP4 or WebM file\./)
    });
  });
});
