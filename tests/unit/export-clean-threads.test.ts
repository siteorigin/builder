// A website's photos, videos and recordings, and its finished build, cleaned of their private metadata off the main
// process (#4284, export.ts and export-clean.ts): on real task threads (run from source, as
// tests/unit/thread-worker.test.ts runs them) with byte for byte what the main process makes and the same findings; a
// page or script with nothing inline never sent to a thread; a few files at once, findings still in list order; the main
// process taking over a file whose thread failed after its bytes moved, inspecting it once; a Node.js server's build
// getting no cleaned bytes back; and the helpers that bound the work (file-work.ts).
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { createStarterState } from '@catalogue/starters';
import type { AssetRecord, ProjectState } from '@shared/types';
import {
  cleanBuiltSite,
  cleanOnMainProcess,
  cleanWebsiteMedia,
  cleanWebsitePhotos,
  setExportCleanRunner,
  variantCredits,
  type ExportCleanRunner
} from '../../src/main/export';
import { exportCleanWork, type ExportCleanOutput } from '../../src/main/export-clean';
import { createAllowance, eachSettled } from '../../src/main/file-work';
import { cleanPhoto } from '../../src/main/project/photo-metadata';
import { createThreadPool, spawnThread, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';
import type exportClean from '../../src/main/thread-tasks/export-clean';
import { phoneClip } from './fixtures/media';
import { cameraExif, chunk, EOI, geotaggedJpeg, IDAT, IEND, IHDR, IMAGE_DATA, JFIF, PNG_SIG, SOI } from './fixtures/photos';

const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');

const dirs: string[] = [];
let pool: ThreadPool | null = null;
afterEach(() => {
  setExportCleanRunner(null);
  pool?.stop();
  pool = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = () => {
  const d = mkdtempSync(join(tmpdir(), 'export-clean-threads-'));
  dirs.push(d);
  return d;
};

function site(files: Record<string, string | Buffer>): string {
  const root = temp();
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

/** A copy of `root` to clean a second time. */
function copy(root: string): string {
  const d = temp();
  cpSync(root, d, { recursive: true });
  return d;
}

/** Every file under `root`, by path, with its bytes. */
function filesIn(root: string): Record<string, Buffer> {
  const out: Record<string, Buffer> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path).split('\\').join('/')] = readFileSync(path);
    }
  };
  walk(root);
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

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
  variants: variants.map((f, i) => ({ width: 480 * (i + 1), file: f })),
  createdAt: ''
});
const plainJpeg = () => Buffer.concat([SOI, JFIF, IMAGE_DATA, EOI]);
const cameraPng = () => Buffer.concat([PNG_SIG, IHDR, chunk('eXIf', cameraExif()), IDAT, IEND]);
const inlineJpeg = (b: Buffer) => `data:image/jpeg;base64,${b.toString('base64')}`;
const SECRETS = /GPS|SERIAL|Acme|Springfield|12 Main St|iPhone 15|\+51\.5074/;

/** A staged website: library photos with responsive copies, photos and media outside the library, and a compressed copy. */
function staged(): { root: string; state: ProjectState } {
  const state = createStarterState('blank', 'Test', false);
  const hero = photo('hero', 'Client house', 'static/assets/house-11111111.jpg', [
    'static/assets/house-11111111-480w.jpg',
    'static/assets/house-11111111-960w.jpg'
  ]);
  const plain = photo('plain', 'Logo photo', 'static/assets/logo-22222222.jpg');
  state.assets.assets = { hero, plain };
  const clip = phoneClip().file;
  const root = site({
    [hero.file]: geotaggedJpeg(),
    [hero.variants![0].file]: plainJpeg(),
    [hero.variants![1].file]: plainJpeg(),
    [plain.file]: plainJpeg(),
    'static/og.png': cameraPng(),
    'src/lib/siteorigin/custom/team.jpeg': geotaggedJpeg(false, 1),
    'static/downloads/photo': geotaggedJpeg(),
    'static/broken.jpg': 'not a picture',
    'static/media/tour.mp4': clip,
    'static/media/tour.mp4.gz': gzipSync(clip),
    'static/media/still.mp4': geotaggedJpeg(),
    'static/media/broken.webm': 'not a video'
  });
  return { root, state };
}

/** A finished build: pages and scripts with and without pictures inline, pictures, media, and compressed copies. */
function built(): string {
  const page = `<p>Hi</p><img src="${inlineJpeg(geotaggedJpeg())}">`;
  return site({
    'index.html': page,
    'index.html.br': brotliCompressSync(page),
    'index.html.gz': gzipSync(page),
    'about/index.html': '<p>About us</p>',
    '_app/start.js': 'console.log(1)',
    '_app/inline.js': `const a = "${inlineJpeg(geotaggedJpeg())}";`,
    '_app/fine.css': `.x{background:url(${inlineJpeg(cleanPhoto(geotaggedJpeg())!.data)})}`,
    'unreadable.html': `<img src="data:image/png;base64,${Buffer.from('not a png').toString('base64')}">`,
    'disguised.html': geotaggedJpeg(),
    'assets/pkg.jpg': geotaggedJpeg(),
    'assets/og.png': cameraPng(),
    'assets/broken.png': 'not a png',
    'assets/clip.mp4': phoneClip().file,
    'assets/still.mp4': geotaggedJpeg(),
    'downloads/photo': geotaggedJpeg(),
    'robots.txt': 'User-agent: *'
  });
}

/** Real task threads, from source, as the app's runner: the kind of each file they were given, in the order given. */
function threads(size = 2): string[] {
  const p = createThreadPool(() => spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] }), { size });
  pool = p;
  const given: string[] = [];
  setExportCleanRunner((run) =>
    p.run<typeof exportClean>('export-clean', {
      ...run,
      prepare: async (signal) => {
        const payload = await run.prepare(signal);
        given.push(payload.value.kind);
        return payload;
      }
    })
  );
  return given;
}

/** Everything a staged website's cleaning finds, in the order an export runs it. */
async function cleanStaged(root: string, state: ProjectState) {
  const credits = await variantCredits(root, state);
  return {
    credited: [...credits.keys()].sort(),
    photos: await cleanWebsitePhotos(root, state, credits),
    media: await cleanWebsiteMedia(root, state)
  };
}

/** Everything a build's last pass finds: its failures, and what `inspect` was shown, as the build wrote it. */
async function cleanBuilt(root: string, unrewritten?: string[]) {
  const seen: Array<[string, string]> = [];
  const failed = await cleanBuiltSite(root, (rel, bytes) => seen.push([rel, bytes.toString('latin1')]), unrewritten ? { unrewritten } : {});
  return { failed, seen: seen.sort(([a], [b]) => (a < b ? -1 : 1)) };
}

describe('on real task threads', () => {
  it('cleans a staged website byte for byte as the main process does, with the same findings', async () => {
    const { root, state } = staged();
    const there = copy(root);
    const here = await cleanStaged(root, state);
    const given = threads();
    expect(await cleanStaged(there, state)).toEqual(here);
    expect(filesIn(there)).toEqual(filesIn(root));

    expect(here.credited).toEqual(['static/assets/house-11111111-480w.jpg', 'static/assets/house-11111111-960w.jpg']);
    expect(here.photos).toEqual({
      located: [
        'Client house',
        'src/lib/siteorigin/custom/team.jpeg',
        'static/downloads/photo',
        'static/og.png',
        'static/media/still.mp4'
      ].sort(),
      failed: ['static/broken.jpg']
    });
    expect(here.media.failed).toEqual(['static/media/broken.webm']);
    // Every photo, its credits, and every video went to the threads; the picture under a video's name only as a photo.
    expect(given.filter((k) => k === 'credits')).toHaveLength(1);
    expect(given.filter((k) => k === 'photo')).toHaveLength(9);
    expect(given.filter((k) => k === 'media')).toHaveLength(2);
    const files = filesIn(there);
    for (const f of ['static/assets/house-11111111.jpg', 'static/og.png', 'static/downloads/photo', 'static/media/tour.mp4'])
      expect(files[f].toString('latin1'), f).not.toMatch(SECRETS);
    // The responsive copies were given their original's credits.
    expect(files['static/assets/house-11111111-480w.jpg'].toString('latin1')).toContain('Jane Doe');
    // The compressed copy of the cleaned video was made again from it.
    expect(files['static/media/tour.mp4.gz'].equals(gzipSync(files['static/media/tour.mp4']))).toBe(true);
  });

  it('cleans a build byte for byte as the main process does, sending no page or script with nothing inline', async () => {
    const root = built();
    const there = copy(root);
    const here = await cleanBuilt(root);
    const given = threads();
    expect(await cleanBuilt(there)).toEqual(here);
    expect(filesIn(there)).toEqual(filesIn(root));

    expect(here.failed).toEqual(['assets/broken.png', 'unreadable.html']);
    // Every file read whole was shown as the build wrote it, once.
    expect(here.seen.map(([rel]) => rel)).toEqual([
      '_app/fine.css',
      '_app/inline.js',
      '_app/start.js',
      'about/index.html',
      'assets/broken.png',
      'assets/clip.mp4',
      'assets/og.png',
      'assets/pkg.jpg',
      'assets/still.mp4',
      'disguised.html',
      'downloads/photo',
      'index.html',
      'unreadable.html'
    ]);
    // Pictures, videos, a picture named as a page, and the four files holding something inline; the plain page and
    // script never reached a thread.
    expect(given).toHaveLength(11);
    expect(given.every((k) => k === 'built')).toBe(true);
    const files = filesIn(there);
    for (const f of [
      'index.html',
      '_app/inline.js',
      'disguised.html',
      'assets/pkg.jpg',
      'assets/og.png',
      'assets/clip.mp4',
      'downloads/photo'
    ])
      expect(files[f].toString('latin1'), f).not.toMatch(SECRETS);
    expect(files['index.html.br'].equals(brotliCompressSync(files['index.html']))).toBe(true);
    expect(files['index.html.gz'].equals(gzipSync(files['index.html']))).toBe(true);
  });

  it('lists what a Node.js server’s build would need rewritten, in order, without a cleaned byte coming back', async () => {
    const root = built();
    const before = filesIn(root);
    const here: string[] = [];
    await cleanBuilt(root, here);
    expect(filesIn(root)).toEqual(before);
    const outputs: ExportCleanOutput[] = [];
    const p = createThreadPool(() => spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] }), { size: 2 });
    pool = p;
    setExportCleanRunner(async (run) => {
      const out = await p.run<typeof exportClean>('export-clean', run);
      outputs.push(out);
      return out;
    });
    const there: string[] = [];
    expect((await cleanBuilt(root, there)).failed).toEqual(['assets/broken.png', 'unreadable.html']);
    expect(there).toEqual(here);
    expect([...there].sort()).toEqual(
      [
        '_app/inline.js',
        'assets/clip.mp4',
        'assets/og.png',
        'assets/pkg.jpg',
        'assets/still.mp4',
        'disguised.html',
        'downloads/photo',
        'index.html'
      ].sort()
    );
    expect(outputs.some((o) => o.kind === 'built' && o.rewrites > 0)).toBe(true);
    expect(outputs.every((o) => o.kind === 'built' && o.data === null)).toBe(true);
    expect(filesIn(root)).toEqual(before);
  });
});

/**
 * A runner doing the work in this process, as a thread would: each file's input made (its bytes moved away, as to a
 * thread), then held until `hold` lets it go; how many were in flight at most, and which ended in what order.
 */
function gated(hold: (kind: string, n: number) => Promise<void> = async () => undefined) {
  const seen = { inFlight: 0, most: 0, ended: [] as number[] };
  let n = 0;
  const runner: ExportCleanRunner = async (run) => {
    const mine = n++;
    seen.most = Math.max(seen.most, ++seen.inFlight);
    try {
      const { value, transfer } = await run.prepare(run.signal ?? new AbortController().signal);
      // Moved, as postMessage moves them: nothing of them is left here.
      const moved = structuredClone(value, { transfer: (transfer ?? []).map((v) => v.buffer as ArrayBuffer) });
      await hold(value.kind, mine);
      if (run.signal?.aborted) throw run.signal.reason;
      const out = exportCleanWork(moved).value;
      seen.ended.push(mine);
      return out;
    } finally {
      seen.inFlight--;
    }
  };
  setExportCleanRunner(runner);
  return seen;
}

describe('a few files at once', () => {
  it('keeps a build’s findings in order whatever order the work ends in, a few files at a time', async () => {
    const files: Record<string, string | Buffer> = {};
    for (let i = 0; i < 24; i++) files[`page-${String(i).padStart(2, '0')}.png`] = i % 5 ? cameraPng() : 'not a png';
    const root = site(files);
    // The same folder each time, so the same order of its files: the pictures are clean by the second time, the
    // broken ones as broken.
    const here = await cleanBuilt(root);
    // Each held a little less than the one before, so later files end first.
    const seen = gated((_, n) => new Promise((done) => setTimeout(done, 30 - n)));
    const there = await cleanBuilt(root);
    expect(there.failed).toEqual(here.failed);
    expect([...there.failed].sort()).toEqual(['page-00.png', 'page-05.png', 'page-10.png', 'page-15.png', 'page-20.png']);
    expect(seen.ended).not.toEqual([...seen.ended].sort((a, b) => a - b));
    expect(seen.most).toBeGreaterThan(1);
    expect(seen.most).toBeLessThanOrEqual(8);
  });

  it('has the main process clean a file whose thread failed after its bytes moved, reading it again and inspecting it once', async () => {
    const root = built();
    const here = await cleanBuilt(copy(root));
    let failed = 0;
    setExportCleanRunner(async (run) => {
      const { value, transfer } = await run.prepare(run.signal ?? new AbortController().signal);
      structuredClone(value, { transfer: (transfer ?? []).map((v) => v.buffer as ArrayBuffer) });
      failed++;
      throw new ThreadTaskError('worker-failed', 'The thread ended.');
    });
    const there = await cleanBuilt(root);
    expect(failed).toBe(11);
    expect(there).toEqual(here);
    expect(filesIn(root)['index.html'].toString('latin1')).not.toMatch(SECRETS);
  });

  it('stands by a file’s own failure rather than cleaning it again on the main process', async () => {
    const { root, state } = staged();
    setExportCleanRunner(async () => {
      throw new Error('The disk is full.');
    });
    await expect(cleanWebsitePhotos(root, state, new Map())).rejects.toThrow('The disk is full.');
  });

  it('looks at no more built files and writes none once called off, though their work was under way', async () => {
    const root = site(
      Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`page-${i}.html`, `<img src="${inlineJpeg(geotaggedJpeg())}">`]))
    );
    const before = filesIn(root);
    const abort = new AbortController();
    let release!: () => void;
    const held = new Promise<void>((done) => (release = done));
    const seen = gated(() => held);
    const inspected: string[] = [];
    const cleaning = cleanBuiltSite(root, (rel) => inspected.push(rel), { signal: abort.signal });
    while (seen.inFlight < 6) await new Promise((done) => setTimeout(done, 5));
    abort.abort();
    release();
    await cleaning;
    expect(inspected).toHaveLength(6);
    expect(seen.ended).toEqual([]);
    expect(filesIn(root)).toEqual(before);
  });

  it('cleans one file at a time on the main process where there are no threads', async () => {
    const root = built();
    let inLane = 0;
    let most = 0;
    setExportCleanRunner((run) =>
      cleanOnMainProcess({
        ...run,
        prepare: async (signal) => {
          most = Math.max(most, ++inLane);
          const payload = await run.prepare(signal);
          await new Promise((done) => setTimeout(done, 2));
          inLane--;
          return payload;
        }
      })
    );
    await cleanBuilt(root);
    expect(most).toBe(1);
  });
});

describe('eachSettled', () => {
  const tick = (ms: number) => new Promise((done) => setTimeout(done, ms));

  it('answers in order, at most `window` at once', async () => {
    let inFlight = 0;
    let most = 0;
    const out = await eachSettled([5, 1, 4, 2, 3], 2, async (n) => {
      most = Math.max(most, ++inFlight);
      await tick(n * 3);
      inFlight--;
      return n * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
  });

  it('fails with the first failure in order, once the work it started has ended, starting nothing more', async () => {
    const ended: number[] = [];
    const started: number[] = [];
    const run = eachSettled([0, 1, 2, 3, 4, 5], 3, async (n) => {
      started.push(n);
      await tick(n === 0 ? 30 : 1);
      ended.push(n);
      if (n === 0 || n === 1) throw new Error(`failed ${n}`);
      return n;
    });
    await expect(run).rejects.toThrow('failed 0');
    // 0 was still going when 1 failed: it ended before the whole did, and 4 and 5 never started.
    expect(ended).toContain(0);
    expect(started).not.toContain(4);
    expect(started).not.toContain(5);
  });

  it('starts nothing more once called off, and settles only once what it started has ended', async () => {
    const abort = new AbortController();
    const ended: number[] = [];
    const out = await eachSettled(
      [0, 1, 2, 3],
      2,
      async (n) => {
        if (n === 1) abort.abort();
        await tick(10);
        ended.push(n);
        return n;
      },
      abort.signal
    );
    expect(out).toEqual([0, 1, undefined, undefined]);
    expect(ended.sort()).toEqual([0, 1]);
  });
});

describe('createAllowance', () => {
  it('gives bytes out in turn, only while they fit, and a piece larger than the whole alone', async () => {
    const allowance = createAllowance(100);
    const order: string[] = [];
    const a = await allowance.take(60);
    const b = allowance.take(50).then((r) => (order.push('b'), r));
    const c = allowance.take(10).then((r) => (order.push('c'), r));
    await new Promise((done) => setTimeout(done, 5));
    // c fits now, but waits its turn behind b.
    expect(order).toEqual([]);
    expect(allowance.held()).toBe(60);
    a();
    a();
    const [rb, rc] = await Promise.all([b, c]);
    expect(order).toEqual(['b', 'c']);
    expect(allowance.held()).toBe(60);
    const huge = allowance.take(500).then((r) => (order.push('huge'), r));
    await new Promise((done) => setTimeout(done, 5));
    expect(order).toEqual(['b', 'c']);
    rb();
    rc();
    (await huge)();
    expect(order).toEqual(['b', 'c', 'huge']);
    expect(allowance.held()).toBe(0);
  });
});
