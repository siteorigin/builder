import { afterEach, describe, expect, it, vi } from 'vitest';

/** A README without its handover section (#2134), which is written from the project itself. */
const withoutHandoverSection = (text: string): string => text.replace(/\n## Handover: services and accounts\n[\s\S]*?(?=\n## )/, '');
import nodeFs, {
  chmodSync,
  linkSync,
  mkdtempSync,
  mkdirSync,
  promises as fsPromises,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
  existsSync,
  symlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync, inflateRawSync, crc32 } from 'node:zlib';
import { createStarterState } from '@catalogue/starters';
import { sampleAssetId } from '@engine/theme-content';
import { findTheme, installedThemeRequirement, listThemes, registerPacks } from '@catalogue/index';
import { applyOperations, assetUsages } from '@pipeline/apply';
import { generateProject, RUNTIME_DIR } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { libraryFilesUsed } from '@generator/library-use';
import { defFile } from '@shared/component-paths';
import { SEARCH_INDEX_FILE } from '@generator/search';
import type { AssetRecord, ComponentDefinition, ProjectState } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { zipDirectory } from '../../src/main/zip';
import { isPrivateFileName } from '../../src/main/project/private-files';
import {
  builtPhotosMessage,
  cleanBuiltSite,
  cleanWebsitePhotos,
  copyProjectSource,
  copyTree,
  draftOnlyAssetFiles,
  heldDraftAssetsNote,
  inProjectSource,
  editedGeneratedFile,
  explainBuildFailure,
  finishExportedSource,
  leaveOutDrafts,
  isGeneratedReadme,
  leaveOutRetiredAssets,
  locatedPhotos,
  locationKeptNote,
  locationRemovedNote,
  namesFile,
  NameMatcher,
  namesIn,
  namesWholeFile,
  omittedAssetsWarning,
  readLibraryImage,
  projectFingerprint,
  projectInventory,
  listFiles,
  inventoryChanged,
  projectReadme,
  type ExportHashes,
  pruneWebsiteAssets,
  publishFolder,
  sectionLinkWarnings,
  SAMPLE_PICTURES_NOTICE,
  SAMPLE_PICTURES_NOTICE_FILE,
  shipsSamplePictures,
  themeNotice,
  uncleanablePhotosMessage,
  uniqueChild,
  variantCredits
} from '../../src/main/export';
import { sha } from '../../src/main/project/fsutil';
import { cleanPhoto } from '../../src/main/project/photo-metadata';
import {
  EOI,
  IMAGE_DATA,
  JFIF,
  PNG_SIG,
  IHDR,
  IDAT,
  IEND,
  SOI,
  app,
  ascii,
  cameraExif,
  chunk,
  exifSeg,
  geotaggedJpeg,
  readTiff,
  seg,
  tiff
} from './fixtures/photos';

/**
 * The ZIP writer's compressor runs as normal, but a test can see every input it was given and hold one: `hold`
 * returns true to take over that call, and the export then waits until the test calls `finish`.
 */
const compressor = vi.hoisted(() => ({
  inputs: [] as Buffer[],
  hold: null as null | ((input: Buffer, finish: (error?: Error) => void) => boolean)
}));
vi.mock('node:zlib', async (importOriginal) => {
  const zlib = await importOriginal<typeof import('node:zlib')>();
  const deflateRaw = (input: Buffer, ...rest: unknown[]) => {
    const callback = rest.pop() as (error: Error | null, result?: Buffer) => void;
    const run = () => zlib.deflateRaw(input, (rest[0] ?? {}) as import('node:zlib').ZlibOptions, callback);
    compressor.inputs.push(input);
    if (!compressor.hold?.(input, (error) => (error ? callback(error) : run()))) run();
  };
  return { ...zlib, deflateRaw };
});

const dirs: string[] = [];
const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-export-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  compressor.inputs = [];
  compressor.hold = null;
});
const write = (root: string, rel: string, text: string) => {
  mkdirSync(join(root, rel, '..'), { recursive: true });
  writeFileSync(join(root, rel), text);
};

/**
 * A minimal reader: every entry's name and inflated content, checked against its CRC and sizes, with the local
 * header agreeing with the central one. `methods` collects each entry's compression method.
 */
function readZip(buf: Buffer, methods = new Map<string, number>()): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(p)).toBe(0x02014b50);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(offset + 26);
    const data = buf.subarray(offset + 30 + localNameLen, offset + 30 + localNameLen + csize);
    const body = method === 8 ? inflateRawSync(data) : Buffer.from(data);
    expect(crc32(body) >>> 0).toBe(crc);
    expect(body.length).toBe(size);
    const local = [
      buf.readUInt16LE(offset + 8),
      buf.readUInt32LE(offset + 14),
      buf.readUInt32LE(offset + 18),
      buf.readUInt32LE(offset + 22)
    ];
    expect(local, `${name}: the local header agrees with the central one`).toEqual([method, crc, csize, size]);
    out.set(name, body);
    methods.set(name, method);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

describe('ZIP export', () => {
  it('writes a valid archive with nested and UTF-8 paths', async () => {
    const src = temp();
    write(src, 'index.html', '<h1>Hello</h1>'.repeat(50));
    write(src, 'about/index.html', 'About');
    write(src, 'assets/café.txt', 'crème');
    write(src, 'empty.txt', '');
    const noise = randomBytes(4096);
    writeFileSync(join(src, 'noise.bin'), noise);
    const zip = join(temp(), 'site.zip');
    const r = await zipDirectory(src, zip);
    expect(r.files).toBe(5);
    const methods = new Map<string, number>();
    const entries = readZip(readFileSync(zip), methods);
    expect([...entries.keys()].sort()).toEqual(['about/index.html', 'assets/café.txt', 'empty.txt', 'index.html', 'noise.bin']);
    expect(entries.get('index.html')!.toString()).toBe('<h1>Hello</h1>'.repeat(50));
    expect(entries.get('assets/café.txt')!.toString()).toBe('crème');
    expect(entries.get('noise.bin')!.equals(noise)).toBe(true);
    // Deflated where it shrinks the file, stored where it wouldn't.
    expect(methods.get('index.html')).toBe(8);
    expect(methods.get('noise.bin')).toBe(0);
    expect(methods.get('empty.txt')).toBe(0);
    // The system's own unzip agrees, where one is available.
    const check = spawnSync('unzip', ['-tq', zip], { encoding: 'utf8' });
    if (!check.error) expect(check.status, check.stdout + check.stderr).toBe(0);
  });

  it('puts entries under a top-level folder and leaves no temporary file behind', async () => {
    const src = temp();
    write(src, 'package.json', '{}');
    const out = temp();
    const zip = join(out, 'project.zip');
    await zipDirectory(src, zip, 'my-site-source');
    expect([...readZip(readFileSync(zip)).keys()]).toEqual(['my-site-source/package.json']);
    expect(readdirSync(out)).toEqual(['project.zip']);
  });

  it('keeps an existing ZIP intact and leaves nothing behind when the export fails', async () => {
    const out = temp();
    const zip = join(out, 'site.zip');
    writeFileSync(zip, 'previous export');
    await expect(zipDirectory(join(out, 'missing'), zip)).rejects.toThrow();
    await expect(zipDirectory(temp(), zip, '../escape')).rejects.toThrow(/folder name/);
    expect(readFileSync(zip, 'utf8')).toBe('previous export');
    expect(readdirSync(out)).toEqual(['site.zip']);
  });

  it('compresses off the main thread, publishing nothing until the archive is complete', async () => {
    const src = temp();
    const text = JSON.stringify({ text: 'compressible '.repeat(10000) });
    write(src, 'data.json', text);
    const out = temp();
    const zip = join(out, 'site.zip');
    writeFileSync(zip, 'previous export');
    let finish!: (error?: Error) => void;
    const compressing = new Promise<string>((resolve) => {
      compressor.hold = (_, f) => ((finish = f), resolve('compressing'), true);
    });
    const exporting = zipDirectory(src, zip);
    // A synchronous compressor would finish the whole export before handing anything off.
    expect(await Promise.race([compressing, exporting.then(() => 'finished')])).toBe('compressing');
    expect(readFileSync(zip, 'utf8')).toBe('previous export');
    finish();
    await exporting;
    const methods = new Map<string, number>();
    expect(readZip(readFileSync(zip), methods).get('data.json')!.toString()).toBe(text);
    expect(methods.get('data.json')).toBe(8);
    expect(readdirSync(out)).toEqual(['site.zip']);
  });

  it('keeps an existing ZIP intact when compression fails partway through', async () => {
    const src = temp();
    write(src, 'a.txt', 'first entry, written before the failure');
    write(src, 'b.txt', 'second entry');
    const out = temp();
    const zip = join(out, 'site.zip');
    writeFileSync(zip, 'previous export');
    compressor.hold = (input, finish) =>
      input.toString() === 'second entry' && (setImmediate(() => finish(new Error('compressor failed'))), true);
    await expect(zipDirectory(src, zip)).rejects.toThrow('compressor failed');
    expect(compressor.inputs.map(String)).toEqual(['first entry, written before the failure', 'second entry']);
    expect(readFileSync(zip, 'utf8')).toBe('previous export');
    expect(readdirSync(out)).toEqual(['site.zip']);
  });

  it('stores already-compressed media as it is and compresses everything else', async () => {
    const src = temp();
    // Deliberately compressible content, so only the file type decides. Each file starts with its own name.
    const body = (f: string) => `${f}\n${'x'.repeat(20000)}`;
    const media = [
      'photo.png',
      'PHOTO.JPG',
      'img/hero.jpeg',
      'img/hero-480.webp',
      'img/hero.avif',
      'anim.gif',
      'fonts/inter.woff2',
      'fonts/old.woff',
      'clip.mp4',
      'clip.webm',
      'audio.mp3',
      'data.json.gz',
      'app.js.br'
    ];
    // A ZIP may hold stored entries, so it is compressed like any other file.
    const text = ['index.html', 'logo.svg', 'app.css', 'data.json', 'bundle.zip'];
    for (const f of [...media, ...text]) write(src, f, body(f));
    const zip = join(temp(), 'media.zip');
    await zipDirectory(src, zip);
    const methods = new Map<string, number>();
    const entries = readZip(readFileSync(zip), methods);
    for (const f of [...media, ...text]) expect(entries.get(f)!.toString(), f).toBe(body(f));
    for (const f of media) expect(methods.get(f), f).toBe(0);
    for (const f of text) expect(methods.get(f), f).toBe(8);
    // Media never reaches the compressor at all.
    expect(compressor.inputs.map((b) => b.toString().split('\n')[0]).sort()).toEqual([...text].sort());
    const check = spawnSync('unzip', ['-tq', zip], { encoding: 'utf8' });
    if (!check.error) expect(check.status, check.stdout + check.stderr).toBe(0);
  });

  it('keeps executable scripts executable', async () => {
    const src = temp();
    write(src, 'run.sh', '#!/bin/sh');
    chmodSync(join(src, 'run.sh'), 0o755);
    write(src, 'index.html', 'x');
    const zip = join(temp(), 'p.zip');
    await zipDirectory(src, zip);
    const list = spawnSync('unzip', ['-Z', zip], { encoding: 'utf8' });
    if (!list.error) {
      expect(list.stdout).toMatch(/run\.sh/);
      expect(list.stdout).toMatch(/index\.html/);
      // Windows keeps no executable bit for a file to carry into the archive.
      if (process.platform !== 'win32') {
        expect(list.stdout).toMatch(/-rwxr-xr-x.*run\.sh/);
        expect(list.stdout).toMatch(/-rw-r--r--.*index\.html/);
      }
    }
  });
});

describe('website export assets', () => {
  const image = (id: string, file: string, variants: string[] = []): AssetRecord => ({
    id,
    name: `${id}.${file.split('.').pop()}`,
    file,
    mime: file.endsWith('.jpg') ? 'image/jpeg' : 'image/svg+xml',
    bytes: 1,
    width: 1000,
    height: 500,
    hash: 'x',
    kind: 'image',
    variants: variants.map((f, i) => ({ width: Number(/-(\d+)w\./.exec(f)?.[1] ?? 480 * (i + 1)), file: f })),
    createdAt: ''
  });
  /** Put an asset into the first image slot of the home page. */
  const place = (state: ProjectState, assetId: string) => {
    const home = state.pages[state.site.homePageId];
    const slot = JSON.stringify(home.nodes).includes('"assetId":null');
    expect(slot, 'the starter has an empty image slot').toBe(true);
    const walk = (v: unknown): boolean => {
      if (!v || typeof v !== 'object') return false;
      const o = v as Record<string, unknown>;
      if ('assetId' in o && o.assetId === null) return ((o.assetId = assetId), true);
      return Object.values(o).some(walk);
    };
    walk(home.nodes);
  };

  it('leaves library files no page uses out of the website, and says which', async () => {
    const state = createStarterState('business', 'Test', false);
    state.site.baseUrl = 'https://example.com';
    const assets: AssetRecord[] = [
      // Its WebP set, which the page offers before the JPEG copies, ships with it.
      image('placed', 'static/assets/big-sketch-12345678.jpg', [
        'static/assets/big-sketch-12345678-480w.jpg',
        'static/assets/big-sketch-12345678-480w.webp',
        'static/assets/big-sketch-12345678-1000w.webp'
      ]),
      // Never placed: its name is part of the placed file's name, which must not count as a use.
      image('draft', 'static/assets/sketch-12345678.jpg', [
        'static/assets/sketch-12345678-480w.jpg',
        'static/assets/sketch-12345678-1000w.webp'
      ]),
      image('favicon', 'static/assets/mark-aaaaaaaa.svg'),
      image('social', 'static/assets/share-bbbbbbbb.svg'),
      image('coded', 'static/assets/gallery-cccccccc.svg'),
      image('manifest', 'static/assets/app-icon-dddddddd.svg'),
      // Code uses only its narrow copy: the original goes, the record still ships.
      image('partial', 'static/assets/banner-77777777.svg', ['static/assets/banner-77777777-480w.svg']),
      // A library file named before the importer added hashes: still the library's, so still left out when unused.
      image('legacy', 'static/assets/old-draft.svg'),
      {
        id: 'font',
        name: 'Brand Sans',
        file: 'static/assets/brand-sans-eeeeeeee.woff2',
        mime: 'font/woff2',
        bytes: 1,
        hash: 'x',
        kind: 'font',
        createdAt: '',
        font: { family: 'Brand Sans', weight: '400', style: 'normal' }
      }
    ];
    for (const a of assets) state.assets.assets[a.id] = a;
    place(state, 'placed');
    state.tokens.overrides['font.display'] = "'Brand Sans', sans-serif";
    state.site.favicon = 'favicon';
    state.site.socialImage = 'social';
    state.components['code.x'] = {
      ...Object.values(state.components)[0],
      id: 'code.x',
      kind: 'code',
      sourcePath: 'src/lib/siteorigin/custom/Gallery.svelte',
      source:
        '<img src="/assets/gallery-cccccccc.svg" alt="" /><img src="/assets/no-record-ffffffff.svg" alt="" /><img src="/assets/banner-77777777-480w.svg" alt="" />'
    };
    expect(assetUsages(state).draft, 'the panel shows the draft as not used').toBeUndefined();

    const dir = temp();
    for (const [path, text] of generateProject(state)) write(dir, path, text);
    for (const a of assets) for (const f of [a.file, ...(a.variants ?? []).map((v) => v.file)]) write(dir, f, '<svg/>');
    for (const f of ['static/assets/no-record-ffffffff.svg', 'static/assets/deleted-99999999.svg', 'static/assets/my-own-file.pdf'])
      write(dir, f, 'x');
    write(dir, 'static/site.webmanifest', JSON.stringify({ icons: [{ src: '/assets/app-icon-dddddddd.svg' }] }));
    // The authoring documents list every asset, and the README is not part of the site: neither is a use.
    write(dir, 'siteorigin/assets.json', JSON.stringify(state.assets));
    write(dir, 'siteorigin.project.json', JSON.stringify({ cover: 'static/assets/sketch-12345678.jpg' }));
    write(dir, 'README.md', 'Drafts: sketch-12345678.jpg, old-draft.svg');

    const omitted = await pruneWebsiteAssets(dir, state);
    const left = (f: string) => existsSync(join(dir, f));
    expect(omitted.map((a) => a.id).sort()).toEqual(['draft', 'legacy']);
    for (const f of [
      'static/assets/sketch-12345678.jpg',
      'static/assets/sketch-12345678-480w.jpg',
      'static/assets/sketch-12345678-1000w.webp',
      'static/assets/old-draft.svg',
      'static/assets/deleted-99999999.svg',
      'static/assets/banner-77777777.svg'
    ])
      expect(left(f), f).toBe(false);
    for (const f of [
      'static/assets/big-sketch-12345678.jpg',
      'static/assets/big-sketch-12345678-480w.jpg',
      'static/assets/big-sketch-12345678-480w.webp',
      'static/assets/big-sketch-12345678-1000w.webp',
      'static/assets/mark-aaaaaaaa.svg',
      'static/assets/share-bbbbbbbb.svg',
      'static/assets/gallery-cccccccc.svg',
      'static/assets/app-icon-dddddddd.svg',
      'static/assets/banner-77777777-480w.svg',
      'static/assets/brand-sans-eeeeeeee.woff2',
      'static/assets/no-record-ffffffff.svg',
      'static/assets/my-own-file.pdf',
      'siteorigin/assets.json'
    ])
      expect(left(f), f).toBe(true);
    expect(omittedAssetsWarning(omitted)).toBe(
      "Left out of the website because no page or code refers to them: draft.jpg, legacy.svg. They stay in the project's assets."
    );
  });

  it('#1402: ships the pictures a collection index browses, never a file its entries only name in a field', async () => {
    let state = createStarterState('business', 'Test', false);
    const photo = image('photo', 'static/assets/house-22222222.jpg', [
      'static/assets/house-22222222-480w.jpg',
      'static/assets/house-22222222-480w.webp',
      'static/assets/house-22222222-1000w.webp'
    ]);
    const offer: AssetRecord = {
      id: 'offer',
      name: 'offer.pdf',
      file: 'static/assets/offer-33333333.pdf',
      mime: 'application/pdf',
      bytes: 1,
      hash: 'x',
      kind: 'document',
      createdAt: ''
    };
    state.assets.assets.photo = photo;
    state.assets.assets.offer = offer;
    state = applyOperations(state, [
      // Its entries' pages show no custom field: the note is only sorted by.
      {
        type: 'collection.create',
        collectionId: 'homes',
        route: '/homes/',
        fields: { note: { type: 'string', label: 'Note' } },
        browse: { sort: ['field.note'] }
      },
      {
        type: 'entry.create',
        collectionId: 'homes',
        entryId: 'en_house',
        title: 'House',
        draft: false,
        featuredImage: 'photo',
        values: { note: 'See offer-33333333.pdf' }
      }
    ] as EditOperation[]).state;
    const files = generateProject(state);
    const index = 'src/lib/siteorigin/runtime/collections/homes.js';
    expect(files.get(index)).toContain('offer-33333333.pdf');
    expect(files.get(index)).toContain('house-22222222-480w.webp');
    const exported = async (only?: string) => {
      const dir = temp();
      for (const [path, text] of files) if (!only || path === only) write(dir, path, text);
      for (const f of [photo.file, ...(photo.variants ?? []).map((v) => v.file), offer.file]) write(dir, f, 'x');
      await pruneWebsiteAssets(dir, state);
      return (f: string) => existsSync(join(dir, f));
    };
    // The whole site: the note names the offer, but nothing the visitor reaches links to it.
    const site = await exported();
    expect(site(offer.file)).toBe(false);
    expect(site(photo.file)).toBe(true);
    // The browse index alone keeps the pictures its cards show.
    const alone = await exported(index);
    expect(alone(photo.file)).toBe(true);
    expect(alone('static/assets/house-22222222-480w.webp')).toBe(true);
    expect(alone(offer.file)).toBe(false);
    // A field named by hand to read like a picture's address in the index names nothing either.
    const forged = structuredClone(state);
    const homes = forged.collections.homes;
    homes.settings.fields['note"src'] = { type: 'string', label: 'Forged', default: '' };
    homes.settings.browse = { sort: ['field.note"src'] };
    homes.entries.en_house.values['note"src'] = 'offer-33333333.pdf';
    const forgedIndex = generateProject(forged).get(index)!;
    expect(forgedIndex).toContain('"field.note\\"src":"offer-33333333.pdf"');
    const dir = temp();
    write(dir, index, forgedIndex);
    for (const f of [photo.file, offer.file]) write(dir, f, 'x');
    await pruneWebsiteAssets(dir, forged);
    expect(existsSync(join(dir, offer.file))).toBe(false);
    expect(existsSync(join(dir, photo.file))).toBe(true);
  });

  it("#1730: ships the pictures an index's own design browses, never a file a browsed listing's entries only name in a field", async () => {
    let state = createStarterState('business', 'Test', false);
    const photo = image('photo', 'static/assets/house-22222222.jpg', [
      'static/assets/house-22222222-480w.jpg',
      'static/assets/house-22222222-480w.webp',
      'static/assets/house-22222222-1000w.webp'
    ]);
    const offer: AssetRecord = {
      id: 'offer',
      name: 'offer.pdf',
      file: 'static/assets/offer-33333333.pdf',
      mime: 'application/pdf',
      bytes: 1,
      hash: 'x',
      kind: 'document',
      createdAt: ''
    };
    state.assets.assets.photo = photo;
    state.assets.assets.offer = offer;
    const homeOwner = { kind: 'page' as const, id: state.site.homePageId };
    state = applyOperations(state, [
      // One to a page of the index: the house with the picture is on its second page. Its note is only sorted by.
      {
        type: 'collection.create',
        collectionId: 'homes',
        route: '/homes/',
        pageSize: 1,
        fields: { note: { type: 'string', label: 'Note' } },
        browse: { sort: ['field.note'] }
      },
      {
        type: 'entry.create',
        collectionId: 'homes',
        entryId: 'en_house',
        title: 'House',
        draft: false,
        publishedAt: '2026-01-01',
        featuredImage: 'photo',
        values: { note: 'See offer-33333333.pdf' }
      },
      {
        type: 'entry.create',
        collectionId: 'homes',
        entryId: 'en_flat',
        title: 'Flat',
        draft: false,
        publishedAt: '2026-02-01',
        values: { note: 'Ask us' }
      },
      { type: 'collection.update', collectionId: 'homes', archiveTemplate: 'start' }
    ] as EditOperation[]).state;
    // The design's loop shows each entry's picture.
    const layout = state.collections.homes.settings.archiveTemplate!;
    const card = Object.values(layout.nodes).find((n) => n.kind === 'repeat')!.children[0];
    const placed = applyOperations(state, [
      { type: 'node.insert', owner: { kind: 'archive', id: 'homes' }, parentId: card, primitive: 'image' }
    ] as EditOperation[]);
    state = applyOperations(placed.state, [
      {
        type: 'node.setBinding',
        owner: { kind: 'archive', id: 'homes' },
        nodeId: placed.results[0].nodeId as string,
        field: 'image',
        binding: { $item: 'featuredImage' }
      }
    ] as EditOperation[]).state;
    // Home lists the houses' titles, which visitors sort by the note.
    const box = applyOperations(state, [
      { type: 'node.insert', owner: homeOwner, parentId: null, primitive: 'container' }
    ] as EditOperation[]);
    const loop = applyOperations(box.state, [
      {
        type: 'node.insert',
        owner: homeOwner,
        parentId: box.results[0].nodeId as string,
        primitive: 'repeat',
        query: { collectionId: 'homes' }
      }
    ] as EditOperation[]);
    const loopId = loop.results[0].nodeId as string;
    const title = applyOperations(loop.state, [
      { type: 'node.insert', owner: homeOwner, parentId: loopId, primitive: 'heading', text: 'x' }
    ] as EditOperation[]);
    state = applyOperations(title.state, [
      { type: 'node.setBinding', owner: homeOwner, nodeId: title.results[0].nodeId as string, field: 'text', binding: { $item: 'title' } },
      { type: 'node.setRepeatSource', owner: homeOwner, nodeId: loopId, source: { $query: { collectionId: 'homes' }, browse: true } }
    ] as EditOperation[]).state;
    const files = generateProject(state);
    const index = 'src/lib/siteorigin/runtime/collections/homes.js';
    const home = 'src/routes/+page.svelte';
    expect(files.get(index)).toContain('house-22222222-480w.webp');
    expect(files.get(home)).toContain('offer-33333333.pdf');
    const exported = async (only: string) => {
      const dir = temp();
      write(dir, only, files.get(only)!);
      for (const f of [photo.file, ...(photo.variants ?? []).map((v) => v.file), offer.file]) write(dir, f, 'x');
      await pruneWebsiteAssets(dir, state);
      return (f: string) => existsSync(join(dir, f));
    };
    // The index's rows for its design keep the picture the second page shows, and its sorted note names nothing.
    const alone = await exported(index);
    expect(alone(photo.file)).toBe(true);
    expect(alone('static/assets/house-22222222-480w.webp')).toBe(true);
    expect(alone(offer.file)).toBe(false);
    // Scheduled publishing reads the generated page's note with its own check: without the note the row would count.
    const used = (text: string) => libraryFilesUsed(state, new Map([[home, text]])).named.has(offer.file);
    expect(used(files.get(home)!)).toBe(false);
    expect(used(files.get(home)!.replace(/^<!--.*\n/, ''))).toBe(true);
    // What Home's controls read of each house names nothing either, even past a line separator in its text.
    const page = await exported(home);
    expect(page(offer.file)).toBe(false);
    const separated = structuredClone(state);
    separated.collections.homes.entries.en_house.values.note = 'See\u2028offer-33333333.pdf';
    const written = generateProject(separated).get(home)!;
    expect(written).toContain('See\\u2028offer-33333333.pdf');
    const sepDir = temp();
    write(sepDir, home, written);
    write(sepDir, offer.file, 'x');
    await pruneWebsiteAssets(sepDir, separated);
    expect(existsSync(join(sepDir, offer.file))).toBe(false);
    // A declaration of that name in code of the author's is code, and the file it names ships.
    const authored = temp();
    write(
      authored,
      'src/lib/menu.js',
      `export function menu() {\n\tconst so_browse_0 = '/assets/offer-33333333.pdf';\n\treturn so_browse_0;\n}\n`
    );
    write(authored, offer.file, 'x');
    await pruneWebsiteAssets(authored, state);
    expect(existsSync(join(authored, offer.file))).toBe(true);
    // Nor in a code component, even one converted from a design's file that keeps its note and reads such rows.
    const converted = structuredClone(state);
    converted.components.cmp_rows = {
      id: 'cmp_rows',
      kind: 'code',
      name: 'Rows',
      properties: {},
      source: ''
    } as unknown as ComponentDefinition;
    const rows = temp();
    write(
      rows,
      defFile(converted.components.cmp_rows),
      `<!-- Generated by SiteOrigin Studio from siteorigin/components/cmp_rows/component.json. -->\n<script>\n\tconst so_browse_0 = [{"id":"a","i":0,"values":{"file":"offer-33333333.pdf"}}];\n</script>\n<a href={so_browse_0[0].values.file}>Offer</a>\n`
    );
    write(rows, offer.file, 'x');
    await pruneWebsiteAssets(rows, converted);
    expect(existsSync(join(rows, offer.file))).toBe(true);
  });

  it('lists every asset it left out, and says nothing when it left none out', () => {
    expect(omittedAssetsWarning([])).toBeUndefined();
    expect(omittedAssetsWarning([image('a', 'static/assets/a-aaaaaaaa.svg')])).toBe(
      "Left out of the website because no page or code refers to it: a.svg. It stays in the project's assets."
    );
    const many = ['g', 'b', 'f', 'a', 'e', 'c', 'd'].map((n) => image(n, `static/assets/${n}-aaaaaaaa.svg`));
    expect(omittedAssetsWarning(many)).toBe(
      "Left out of the website because no page or code refers to them: a.svg, b.svg, c.svg, d.svg, e.svg, f.svg, g.svg. They stay in the project's assets."
    );
  });

  it('reads nothing and removes nothing when the library is empty', async () => {
    const dir = temp();
    write(dir, 'static/assets/my-own-file.pdf', 'x');
    expect(await pruneWebsiteAssets(dir, createStarterState('blank', 'Test', false))).toEqual([]);
    expect(existsSync(join(dir, 'static/assets/my-own-file.pdf'))).toBe(true);
  });

  it('#1450: names the files only drafts use, a draft photo whole, and never one the website or nothing uses', async () => {
    let state = createStarterState('business', 'Test', false);
    state.site.baseUrl = 'https://example.com';
    const doc = (id: string, file: string, mime: string): AssetRecord => ({
      id,
      name: `${id} file`,
      file,
      mime,
      bytes: 1,
      hash: 'x',
      kind: 'document',
      createdAt: ''
    });
    const assets: AssetRecord[] = [
      // On the draft only: held whole, with the AVIF copy its page never names (there is no full-width AVIF to offer).
      image('sketch', 'static/assets/sketch-12345678.jpg', [
        'static/assets/sketch-12345678-480w.jpg',
        'static/assets/sketch-12345678-480w.webp',
        'static/assets/sketch-12345678-1000w.webp',
        'static/assets/sketch-12345678-480w.avif'
      ]),
      // On the draft, and public code shows its narrow copy: that copy stays for the website, the rest is held.
      image('banner', 'static/assets/banner-77777777.jpg', [
        'static/assets/banner-77777777-480w.webp',
        'static/assets/banner-77777777-1000w.webp'
      ]),
      // Nothing uses it: it stays, as the editable project keeps its library.
      image('spare', 'static/assets/spare-aaaaaaaa.svg'),
      // Linked from the draft; the older format beside it, with the same name before its extension, is used by nothing.
      doc('offer', 'static/assets/offer-1a2b3c4d.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
      doc('old', 'static/assets/offer-1a2b3c4d.doc', 'application/msword'),
      // Shown only by a component of the project's own that the draft alone places.
      image('boxed', 'static/assets/gallery-cccccccc.svg'),
      // Used by nothing by its ID; only one of its copies is named below, by the drafts' text alone.
      image('leaflet', 'static/assets/leaflet-dddddddd.jpg', [
        'static/assets/leaflet-dddddddd-480w.webp',
        'static/assets/leaflet-dddddddd-1000w.webp'
      ])
    ];
    const draft = { kind: 'page' as const, id: 'pg_draft01' };
    state = applyOperations(state, [
      ...assets.map((asset) => ({ type: 'asset.add' as const, asset })),
      { type: 'page.create', pageId: 'pg_draft01', title: 'Soon' },
      { type: 'page.update', pageId: 'pg_draft01', draft: true },
      { type: 'node.insert', owner: draft, primitive: 'image', newNodeId: 'n_sketch' },
      { type: 'node.setContent', owner: draft, nodeId: 'n_sketch', field: 'image', value: { assetId: 'sketch', alt: 'Sketch' } },
      { type: 'node.insert', owner: draft, primitive: 'image', newNodeId: 'n_banner' },
      { type: 'node.setContent', owner: draft, nodeId: 'n_banner', field: 'image', value: { assetId: 'banner', alt: 'Banner' } },
      { type: 'node.insert', owner: draft, primitive: 'button', newNodeId: 'n_offer', text: 'Offer' },
      { type: 'node.setContent', owner: draft, nodeId: 'n_offer', field: 'link', value: { type: 'document', target: 'offer' } },
      { type: 'node.insert', owner: draft, primitive: 'container', newNodeId: 'n_box' },
      { type: 'node.insert', owner: draft, parentId: 'n_box', primitive: 'image', newNodeId: 'n_boxed' },
      { type: 'node.setContent', owner: draft, nodeId: 'n_boxed', field: 'image', value: { assetId: 'boxed', alt: 'Gallery' } },
      { type: 'component.createFromNode', owner: draft, nodeId: 'n_box', name: 'Gallery box' }
    ] as EditOperation[]).state;
    const base = { ...Object.values(state.components)[0], kind: 'code', tree: undefined };
    state.components['code.public'] = {
      ...base,
      id: 'code.public',
      name: 'Strip',
      sourcePath: 'src/lib/siteorigin/custom/Strip.svelte',
      source: '<img src="/assets/banner-77777777-480w.webp" alt="" />'
    } as ComponentDefinition;
    state = applyOperations(state, [
      { type: 'node.insert', owner: { kind: 'page', id: state.site.homePageId }, definitionId: 'code.public', newNodeId: 'n_strip' }
    ] as EditOperation[]).state;

    // The project's generated files, with the drafts, left out as an export leaves them: what the drafts add to them
    // is what leaveOutDrafts gives back.
    const dir = temp();
    const full = generateProject(state, { instrument: false });
    for (const [path, text] of full) write(dir, path, text);
    write(
      dir,
      'siteorigin/generated-manifest.json',
      JSON.stringify({ files: Object.fromEntries([...full].map(([path, text]) => [path, sha(text)])) })
    );
    for (const a of assets) for (const f of [a.file, ...(a.variants ?? []).map((v) => v.file)]) write(dir, f, 'x');
    write(dir, 'siteorigin/assets.json', JSON.stringify(state.assets));
    const drafts = new Map<string, string>();
    await leaveOutDrafts(dir, state, undefined, drafts);
    expect(existsSync(join(dir, 'src/routes/soon/+page.svelte')), 'the copy has no page for the draft').toBe(false);
    expect(drafts.get('src/routes/soon/+page.svelte'), 'the draft’s page is among what the drafts add').toBe(
      full.get('src/routes/soon/+page.svelte')
    );

    const held = [
      'static/assets/banner-77777777-1000w.webp',
      'static/assets/banner-77777777.jpg',
      'static/assets/gallery-cccccccc.svg',
      'static/assets/offer-1a2b3c4d.docx',
      'static/assets/sketch-12345678-1000w.webp',
      'static/assets/sketch-12345678-480w.avif',
      'static/assets/sketch-12345678-480w.jpg',
      'static/assets/sketch-12345678-480w.webp',
      'static/assets/sketch-12345678.jpg'
    ];
    expect(await draftOnlyAssetFiles(dir, state, drafts)).toEqual(held);
    // Without the drafts' text, the same: the records the draft uses by their IDs, and the picture of the component
    // only it places, whose file the website never reaches. The component's picture is in its definition, which the
    // published site keeps, so only its file says the draft alone shows it.
    expect(await draftOnlyAssetFiles(dir, state, new Map())).toEqual(held);
    // The site's sample shop (#5045) showing the draft's picture too is the editor's, never the website's: it stays held.
    const shop = {
      ...state,
      site: { ...state.site, shopSamples: { collections: [{ handle: 'all', title: 'All', image: { assetId: 'sketch' } }] } }
    };
    expect(await draftOnlyAssetFiles(dir, shop, new Map())).toEqual(held);
    // A file the drafts' text names, and no draft uses by its ID, is held too, with the rest of its record; the search
    // index's words are no use, and a file no record lists is never held, since an opening would never put it back.
    write(dir, 'static/assets/stray-eeeeeeee.svg', 'x');
    const named = new Map([
      [
        'src/routes/soon/+page.svelte',
        '<a href="/assets/spare-aaaaaaaa.svg">Spare</a><img src="/assets/leaflet-dddddddd-480w.webp" alt="" /><img src="/assets/stray-eeeeeeee.svg" alt="" />'
      ],
      [`${RUNTIME_DIR}/${SEARCH_INDEX_FILE}`, 'export default ["offer-1a2b3c4d.doc"];']
    ]);
    expect(await draftOnlyAssetFiles(dir, state, named)).toEqual(
      [
        ...held,
        'static/assets/leaflet-dddddddd-1000w.webp',
        'static/assets/leaflet-dddddddd-480w.webp',
        'static/assets/leaflet-dddddddd.jpg',
        'static/assets/spare-aaaaaaaa.svg'
      ].sort()
    );
    // Code of the published site's that imports the component only the draft places makes it the website's, and its picture too.
    const box = Object.values(state.components).find((d) => d.name === 'Gallery box')!;
    write(
      dir,
      'src/lib/Showcase.svelte',
      `<script>\n\timport Box from '#lib/${defFile(box).replace(/^src\/lib\//, '')}';\n</script>\n\n<Box />\n`
    );
    expect(await draftOnlyAssetFiles(dir, state, drafts)).toEqual(held.filter((f) => f !== 'static/assets/gallery-cccccccc.svg'));
    rmSync(join(dir, 'src/lib/Showcase.svelte'));
    // The portrait of an author no published post credits is held as a draft's picture is (#4327); one a published post
    // credits never is, though a draft names its file.
    const authored = applyOperations(state, [
      { type: 'author.create', authorId: 'au_aaaa1111', name: 'Ana Ruiz', avatar: 'leaflet' },
      { type: 'author.create', authorId: 'au_bbbb2222', name: 'Ben Ong', avatar: 'spare' },
      { type: 'collection.create', collectionId: 'posts' },
      { type: 'entry.create', collectionId: 'posts', title: 'Open day', draft: false, authors: [{ authorId: 'au_aaaa1111' }] }
    ] as EditOperation[]).state;
    expect(await draftOnlyAssetFiles(dir, authored, drafts)).toEqual([...held, 'static/assets/spare-aaaaaaaa.svg'].sort());
    const portraits = await draftOnlyAssetFiles(dir, authored, named);
    expect(portraits).toContain('static/assets/spare-aaaaaaaa.svg');
    expect(portraits.filter((f) => f.includes('leaflet'))).toEqual([]);
    // On a disk that ignores case, the copy may spell a record's file otherwise: it is still that record's.
    if (existsSync(join(dir, 'STATIC/ASSETS/OFFER-1A2B3C4D.DOCX'))) {
      const { renameSync } = await import('node:fs');
      renameSync(join(dir, 'static/assets/offer-1a2b3c4d.docx'), join(dir, 'static/assets/Offer-1a2b3c4d.docx'));
      expect(await draftOnlyAssetFiles(dir, state, drafts)).toContain('static/assets/Offer-1a2b3c4d.docx');
    }
    // A project without drafts holds nothing back.
    expect(await draftOnlyAssetFiles(dir, publishedState(state), new Map())).toEqual([]);
    expect(heldDraftAssetsNote(state, ['static/assets/offer-1a2b3c4d.docx', 'static/assets/banner-77777777.jpg'])).toBe(
      'Files only drafts use are kept in siteorigin/draft-assets/ rather than static/assets/, so a build of the exported project leaves them out: banner.jpg and offer file. Opening the project in SiteOrigin Studio puts them back.'
    );
    expect(heldDraftAssetsNote(state, [])).toBeNull();
  });

  it('#1932: holds a draft photo’s uncropped source with it, never one the website shows', async () => {
    let state = createStarterState('business', 'Test', false);
    state.site.baseUrl = 'https://example.com';
    // Cropped from its source, and shown only on the draft: a build of the handoff must not serve the uncropped picture.
    const cropped: AssetRecord = {
      ...image('cropped', 'static/assets/team-5e6f7a8b.jpg', ['static/assets/team-5e6f7a8b-480w.webp']),
      edit: {
        rotate: 0,
        crop: { x: 0, y: 0, width: 500, height: 250 },
        source: { file: 'static/assets/team-1a2b3c4d.jpg', mime: 'image/jpeg', bytes: 1, hash: 'y', width: 1000, height: 500 }
      }
    };
    // Cropped too, and on the published home page: its source stays where it is, for the project to go back to.
    const shown: AssetRecord = {
      ...image('shown', 'static/assets/hall-9a9a9a9a.jpg'),
      edit: {
        rotate: 90,
        source: { file: 'static/assets/hall-0b0b0b0b.jpg', mime: 'image/jpeg', bytes: 1, hash: 'z', width: 500, height: 1000 }
      }
    };
    const draft = { kind: 'page' as const, id: 'pg_draft01' };
    const home = { kind: 'page' as const, id: state.site.homePageId };
    state = applyOperations(state, [
      ...[cropped, shown].map((asset) => ({ type: 'asset.add' as const, asset })),
      { type: 'page.create', pageId: 'pg_draft01', title: 'Soon' },
      { type: 'page.update', pageId: 'pg_draft01', draft: true },
      { type: 'node.insert', owner: draft, primitive: 'image', newNodeId: 'n_team' },
      { type: 'node.setContent', owner: draft, nodeId: 'n_team', field: 'image', value: { assetId: 'cropped', alt: 'Team' } },
      { type: 'node.insert', owner: home, primitive: 'image', newNodeId: 'n_hall' },
      { type: 'node.setContent', owner: home, nodeId: 'n_hall', field: 'image', value: { assetId: 'shown', alt: 'Hall' } }
    ] as EditOperation[]).state;
    const dir = temp();
    const full = generateProject(state, { instrument: false });
    for (const [path, text] of full) write(dir, path, text);
    write(
      dir,
      'siteorigin/generated-manifest.json',
      JSON.stringify({ files: Object.fromEntries([...full].map(([path, text]) => [path, sha(text)])) })
    );
    for (const a of [cropped, shown])
      for (const f of [a.file, ...(a.variants ?? []).map((v) => v.file), a.edit!.source.file]) write(dir, f, 'x');
    write(dir, 'siteorigin/assets.json', JSON.stringify(state.assets));
    const drafts = new Map<string, string>();
    await leaveOutDrafts(dir, state, undefined, drafts);
    expect(await draftOnlyAssetFiles(dir, state, drafts)).toEqual([
      'static/assets/team-1a2b3c4d.jpg',
      'static/assets/team-5e6f7a8b-480w.webp',
      'static/assets/team-5e6f7a8b.jpg'
    ]);
  });
});

describe('website photo privacy', () => {
  const photo = (id: string, name: string, file: string, variants: string[] = []): AssetRecord => ({
    id,
    name,
    file,
    mime: 'image/jpeg',
    bytes: 1,
    width: 2000,
    height: 1200,
    hash: 'x',
    kind: 'image',
    variants: variants.map((f, i) => ({ width: Number(/-(\d+)w\./.exec(f)?.[1] ?? 480 * (i + 1)), file: f })),
    createdAt: ''
  });
  const plainJpeg = () => Buffer.concat([SOI, JFIF, IMAGE_DATA, EOI]);
  const writeBytes = (root: string, rel: string, data: Buffer) => {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), data);
  };

  it('cleans every image visitors can download, gives copies their credits, and leaves the rest alone', async () => {
    const state = createStarterState('blank', 'Test', false);
    const hero = photo('hero', 'Client house', 'static/assets/house-11111111.jpg', [
      'static/assets/house-11111111-480w.jpg',
      'static/assets/house-11111111-960w.jpg'
    ]);
    const plain = photo('plain', 'Logo photo', 'static/assets/logo-22222222.jpg');
    state.assets.assets = { hero, plain };
    const dir = temp();
    writeBytes(dir, hero.file, geotaggedJpeg());
    for (const v of hero.variants!) writeBytes(dir, v.file, plainJpeg());
    writeBytes(dir, plain.file, plainJpeg());
    // A file outside the library, a picture imported by code under src/, and one named by its bytes alone.
    writeBytes(dir, 'static/og.png', Buffer.concat([PNG_SIG, IHDR, chunk('eXIf', cameraExif()), IDAT, IEND]));
    writeBytes(dir, 'src/lib/siteorigin/custom/team.jpeg', geotaggedJpeg(false, 1));
    writeBytes(dir, 'static/downloads/photo', geotaggedJpeg());
    // The page uses the photo itself; a code component uses only the narrow copy of another photo.
    const banner = photo('banner', 'Client garden', 'static/assets/garden-33333333.jpg', ['static/assets/garden-33333333-480w.jpg']);
    state.assets.assets.banner = banner;
    writeBytes(dir, banner.file, geotaggedJpeg());
    writeBytes(dir, banner.variants![0].file, plainJpeg());
    write(
      dir,
      'src/routes/+page.svelte',
      '<img src="/assets/house-11111111.jpg" srcset="/assets/house-11111111-480w.jpg 480w, /assets/house-11111111-960w.jpg 960w" alt="" /><img src="/assets/logo-22222222.jpg" alt="" />'
    );
    write(dir, 'src/lib/siteorigin/custom/Banner.svelte', '<img src="/assets/garden-33333333-480w.jpg" alt="" />');

    // The order the website export uses: credits first, then pruning, which removes the garden original.
    const credits = await variantCredits(dir, state);
    await pruneWebsiteAssets(dir, state);
    expect(existsSync(join(dir, banner.file))).toBe(false);
    const before = readFileSync(join(dir, plain.file));
    const result = await cleanWebsitePhotos(dir, state, credits);
    expect(result).toEqual({
      located: ['Client house', 'src/lib/siteorigin/custom/team.jpeg', 'static/downloads/photo', 'static/og.png'],
      failed: []
    });

    for (const f of [hero.file, 'static/og.png', 'src/lib/siteorigin/custom/team.jpeg', 'static/downloads/photo']) {
      const bytes = readFileSync(join(dir, f));
      expect(bytes.toString('latin1'), f).not.toMatch(/GPS|SERIAL|Acme|Springfield/);
      expect(cleanPhoto(bytes)!.changed, f).toBe(false);
    }
    const original = readTiff(app(readFileSync(join(dir, hero.file)), 0xe1, 'Exif\0\0')!);
    expect(original.short(original.ifd0, 0x0112)).toBe(6);
    for (const v of [...hero.variants!, ...banner.variants!]) {
      const copy = readFileSync(join(dir, v.file));
      const exif = readTiff(app(copy, 0xe1, 'Exif\0\0')!);
      expect(exif.text(exif.ifd0, 0x013b), v.file).toBe('Jane Doe Photography');
      expect(exif.ifd0.has(0x0112), v.file).toBe(false);
      expect(app(copy, 0xe1, 'http://ns.adobe.com/xap/1.0/\0')!.toString('utf8')).toContain('Jane Doe');
    }
    // Nothing private and no credits to give: left byte for byte.
    expect(readFileSync(join(dir, plain.file)).equals(before)).toBe(true);
    expect(readFileSync(join(dir, 'src/lib/siteorigin/custom/Banner.svelte'), 'utf8')).toBe(
      '<img src="/assets/garden-33333333-480w.jpg" alt="" />'
    );
  });

  it('names every image it could not clean, by asset name or path', async () => {
    const state = createStarterState('blank', 'Test', false);
    const broken = photo('broken', 'Broken scan', 'static/assets/scan-33333333.jpg');
    state.assets.assets = { broken };
    const dir = temp();
    writeBytes(dir, broken.file, Buffer.concat([SOI, Buffer.from([0xff, 0xe1, 0x40, 0x00]), Buffer.from('Exif')]));
    write(dir, 'static/notes.jpg', 'this is text, not a picture');
    write(dir, 'static/readme.txt', 'plain text');
    const result = await cleanWebsitePhotos(dir, state, new Map());
    expect(result.failed).toEqual(['Broken scan', 'static/notes.jpg']);
    expect(uncleanablePhotosMessage(result.failed)).toBe(
      'Photo location and camera details couldn’t be removed from Broken scan and static/notes.jpg, so the website was not exported. Replace them with a JPEG, PNG or WebP copy and export again.'
    );
  });

  it('cleans every image in a finished build, and names what it cannot clean or rewrite', async () => {
    const dir = temp();
    const clean = cleanPhoto(geotaggedJpeg())!.data;
    // From a package: a comment holding an address, which no flag would report, still goes.
    writeBytes(
      dir,
      '_app/immutable/assets/pkg.abc123.jpg',
      Buffer.concat([SOI, seg(0xfe, Buffer.from('12 Main St')), JFIF, IMAGE_DATA, EOI])
    );
    writeBytes(dir, 'assets/already-clean.jpg', clean);
    writeBytes(dir, 'downloads/photo', geotaggedJpeg());
    write(dir, 'assets/broken.png', 'not a png');
    const dataUrl = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;
    write(dir, '_app/immutable/chunks/inline.js', `const a = "${dataUrl(geotaggedJpeg())}";`);
    write(dir, '_app/immutable/assets/fine.css', `.x{background:url(${dataUrl(clean)})}`);
    // A camera model only, percent-encoded; one behind character references; base64 broken over lines, which
    // reads as damaged and stops the export rather than guessing where the URL ends; and one the parser cannot read.
    const modelOnly = Buffer.concat([SOI, exifSeg(tiff(true, { ifd0: [ascii(0x0110, 'Phone X')] })), JFIF, IMAGE_DATA, EOI]);
    write(dir, 'styles/device.css', `.y{background:url(data:image/jpeg;base64,${modelOnly.toString('base64').replace(/\//g, '%2F')})}`);
    write(dir, 'entity.html', `<img src="data&#58;image&#x2F;jpeg;base64,${geotaggedJpeg().toString('base64')}">`);
    const wrapped = (clean.toString('base64').match(/.{1,76}/g) ?? []).join('\n');
    write(dir, 'styles/wrapped.css', `.z{background:url("data:image/jpeg;base64,${wrapped}")}`);
    write(dir, 'unreadable.html', `<img src="data:image/png;base64,${Buffer.from('not a png').toString('base64')}">`);
    write(dir, 'static-photo.tiff', 'II*\0 a TIFF this cannot rewrite');
    write(dir, 'index.html', '<html></html>');
    const failed = await cleanBuiltSite(dir);
    expect(failed.sort()).toEqual(['assets/broken.png', 'static-photo.tiff', 'styles/wrapped.css', 'unreadable.html']);
    // Inline images are cleaned where they are, and written back as plain base64.
    for (const f of ['_app/immutable/chunks/inline.js', 'styles/device.css', 'entity.html']) {
      const text = readFileSync(join(dir, f), 'utf8');
      const b64 = text.match(/data:image\/jpeg;base64,([A-Za-z0-9+/=]+)/)?.[1];
      expect(b64, f).toBeDefined();
      const bytes = Buffer.from(b64!, 'base64');
      expect(bytes.toString('latin1'), f).not.toMatch(/GPS|SERIAL|Phone X|Acme/);
      expect(cleanPhoto(bytes)!.changed, f).toBe(false);
    }
    expect(readFileSync(join(dir, 'styles/wrapped.css'), 'utf8')).toContain(wrapped);
    expect(readFileSync(join(dir, '_app/immutable/assets/pkg.abc123.jpg')).toString('latin1')).not.toContain('Main St');
    expect(readFileSync(join(dir, 'downloads/photo')).toString('latin1')).not.toMatch(/GPS|SERIAL/);
    expect(readFileSync(join(dir, 'assets/already-clean.jpg')).equals(clean)).toBe(true);
  });

  it('rewrites a page’s precompressed copies with it, and keeps its other bytes exactly', async () => {
    const dir = temp();
    const page = Buffer.concat([
      Buffer.from('<meta charset="windows-1252"><p>Caf\xe9</p><img src="data:image/jpeg;base64,', 'latin1'),
      Buffer.from(geotaggedJpeg().toString('base64')),
      Buffer.from('">')
    ]);
    writeBytes(dir, 'index.html', page);
    writeBytes(dir, 'index.html.br', brotliCompressSync(page));
    writeBytes(dir, 'index.html.gz', gzipSync(page));
    expect(await cleanBuiltSite(dir)).toEqual([]);
    const cleaned = readFileSync(join(dir, 'index.html'));
    expect(cleaned.subarray(0, 41).equals(page.subarray(0, 41))).toBe(true);
    expect(cleaned.toString('latin1')).not.toContain(geotaggedJpeg().toString('base64').slice(0, 200));
    expect(brotliDecompressSync(readFileSync(join(dir, 'index.html.br'))).equals(cleaned)).toBe(true);
    expect(gunzipSync(readFileSync(join(dir, 'index.html.gz'))).equals(cleaned)).toBe(true);
  });

  it('replaces a page and its precompressed copies linked from elsewhere, each copy exactly what Brotli and gzip make of it', async () => {
    const dir = temp();
    const outside = temp();
    const page = Buffer.from(`<p>Hi</p><img src="data:image/jpeg;base64,${geotaggedJpeg().toString('base64')}">`);
    const originals: Array<[string, Buffer]> = [
      ['index.html', page],
      ['index.html.br', brotliCompressSync(page)],
      ['index.html.gz', gzipSync(page)]
    ];
    for (const [name, bytes] of originals) {
      writeFileSync(join(outside, name), bytes);
      linkSync(join(outside, name), join(dir, name));
    }
    expect(await cleanBuiltSite(dir)).toEqual([]);
    // Each staged file is a new one renamed into place: the linked originals still hold the build's bytes.
    for (const [name, bytes] of originals) expect(readFileSync(join(outside, name)).equals(bytes), name).toBe(true);
    const cleaned = readFileSync(join(dir, 'index.html'));
    expect(cleaned.equals(page)).toBe(false);
    // The same bytes on every export: Brotli at its default quality and gzip at its default level.
    expect(readFileSync(join(dir, 'index.html.br')).equals(brotliCompressSync(cleaned))).toBe(true);
    expect(readFileSync(join(dir, 'index.html.gz')).equals(gzipSync(cleaned))).toBe(true);
  });

  it('reads each built file once, showing every page and script as the build wrote it, and cleans a picture named as a page', async () => {
    const dir = temp();
    const page = `<html lang="en"><img src="data:image/jpeg;base64,${geotaggedJpeg().toString('base64')}"></html>`;
    write(dir, 'index.html', page);
    write(dir, '_app/start.js', 'console.log(1)');
    write(dir, 'robots.txt', 'User-agent: *');
    // A photo the build wrote under a page's name: cleaned as a photo, and then as a page.
    writeBytes(dir, 'disguised.html', geotaggedJpeg());
    const seen: Array<[string, string]> = [];
    expect(await cleanBuiltSite(dir, (rel, bytes) => seen.push([rel, bytes.toString('latin1')]))).toEqual([]);
    expect(seen.map(([rel]) => rel).sort()).toEqual(['_app/start.js', 'disguised.html', 'index.html']);
    // What the checks see is the build's own, before any picture in it is cleaned.
    expect(seen.find(([rel]) => rel === 'index.html')![1]).toBe(page);
    expect(seen.find(([rel]) => rel === 'disguised.html')![1]).toBe(geotaggedJpeg().toString('latin1'));
    expect(readFileSync(join(dir, 'index.html'), 'latin1')).not.toContain(geotaggedJpeg().toString('base64').slice(0, 200));
    expect(readFileSync(join(dir, 'disguised.html')).toString('latin1')).not.toContain('SERIAL');
  });

  it.skipIf(process.platform === 'win32')(
    'names a built file it cannot read as an image first, then as a file that can hold one',
    async () => {
      const dir = temp();
      write(dir, 'a.png', 'not a png');
      write(dir, 'b.css', `.x{background:url(data:image/png;base64,${Buffer.from('not a png').toString('base64')})}`);
      write(dir, 'c.html', '<html></html>');
      chmodSync(join(dir, 'c.html'), 0o000);
      try {
        expect(await cleanBuiltSite(dir)).toEqual(process.getuid?.() === 0 ? ['a.png', 'b.css'] : ['a.png', 'c.html', 'b.css', 'c.html']);
      } finally {
        chmodSync(join(dir, 'c.html'), 0o644);
      }
    }
  );

  it('replaces a built file linked from elsewhere instead of writing through the link', async () => {
    const dir = temp();
    const outside = join(temp(), 'original.jpg');
    writeFileSync(outside, geotaggedJpeg());
    mkdirSync(join(dir, 'assets'));
    linkSync(outside, join(dir, 'assets/linked.jpg'));
    expect(await cleanBuiltSite(dir)).toEqual([]);
    expect(readFileSync(outside).equals(geotaggedJpeg())).toBe(true);
    expect(readFileSync(join(dir, 'assets/linked.jpg')).toString('latin1')).not.toContain('SERIAL');
    expect(builtPhotosMessage(['a.png'])).toBe(
      'a.png in the built website couldn’t be checked for location and device details, so the website was not exported.'
    );
  });

  it('reads a library image only from a regular file directly in static/assets', async () => {
    const dir = temp();
    writeBytes(dir, 'static/assets/ok-11111111.jpg', geotaggedJpeg());
    writeBytes(dir, 'outside.jpg', geotaggedJpeg());
    symlinkSync(join(dir, 'outside.jpg'), join(dir, 'static/assets/link-22222222.jpg'));
    const at = (file: string, kind: 'image' | 'font' = 'image') => readLibraryImage(dir, { ...photo('x', 'X', file), kind });
    expect(await at('static/assets/ok-11111111.jpg')).not.toBeNull();
    expect(await at('static/assets/../../outside.jpg')).toBeNull();
    expect(await at('static/assets/link-22222222.jpg')).toBeNull();
    expect(await at('outside.jpg')).toBeNull();
    expect(await at('static/assets/ok-11111111.jpg', 'font')).toBeNull();
  });

  it('names the library photos an editable project keeps with their location', async () => {
    const state = createStarterState('blank', 'Test', false);
    state.assets.assets = {
      a: photo('a', 'Kitchen', 'static/assets/kitchen-44444444.jpg'),
      b: photo('b', 'Logo', 'static/assets/logo-55555555.jpg')
    };
    const dir = temp();
    writeBytes(dir, 'static/assets/kitchen-44444444.jpg', geotaggedJpeg());
    writeBytes(dir, 'static/assets/logo-55555555.jpg', plainJpeg());
    expect(await locatedPhotos(dir, state)).toEqual(['Kitchen']);
  });

  it('words the export notes for one photo and for several', () => {
    expect(locationRemovedNote([])).toBeUndefined();
    expect(locationRemovedNote(['Kitchen'])).toBe(
      'The website leaves out where Kitchen was taken. The original in your project keeps its location.'
    );
    expect(locationRemovedNote(['Hall', 'Kitchen', 'Patio'])).toBe(
      'The website leaves out where these photos were taken: Hall, Kitchen and Patio. The originals in your project keep their locations.'
    );
    expect(locationKeptNote([])).toBeUndefined();
    expect(locationKeptNote(['Kitchen'])).toBe(
      'Kitchen still records where it was taken. The editable project keeps photos exactly as imported; export Website files to leave locations out.'
    );
    expect(locationKeptNote(['Hall', 'Kitchen'])).toBe(
      'Hall and Kitchen still record where they were taken. The editable project keeps photos exactly as imported; export Website files to leave locations out.'
    );
  });
});

describe('source export helpers', () => {
  it('keeps every library image, used or not, but no deleted image, private file or link', async () => {
    const state = createStarterState('business', 'Test', false);
    state.assets.assets['a1'] = {
      id: 'a1',
      name: 'Kept',
      file: 'static/assets/kept-aaaaaaaa.jpg',
      mime: 'image/jpeg',
      bytes: 1,
      width: 1000,
      height: 500,
      hash: 'x',
      kind: 'image',
      variants: [{ width: 480, file: 'static/assets/kept-aaaaaaaa-480w.jpg' }],
      createdAt: ''
    };
    const src = temp();
    for (const f of [
      'static/assets/kept-aaaaaaaa.jpg',
      'static/assets/kept-aaaaaaaa-480w.jpg',
      'static/assets/deleted-bbbbbbbb.jpg',
      'static/assets/deleted-bbbbbbbb-480w.jpg',
      'static/assets/used-by-code-cccccccc.png',
      'static/assets/drafted-eeeeeeee.png',
      'static/assets/fed-ffffffff.png',
      'static/assets/my-own-file.pdf',
      'static/assets/docs/guide-dddddddd.pdf',
      'static/favicon.svg',
      'src/routes/+page.svelte',
      '.env',
      'package.json'
    ])
      write(src, f, f);
    write(src, 'src/lib/components/X.svelte', '<img src="/assets/used-by-code-cccccccc.png" alt="" />');
    // A draft's authoring document names one deleted image, a source's converter another (#1391).
    write(src, 'siteorigin/pages/draft.json', '{"background":"/assets/drafted-eeeeeeee.png"}');
    symlinkSync(join(src, 'package.json'), join(src, 'static', 'linked.json'));
    const dest = join(temp(), 'out');
    await copyProjectSource(src, dest);
    write(dest, 'siteorigin/sources/feed/converter.mjs', "export default (item) => ({ ...item, image: '/assets/fed-ffffffff.png' });");
    expect((await leaveOutRetiredAssets(dest, state, { authoring: false })).sort()).toEqual([
      'static/assets/deleted-bbbbbbbb-480w.jpg',
      'static/assets/deleted-bbbbbbbb.jpg',
      'static/assets/drafted-eeeeeeee.png'
    ]);
    expect(existsSync(join(dest, 'static/assets/kept-aaaaaaaa.jpg'))).toBe(true);
    expect(existsSync(join(dest, 'static/assets/kept-aaaaaaaa-480w.jpg'))).toBe(true);
    expect(existsSync(join(dest, 'static/assets/deleted-bbbbbbbb.jpg'))).toBe(false);
    expect(existsSync(join(dest, 'static/assets/deleted-bbbbbbbb-480w.jpg'))).toBe(false);
    expect(existsSync(join(dest, 'static/assets/drafted-eeeeeeee.png'))).toBe(false);
    // Files nobody imported through the app are the owner's, and the site's code and converters may use any public file.
    expect(existsSync(join(dest, 'static/assets/used-by-code-cccccccc.png'))).toBe(true);
    expect(existsSync(join(dest, 'static/assets/fed-ffffffff.png'))).toBe(true);
    expect(existsSync(join(dest, 'static/assets/my-own-file.pdf'))).toBe(true);
    expect(existsSync(join(dest, 'static/assets/docs/guide-dddddddd.pdf'))).toBe(true);
    expect(existsSync(join(dest, 'static/favicon.svg'))).toBe(true);
    expect(existsSync(join(dest, '.env'))).toBe(false);
    expect(existsSync(join(dest, 'static/linked.json'))).toBe(false);
    expect(existsSync(join(dest, '.npmrc'))).toBe(false);
  });

  it("never keeps a removed picture for the starter's marks in the project file (#6461)", async () => {
    for (const authoring of [false, true]) {
      const state = createStarterState('blank', 'Test', false);
      const src = temp();
      for (const f of [
        'static/assets/portrait-f28fd9d1.jpg',
        'static/assets/portrait-f28fd9d1-480w.jpg',
        'static/assets/named-ad137ed9.jpg'
      ])
        write(src, f, f);
      // The starter's marks hold each sample picture's hash, the page and part marks hashes of their own; none is a file.
      const manifest = {
        schemaVersion: 1,
        projectId: 'p',
        name: 'Site ad137ed9',
        starterPages: { about: 'sha256:00f28fd9d100' },
        starterParts: { header: 'sha256:11f28fd9d111' },
        starterSite: { content: 'sha256:a', components: 'sha256:b', pictures: { gone: 'f28fd9d1aaaaaaaa' } }
      };
      write(src, 'siteorigin.project.json', JSON.stringify(manifest, null, 2));
      const dest = join(temp(), 'out');
      await copyProjectSource(src, dest);
      expect((await leaveOutRetiredAssets(dest, state, { authoring })).sort(), String(authoring)).toEqual([
        'static/assets/portrait-f28fd9d1-480w.jpg',
        'static/assets/portrait-f28fd9d1.jpg'
      ]);
      // The project file's own words still count: a picture its other fields name stays.
      expect(existsSync(join(dest, 'static/assets/named-ad137ed9.jpg'))).toBe(true);
    }
  });

  it('leaves out of a duplicate only the imported files no record lists and nothing it carries names (#1378)', async () => {
    const state = createStarterState('blank', 'Test', false);
    // Documents are named for the hash of their bytes, as the importer names them.
    const doc = (slug: string, text: string, ext = 'pdf') => ({ rel: `static/assets/${slug}-${sha(text).slice(0, 8)}.${ext}`, text });
    const current = doc('guide', 'Second edition.');
    const retired = doc('guide', 'First edition.');
    const briefing = doc('briefing', 'Press briefing.');
    const prices = doc('price-list', 'Prices.');
    const offer = doc('offer', 'Offer.', 'doc');
    const card = doc('rate-card', 'Rate card.');
    const catalogued = doc('catalogue', 'Catalogue.');
    const redirected = doc('old-terms', 'Old terms.');
    // A catalogue no record lists any more, which a page still fetches, and the download it lists; and one nothing
    // names, whose download goes with it.
    const listing = doc('listed', 'Listed download.');
    const catalogue = doc('catalogue-feed', `title,file\nListed,/assets/${basename(listing.rel)}\n`, 'csv');
    const unlisted = doc('unlisted', 'Unlisted download.');
    const stale = doc('stale-feed', `title,file\nUnlisted,/assets/${basename(unlisted.rel)}\n`, 'csv');
    const record = (id: string, file: string, variants?: string[]) => ({
      id,
      name: id,
      file,
      mime: 'application/pdf',
      bytes: 1,
      hash: 'x',
      kind: 'document' as const,
      createdAt: '',
      ...(variants ? { variants: variants.map((f) => ({ width: 480, file: f })) } : {})
    });
    // The project holds the guide, the price list, a picture (without the copy it has on disk) and one recorded under
    // another spelling of the folder; the folder's asset document (the one the copy carries) the guide, the briefing
    // and a picture with its copies, one of them by other hash characters. Its original name is a file on the
    // author's computer, which happens to share a retired picture's name.
    state.assets.assets = {
      g: record('g', current.rel),
      p: record('p', prices.rel),
      l: record('l', 'static/assets/lib-8192a3b4.jpg'),
      u: record('u', 'static/Assets/upper-c5d6e7f8.jpg')
    };
    const src = temp();
    write(
      src,
      'siteorigin/assets.json',
      JSON.stringify({
        assets: {
          g: { ...record('g', current.rel), originalName: 'old-5e6f7081.png' },
          b: record('b', briefing.rel),
          h: record('h', 'static/assets/hall2-92a3b4c5.jpg', [
            'static/assets/hall2-92a3b4c5-480w.webp',
            'static/assets/hall2-small-b4c5d6e7-480w.webp'
          ])
        }
      })
    );
    for (const d of [current, retired, briefing, prices, offer, card, catalogued, redirected, listing, catalogue, unlisted, stale])
      write(src, d.rel, d.text);
    const media = [
      'icon-1a2b3c4d.png',
      'hall-2b3c4d5e.jpg',
      'map-3c4d5e6f.svg',
      'sketch-4d5e6f70.png',
      'old-5e6f7081.png',
      'deleted-6f708192.jpg',
      'deleted-6f708192-480w.webp',
      'linked-708192a3.png',
      'lib-8192a3b4.jpg',
      'lib-8192a3b4-960w.webp',
      'hall2-92a3b4c5.jpg',
      'hall2-92a3b4c5-480w.webp',
      'photo-9a8b7c6d.jpg',
      'photo-9a8b7c6d-480w.webp',
      'binary-a3b4c5d6.png',
      'hall2-small-b4c5d6e7-480w.webp',
      'upper-c5d6e7f8.jpg',
      'feed-d6e7f809.png',
      'texture-e7f8091a.png'
    ];
    for (const f of media) write(src, `static/assets/${f}`, f);
    // An owner's dated file that only looks imported (a catalogue a page fetches), one named otherwise, and one in a
    // folder of its own that has the hash its name gives.
    const nested = `static/assets/docs/manual-${sha('Manual.').slice(0, 8)}.pdf`;
    write(src, 'static/assets/downloads-20240131.csv', `title,file\nCatalogue,/assets/${basename(catalogued.rel)}\n`);
    for (const f of ['static/assets/rates-20240131.pdf', 'static/assets/my-own-file.pdf']) write(src, f, f);
    write(src, nested, 'Manual.');
    // Named by a public file, an authoring document, hand-written source (the offer as a .docx only, and a picture by
    // the parts of its address), and a rule with no extension.
    write(src, 'static/site.webmanifest', '{"icons":[{"src":"/assets/icon-1a2b3c4d.png"}]}');
    write(src, 'siteorigin/pages/home.json', '{"background":"/assets/hall-2b3c4d5e.jpg"}');
    write(
      src,
      'src/routes/visit/+page.svelte',
      `<img src="/assets/map-3c4d5e6f.svg" alt="" /><a href="/assets/${basename(offer.rel)}x">Offer</a><a href="/assets/${basename(card.rel)}">Rates</a>\n<script>const base = '/assets/photo-' + '9a8b7c6d'; fetch('/assets/${basename(catalogue.rel)}');</script>`
    );
    write(src, 'static/_redirects', `/terms /assets/${basename(redirected.rel)} 301\n`);
    write(src, 'src/styles/site.scss', 'body { background: url(/assets/texture-e7f8091a.png); }');
    // Named only by the brief, by a file through a link (which no copy takes), by a file that isn't text, and by the
    // editor's own data: none of them goes with the copy.
    write(src, 'siteorigin/brief.json', '{"notes":"Try /assets/sketch-4d5e6f70.png"}');
    const outside = temp();
    write(outside, 'linked/page.svelte', '<img src="/assets/linked-708192a3.png" alt="" />');
    symlinkSync(join(outside, 'linked'), join(src, 'src/routes/linked'));
    write(src, 'static/brochure.png', '/assets/binary-a3b4c5d6.png');
    write(src, '.siteorigin/history.json', `["${basename(retired.rel)}"]`);

    const stage = async () => {
      const dest = join(temp(), 'copy');
      await copyProjectSource(src, dest, { keepPrivate: true });
      // A source's converter, which the copy has written from the project's own settings before anything is left out.
      write(dest, 'siteorigin/sources/feed/converter.mjs', "export default (item) => ({ ...item, image: '/assets/feed-d6e7f809.png' });");
      return { dest, removed: await leaveOutRetiredAssets(dest, state) };
    };
    const { dest, removed } = await stage();
    const has = (rel: string) => existsSync(join(dest, rel));
    const at = (f: string) => `static/assets/${f}`;
    const kept = [current, briefing, prices, card, catalogued, redirected, catalogue, listing].map((d) => d.rel);
    kept.push(
      ...[
        'icon-1a2b3c4d.png',
        'hall-2b3c4d5e.jpg',
        'map-3c4d5e6f.svg',
        'lib-8192a3b4.jpg',
        'lib-8192a3b4-960w.webp',
        'hall2-92a3b4c5.jpg',
        'hall2-92a3b4c5-480w.webp',
        'hall2-small-b4c5d6e7-480w.webp',
        'upper-c5d6e7f8.jpg',
        'photo-9a8b7c6d.jpg',
        'photo-9a8b7c6d-480w.webp',
        'feed-d6e7f809.png',
        'texture-e7f8091a.png'
      ].map(at)
    );
    kept.push(
      'static/assets/downloads-20240131.csv',
      'static/assets/rates-20240131.pdf',
      'static/assets/my-own-file.pdf',
      nested,
      'static/site.webmanifest',
      'static/_redirects',
      'siteorigin/brief.json'
    );
    for (const rel of kept) expect(has(rel), rel).toBe(true);
    const gone = [
      retired.rel,
      offer.rel,
      stale.rel,
      unlisted.rel,
      ...[
        'sketch-4d5e6f70.png',
        'old-5e6f7081.png',
        'deleted-6f708192.jpg',
        'deleted-6f708192-480w.webp',
        'linked-708192a3.png',
        'binary-a3b4c5d6.png'
      ].map(at)
    ];
    for (const rel of gone) expect(has(rel), rel).toBe(false);
    expect(removed.sort()).toEqual([...gone].sort());
    // The original keeps them all.
    for (const rel of gone) expect(existsSync(join(src, rel)), rel).toBe(true);

    // On a disk that tells case apart, a file of the site's own spelled like an imported one is searched as itself.
    const probe = temp();
    writeFileSync(join(probe, 'case'), '');
    if (!existsSync(join(probe, 'CASE'))) {
      const own = `static/assets/${basename(stale.rel).replace(/^stale/, 'Stale')}`;
      write(src, own, `/assets/${basename(unlisted.rel)}`);
      expect((await stage()).removed.sort()).toEqual(gone.filter((rel) => rel !== unlisted.rel).sort());
      rmSync(join(src, own));
    }

    // An asset document that can't be read for its files, or a file the search can't read, leaves every file.
    const everything = async () => expect((await stage()).removed).toEqual([]);
    write(src, 'siteorigin/assets.json', '{"assets":');
    await everything();
    write(src, 'siteorigin/assets.json', '{"assets":{}}');
    expect((await stage()).removed).toContain(retired.rel);
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const copied = join(temp(), 'copy');
      await copyProjectSource(src, copied, { keepPrivate: true });
      for (const rel of ['siteorigin/assets.json', 'src/routes/visit/+page.svelte']) {
        chmodSync(join(copied, rel), 0o000);
        try {
          expect(await leaveOutRetiredAssets(copied, state), rel).toEqual([]);
        } finally {
          chmodSync(join(copied, rel), 0o644);
        }
      }
      // A folder the original keeps read-only, or that its owner can't look into, is copied so, and still loses its
      // retired files, keeping its mode.
      for (const mode of [0o555, 0o655]) {
        write(copied, retired.rel, retired.text);
        chmodSync(join(copied, 'static/assets'), mode);
        try {
          expect(await leaveOutRetiredAssets(copied, state)).toContain(retired.rel);
          expect(statSync(join(copied, 'static/assets')).mode & 0o777).toBe(mode);
        } finally {
          chmodSync(join(copied, 'static/assets'), 0o755);
        }
        expect(existsSync(join(copied, retired.rel))).toBe(false);
      }
    }
  });

  it('leaves out a retired document whose old address a redirect sends on, though the rules name it (#6466)', async () => {
    const base = createStarterState('business', 'Fold & Field', false);
    const pdf = (text: string) => `static/assets/fees-${sha(text).slice(0, 8)}.pdf`;
    const current = pdf('R1,150 fee sheet.');
    const retired = pdf('R950 fee sheet.');
    const fees = Object.values(base.pages).find((p) => p.route !== '/')!;
    const state: ProjectState = {
      ...base,
      assets: {
        ...base.assets,
        assets: {
          ...base.assets.assets,
          fees: { id: 'fees', name: 'Fees', file: current, mime: 'application/pdf', bytes: 1, hash: 'x', kind: 'document', createdAt: '' }
        }
      },
      site: { ...base.site, redirects: [{ from: `/${retired.replace(/^static\//, '')}`, pageId: fees.id, custom: true }] }
    };
    const src = temp();
    // The site as generated, with its redirect rules and server handler naming the old address, and the old edition
    // kept on disk only for Undo.
    for (const [path, text] of generateProject(state)) write(src, path, text);
    write(src, 'siteorigin/assets.json', JSON.stringify({ assets: { fees: state.assets.assets.fees } }));
    write(src, current, 'R1,150 fee sheet.');
    write(src, retired, 'R950 fee sheet.');
    const removed = async (of: ProjectState, opts: { authoring?: boolean; live?: ProjectState }) => {
      const dest = join(temp(), 'copy');
      await copyProjectSource(src, dest, { keepPrivate: true });
      const gone = await leaveOutRetiredAssets(dest, of, opts);
      expect(existsSync(join(dest, current))).toBe(true);
      return gone;
    };
    expect(await removed(state, { authoring: false })).toEqual([retired]);
    // A backup or a duplicate is the project itself: what it names stays.
    expect(await removed(state, {})).toEqual([]);
    // A redirect that leads to a draft sends no one on, unless the website is built with that draft shown.
    const drafted = { ...state, pages: { ...state.pages, [fees.id]: { ...fees, draft: true } } };
    expect(await removed(drafted, { authoring: false })).toEqual([]);
    expect(await removed(drafted, { authoring: false, live: state })).toEqual([retired]);
    // Only the file spelled as the redirect has it.
    const from = `/${retired.replace(/^static\//, '')}`;
    const respelled = { ...state, site: { ...state.site, redirects: [{ from: from.replace('/assets/', '/Assets/'), pageId: fees.id }] } };
    expect(await removed(respelled, { authoring: false })).toEqual([]);
  });

  it('finds generated files changed outside the app', async () => {
    const dir = temp();
    write(dir, 'src/routes/+page.svelte', 'page');
    write(dir, 'siteorigin/generated-manifest.json', JSON.stringify({ files: { 'src/routes/+page.svelte': sha('page') } }));
    expect(await editedGeneratedFile(dir)).toBeNull();
    write(dir, 'src/routes/+page.svelte', 'edited');
    expect(await editedGeneratedFile(dir)).toBe('src/routes/+page.svelte');
    rmSync(join(dir, 'siteorigin/generated-manifest.json'));
    expect(await editedGeneratedFile(dir)).toBe('siteorigin/generated-manifest.json');
  });

  it('publishes into a new folder only, and never touches one that already exists', async () => {
    const from = temp();
    write(from, 'index.html', 'new');
    const parent = temp();
    await publishFolder(from, join(parent, 'site'));
    expect(readFileSync(join(parent, 'site/index.html'), 'utf8')).toBe('new');
    write(parent, 'taken/keep.txt', 'mine');
    await expect(publishFolder(from, join(parent, 'taken'))).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readFileSync(join(parent, 'taken/keep.txt'), 'utf8')).toBe('mine');
    expect(existsSync(join(parent, 'taken/index.html'))).toBe(false);
  });

  it('fingerprints static files as well as source', async () => {
    const dir = temp();
    write(dir, 'src/a.js', 'a');
    write(dir, 'static/robots.txt', 'x');
    const before = await projectFingerprint(dir);
    write(dir, 'static/robots.txt', 'y');
    expect(await projectFingerprint(dir)).not.toBe(before);
  });

  it.skipIf(process.platform === 'win32')(
    'copies the source with its files’ and folders’ modes, into a folder already there, as fs.cp does',
    async () => {
      const src = temp();
      write(src, 'static/run.sh', '#!/bin/sh');
      chmodSync(join(src, 'static/run.sh'), 0o755);
      write(src, 'src/private/x.js', 'x');
      chmodSync(join(src, 'src/private'), 0o700);
      write(src, 'src/routes/+page.svelte', 'page');
      write(src, '.env', 'SECRET=1');
      symlinkSync(join(src, 'src/routes/+page.svelte'), join(src, 'src/linked.svelte'));
      const dest = temp();
      write(dest, '.siteorigin/preview-copy.json', '{}');
      await copyProjectSource(src, dest);
      expect(readFileSync(join(dest, 'src/routes/+page.svelte'), 'utf8')).toBe('page');
      expect(statSync(join(dest, 'static/run.sh')).mode & 0o777).toBe(0o755);
      expect(statSync(join(dest, 'src/private')).mode & 0o777).toBe(0o700);
      expect(readFileSync(join(dest, 'src/private/x.js'), 'utf8')).toBe('x');
      expect(existsSync(join(dest, '.env'))).toBe(false);
      expect(existsSync(join(dest, 'src/linked.svelte'))).toBe(false);
      expect(readFileSync(join(dest, '.siteorigin/preview-copy.json'), 'utf8')).toBe('{}');
    }
  );

  it('leaves a server’s builds for a host out of the source, as it does the Node.js server’s (#2523)', async () => {
    const src = temp();
    // Each can hold the server code, with the values of the variables its endpoints read built in.
    for (const f of [
      'build/index.js',
      '.vercel/output/functions/api.func/index.js',
      '.netlify/v1/functions/sveltekit-render.mjs',
      '.svelte-kit/cloudflare/worker/index.js',
      '.wrangler/deploy/config.json'
    ])
      write(src, f, 'SENTINEL_2523');
    write(src, 'src/routes/+page.svelte', 'page');
    const dest = join(temp(), 'out');
    await copyProjectSource(src, dest);
    for (const f of ['build', '.vercel', '.netlify', '.svelte-kit', '.wrangler']) expect(existsSync(join(dest, f)), f).toBe(false);
    expect(readFileSync(join(dest, 'src/routes/+page.svelte'), 'utf8')).toBe('page');
  });

  it('leaves Wrangler’s local secrets and state out of the source, folder and ZIP alike, and keeps the function and its settings (#1126)', async () => {
    const src = temp();
    for (const f of ['functions/api/hello.ts', 'wrangler.toml', 'wrangler.jsonc', 'worker/wrangler.json', 'worker/src/index.ts'])
      write(src, f, f);
    // Harmless sentinels standing in for local secrets and Wrangler's own state, at the top and beside a worker.
    const secret = [
      '.dev.vars',
      '.dev.vars.production',
      '.DEV.VARS.staging',
      'worker/.dev.vars',
      'functions/.dev.vars.preview',
      '.wrangler/state/v3/d1/db.sqlite',
      '.wrangler/tmp/bundle.js',
      'worker/.wrangler/state/kv.bin',
      'site/.Wrangler/cache/x.json'
    ];
    for (const f of secret) write(src, f, 'SENTINEL_1126');
    for (const f of ['static/dev.vars.txt', 'static/my.wrangler']) write(src, f, f);
    const dest = join(temp(), 'out');
    await copyProjectSource(src, dest);
    for (const f of secret) expect(existsSync(join(dest, f)), f).toBe(false);
    for (const f of ['.wrangler', 'worker/.wrangler']) expect(existsSync(join(dest, f)), f).toBe(false);
    for (const f of [
      'functions/api/hello.ts',
      'wrangler.toml',
      'wrangler.jsonc',
      'worker/wrangler.json',
      'worker/src/index.ts',
      'static/dev.vars.txt',
      'static/my.wrangler'
    ])
      expect(readFileSync(join(dest, f), 'utf8'), f).toBe(f);
    const zip = join(temp(), 'site.zip');
    await zipDirectory(dest, zip);
    const entries = readZip(readFileSync(zip));
    expect([...entries.keys()].filter((name) => /(^|\/)\.(dev\.vars|wrangler\/)/i.test(name))).toEqual([]);
    expect([...entries.values()].some((b) => b.toString('utf8').includes('SENTINEL_1126'))).toBe(false);
    for (const f of ['functions/api/hello.ts', 'wrangler.toml', 'wrangler.jsonc']) expect(entries.has(f), f).toBe(true);
    // Only those names: a file whose name merely contains one is the owner's.
    expect(inProjectSource(src, join(src, 'static/dev.vars.txt'))).toBe(true);
    expect(inProjectSource(src, join(src, 'static/my.wrangler'))).toBe(true);
    expect(inProjectSource(src, join(src, 'worker/.wrangler/state/kv.bin'))).toBe(false);
    expect(inProjectSource(src, join(src, 'worker/.dev.vars'))).toBe(false);
    // A line break in the name hides nothing.
    for (const name of ['.dev.vars.\nx', '.env.\nlocal', 'id_rsa\n.pub']) expect(isPrivateFileName(name), JSON.stringify(name)).toBe(true);
    for (const name of ['.dev.varsbackup', 'dev.vars', 'my.dev.vars.txt']) expect(isPrivateFileName(name), name).toBe(false);
  });

  it('leaves direnv’s files and a test tool’s signed-in browser state out of the source, and keeps the tests (#1484)', async () => {
    const src = temp();
    for (const f of ['tests/api.test.js', 'tests/e2e/home.spec.ts', 'playwright.config.ts', 'static/authors.json']) write(src, f, f);
    const secret = [
      '.envrc',
      '.envrc.local',
      'tests/.envrc',
      'tests/.auth/user.json',
      'playwright/.auth/admin.json',
      'tests/.Auth/state.json'
    ];
    for (const f of secret) write(src, f, 'SENTINEL_1484');
    const dest = join(temp(), 'out');
    await copyProjectSource(src, dest);
    for (const f of secret) expect(existsSync(join(dest, f)), f).toBe(false);
    for (const f of ['tests/api.test.js', 'tests/e2e/home.spec.ts', 'playwright.config.ts', 'static/authors.json'])
      expect(readFileSync(join(dest, f), 'utf8'), f).toBe(f);
    for (const name of ['.envrc', '.envrc.local', '.auth', '.AUTH']) expect(isPrivateFileName(name), name).toBe(true);
    for (const name of ['envrc', '.envrcs', 'auth.js', '.authors', 'oauth']) expect(isPrivateFileName(name), name).toBe(false);
  });

  it('checks generated files against the hashes the fingerprint took, and reads only those it did not take', async () => {
    const dir = temp();
    write(dir, 'src/routes/+page.svelte', 'page');
    write(dir, 'src/lib/x.js', 'x');
    write(dir, 'vercel.json', '{}');
    write(
      dir,
      'siteorigin/generated-manifest.json',
      JSON.stringify({ files: { 'src/routes/+page.svelte': sha('page'), 'src/lib/x.js': sha('x'), 'vercel.json': sha('{}') } })
    );
    const { hashes } = await projectInventory(dir);
    expect([...hashes.keys()].sort()).toEqual([
      'siteorigin/generated-manifest.json',
      'src/lib/x.js',
      'src/routes/+page.svelte',
      'vercel.json'
    ]);
    expect(await editedGeneratedFile(dir, hashes)).toBeNull();
    // A hash the fingerprint took is what is compared with the manifest's.
    expect(await editedGeneratedFile(dir, new Map([...hashes, ['src/routes/+page.svelte', sha('other')]]))).toBe('src/routes/+page.svelte');
    // A file it did not take is read.
    write(dir, 'src/lib/x.js', 'edited');
    const known = new Map(hashes);
    known.delete('src/lib/x.js');
    expect(await editedGeneratedFile(dir, known)).toBe('src/lib/x.js');
  });

  it('refreshes an untouched README and adds the sample pictures notice', async () => {
    const state = createStarterState('business', 'New Name', true);
    const hero = sampleAssetId('foundation', 'hero');
    state.assets.assets[hero] = {
      id: hero,
      name: 'Hero',
      file: 'static/assets/hero.jpg',
      mime: 'image/jpeg',
      bytes: 1,
      hash: 'x',
      kind: 'image',
      createdAt: '',
      sampleLicense: 'CC0-1.0'
    };
    const dest = temp();
    write(dest, 'README.md', projectReadme('Old Name'));
    write(dest, 'src/lib/siteorigin/fonts/NOTICE.txt', 'theme fonts');
    write(dest, 'static/font-licenses.txt', 'served fonts');
    write(dest, 'static/assets/hero.jpg', 'picture');
    await finishExportedSource(dest, state);
    const readme = withoutHandoverSection(readFileSync(join(dest, 'README.md'), 'utf8'));
    expect(readme).toBe(
      projectReadme('New Name', false, themeNotice(findTheme('foundation')!, { theme: true, served: true, samples: true }))
    );
    expect(readme).toContain(
      "The sample pictures that came with SiteOrigin Studio's themes are in the public domain (CC0-1.0), as SAMPLE-PICTURES-NOTICE.md says."
    );
    expect(isGeneratedReadme(readme)).toBe(true);
    expect(readFileSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE), 'utf8')).toBe(SAMPLE_PICTURES_NOTICE);
  });

  it('#3803: gives one public-domain notice for any first-party theme’s sample pictures, and none without them', async () => {
    const notice = (dest: string) =>
      existsSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE)) ? readFileSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE), 'utf8') : null;
    // What it says holds for every theme's pictures, not one starter's.
    expect(SAMPLE_PICTURES_NOTICE).toMatch(/original, fictional, AI-generated images\. They do not depict real people or real places\./);
    expect(SAMPLE_PICTURES_NOTICE).toMatch(/public domain under CC0 1\.0 Universal \(CC0-1\.0\)/);
    expect(SAMPLE_PICTURES_NOTICE).not.toMatch(/starter|Business|Foundation/);
    // A picture from another first-party theme than the site's own (the development fixture's) still counts.
    const state = createStarterState('blank', 'Mixed', false);
    const alt = sampleAssetId('foundation-alt', 'kitchen');
    state.assets.assets[alt] = {
      id: alt,
      name: 'Kitchen',
      file: 'static/assets/kitchen.webp',
      mime: 'image/webp',
      bytes: 1,
      hash: 'k',
      kind: 'image',
      createdAt: '',
      variants: [{ width: 640, file: 'static/assets/kitchen-640.webp' }],
      sampleLicense: 'CC0-1.0'
    };
    const dest = temp();
    // A record whose files the copy lacks ships no picture.
    expect(shipsSamplePictures(dest, state)).toBe(false);
    // One of its responsive copies is enough.
    write(dest, 'static/assets/kitchen-640.webp', 'copy');
    expect(shipsSamplePictures(dest, state)).toBe(true);
    write(dest, 'static/assets/kitchen.webp', 'picture');
    write(dest, 'README.md', projectReadme('Old'));
    // The owner's own notice is theirs, whatever the export writes beside it.
    write(dest, 'NOTICE.md', 'Our photographs are © the studio.');
    await finishExportedSource(dest, state);
    expect(notice(dest)).toBe(SAMPLE_PICTURES_NOTICE);
    expect(readFileSync(join(dest, 'NOTICE.md'), 'utf8')).toBe('Our photographs are © the studio.');
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toContain(SAMPLE_PICTURES_NOTICE_FILE);
    // Another pass over the same copy without the picture (a published-only one) takes the notice and its line away.
    const { [alt]: _gone, ...rest } = state.assets.assets;
    void _gone;
    const without = { ...state, assets: { ...state.assets, assets: rest } };
    expect(shipsSamplePictures(dest, without)).toBe(false);
    await finishExportedSource(dest, without);
    expect(notice(dest)).toBeNull();
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).not.toContain('sample pictures');
    expect(isGeneratedReadme(readFileSync(join(dest, 'README.md'), 'utf8'))).toBe(true);
    expect(readFileSync(join(dest, 'NOTICE.md'), 'utf8')).toBe('Our photographs are © the studio.');
  });

  it('#3803: counts a cropped sample by its original, replaces a read-only notice, and leaves a folder of that name alone', async () => {
    const state = createStarterState('blank', 'Cropped', false);
    const hero = sampleAssetId('foundation', 'hero');
    const edit = {
      crop: { x: 0, y: 0, width: 1, height: 1 },
      rotate: 0,
      source: { file: 'static/assets/hero-original.webp', mime: 'image/webp', bytes: 1, hash: 'o', width: 10, height: 10 }
    };
    state.assets.assets[hero] = {
      id: hero,
      name: 'Hero',
      file: 'static/assets/hero-cropped.webp',
      mime: 'image/webp',
      bytes: 1,
      hash: 'c',
      kind: 'image',
      createdAt: '',
      edit,
      sampleLicense: 'CC0-1.0'
    } as unknown as AssetRecord;
    const dest = temp();
    // A folder where the picture would be is no picture.
    mkdirSync(join(dest, 'static/assets/hero-cropped.webp'), { recursive: true });
    expect(shipsSamplePictures(dest, state)).toBe(false);
    // The cropped picture's files are gone, but the original it was made from ships.
    write(dest, 'static/assets/hero-original.webp', 'original');
    expect(shipsSamplePictures(dest, state)).toBe(true);
    write(dest, SAMPLE_PICTURES_NOTICE_FILE, 'an earlier notice');
    chmodSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE), 0o444);
    await finishExportedSource(dest, state);
    expect(readFileSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE), 'utf8')).toBe(SAMPLE_PICTURES_NOTICE);
    // A folder at the notice's path is not the app's to touch, with or without pictures.
    const other = temp();
    mkdirSync(join(other, SAMPLE_PICTURES_NOTICE_FILE));
    write(other, `${SAMPLE_PICTURES_NOTICE_FILE}/mine.txt`, 'mine');
    await finishExportedSource(other, createStarterState('blank', 'None', false));
    expect(readFileSync(join(other, SAMPLE_PICTURES_NOTICE_FILE, 'mine.txt'), 'utf8')).toBe('mine');
    // Nor is it a notice for the README to name, even while a sample picture ships.
    write(other, 'static/assets/hero-original.webp', 'original');
    await finishExportedSource(other, state);
    expect(readFileSync(join(other, SAMPLE_PICTURES_NOTICE_FILE, 'mine.txt'), 'utf8')).toBe('mine');
    expect(readFileSync(join(other, 'README.md'), 'utf8')).not.toContain(SAMPLE_PICTURES_NOTICE_FILE);
  });

  it('#3803: says nothing about an installed theme’s sample pictures, whatever their licences', async () => {
    const packs = listThemes();
    // An installed theme of its own (not a development fixture), the site's theme, with a public-domain picture and an
    // attributed one: neither is the app's to describe, since the app never made them.
    const base = findTheme('foundation-alt')!;
    const [cc0, attributed] = base.media!;
    const harbour = {
      ...base,
      id: 'harbour',
      name: 'Harbour',
      devOnly: undefined,
      source: 'user' as const,
      signed: undefined,
      firstParty: undefined,
      digest: 'd1',
      media: [
        { ...cc0, license: 'CC0-1.0' },
        { ...attributed, license: 'CC-BY-4.0', attribution: 'Photo by A. Painter' }
      ]
    };
    registerPacks([...packs, harbour]);
    try {
      const state = applyOperations(createStarterState('blank', 'Harbour Site', false), [
        { type: 'theme.apply', themeId: 'harbour' }
      ]).state;
      expect(state.site.themeId).toBe('harbour');
      const dest = temp();
      for (const m of harbour.media) {
        const id = sampleAssetId('harbour', m.id);
        state.assets.assets[id] = {
          id,
          name: m.name,
          file: `static/assets/${m.id}.webp`,
          mime: 'image/webp',
          bytes: 1,
          hash: m.id,
          kind: 'image',
          createdAt: ''
        };
        write(dest, `static/assets/${m.id}.webp`, 'picture');
      }
      expect(shipsSamplePictures(dest, state)).toBe(false);
      await finishExportedSource(dest, state);
      expect(existsSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE))).toBe(false);
      expect(readFileSync(join(dest, 'README.md'), 'utf8')).not.toContain(SAMPLE_PICTURES_NOTICE_FILE);
    } finally {
      registerPacks(packs);
    }
  });

  it('#5061: covers a downloaded SiteOrigin theme’s picture after the site moves on and the theme is removed, and no other', async () => {
    const packs = listThemes();
    const notice = (dest: string) => existsSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE));
    // Foundation as the catalogue installs it: a signed release in the user's themes, not one a checkout loads.
    const foundation = findTheme('foundation')!;
    const downloaded = { ...foundation, id: 'meadow', name: 'Meadow', source: 'user' as const, signed: true, firstParty: true as const };
    registerPacks([...packs, downloaded]);
    try {
      let state = applyOperations(createStarterState('blank', 'Meadow Site', false), [{ type: 'theme.apply', themeId: 'meadow' }]).state;
      const picture = (id: string, file: string, licensed: boolean): AssetRecord => ({
        id,
        name: id,
        file,
        mime: 'image/webp',
        bytes: 1,
        hash: id,
        kind: 'image',
        createdAt: '',
        ...(licensed ? { sampleLicense: 'CC0-1.0' as const } : {})
      });
      // Its picture, recorded under the theme's licence as the app adds it.
      const meadow = sampleAssetId('meadow', 'hero');
      state.assets.assets[meadow] = picture(meadow, 'static/assets/meadow.webp', true);
      const dest = temp();
      write(dest, 'static/assets/meadow.webp', 'picture');
      await finishExportedSource(dest, state);
      expect(readFileSync(join(dest, SAMPLE_PICTURES_NOTICE_FILE), 'utf8')).toBe(SAMPLE_PICTURES_NOTICE);

      // The site moves to another theme, and the release that gave the picture is removed: the picture is the same.
      state = applyOperations(state, [{ type: 'theme.apply', themeId: 'foundation' }]).state;
      registerPacks(packs);
      expect(state.assets.assets[meadow]?.sampleLicense).toBe('CC0-1.0');
      await finishExportedSource(dest, state);
      expect(notice(dest)).toBe(true);

      // A new file for it is the author's picture, not the theme's: the licence goes with the old file.
      state = applyOperations(state, [
        { type: 'asset.relink', assetId: meadow, file: 'static/assets/mine.webp', mime: 'image/webp', bytes: 2, hash: 'b'.repeat(64) }
      ]).state;
      expect(state.assets.assets[meadow]?.sampleLicense).toBeUndefined();
      write(dest, 'static/assets/mine.webp', 'mine');
      await finishExportedSource(dest, state);
      expect(notice(dest)).toBe(false);

      // A picture under a sample's ID, from an unsigned theme or anywhere else, gets no notice without the licence.
      const other = temp();
      const plain = createStarterState('blank', 'Plain', false);
      const hero = sampleAssetId('foundation', 'hero');
      plain.assets.assets[hero] = picture(hero, 'static/assets/hero.webp', false);
      write(other, 'static/assets/hero.webp', 'picture');
      expect(shipsSamplePictures(other, plain)).toBe(false);
      await finishExportedSource(other, plain);
      expect(notice(other)).toBe(false);
    } finally {
      registerPacks(packs);
    }
  });

  it('#2258: names in the README only the font licence files the project has', async () => {
    const state = createStarterState('blank', 'Fonts', false);
    const readmeWith = async (files: string[]) => {
      const dest = temp();
      write(dest, 'README.md', projectReadme('Old'));
      for (const f of files) write(dest, f, 'licenses');
      await finishExportedSource(dest, state);
      const readme = readFileSync(join(dest, 'README.md'), 'utf8');
      // Whichever files it names, the README is still the app's, to refresh on the next export.
      expect(isGeneratedReadme(readme)).toBe(true);
      return readme;
    };
    // A site on system or uploaded fonts ships no theme font, so it has neither file.
    const none = await readmeWith([]);
    expect(none).not.toContain('NOTICE.txt');
    expect(none).not.toContain('font-licenses.txt');
    expect(none).toMatch(/Icons come from Lucide \(ISC license\)\.\n/);
    expect(none).not.toContain(SAMPLE_PICTURES_NOTICE_FILE);
    // Library fonts only: the website's licence file, and no theme font folder.
    const library = await readmeWith(['static/font-licenses.txt']);
    expect(library).not.toContain('src/lib/siteorigin/fonts/');
    expect(library).toContain('`static/font-licenses.txt` gives the license of every font the website serves');
    // Theme fonts whose folder is there without the website's file (an owner removed it): only the folder.
    const theme = await readmeWith(['src/lib/siteorigin/fonts/NOTICE.txt']);
    expect(theme).toContain('whose NOTICE.txt gives their licenses.');
    expect(theme).not.toContain('font-licenses.txt');
    // Theme fonts: both.
    const both = await readmeWith(['src/lib/siteorigin/fonts/NOTICE.txt', 'static/font-licenses.txt']);
    expect(both).toContain('in `src/lib/siteorigin/fonts/`, whose NOTICE.txt gives their licenses.');
    expect(both).toContain('`static/font-licenses.txt`');
  });

  it('keeps a README the owner has edited', async () => {
    const dest = temp();
    expect(isGeneratedReadme(projectReadme('Old').replace(/\n/g, '\r\n'))).toBe(true);
    const own = projectReadme('Old') + '\nOur deployment notes.\n';
    expect(isGeneratedReadme(own)).toBe(false);
    write(dest, 'README.md', own);
    await finishExportedSource(dest, createStarterState('blank', 'New', false));
    expect(readFileSync(join(dest, 'README.md'), 'utf8')).toBe(own);
    expect(existsSync(join(dest, 'NOTICE.md'))).toBe(false);
  });

  it('#1477: says in the README which installed theme the project needs to be edited, and still knows the README as its own', async () => {
    const packs = listThemes();
    // An installed copy of the development fixture under another name and release.
    const harbour = { ...findTheme('foundation-alt')!, name: 'Harbour', version: '1.2.0', source: 'user' as const, digest: 'd1' };
    registerPacks([...packs.filter((p) => p.id !== 'foundation-alt'), harbour]);
    try {
      const state = applyOperations(createStarterState('blank', 'Harbour Site', false), [
        { type: 'theme.apply', themeId: 'foundation-alt' }
      ]).state;
      expect(installedThemeRequirement(state)).toEqual({ id: 'foundation-alt', name: 'Harbour', version: '1.2.0' });
      const dest = temp();
      await finishExportedSource(dest, state);
      const readme = readFileSync(join(dest, 'README.md'), 'utf8');
      expect(readme).toContain(
        '## Editing in SiteOrigin Studio\n\nThis project uses the installed theme Harbour (`foundation-alt`) 1.2.0, which SiteOrigin Studio needs to edit the project.'
      );
      expect(readme).toContain('the same copy of 1.2.0 the project was made with, then open the project.');
      expect(readme).toContain(
        'Without it, SiteOrigin Studio opens the project read-only, and offers to download 1.2.0 or to update the project to a newer release that is installed.'
      );
      expect(readme.indexOf('## Editing in SiteOrigin Studio')).toBeLessThan(readme.indexOf('## Notices'));
      expect(isGeneratedReadme(readme)).toBe(true);
      // The release the lock records, not the installed copy's.
      const locked = { ...state, themeLock: { ...state.themeLock, theme: { ...state.themeLock.theme, version: '1.1.0' } } };
      expect(installedThemeRequirement(locked)?.version).toBe('1.1.0');
      // Without a lock for it, the installed copy's own release.
      expect(installedThemeRequirement({ site: state.site })?.version).toBe('1.2.0');
      expect(
        installedThemeRequirement({ ...state, themeLock: { ...state.themeLock, theme: { id: 'other', version: '1.1.0' } } })?.version
      ).toBe('1.2.0');
      // A later export rewrites it for the release then recorded, and after a switch back to a built-in theme, without it.
      await finishExportedSource(dest, locked);
      expect(readFileSync(join(dest, 'README.md'), 'utf8')).toContain('Harbour (`foundation-alt`) 1.1.0,');
      const builtIn = applyOperations(state, [{ type: 'theme.apply', themeId: 'foundation' }]).state;
      expect(installedThemeRequirement(builtIn)).toBeNull();
      await finishExportedSource(dest, builtIn);
      expect(readFileSync(join(dest, 'README.md'), 'utf8')).not.toContain('## Editing in SiteOrigin Studio');
      // An owner's change to the section makes the README theirs.
      expect(
        isGeneratedReadme(readme.replace('Ask whoever sent you the project for the theme pack.', 'The pack is in our shared drive.'))
      ).toBe(false);
      expect(isGeneratedReadme(readme.replace('1.2.0, which', '1.3.0, which'))).toBe(false);
    } finally {
      registerPacks(packs);
    }
  });

  it('#1477: a built-in theme needs nothing installed', () => {
    expect(installedThemeRequirement(createStarterState('blank', 'Plain', false))).toBeNull();
    expect(installedThemeRequirement({ site: { themeId: 'foundation-alt' } })).toBeNull();
    expect(installedThemeRequirement({ site: { themeId: 'not-installed' } })).toBeNull();
    expect(projectReadme('Plain')).not.toContain('## Editing in SiteOrigin Studio');
  });

  it('tells whoever receives the project how to serve its not-found page and what its folders hold', () => {
    const readme = projectReadme('Old');
    expect(readme).toContain('## Deploying');
    expect(readme).toContain('`build/404.html`');
    expect(readme).toContain('Cloudflare Pages, Netlify and Vercel use it automatically');
    expect(readme).toContain('if the host has a 404 error document setting, set it to `/404.html`');
    expect(readme).toContain('`/my-site/404.html`');
    expect(readme).toContain('`src/lib/siteorigin/paths.json`');
    for (const entry of ['`src/`', '`static/`', '`siteorigin/`', '`robots.txt`', '`sitemap.xml`', '`rss.xml`', '`llms.txt`'])
      expect(readme).toContain(entry);
  });

  it('writes the redirect rules of every host into the README, and still knows it as its own (#3101)', () => {
    const readme = projectReadme('Old');
    expect(readme).toContain('The rules are written for Cloudflare Pages, Netlify, Vercel and Apache');
    expect(readme).toContain('`301!`');
    expect(readme).toContain('copy `vercel.json` into `build/` after each build');
    expect(readme).toContain('leave the Vercel project’s Output Directory unset');
    expect(readme).toContain('`static/.htaccess`, for Apache and LiteSpeed');
    expect(readme).toContain('Cloudflare Pages, Netlify and Vercel use it automatically');
    expect(readme).toContain('HTTP 301');
    expect(readme).not.toContain('Site settings, under Redirects');
    expect(isGeneratedReadme(readme)).toBe(true);
    // Each host that builds from the repository, with what it asks for (#2661).
    for (const step of [
      '**Vercel**',
      'publish directory `build`',
      'deploy command, `npx wrangler deploy`',
      'build output directory `.svelte-kit/cloudflare`',
      'written for each of those hosts'
    ])
      expect(readme).toContain(step);
    const server = projectReadme('Old', false, undefined, false, false, null, true);
    for (const step of [
      '**Vercel**',
      'publish directory `build`',
      '`npx wrangler deploy --keep-vars`, which keeps',
      'cannot run this website’s server code'
    ])
      expect(server).toContain(step);
    // A new project has no host's adapter (#3823): the commands that add each, at the versions SiteOrigin Studio adds.
    for (const command of [
      '`npm install --save-dev --save-exact @sveltejs/adapter-vercel@7.0.5` for Vercel',
      '`npm install --save-dev --save-exact @sveltejs/adapter-netlify@7.1.1` for Netlify',
      '`npm install --save-dev --save-exact @sveltejs/adapter-cloudflare@9.0.1 wrangler@4.171.0` for Cloudflare'
    ])
      expect(server).toContain(command);
    expect(readme).not.toContain('npm install --save-dev');
    expect(isGeneratedReadme(server)).toBe(true);
    // The README is the app's with its drafts too.
    for (const [drafts, entries] of [
      [true, false],
      [false, true],
      [true, true]
    ])
      expect(isGeneratedReadme(projectReadme('Old', drafts, undefined, entries))).toBe(true);
  });

  it('gives a new project a .gitignore without the library packaging folder it never makes', () => {
    const ignored = readFileSync(join(__dirname, '../../templates/sveltekit-brochure/files/.gitignore'), 'utf8').split('\n');
    expect(ignored).toContain('/build');
    expect(ignored).not.toContain('/package');
    // A server's builds for a host, Wrangler's state and its local values (#2523).
    for (const rule of ['/.vercel', '/.netlify', '.wrangler', '.[dD][eE][vV].[vV][aA][rR][sS]', '.[dD][eE][vV].[vV][aA][rR][sS].*'])
      expect(ignored).toContain(rule);
  });

  it('picks a new folder name instead of replacing an existing one', () => {
    const parent = temp();
    expect(uniqueChild(parent, 'site')).toBe(join(parent, 'site'));
    mkdirSync(join(parent, 'site'));
    mkdirSync(join(parent, 'site-2'));
    expect(uniqueChild(parent, 'site')).toBe(join(parent, 'site-3'));
  });
});

describe('links to missing sections', () => {
  const broken = () => {
    const s = createStarterState('business', 'Studio', false);
    const contact = s.site.pageOrder.find((id) => s.pages[id].route === '/contact/')!;
    const header = s.site.shell.header.nodes[s.site.shell.header.rootIds[0]] as { props: Record<string, unknown> };
    header.props.ctaLink = { type: 'page', target: contact, anchor: 'get-in-touch-with-us' };
    return s;
  };
  /** A failed build as the worker reports it: the message it ended with, then what it printed. */
  const build = (error: string, ...logs: string[]) => ({ error, logs });
  const prerender =
    'Error: The following pages contain links to /contact/#get-in-touch-with-us, but no element with id="get-in-touch-with-us" exists on /contact/ - see the `handleMissingId` option';

  it('names the links when the build refuses a missing section', () => {
    const r = explainBuildFailure(broken(), build(prerender, 'at prerender'));
    expect(r.message).toMatch(/a link goes to a section its page does not have/);
    expect(r.warnings[0]).toContain('the “Book a call” link goes to #get-in-touch-with-us on Contact');
    expect(r.warnings).toContain('A link goes to #get-in-touch-with-us on /contact/, but that page has no section with that ID.');
    // SvelteKit's own line, with its advice to write a handleMissingId hook, is kept for the technical details (#6260).
    expect(r.warnings.join('\n')).not.toMatch(/handleMissingId|following pages contain/);
    expect(r.details).toContain(prerender);
  });

  it('says so plainly when the build finds a missing section Project health does not', () => {
    const r = explainBuildFailure(createStarterState('business', 'Studio', false), build(prerender));
    expect(r.message).toMatch(/a link goes to a section its page does not have/);
    expect(r.message).not.toMatch(/Project health/);
    expect(r.warnings).toEqual(['A link goes to #get-in-touch-with-us on /contact/, but that page has no section with that ID.']);
    expect(r.details).toContain(prerender);
  });

  it('names a page whose address has a space, as SvelteKit 3 quotes it', () => {
    const line =
      'Error: [prerender_missing_id] The following pages contain links to `/open house/#gone`, but no element with `id="gone"` exists on `/open house/`:';
    const r = explainBuildFailure(createStarterState('business', 'Studio', false), build('Prerendering failed', line));
    expect(r.warnings).toEqual(['A link goes to #gone on /open house/, but that page has no section with that ID.']);
  });

  it('puts the missing ID first, however long the build log', () => {
    const log = [
      ...Array.from({ length: 12 }, (_, i) => `vite warning ${i}`),
      'Error: [prerender_missing_id] no element with id="gone" exists on /contact/'
    ].join('\n');
    const r = explainBuildFailure(createStarterState('business', 'Studio', false), build('Prerendering failed', log));
    expect(r.warnings[0]).toBe('A link goes to #gone on /contact/, but that page has no section with that ID.');
    expect(r.details).toContain('Error: [prerender_missing_id] no element with id="gone" exists on /contact/');
  });

  it('keeps the build line in view when Project health lists many links', () => {
    const s = broken();
    const banner = Object.values(s.pages[s.site.homePageId].nodes).find(
      (n) => n.kind === 'instance' && s.components[n.definitionId]?.componentId === 'features.grid'
    ) as { props: Record<string, unknown> };
    banner.props.items = Array.from({ length: 9 }, (_, i) => ({
      id: `i${i}`,
      icon: 'star',
      title: `T${i}`,
      description: '',
      linkLabel: 'More',
      link: { type: 'anchor', target: `gone${i}` }
    }));
    const r = explainBuildFailure(s, build('Prerendering failed', prerender));
    expect(r.warnings).toHaveLength(8);
    expect(r.warnings).toContain('A link goes to #get-in-touch-with-us on /contact/, but that page has no section with that ID.');
  });

  it('does not take an unrelated build error for a missing section', () => {
    expect(explainBuildFailure(broken(), build("Error: Cannot find module './missing_id.js'")).message).toBe(
      'The production build failed.'
    );
  });

  it('leaves other build failures as they are', () => {
    const r = explainBuildFailure(broken(), build('Error: Cannot find module x'));
    expect(r.message).toBe('The production build failed.');
    expect(r.warnings).toEqual(['Error: Cannot find module x']);
    expect(r.details).toContain('Error: Cannot find module x');
  });

  it('warns a source export that will not build', () => {
    expect(sectionLinkWarnings(createStarterState('business', 'Studio', false))).toEqual([]);
    const w = sectionLinkWarnings(broken());
    expect(w).toHaveLength(2);
    expect(w[0]).toMatch(/^Project health found a link .* Fix it before building/);
    expect(w[1]).toContain('the “Book a call” link goes to #get-in-touch-with-us on Contact');
  });
});

describe('an export called off just before it is put in place', () => {
  it('leaves an existing ZIP file as it was, with no temporary file beside it', async () => {
    const src = temp();
    write(src, 'index.html', '<h1>New</h1>');
    const out = temp();
    const zip = join(out, 'site.zip');
    writeFileSync(zip, 'the previous export');
    // Asked once the archive is written in full, right before it would replace the previous one.
    const check = async () => {
      const [tmp] = readdirSync(out).filter((f) => f.endsWith('.tmp'));
      // The archive is complete: it ends with its end-of-directory record.
      const bytes = readFileSync(join(out, tmp));
      expect(bytes.readUInt32LE(bytes.length - 22)).toBe(0x06054b50);
      throw new Error('taken over');
    };
    await expect(zipDirectory(src, zip, '', check)).rejects.toThrow('taken over');
    expect(readFileSync(zip, 'utf8')).toBe('the previous export');
    expect(readdirSync(out)).toEqual(['site.zip']);
  });

  it('removes the folder it was copying into', async () => {
    const from = temp();
    write(from, 'index.html', '<h1>Site</h1>');
    write(from, 'about/index.html', '<h1>About</h1>');
    mkdirSync(join(from, 'empty'));
    const parent = temp();
    const check = async () => {
      // Copied in full beside the folder, which stays empty until the export is allowed to finish.
      const [tmp] = readdirSync(parent).filter((f) => f.endsWith('.tmp'));
      expect(readFileSync(join(parent, tmp, 'about', 'index.html'), 'utf8')).toBe('<h1>About</h1>');
      expect(readdirSync(join(parent, 'site'))).toEqual([]);
      throw new Error('taken over');
    };
    await expect(publishFolder(from, join(parent, 'site'), check)).rejects.toThrow('taken over');
    expect(readdirSync(parent)).toEqual([]);
  });

  it('puts the export in place once allowed', async () => {
    const from = temp();
    write(from, 'about/index.html', '<h1>About</h1>');
    mkdirSync(join(from, 'empty'));
    const parent = temp();
    await publishFolder(from, join(parent, 'site'), async () => undefined);
    expect(readdirSync(parent)).toEqual(['site']);
    expect(readFileSync(join(parent, 'site', 'about', 'index.html'), 'utf8')).toBe('<h1>About</h1>');
    expect(existsSync(join(parent, 'site', 'empty'))).toBe(true);
  });

  it('moves a folder it may give up when the disk allows, and copies it when it cannot move it', async () => {
    const from = temp();
    write(from, 'about/index.html', '<h1>About</h1>');
    const parent = temp();
    await publishFolder(from, join(parent, 'site'), async () => undefined, { move: true });
    expect(existsSync(from)).toBe(false);
    expect(readdirSync(parent)).toEqual(['site']);
    expect(readFileSync(join(parent, 'site', 'about', 'index.html'), 'utf8')).toBe('<h1>About</h1>');
    // On another disk it cannot be moved: it is copied, and left where it was.
    const other = temp();
    write(other, 'index.html', 'x');
    const rename = vi.spyOn(fsPromises, 'rename').mockRejectedValueOnce(Object.assign(new Error('cross-device link'), { code: 'EXDEV' }));
    try {
      await publishFolder(other, join(parent, 'copied'), async () => undefined, { move: true });
    } finally {
      rename.mockRestore();
    }
    expect(readFileSync(join(parent, 'copied', 'index.html'), 'utf8')).toBe('x');
    expect(readFileSync(join(other, 'index.html'), 'utf8')).toBe('x');
    expect(readdirSync(parent).sort()).toEqual(['copied', 'site']);
  });

  it('copies rather than moves a folder holding a file another name shares, so a change there never reaches the export', async () => {
    const from = temp();
    write(from, 'index.html', '<h1>Site</h1>');
    const outside = join(temp(), 'shared.css');
    writeFileSync(outside, 'body{}');
    linkSync(outside, join(from, 'shared.css'));
    const parent = temp();
    await publishFolder(from, join(parent, 'site'), async () => undefined, { move: true });
    expect(existsSync(join(from, 'index.html'))).toBe(true);
    writeFileSync(outside, 'body{color:red}');
    expect(readFileSync(join(parent, 'site', 'shared.css'), 'utf8')).toBe('body{}');
  });

  it('removes a folder it moved when the export is called off, and the claimed folder with it', async () => {
    const from = temp();
    write(from, 'index.html', '<h1>Site</h1>');
    const parent = temp();
    await expect(
      publishFolder(from, join(parent, 'site'), async () => Promise.reject(new Error('taken over')), { move: true })
    ).rejects.toThrow('taken over');
    expect(readdirSync(parent)).toEqual([]);
  });

  it('keeps anything else that was put in the folder meanwhile', async () => {
    const from = temp();
    write(from, 'index.html', '<h1>Site</h1>');
    const parent = temp();
    const dest = join(parent, 'site');
    const check = async () => {
      write(dest, 'notes.txt', 'mine');
      write(dest, 'index.html', 'my own page');
      throw new Error('taken over');
    };
    await expect(publishFolder(from, dest, check)).rejects.toThrow('taken over');
    expect(readdirSync(dest).sort()).toEqual(['index.html', 'notes.txt']);
    expect(readFileSync(join(dest, 'index.html'), 'utf8')).toBe('my own page');
    expect(readdirSync(parent)).toEqual(['site']);
  });

  it('still clears the claimed folder, and reports the real reason, when its own copy cannot be removed', async () => {
    const from = temp();
    write(from, 'locked/index.html', '<h1>Site</h1>');
    chmodSync(join(from, 'locked'), 0o555);
    const parent = temp();
    try {
      await expect(publishFolder(from, join(parent, 'site'), async () => Promise.reject(new Error('taken over')))).rejects.toThrow(
        'taken over'
      );
      expect(readdirSync(parent).filter((f) => !f.endsWith('.tmp'))).toEqual([]);
    } finally {
      chmodSync(join(from, 'locked'), 0o755);
      for (const f of readdirSync(parent)) {
        chmodSync(join(parent, f, 'locked'), 0o755);
        rmSync(join(parent, f), { recursive: true, force: true });
      }
    }
  });

  it('never replaces a folder someone put files in while the export ran', async () => {
    const from = temp();
    write(from, 'index.html', '<h1>Site</h1>');
    const parent = temp();
    const dest = join(parent, 'site');
    await expect(publishFolder(from, dest, async () => write(dest, 'index.html', 'my own page'))).rejects.toMatchObject({ code: 'EEXIST' });
    expect(readdirSync(dest)).toEqual(['index.html']);
    expect(readFileSync(join(dest, 'index.html'), 'utf8')).toBe('my own page');
    expect(readdirSync(parent)).toEqual(['site']);
  });
});

describe('the export’s fingerprint, remembered by each file’s stamp', () => {
  /** Long enough that a file just written was changed before the next pass looked at it (settleMs 0). */
  const settle = () => new Promise((r) => setTimeout(r, 25));

  it('overlaps sibling reads within a bound and still lists every file in directory order', async () => {
    const dir = temp();
    for (let i = 0; i < 50; i++) {
      const folder = 'src/r' + String(i).padStart(2, '0');
      write(dir, folder + '/a/inside', 'child');
      write(dir, folder + '/b', 'page');
    }
    write(dir, 'src/a', 'first');
    write(dir, 'src/z', 'last');
    const source = join(dir, 'src');
    const expected = (at: string): string[] =>
      readdirSync(join(source, at), { withFileTypes: true }).flatMap((e) => {
        const name = join(at, e.name);
        return e.isDirectory() ? expected(name) : [name];
      });
    const order = expected('');
    const read = fsPromises.readdir;
    let busy = 0,
      peak = 0;
    const spy = vi.spyOn(fsPromises, 'readdir').mockImplementation((async (...args: Parameters<typeof read>) => {
      peak = Math.max(peak, ++busy);
      try {
        return await read(...args);
      } finally {
        busy--;
      }
    }) as typeof read);
    try {
      expect(await listFiles(source)).toEqual(order);
      expect(busy).toBe(0);
      expect(spy).toHaveBeenCalledTimes(101);
      expect(peak).toBe(2);
    } finally {
      spy.mockRestore();
    }
    const { hashes } = await projectInventory(dir);
    expect([...hashes.keys()]).toEqual(order.sort().map((name) => 'src/' + name.split('\\').join('/')));
  });

  it('names the same files in a warm inventory, keeping portable keys and the exact fingerprint', async () => {
    const dir = temp();
    const paths = ['src/lib/site/item.ts', 'static/images/a b.jpg', 'siteorigin/pages/Home page.json'];
    for (const path of paths) write(dir, path, path);
    write(dir, 'src/a.tmp', 'not published');
    write(dir, 'README.md', 'docs');
    const roots = ['unknown', 'README.md'];
    const hashes = [...paths.map((path) => [path, sha(path)]), ['README.md', sha('docs')], ['unknown', '-']];
    const fingerprint = sha(
      hashes
        .map(([file, hash]) => {
          const [top, ...rest] = file.split('/');
          return (rest.length ? top + '/' + join(...rest) : top) + ':' + hash;
        })
        .join('\n')
    );
    const cache = new Map();
    for (const saved of [undefined, cache, cache]) {
      const inv = await projectInventory(dir, { roots, cache: saved, settleMs: 0 });
      expect([...inv.hashes]).toEqual(hashes);
      expect(inv.fingerprint).toBe(fingerprint);
    }
  });

  it('takes a settled file’s hash from the last pass while its stamp stands, and reads it again once it changes', async () => {
    const dir = temp();
    write(dir, 'src/a.js', 'aaaa');
    write(dir, 'static/robots.txt', 'x');
    await settle();
    const cache: ExportHashes = new Map();
    const first = await projectInventory(dir, { cache, settleMs: 0 });
    expect(first.fingerprint).toBe(await projectFingerprint(dir));
    expect([...cache.keys()].sort()).toEqual([join(dir, 'src/a.js'), join(dir, 'static/robots.txt')]);
    // What the cache holds under the stamp the file still has stands for its bytes: the file is not read again.
    const abs = join(dir, 'src/a.js');
    cache.set(abs, { ...cache.get(abs)!, hash: 'remembered' });
    expect((await projectInventory(dir, { cache, settleMs: 0 })).hashes.get('src/a.js')).toBe('remembered');
    // An edit outside the app that keeps the size and puts the old modification time back still changes the stamp.
    const { mtime } = statSync(abs);
    writeFileSync(abs, 'bbbb');
    utimesSync(abs, mtime, mtime);
    const after = await projectInventory(dir, { cache, settleMs: 0 });
    expect(after.hashes.get('src/a.js')).toBe(sha('bbbb'));
    expect(after.fingerprint).toBe(await projectFingerprint(dir));
    expect(after.fingerprint).not.toBe(first.fingerprint);
    // So does a file put in its place.
    write(dir, 'src/a.next', 'cccc');
    rmSync(abs);
    writeFileSync(abs, readFileSync(join(dir, 'src/a.next')));
    rmSync(join(dir, 'src/a.next'));
    expect((await projectInventory(dir, { cache, settleMs: 0 })).hashes.get('src/a.js')).toBe(sha('cccc'));
  });

  it('checks every cached file with a fresh bigint stat and reads from disk when the check fails', async () => {
    const dir = temp();
    const names = Array.from({ length: 19 }, (_, i) => `src/entry-${i}.js`);
    for (const name of names) write(dir, name, name);
    const cache: ExportHashes = new Map();
    await projectInventory(dir, { cache, settleMs: 0 });
    const changed = names[3];
    write(dir, changed, 'outside');
    const stat = nodeFs.stat.bind(nodeFs);
    const seen: string[] = [];
    const spy = vi.spyOn(nodeFs, 'stat').mockImplementation(((
      path: string,
      opts: { bigint: true },
      done: (e: NodeJS.ErrnoException | null) => void
    ) => {
      if (typeof path === 'string' && path.startsWith(dir)) {
        if (opts.bigint) seen.push(path);
        if (path === join(dir, changed)) {
          setImmediate(() => done(new Error('unavailable stamp')));
          return;
        }
      }
      return stat(path, opts, done);
    }) as typeof nodeFs.stat);
    try {
      const next = await projectInventory(dir, { cache, settleMs: 0 });
      expect(seen.sort()).toEqual(names.map((n) => join(dir, n)).sort());
      expect(next.hashes.size).toBe(names.length);
      expect(next.hashes.get(changed)).toBe(sha('outside'));
      expect(next.stamps.get(changed)).toEqual({ trusted: false, stamp: null });
      expect(cache.has(join(dir, changed))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('sees a file written and put back as it was between two passes, which the fingerprint alone cannot', async () => {
    const dir = temp();
    write(dir, 'src/a.js', 'same');
    write(dir, 'src/b.js', 'other');
    await settle();
    const cache: ExportHashes = new Map();
    const first = await projectInventory(dir, { cache, settleMs: 0 });
    expect([...first.stamps.values()].every((s) => s.trusted)).toBe(true);
    expect(inventoryChanged(first, await projectInventory(dir, { cache, settleMs: 0 }))).toBe(false);
    writeFileSync(join(dir, 'src/a.js'), 'edited');
    writeFileSync(join(dir, 'src/a.js'), 'same');
    const second = await projectInventory(dir, { cache, settleMs: 0 });
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(inventoryChanged(first, second)).toBe(true);
    // A file the first pass could not trust (changed too recently) is compared by its bytes alone, as before.
    const fresh = await projectInventory(dir, { cache: new Map(), settleMs: 60_000 });
    writeFileSync(join(dir, 'src/b.js'), 'other');
    expect(inventoryChanged(fresh, await projectInventory(dir, { cache: new Map(), settleMs: 60_000 }))).toBe(false);
  });

  it('keeps no hash of a file changed too recently for its stamp to stand for it, nor of one no longer there', async () => {
    const dir = temp();
    write(dir, 'src/a.js', 'a');
    write(dir, 'src/b.js', 'b');
    const cache: ExportHashes = new Map();
    await projectInventory(dir, { cache, settleMs: 60_000 });
    expect(cache.size).toBe(0);
    await settle();
    await projectInventory(dir, { cache, settleMs: 0 });
    expect(cache.size).toBe(2);
    rmSync(join(dir, 'src/b.js'));
    await projectInventory(dir, { cache, settleMs: 0 });
    expect([...cache.keys()]).toEqual([join(dir, 'src/a.js')]);
  });

  it('fingerprints many files the same with or without what it remembers', async () => {
    const dir = temp();
    for (let i = 0; i < 60; i++) write(dir, `${['src', 'static', 'siteorigin'][i % 3]}/d${i % 7}/f${i}.txt`, `file ${i}`);
    write(dir, 'src/skip.tmp', 'never');
    await settle();
    const cache: ExportHashes = new Map();
    const plain = await projectFingerprint(dir);
    expect((await projectInventory(dir, { cache, settleMs: 0 })).fingerprint).toBe(plain);
    expect((await projectInventory(dir, { cache, settleMs: 0 })).fingerprint).toBe(plain);
    expect(cache.size).toBe(60);
  });
});

describe('finding the library files a website names', () => {
  it('reads many names over one text exactly as it searches for each on its own', () => {
    let x = 0x9e3779b9;
    const rand = (n: number) => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) % n;
    };
    const pick = (chars: string, length: number) => Array.from({ length }, () => chars[rand(chars.length)]).join('');
    const NAME = 'ab1-_.';
    const AROUND = 'ab1-_./ "\'<>=(),é\n';
    for (let round = 0; round < 3000; round++) {
      const names = Array.from({ length: 1 + rand(5) }, () =>
        rand(8) === 0
          ? `${pick(NAME, 1 + rand(3))} ${pick(NAME, 1 + rand(3))}`
          : rand(10) === 0
            ? `caf\u00e9-${pick(NAME, 2)}`
            : pick(NAME, 1 + rand(6))
      );
      let text = pick(AROUND, rand(12));
      for (let k = rand(6); k > 0; k--) text += pick(AROUND, rand(3)) + names[rand(names.length)] + pick(AROUND, rand(3));
      const found = namesIn(text, names);
      for (const name of names) {
        expect(found.file(name), `${JSON.stringify(name)} in ${JSON.stringify(text)}`).toBe(namesFile(text, name));
        expect(found.whole(name), `${JSON.stringify(name)} whole in ${JSON.stringify(text)}`).toBe(namesWholeFile(text, name));
      }
    }
  });
});

describe('finding the library files a website names, a file at a time', () => {
  it('finds over several texts searched in turn what one search of them joined finds', () => {
    let x = 0x2545f491;
    const rand = (n: number) => {
      x ^= x << 13;
      x ^= x >>> 17;
      x ^= x << 5;
      return (x >>> 0) % n;
    };
    const pick = (chars: string, length: number) => Array.from({ length }, () => chars[rand(chars.length)]).join('');
    const NAME = 'ab1-_.';
    const AROUND = 'ab1-_./ "\'<>=(),é\n';
    for (let round = 0; round < 3000; round++) {
      const names = Array.from({ length: 1 + rand(5) }, () =>
        rand(8) === 0
          ? `${pick(NAME, 1 + rand(3))} ${pick(NAME, 1 + rand(3))}`
          : rand(10) === 0
            ? `caf\u00e9-${pick(NAME, 2)}`
            : pick(NAME, 1 + rand(6))
      );
      const texts = Array.from({ length: 1 + rand(4) }, () => {
        let text = pick(AROUND, rand(8));
        for (let k = rand(4); k > 0; k--) text += pick(AROUND, rand(3)) + names[rand(names.length)] + pick(AROUND, rand(3));
        return text;
      });
      const matcher = new NameMatcher(names);
      for (const text of texts) matcher.scan(text);
      const joined = texts.join('\n');
      for (const name of names) {
        expect(matcher.file(name), `${JSON.stringify(name)} in ${JSON.stringify(texts)}`).toBe(namesFile(joined, name));
        expect(matcher.whole(name), `${JSON.stringify(name)} whole in ${JSON.stringify(texts)}`).toBe(namesWholeFile(joined, name));
      }
    }
  });
});

describe('copying a folder entry by entry', () => {
  it('judges an entry again when it is no longer what it was listed as, and copies a folder in its place entry by entry', async () => {
    const src = temp();
    write(src, 'a.txt', 'a');
    write(src, 'b.txt', 'b');
    write(src, 'secret.txt', 'never');
    const dest = join(temp(), 'out');
    let swapped = false;
    const kept = (p: string, e: { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean }) => {
      // Once a.txt has been listed as a file, it becomes a link and b.txt a folder, before either is copied.
      if (!swapped && p.endsWith('b.txt')) {
        swapped = true;
        rmSync(join(src, 'a.txt'));
        symlinkSync(join(src, 'secret.txt'), join(src, 'a.txt'));
        rmSync(join(src, 'b.txt'));
        write(src, 'b.txt/inside.txt', 'in');
        write(src, 'b.txt/secret.txt', 'never');
      }
      return !e.isSymbolicLink() && !p.endsWith('secret.txt');
    };
    await copyTree(src, dest, kept);
    expect(existsSync(join(dest, 'a.txt'))).toBe(false);
    expect(readFileSync(join(dest, 'b.txt', 'inside.txt'), 'utf8')).toBe('in');
    expect(existsSync(join(dest, 'b.txt', 'secret.txt'))).toBe(false);
    expect(existsSync(join(dest, 'secret.txt'))).toBe(false);
  });

  it('replaces a file already in the folder it copies into rather than writing through it, and leaves that folder’s own folders as they are', async () => {
    const src = temp();
    write(src, 'sub/page.html', 'new');
    const dest = temp();
    const outside = join(temp(), 'theirs.html');
    writeFileSync(outside, 'theirs');
    mkdirSync(join(dest, 'sub'));
    chmodSync(join(dest, 'sub'), 0o750);
    linkSync(outside, join(dest, 'sub', 'page.html'));
    await copyTree(src, dest, () => true);
    expect(readFileSync(join(dest, 'sub', 'page.html'), 'utf8')).toBe('new');
    expect(readFileSync(outside, 'utf8')).toBe('theirs');
    if (process.platform !== 'win32') expect(statSync(join(dest, 'sub')).mode & 0o777).toBe(0o750);
  });
});

describe('addresses outside the site’s mount (#1867)', () => {
  /** What SvelteKit 3's prerender prints when it follows an address outside paths.base, under the error the build ends with. */
  const kit = (path: string, referrer?: string, how = 'linked') => ({
    error: 'Prerendering failed',
    failure: { message: 'Prerendering failed' },
    logs: [
      `\nprerender_path_outside_base\n\`${path}\`${referrer ? ` (${how} from \`${referrer}\`)` : ''} does not begin with \`base\`. You can fix this by using \`resolve('${path}')\` from \`$app/paths\`. The base path is configurable from \`paths.base\`\nhttps://svelte.dev/e/kit/prerender_path_outside_base\n`
    ]
  });
  const mounted = (headCode?: string) => {
    const s = createStarterState('business', 'Studio', false);
    s.site.baseUrl = 'https://ochre-walk.example/walk/';
    if (headCode !== undefined) s.site.headCode = headCode;
    return s;
  };

  it('names the Head code link and the mount, and leads to both places to fix it', () => {
    const s = mounted('<link rel="preload" as="image" href="/assets/audit-local-pattern.svg">');
    const r = explainBuildFailure(s, kit('/assets/audit-local-pattern.svg', '/walk/'));
    expect(r.message).toBe(
      'Head code links to /assets/audit-local-pattern.svg, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk/assets/audit-local-pattern.svg in Head code, or change the Public URL, then export again.'
    );
    expect(r.fixes).toEqual([
      { kind: 'site', field: 'headCode' },
      { kind: 'site', field: 'baseUrl' }
    ]);
    expect(r.warnings).toEqual([
      'Addresses in Head code are kept as you typed them. Custom CSS is the only custom code moved under the Public URL’s path.'
    ]);
    expect(r.details).toContain('prerender_path_outside_base');
    expect(r.details).toContain('/assets/audit-local-pattern.svg');
  });

  it('says the address without its query or fragment, read through character references', () => {
    const s = mounted('<meta property="og:image" content="&#x2F;img/share.png?v=2&amp;w=1200#top">');
    const r = explainBuildFailure(s, kit('/img/share.png', '/walk/'));
    expect(r.message).toContain('Head code links to /img/share.png, which');
    expect(r.message).toContain('Change it to /walk/img/share.png in Head code');
  });

  it('reads a social image named by name as well as by property, and an address resolved through ..', () => {
    expect(explainBuildFailure(mounted('<meta name="twitter:image" content="/img/card.png">'), kit('/img/card.png')).message).toContain(
      'Head code links to /img/card.png,'
    );
    expect(explainBuildFailure(mounted('<link rel="icon" href=" /assets/../icon.svg ">'), kit('/icon.svg')).message).toContain(
      'Head code links to /icon.svg, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk/icon.svg in Head code'
    );
    // Suggested as it resolves: /walk/../icon.svg would be outside the website again.
    expect(explainBuildFailure(mounted('<link rel="icon" href="/../icon.svg">'), kit('/icon.svg')).message).toContain(
      'Change it to /walk/icon.svg in Head code'
    );
  });

  it('splits a srcset only where the crawler does, keeping a comma inside an address', () => {
    const s = mounted('<link rel="preload" as="image" imagesrcset="/x.png 1x" href="/y.png" srcset="/a,b.png 1x, /c.png 2x">');
    expect(explainBuildFailure(s, kit('/a,b.png')).message).toContain('Head code links to /a,b.png,');
    expect(explainBuildFailure(s, kit('/c.png')).message).toContain('Head code links to /c.png,');
  });

  it('names a property when a <meta> has no name, and a name ahead of a property', () => {
    expect(
      explainBuildFailure(mounted('<meta name="description" property="og:image" content="/img/x.png">'), kit('/img/x.png')).fixes
    ).toEqual([{ kind: 'site', field: 'baseUrl' }]);
  });

  it('leaves out a credential in the address’s query, in the alert and in the report', () => {
    const r = explainBuildFailure(mounted('<link rel="stylesheet" href="/css/fonts.css?token=s3cr3tvalue123">'), kit('/css/fonts.css'));
    expect(r.fixes?.[0]).toEqual({ kind: 'site', field: 'headCode' });
    expect(r.message).not.toContain('s3cr3tvalue123');
    expect(r.details).not.toContain('s3cr3tvalue123');
  });

  it('never says the address as typed, which can carry a credential', () => {
    const traversed = explainBuildFailure(mounted('<link rel="icon" href="/sk-fakeSecret123456/../icon.svg">'), kit('/icon.svg'));
    expect(traversed.fixes?.[0]).toEqual({ kind: 'site', field: 'headCode' });
    expect(traversed.message + traversed.details).not.toContain('fakeSecret');
    // A redirect's location reaches the refusal whole, query and fragment too.
    const redirected = explainBuildFailure(mounted(), kit('/icon.svg?token=?fakeSecret#access_token=fakeSecret', '/walk/'));
    expect(redirected.message).toBe(
      'A link on /walk/ goes to /icon.svg, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk/icon.svg, or change the Public URL, then export again.'
    );
  });

  it('suggests an address that stays inside the website, escaped dot segments and all', () => {
    // SvelteKit names /%252E%252E/ as /%2E%2E/: a folder of that name, not a step out, spelled as it was.
    expect(explainBuildFailure(mounted(), kit('/%2E%2E/icon.svg')).message).toContain('Change it to /walk/%252E%252E/icon.svg,');
    expect(explainBuildFailure(mounted(), kit('/a/../../icon.svg')).message).toContain('Change it to /walk/icon.svg,');
    expect(explainBuildFailure(mounted(), kit('/files/a%2Fb.pdf')).message).toContain('Change it to /walk/files/a%2Fb.pdf,');
    expect(explainBuildFailure(mounted(), kit('/img/a%20b.svg')).message).toContain(
      'goes to /img/a%20b.svg, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk/img/a%2520b.svg,'
    );
    expect(explainBuildFailure(mounted(), kit('//cdn/icon.svg')).message).toContain(
      'goes to //cdn/icon.svg, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk//cdn/icon.svg,'
    );
  });

  it('finds an address among a srcset’s candidates, spelled with escapes', () => {
    const s = mounted(
      '<link rel="preload" as="image" imagesrcset="/a.png 1x" href="/x.png" srcset="/small.png 480w, /big%20one.png 1200w">'
    );
    expect(explainBuildFailure(s, kit('/big one.png')).message).toContain('Head code links to /big one.png, which');
    expect(explainBuildFailure(s, kit('/big one.png')).message).toContain('Change it to /walk/big%20one.png in Head code');
  });

  it('does not blame Head code for an address its crawler does not follow there', () => {
    const s = mounted(
      '<link rel="external" href="/assets/a.svg"><meta name="description" content="/assets/a.svg"><!-- <link href="/assets/a.svg"> -->'
    );
    const r = explainBuildFailure(s, kit('/assets/a.svg', '/walk/about/'));
    expect(r.message).toBe(
      'A link on /walk/about/ goes to /assets/a.svg, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk/assets/a.svg, or change the Public URL, then export again.'
    );
    expect(r.fixes).toEqual([{ kind: 'site', field: 'baseUrl' }]);
  });

  it('does not take a script’s contents or a style’s for links of the page', () => {
    const s = mounted(
      '<style>/* <link href="/assets/a.svg"> */</style><script>const tag = \'<link rel="preload" href="/assets/a.svg">\';</script>'
    );
    expect(explainBuildFailure(s, kit('/assets/a.svg', '/walk/')).fixes).toEqual([{ kind: 'site', field: 'baseUrl' }]);
  });

  it('spells an address SvelteKit decoded as an address again, a backtick in it and all', () => {
    const r = explainBuildFailure(mounted(), kit('/files/a`b c.pdf', '/walk/', 'fetched'));
    expect(r.message).toBe(
      'A request from /walk/ goes to /files/a`b c.pdf, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk/files/a%60b%20c.pdf, or change the Public URL, then export again.'
    );
  });

  it('reads SvelteKit’s skipping of scripts as it does, to the first closing tag that starts the same', () => {
    const s = mounted('<script>const t = "</scriptx><link href=/assets/a.svg>";</script>');
    expect(explainBuildFailure(s, kit('/assets/a.svg')).fixes?.[0]).toEqual({ kind: 'site', field: 'headCode' });
  });

  it('reads markup and build output that once took a pattern exponential time, at once', () => {
    const tag = `<link title="<script >" ${Array.from({ length: 40 }, (_, i) => `a${i}=/x/y`).join(' ')} href="/assets/a.svg"`;
    const noisy = { error: 'Prerendering failed', logs: [`\`${'`a` (linked from `'.repeat(400)}`] };
    const started = Date.now();
    explainBuildFailure(mounted(tag), kit('/assets/a.svg'));
    explainBuildFailure(mounted(), noisy);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('takes no other mention of base for the refusal', () => {
    const r = explainBuildFailure(mounted(), { error: 'Error: `config` does not begin with `base`', logs: [] });
    expect(r.fixes).toBeUndefined();
    expect(r.message).toBe('The production build failed.');
  });

  it('names the address and the mount when nothing says which page linked it', () => {
    const r = explainBuildFailure(mounted(), kit('/files/brochure.pdf'));
    expect(r.message).toBe(
      'A link goes to /files/brochure.pdf, which is outside the website’s address /walk/, so the website cannot be built. Change it to /walk/files/brochure.pdf, or change the Public URL, then export again.'
    );
    expect(r.fixes).toEqual([{ kind: 'site', field: 'baseUrl' }]);
  });

  it('leaves a site at the root of its domain to the general explanation', () => {
    const s = createStarterState('business', 'Studio', false);
    s.site.baseUrl = 'https://ochre-walk.example/';
    expect(explainBuildFailure(s, kit('/assets/a.svg', '/')).fixes).toBeUndefined();
  });
});
