/**
 * A theme's sample pictures (#961): the first project a build gives a photo imports it, and the projects after it are
 * given the very bytes that import wrote, from an entry the build keeps for that photo, only while all of it checks.
 * Nothing comes ready-made with the app (#5061).
 *
 * The photos here are small ones made for the test, under Foundation's sample assets: encoding every copy of each of
 * Foundation's full-size photos again for each case cost minutes of CPU on a busy machine, and nothing here depends on
 * their size. Foundation's own photos go through the cache once, cold and warm, in starter-samples-slow.test.ts.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import sharp from 'sharp';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VariantRequest } from '../../src/main/project/media-client';

const worker = vi.hoisted(() => ({ requests: 0, fail: false, failWidth: 0 }));

/** The media worker, run in this process by the code the real worker runs; it counts what it is asked. */
class InlineMediaWorker extends EventEmitter {
  postMessage(m: VariantRequest) {
    worker.requests++;
    // A worker that fails (for every photo, or for those of one width): the client takes it as no copies, as it
    // does a crashed or stalled worker.
    if (worker.fail || (worker.failWidth && m.width === worker.failWidth)) {
      queueMicrotask(() => this.emit('message', { id: m.id, ok: false, error: 'the worker failed' }));
      return;
    }
    void import('../../src/main/project/image-variants')
      .then(({ handleVariantRequest }) => handleVariantRequest(m))
      .then((r) => this.emit('message', r));
  }
  kill() {
    return true;
  }
}

vi.mock('electron', () => ({
  app: { isPackaged: false, getPath: () => tmpdir(), getVersion: () => '0.0.0', getAppPath: () => process.cwd() },
  utilityProcess: { fork: () => new InlineMediaWorker() }
}));

const { buildFolder, importSamples, imageLibrary, sampleKey } = await import('../../src/main/project/starter-samples');
const { importAsset, stopMediaWorker } = await import('../../src/main/project/assets');
const { themeSamples } = await import('@catalogue/starters');

/**
 * The widths of the photos: two of each, so a worker that fails for one width fails for some photos and not others.
 * Each is wider than the smallest copy, so each has copies at a smaller width and its own.
 */
const WIDTHS = [240, 320, 240, 320];
const FAILING_WIDTH = 320;
/** Foundation's first sample assets, one for each photo. */
const ASSETS = themeSamples('foundation').slice(0, WIDTHS.length);
/** Each photo's own file name. */
const fileOf = (i: number) => `photo-${i}.webp`;
/** The photos, as a theme release's media/ folder holds them: WebP, each with pixels of its own. */
const PHOTOS = realpathSync(mkdtempSync(join(tmpdir(), 'so-samples-photos-')));
for (const [i, width] of WIDTHS.entries()) {
  const height = 160;
  const pixels = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 3;
      pixels[at] = ((x * 255) / width + i * 60) & 255;
      pixels[at + 1] = (y * 255) / height;
      pixels[at + 2] = (i * 50 + ((x * y) >> 4)) & 255;
    }
  await sharp(pixels, { raw: { width, height, channels: 3 } })
    .webp()
    .toFile(join(PHOTOS, fileOf(i)));
}
/** The samples to import, their files in `dir` (the photos' own folder by default). */
const samplesIn = (dir = PHOTOS) => ASSETS.map((asset, i) => ({ asset, path: join(dir, fileOf(i)) }));
const SAMPLES = samplesIn();
const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-samples-${name}-`)));
  dirs.push(d);
  return d;
};
let cacheDir = '';
const cache = (build = 'build 1') => ({ dir: cacheDir, build });
/** Every entry the cache holds, by path relative to it: one for each photo, in its build's folder. */
const entries = () =>
  existsSync(cacheDir)
    ? readdirSync(cacheDir, { withFileTypes: true }).flatMap((d) =>
        d.isDirectory() ? readdirSync(join(cacheDir, d.name)).flatMap((n) => (n.endsWith('.bin') ? [join(d.name, n)] : [])) : []
      )
    : [];
/** The entry of one photo, for `build`. */
const entryOf = (i: number, build = 'build 1') =>
  join(buildFolder(cache(build)), `${sampleKey(build, [{ asset: ASSETS[i], bytes: readFileSync(SAMPLES[i].path) }])}.bin`);

/** Every file under `dir`, by path relative to it, with its bytes. */
function files(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const at = join(d, e.name);
      if (e.isDirectory()) walk(at);
      else out[relative(dir, at)] = readFileSync(at).toString('base64');
    }
  };
  walk(dir);
  return out;
}
/** A record with what differs between two imports of the same photo (its ID, the time it was added) left out. */
const stable = ({ id: _id, createdAt: _at, ...rest }: { id: string; createdAt?: string }) => rest;

/** The one entry's parts: its header and its files' bytes. */
function readEntry(at: string) {
  const whole = readFileSync(at);
  const length = whole.readUInt32LE(32);
  return { whole, header: JSON.parse(whole.subarray(36, 36 + length).toString('utf8')), body: whole.subarray(36 + length) };
}
/** Write an entry from a header and body, with a digest that matches it, or with the digest of `old` left on it. */
function writeEntry(at: string, header: unknown, body: Buffer, old?: Buffer) {
  const head = Buffer.from(JSON.stringify(header));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  const rest = Buffer.concat([size, head, body]);
  writeFileSync(at, Buffer.concat([old ? old.subarray(0, 32) : createHash('sha256').update(rest).digest(), rest]));
}
/** Import into a new project, and whether the photos were encoded for it. */
async function encodedFor(c = cache()): Promise<{ dir: string; encoded: boolean }> {
  const dir = temp('project');
  worker.requests = 0;
  await importSamples(dir, SAMPLES, c);
  return { dir, encoded: worker.requests > 0 };
}

beforeEach(() => {
  cacheDir = join(temp('cache'), 'starter-samples');
  worker.requests = 0;
  worker.fail = false;
  worker.failWidth = 0;
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));
afterAll(() => {
  rmSync(PHOTOS, { recursive: true, force: true });
  return stopMediaWorker();
});

describe('a theme’s sample pictures', () => {
  it('are imported by the first project as one by one before, and given to the next as the same bytes, without encoding again', async () => {
    // What importing each photo in turn writes and records, as creation did before.
    const reference = temp('reference');
    const before = [];
    for (const s of SAMPLES) before.push((await importAsset(reference, s.path, [])).record);

    const first = temp('first');
    // Told as the encoding begins, before any photo is written (creation installs the website tools meanwhile), and only
    // then: the next project's photos come from the cache.
    const encoding: number[] = [];
    const made = await importSamples(first, SAMPLES, cache(), () => encoding.push(Object.keys(files(first)).length));
    expect(encoding).toEqual([0]);
    expect(made.map((s) => s.asset.id)).toEqual(ASSETS.map((a) => a.id));
    expect(files(first)).toEqual(files(reference));
    expect(made.map((s) => stable(s.record))).toEqual(before.map(stable));
    expect(made.map((s) => Object.keys(s.record))).toEqual(before.map((r) => Object.keys(r)));
    expect(entries()).toHaveLength(SAMPLES.length);

    worker.requests = 0;
    const second = temp('second');
    const startedAt = Date.now();
    const again = await importSamples(second, SAMPLES, cache(), () => encoding.push(Object.keys(files(second)).length));
    expect(worker.requests).toBe(0);
    expect(encoding).toEqual([0]);
    // The same files, byte for byte, and the same records but for each one's own ID and the time it was added.
    expect(files(second)).toEqual(files(reference));
    expect(again.map((s) => stable(s.record))).toEqual(before.map(stable));
    expect(again.map((s) => Object.keys(s.record))).toEqual(before.map((r) => Object.keys(r)));
    const ids = new Set([...made, ...again].map((s) => s.record.id));
    expect(ids.size).toBe(made.length * 2);
    for (const s of again) expect(Date.parse(s.record.createdAt!)).toBeGreaterThanOrEqual(startedAt);
    // Added one after another, in catalogue order, whichever way they were made: the library lists them so.
    for (const list of [made, again]) {
      const times = list.map((s) => Date.parse(s.record.createdAt!));
      for (let i = 1; i < times.length; i++) expect(times[i]).toBeGreaterThan(times[i - 1]);
    }
  }, 180_000);

  it('flushes all cached pictures together before handing the records to the project', async () => {
    const { dir: first } = await encodedFor();
    const next = temp('next');
    const assets = join(next, 'static', 'assets');
    const open = fsp.open.bind(fsp);
    const flushes: string[][] = [];
    const spy = vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[1] === 'r' && args[0] === assets) {
        flushes.push(readdirSync(assets).sort());
        throw Object.assign(new Error('could not sync photos'), { code: 'EIO' });
      }
      return open(...args);
    }) as typeof fsp.open);
    try {
      const all = readdirSync(join(first, 'static', 'assets')).sort();
      expect(all.length).toBeGreaterThan(SAMPLES.length);
      await expect(importSamples(next, SAMPLES, cache())).rejects.toMatchObject({
        code: 'not-durable',
        dir: assets,
        paths: expect.arrayContaining(all.map((f) => join(assets, f)))
      });
      expect(flushes).toEqual([all]);
      expect(files(next)).toEqual(files(first));
    } finally {
      spy.mockRestore();
    }
  });

  it('stays in the write fence until the original and its copies are all durable', async () => {
    const dir = temp('first');
    const folder = join(dir, 'static', 'assets');
    let fenced = false;
    const open = fsp.open.bind(fsp);
    const flushes: { fenced: boolean; names: string[] }[] = [];
    const spy = vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === folder && args[1] === 'r') {
        flushes.push({ fenced, names: readdirSync(folder).sort() });
        throw Object.assign(new Error('could not sync image'), { code: 'EIO' });
      }
      return open(...args);
    }) as typeof fsp.open);
    try {
      const writing = importAsset(dir, SAMPLES[0].path, [], async (write) => {
        fenced = true;
        try {
          await write();
          return true;
        } finally {
          fenced = false;
        }
      });
      const failure = await writing.catch((e: unknown) => e);
      const names = readdirSync(folder).sort();
      expect(names.length).toBeGreaterThan(1);
      expect(flushes).toEqual([{ fenced: true, names }]);
      expect(failure).toMatchObject({ code: 'not-durable', dir: folder });
      expect((failure as { paths: string[] }).paths.sort()).toEqual(names.map((f) => join(folder, f)));
    } finally {
      spy.mockRestore();
    }
  });

  it('finishes the files already installed if a later copy cannot replace its path', async () => {
    const dir = temp('partial');
    const folder = join(dir, 'static', 'assets');
    const rename = fsp.rename.bind(fsp);
    const open = fsp.open.bind(fsp);
    const events: string[] = [];
    const moved = vi.spyOn(fsp, 'rename').mockImplementation(async (from, to) => {
      if (String(to).startsWith(folder)) {
        if (events.length === 2) {
          events.push('stopped');
          throw Object.assign(new Error('copy refused'), { code: 'EIO' });
        }
        events.push('placed');
      }
      await rename(from, to);
    });
    const flushed = vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
      if (args[0] === folder && args[1] === 'r') events.push('flush');
      return open(...args);
    }) as typeof fsp.open);
    try {
      await expect(importAsset(dir, SAMPLES[0].path, [])).rejects.toThrow('copy refused');
      expect(events).toEqual(['placed', 'placed', 'stopped', 'flush']);
      expect(readdirSync(folder)).toHaveLength(2);
      expect(readdirSync(folder).some((name) => name.endsWith('.tmp'))).toBe(false);
    } finally {
      moved.mockRestore();
      flushed.mockRestore();
    }
  });

  it('import a photo afresh from an entry that does not read back as written, or is another layout, and keep a new one', async () => {
    await importSamples(temp('fill'), SAMPLES, cache());
    const at = entryOf(0);
    const { whole, header, body } = readEntry(at);

    // One byte of one copy changed.
    const damaged = Buffer.from(whole);
    damaged[damaged.length - 10] ^= 0xff;
    writeFileSync(at, damaged);
    expect((await encodedFor()).encoded).toBe(true);
    // Kept again, whole: the next project is given it.
    expect((await encodedFor()).encoded).toBe(false);

    // Cut short.
    writeFileSync(at, whole.subarray(0, whole.length - 100));
    expect((await encodedFor()).encoded).toBe(true);

    // A record's width changed, the files untouched: the entry's digest no longer matches.
    const wider = structuredClone(header);
    wider.samples[0].record.width += 1;
    writeEntry(at, wider, body, whole);
    expect((await encodedFor()).encoded).toBe(true);

    // Another layout, even with a digest that matches it.
    writeEntry(at, { ...header, format: 1 }, body);
    expect((await encodedFor()).encoded).toBe(true);

    // A file named outside the assets folder, in the record and the entry alike, with a digest that matches.
    const escape = structuredClone(header);
    escape.samples[0].files[1].rel = '../escape.webp';
    escape.samples[0].record.variants[0].file = '../escape.webp';
    writeEntry(at, escape, body);
    const escaped = await encodedFor();
    expect(escaped.encoded).toBe(true);
    expect(existsSync(join(escaped.dir, '..', 'escape.webp'))).toBe(false);

    // An original that is not the photo shipped, though its digests say it is what the entry holds.
    const other = structuredClone(header);
    const swapped = Buffer.from(body);
    const f = other.samples[0].files[0];
    swapped[f.offset + 100] ^= 0xff;
    f.sha256 = createHash('sha256')
      .update(swapped.subarray(f.offset, f.offset + f.length))
      .digest('hex');
    other.samples[0].record.hash = f.sha256;
    writeEntry(at, other, swapped);
    expect((await encodedFor()).encoded).toBe(true);

    // Another build reads none of it, and its own entries replace this build's.
    expect((await encodedFor(cache('build 2'))).encoded).toBe(true);
    expect(entries().sort()).toEqual(SAMPLES.map((_, i) => relative(cacheDir, entryOf(i, 'build 2'))).sort());
  }, 300_000);

  it('are named by the photos, the build, the encoder, the platform and their order', () => {
    const sources = SAMPLES.map(({ asset, path }) => ({ asset, bytes: readFileSync(path) }));
    const changed = sources.map((s, i) => (i === 3 ? { ...s, bytes: Buffer.concat([s.bytes, Buffer.from([0])]) } : s));
    expect(sampleKey('b', changed)).not.toBe(sampleKey('b', sources));
    expect(sampleKey('b', sources)).not.toBe(sampleKey('c', sources));
    expect(sampleKey('b', sources, '0.34.1')).not.toBe(sampleKey('b', sources, '0.34.2'));
    expect(sampleKey('b', [...sources].reverse())).not.toBe(sampleKey('b', sources));
    // The encoder is the image library the app runs, read from its own package.
    expect(imageLibrary()).toBe(JSON.parse(readFileSync(join(process.cwd(), 'node_modules', 'sharp', 'package.json'), 'utf8')).version);
  });

  it('keep nothing from an import missing copies (a worker that failed, for all or one), and work with no cache at all', async () => {
    worker.fail = true;
    const made = await importSamples(temp('failed'), SAMPLES, cache());
    expect(made).toHaveLength(ASSETS.length);
    expect(made.every((s) => !s.record.variants?.length)).toBe(true);
    expect(entries()).toEqual([]);
    worker.fail = false;
    // The worker fails for the photos of one width only: the others' copies are made and kept, theirs are not.
    worker.failWidth = FAILING_WIDTH;
    const some = await importSamples(temp('some'), SAMPLES, cache());
    expect(some.some((s) => s.record.variants?.length)).toBe(true);
    expect(some.some((s) => !s.record.variants?.length)).toBe(true);
    expect(entries().length).toBeGreaterThan(0);
    expect(entries().length).toBeLessThan(SAMPLES.length);
    worker.failWidth = 0;
    // The next project encodes only those, and keeps them.
    worker.requests = 0;
    await importSamples(temp('rest'), SAMPLES, cache());
    expect(worker.requests).toBeGreaterThan(0);
    expect(entries()).toHaveLength(SAMPLES.length);
    rmSync(cacheDir, { recursive: true, force: true });
    worker.requests = 0;
    const plain = await importSamples(temp('plain'), SAMPLES, null);
    expect(plain).toHaveLength(ASSETS.length);
    expect(worker.requests).toBeGreaterThan(0);
    expect(entries()).toEqual([]);
  }, 180_000);

  it('take the photos shipped: one missing is left out, one unreadable stops the creation as before', async () => {
    await importSamples(temp('fill'), SAMPLES, cache());
    const fewer = temp('assets');
    for (const [i, s] of SAMPLES.entries()) if (i > 0) copyFileSync(s.path, join(fewer, fileOf(i)));
    worker.requests = 0;
    const made = await importSamples(temp('fewer'), samplesIn(fewer), cache());
    expect(made.map((s) => s.asset.id)).toEqual(ASSETS.slice(1).map((a) => a.id));
    // The same photos wherever they are: each is given from its own entry.
    expect(worker.requests).toBe(0);
    // One there that cannot be read is refused by the importer, as it was, never quietly left out.
    if (process.platform !== 'win32' && process.getuid?.() !== 0) {
      const locked = join(fewer, fileOf(1));
      chmodSync(locked, 0o000);
      try {
        await expect(importSamples(temp('locked'), samplesIn(fewer), cache())).rejects.toThrow();
      } finally {
        chmodSync(locked, 0o644);
      }
    }
  }, 180_000);

  it('take something at the entry’s place that is not a file (a FIFO) as no entry, without waiting on it', async () => {
    if (process.platform === 'win32') return;
    await importSamples(temp('fill'), SAMPLES, cache());
    rmSync(entryOf(0));
    execFileSync('mkfifo', [entryOf(0)]);
    expect((await encodedFor()).encoded).toBe(true);
  }, 180_000);

  it('never read or clear a cache folder that is a link to somewhere else, and clear only the cache’s own files', async () => {
    const elsewhere = temp('elsewhere');
    writeFileSync(join(elsewhere, 'keep.bin'), 'not ours');
    writeFileSync(join(elsewhere, `${'a'.repeat(64)}.bin`), 'looks like ours');
    symlinkSync(elsewhere, cacheDir);
    await importSamples(temp('linked'), SAMPLES, cache());
    expect(readdirSync(elsewhere).sort()).toEqual([`${'a'.repeat(64)}.bin`, 'keep.bin']);
    rmSync(cacheDir);
    // In its own folder, the cache leaves alone what it did not write: a file of someone else's beside the entries, or
    // in an old build's folder (which then stays, holding only that), and a build's folder that is a link elsewhere.
    await importSamples(temp('own'), SAMPLES, cache('old build'));
    const old = buildFolder(cache('old build'));
    writeFileSync(join(cacheDir, 'notes.txt'), 'someone’s');
    writeFileSync(join(old, 'mine.txt'), 'someone’s');
    // An entry of the cache's earlier layout, kept in the cache folder itself, goes.
    writeFileSync(join(cacheDir, `${'b'.repeat(64)}.bin`), 'an old entry');
    const linked = join(cacheDir, 'c'.repeat(16));
    symlinkSync(elsewhere, linked);
    await importSamples(temp('own2'), SAMPLES, cache('new build'));
    const current = relative(cacheDir, buildFolder(cache('new build')));
    expect(readdirSync(cacheDir).sort()).toEqual([current, relative(cacheDir, old), 'c'.repeat(16), 'notes.txt'].sort());
    expect(readdirSync(old)).toEqual(['mine.txt']);
    expect(readdirSync(elsewhere).sort()).toEqual([`${'a'.repeat(64)}.bin`, 'keep.bin']);
    expect(entries().filter((e) => e.startsWith(current))).toHaveLength(SAMPLES.length);
  }, 240_000);
});

describe('the sample pictures of a theme the app does not come with (#5061)', () => {
  /** What importing each of these photos in turn writes and records, as creation did before any cache. */
  async function referenceFor(samples: typeof SAMPLES) {
    const dir = temp('reference');
    const records = [];
    for (const s of samples) records.push((await importAsset(dir, s.path, [])).record);
    return { files: files(dir), records };
  }
  /** What the worker is asked to import these photos with nothing kept. */
  async function requestsFor(samples: typeof SAMPLES) {
    worker.requests = 0;
    await importSamples(temp('cold'), samples, null);
    return worker.requests;
  }

  it('are encoded once each, whatever kit takes them: a second project encodes only the photos no project had', async () => {
    const kit = [SAMPLES[0], SAMPLES[1], SAMPLES[2]];
    const other = [SAMPLES[2], SAMPLES[1], SAMPLES[3]];
    await importSamples(temp('first-kit'), kit, cache());
    expect(entries()).toHaveLength(3);
    // Another kit of the same theme, sharing two photos: those are copied, and the new one alone is encoded.
    const reference = await referenceFor(other);
    const expected = await requestsFor([SAMPLES[3]]);
    expect(expected).toBeGreaterThan(0);
    const project = temp('second-kit');
    worker.requests = 0;
    const encoding: number[] = [];
    const made = await importSamples(project, other, cache(), () => encoding.push(1));
    expect(worker.requests).toBe(expected);
    expect(encoding).toEqual([1]);
    // The same files, byte for byte, and the same records but for each one's own ID and the time it was added, in
    // catalogue order, whichever way each was made.
    expect(made.map((s) => s.asset.id)).toEqual(other.map((s) => s.asset.id));
    expect(files(project)).toEqual(reference.files);
    expect(made.map((s) => stable(s.record))).toEqual(reference.records.map(stable));
    expect(made.map((s) => Object.keys(s.record))).toEqual(reference.records.map((r) => Object.keys(r)));
    const at = made.map((s) => Date.parse(s.record.createdAt!));
    expect(at.every((t, i) => i === 0 || t > at[i - 1])).toBe(true);
    expect(entries()).toHaveLength(4);
    // A third, of any of those photos in any order, encodes nothing.
    worker.requests = 0;
    const third = await importSamples(temp('third-kit'), [SAMPLES[3], SAMPLES[0]], cache(), () => encoding.push(1));
    expect(worker.requests).toBe(0);
    expect(encoding).toEqual([1]);
    expect(third.map((s) => s.asset.id)).toEqual([ASSETS[3].id, ASSETS[0].id]);
  }, 240_000);

  it('give one photo listed twice from its entries, writing its files once, and encode nothing', async () => {
    const twice = [SAMPLES[0], { ...SAMPLES[0], asset: { ...SAMPLES[0].asset, id: 'a-twice' } }];
    const reference = await referenceFor(twice);
    // Each kept apart, as two kits of a theme naming the same photo would keep them.
    await importSamples(temp('fill-one'), [twice[0]], cache());
    await importSamples(temp('fill-two'), [twice[1]], cache());
    expect(entries()).toHaveLength(2);
    const project = temp('twice');
    worker.requests = 0;
    const made = await importSamples(project, twice, cache());
    expect(worker.requests).toBe(0);
    expect(made.map((s) => s.asset.id)).toEqual([ASSETS[0].id, 'a-twice']);
    expect(files(project)).toEqual(reference.files);
    expect(made.map((s) => stable(s.record))).toEqual(reference.records.map(stable));
  }, 120_000);

  it('refuse a photo that is no longer the file its theme was checked with as it loaded', async () => {
    const changed = temp('changed');
    copyFileSync(SAMPLES[1].path, join(changed, fileOf(1)));
    const checked = createHash('sha256').update(readFileSync(SAMPLES[1].path)).digest('hex');
    const sample = { asset: ASSETS[1], path: join(changed, fileOf(1)), sha256: checked };
    // As checked, with or without a cache.
    expect(await importSamples(temp('as-checked'), [sample], null)).toHaveLength(1);
    writeFileSync(sample.path, Buffer.concat([readFileSync(SAMPLES[1].path), Buffer.from([0])]));
    for (const c of [cache(), null]) {
      worker.requests = 0;
      const project = temp('swapped');
      await expect(importSamples(project, [sample], c)).rejects.toThrow(/changed after its theme was loaded/);
      expect(worker.requests).toBe(0);
    }
    expect(entries()).toEqual([]);
  }, 120_000);
});
