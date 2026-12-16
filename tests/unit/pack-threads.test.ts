/**
 * Theme releases checked on the app's task threads (#4289): pack.json read, its shape counted, parsed, and checked
 * against its schema and signature, and every listed file sized and hashed, off the main process's event loop. A
 * release loads exactly as checking it in this thread loads it, and is refused for the same first problem as checking
 * each file in turn; the threads end once a scan is over; and a scan stops when the threads have stopped.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cpSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { PackManifest } from '@catalogue/pack';
import { LIMITS, loadPackDir, scanPacks, usePackThreads, type PackRoot, type PackThreads } from '../../src/main/packs/loader';
import { checkPackFiles, jsonShapeProblem, type FilesInput } from '../../src/main/packs/verify';
import { PACK_SIGNATURE, newPackKeyPair, signPackManifest, trustPackKeyForTests } from '../../src/main/packs/signing';
import { createThreadPool, spawnThread, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';
import packFiles from '../../src/main/thread-tasks/pack-files';
import packManifest from '../../src/main/thread-tasks/pack-manifest';
import { LOCKED_RELEASES } from '../../scripts/packs/locked-releases';
import { ROOT } from './fixtures/packs';

const FIXTURE = resolve('tests/unit/fixtures/thread-pack-worker.ts');

const dirs: string[] = [];
const pools: ThreadPool[] = [];
afterEach(() => {
  usePackThreads(null);
  pools.splice(0).forEach((p) => p.stop());
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'so-pack-threads-'));
  dirs.push(d);
  return d;
};

/** A copy of the committed Foundation release in a folder of its own, and the root it is under. */
function foundationCopy(): { root: string; dir: string } {
  const root = tmp();
  const r = LOCKED_RELEASES.find((x) => x.id === 'foundation')!;
  cpSync(join(ROOT, r.dir, 'foundation'), join(root, 'foundation'), { recursive: true });
  return { root, dir: join(root, 'foundation') };
}

const bundled = (dir: string): PackRoot => ({ dir, source: 'bundled' });
const manifestOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'pack.json'), 'utf8')) as PackManifest;
const listedOf = (dir: string) => Object.keys(manifestOf(dir).files);
function edit(dir: string, change: (m: PackManifest) => void) {
  const m = manifestOf(dir);
  change(m);
  writeFileSync(join(dir, 'pack.json'), JSON.stringify(m));
}
/** Change a listed file's last byte, keeping its size: only its hash can tell. */
function damage(dir: string, rel: string) {
  const b = readFileSync(join(dir, rel));
  b[b.length - 1] ^= 0xff;
  writeFileSync(join(dir, rel), b);
}

/**
 * Task threads run from source with the pack tasks, as the app's are, three of them; with how many have started and
 * how many have ended, and the tasks they were sent.
 */
function realThreads() {
  const seen = { started: 0, ended: 0, tasks: new Set<string>() };
  const pool = createThreadPool(
    () => {
      seen.started++;
      const t = spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'], env: { TSX_TSCONFIG_PATH: resolve('tsconfig.base.json') } });
      t.on('exit', () => void seen.ended++);
      const post = t.postMessage.bind(t);
      t.postMessage = (request, transfer) => (seen.tasks.add(request.task), post(request, transfer));
      return t;
    },
    { size: 3 }
  );
  pools.push(pool);
  usePackThreads({ run: pool.run, trim: pool.trim });
  return seen;
}

/** Load `dir` checked in this thread, then on task threads (`threads`), and give both. */
async function bothWays(dir: string, root: PackRoot, threads: () => void) {
  usePackThreads(null);
  const here = await loadPackDir(dir, root).catch((e: Error) => e);
  threads();
  const there = await loadPackDir(dir, root).catch((e: Error) => e);
  return { here, there };
}

describe('checking a release on real task threads', () => {
  it('loads Foundation exactly as checking it in this thread does, and ends the threads once the scan is over', async () => {
    const { root, dir } = foundationCopy();
    let seen!: ReturnType<typeof realThreads>;
    const { here, there } = await bothWays(dir, bundled(root), () => (seen = realThreads()));
    expect(here).not.toBeInstanceOf(Error);
    expect(there).toEqual(here);
    expect(seen.started).toBeGreaterThan(1);
    expect(seen.started).toBe(2);
    expect([...seen.tasks].sort()).toEqual(['pack-files', 'pack-manifest']);

    const [found] = await scanPacks([bundled(root)]);
    expect(found.loaded).toEqual(here);
    // The scan is over: its threads end without waiting out their idle time.
    await vi.waitFor(() => expect(seen.ended).toBe(seen.started), { timeout: 10_000 });
  }, 60_000);

  it('checks a signature over pack.json’s bytes as read, and refuses them changed by a space alone', async () => {
    const { root, dir } = foundationCopy();
    const keys = newPackKeyPair();
    writeFileSync(join(dir, PACK_SIGNATURE), signPackManifest(readFileSync(join(dir, 'pack.json')), keys.privateKey, 'pack-threads-key'));
    const untrust = trustPackKeyForTests('pack-threads-key', keys.publicKey);
    try {
      realThreads();
      const user: PackRoot = { dir: root, source: 'user' };
      const { pack } = await loadPackDir(dir, user);
      expect(pack.signed).toBe(true);
      // The same JSON, but not the bytes that were signed.
      writeFileSync(join(dir, 'pack.json'), Buffer.concat([readFileSync(join(dir, 'pack.json')), Buffer.from(' ')]));
      await expect(loadPackDir(dir, user)).rejects.toThrow(/pack.sig does not match the pack/);
    } finally {
      untrust();
    }
  }, 60_000);

  it('refuses a damaged file, and a pack.json too large to parse, as checking in this thread does, and goes on', async () => {
    const { root, dir } = foundationCopy();
    const listed = listedOf(dir);
    damage(dir, listed[200]);
    const damaged = await bothWays(dir, bundled(root), realThreads);
    expect(damaged.here).toBeInstanceOf(Error);
    expect((damaged.there as Error).message).toBe((damaged.here as Error).message);
    expect((damaged.there as Error).message).toContain(`${listed[200]} does not match the hash the pack lists`);

    // More values than a release may hold, refused before they are parsed.
    const raw = readFileSync(join(dir, 'pack.json'));
    writeFileSync(join(dir, 'pack.json'), `[${'{},'.repeat(LIMITS.manifestMarks)}{}]`);
    await expect(loadPackDir(dir, bundled(root))).rejects.toThrow(/pack.json holds more than 500,000 values/);
    writeFileSync(join(dir, 'pack.json'), raw);
    damage(dir, listed[200]);
    await expect(loadPackDir(dir, bundled(root))).resolves.toMatchObject({ pack: { id: 'foundation' } });
  }, 60_000);
});

/**
 * Pack tasks run in this thread, as threads would run them, with the files batches recorded as they are asked for,
 * held back while `opts.hold` says, and told to `opts.answered` once they have answered. With `opts.pass`, every file
 * batch passes unchecked.
 */
function controlled(
  opts: { hold?: (batch: number) => Promise<void> | undefined; answered?: (batch: number) => void; pass?: boolean } = {}
) {
  const batches: string[][] = [];
  const run = (async (task: string, { prepare }: Parameters<ThreadPool['run']>[1]) => {
    const { value } = await prepare(new AbortController().signal);
    if (task === 'pack-manifest') return (await packManifest(value as never)).value;
    const i = batches.push((value as FilesInput).files.map((f) => f.rel)) - 1;
    await opts.hold?.(i);
    const out = opts.pass ? { reads: 0, hashed: 0, hashedBytes: 0 } : (await packFiles(value as never)).value;
    opts.answered?.(i);
    return out;
  }) as ThreadPool['run'];
  usePackThreads({ run, trim: vi.fn() } satisfies PackThreads);
  return { batches };
}

/** A promise and the means to settle it from outside. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => (resolve = res));
  return { promise, resolve };
}

describe('the first problem, in the manifest’s order', () => {
  it('checks Foundation in parallel with two workers and stops as soon as either reports a problem', async () => {
    const { root, dir } = foundationCopy();
    const listed = listedOf(dir);
    damage(dir, listed[1]);
    rmSync(join(dir, listed[100]));
    const release = deferred();
    const second = deferred();
    const { batches } = controlled({
      hold: (i) => (i === 1 ? undefined : release.promise),
      answered: (i) => {
        if (i === 1) second.resolve();
      }
    });
    const outcome = loadPackDir(dir, bundled(root)).then(
      () => null,
      (e: Error) => e
    );
    await second.promise;
    release.resolve();
    expect((await outcome)?.message).toContain(listed[1] + ' does not match the hash the pack lists');
    expect(batches).toEqual([listed.slice(0, 64), listed.slice(64, 128)]);
  });

  it('lets a damaged file in an early batch decide over a later batch that fails first, and starts no batch after it', async () => {
    const { root, dir } = foundationCopy();
    const listed = listedOf(dir);
    // Make this a many-batch release. Only later listings grow. All three initial
    // batches still read the real files and fail in exactly the same positions.
    edit(dir, (m) => {
      const later = listed
        .slice(192)
        .filter((name) => name.startsWith('previews/'))
        .slice(0, 48);
      expect(later).toHaveLength(48);
      for (const name of later) m.files[name].size = LIMITS.previewBytes;
    });
    damage(dir, listed[1]);
    // In the second batch, which answers while the first and third are held back.
    rmSync(join(dir, listed[100]));
    const release = deferred();
    const second = deferred();
    const { batches } = controlled({
      hold: (i) => (i === 1 ? undefined : release.promise),
      answered: (i) => i === 1 && second.resolve()
    });
    const outcome = loadPackDir(dir, bundled(root)).then(
      () => null,
      (e: Error) => e
    );
    await second.promise;
    release.resolve();
    expect((await outcome)?.message).toContain(`${listed[1]} does not match the hash the pack lists`);
    // Three batches of 64 run at once; once the second has failed, no batch after the third starts.
    expect(batches).toEqual([listed.slice(0, 64), listed.slice(64, 128), listed.slice(128, 192)]);
  });

  it('gives the first file of a few checked at once that fails, whichever fails first', async () => {
    const { dir } = foundationCopy();
    const listed = listedOf(dir);
    const m = manifestOf(dir);
    damage(dir, listed[0]);
    // Missing, so it fails at once, while the damaged file before it is still being read and hashed.
    rmSync(join(dir, listed[1]));
    const files = listed.slice(0, 4).map((rel) => ({ rel, size: m.files[rel].size, sha256: m.files[rel].sha256 }));
    const { failure } = await checkPackFiles({ dir, files });
    expect(failure).toEqual({ at: 0, refusal: expect.stringContaining(`${listed[0]} does not match the hash the pack lists`) });
  });

  it('puts no more than 4 MB of listed files in one batch', async () => {
    const { root, dir } = foundationCopy();
    // The fonts listed first, the files a pack may list largest (a release lists its covers before them).
    edit(dir, (m) => {
      const first = (f: string) => (f.startsWith('fonts/') ? 0 : 1);
      m.files = Object.fromEntries(Object.entries(m.files).sort(([a], [b]) => first(a) - first(b)));
    });
    const listed = listedOf(dir);
    expect(listed.slice(0, 3).every((f) => f.startsWith('fonts/'))).toBe(true);
    edit(dir, (m) => {
      m.files[listed[0]].size = 3 * 1024 * 1024;
      m.files[listed[1]].size = 1024 * 1024;
      m.files[listed[2]].size = 1;
    });
    const { batches } = controlled({ pass: true });
    await expect(loadPackDir(dir, bundled(root))).resolves.toMatchObject({ pack: { id: 'foundation' } });
    expect(batches.slice(0, 2)).toEqual([listed.slice(0, 2), listed.slice(2, 66)]);
  });

  it('stops at the first file listed too large, after checking the files before it, which decide when one fails', async () => {
    const { root, dir } = foundationCopy();
    const listed = listedOf(dir);
    edit(dir, (m) => (m.files[listed[5]].size = LIMITS.fontBytes + 1));
    const { batches } = controlled();
    await expect(loadPackDir(dir, bundled(root))).rejects.toThrow(`${listed[5]} is larger than`);
    expect(batches.flat()).toEqual(listed.slice(0, 5));

    damage(dir, listed[3]);
    await expect(loadPackDir(dir, bundled(root))).rejects.toThrow(`${listed[3]} does not match the hash the pack lists`);
  });

  it('counts pack.json’s own bytes toward the pack’s size, and reads no file past the one that goes over', async () => {
    const { root, dir } = foundationCopy();
    const listed = listedOf(dir);
    const m = manifestOf(dir);
    const limit = LIMITS.packBytes;
    // Room for pack.json and the first ten files, exactly.
    LIMITS.packBytes = statSync(join(dir, 'pack.json')).size + listed.slice(0, 10).reduce((n, f) => n + m.files[f].size, 0);
    try {
      const { batches } = controlled();
      await expect(loadPackDir(dir, bundled(root))).rejects.toThrow(/The pack is larger than/);
      expect(batches.flat()).toEqual(listed.slice(0, 10));
    } finally {
      LIMITS.packBytes = limit;
    }
  });
});

describe('a scan and the threads it runs on', () => {
  it('stops when the threads have stopped, rather than refusing every release left, and ends them either way', async () => {
    const first = foundationCopy();
    const second = foundationCopy();
    const trim = vi.fn();
    const run = vi.fn(() => Promise.reject(new ThreadTaskError('stopped', 'The task threads have stopped.')));
    usePackThreads({ run: run as unknown as ThreadPool['run'], trim });
    await expect(scanPacks([bundled(first.root), bundled(second.root)])).rejects.toMatchObject({ code: 'stopped' });
    expect(run).toHaveBeenCalledTimes(1);
    expect(trim).toHaveBeenCalledTimes(1);
  });

  it('refuses only the release a thread failed on, and goes on to load the next', async () => {
    const first = foundationCopy();
    const second = foundationCopy();
    const run = (async (task, opts) => {
      const input = (await opts.prepare(new AbortController().signal)).value as { dir: string };
      if (task === 'pack-manifest' && input.dir === first.dir)
        throw new ThreadTaskError('worker-failed', 'The thread running pack-manifest failed.');
      return (task === 'pack-manifest' ? await packManifest(input as never) : await packFiles(input as never)).value;
    }) as ThreadPool['run'];
    usePackThreads({ run, trim: vi.fn() });
    const found = await scanPacks([bundled(first.root), bundled(second.root)]);
    expect(found.map((f) => [f.dir, f.loaded?.pack.id ?? f.refusal])).toEqual([
      [first.dir, 'It could not be read: The thread running pack-manifest failed.'],
      [second.dir, 'foundation']
    ]);
  });
});

describe('pack.json’s shape, counted before it is parsed', () => {
  it('counts the brackets, commas and colons outside strings, a string’s escaped quote included', () => {
    const json = new TextEncoder().encode('{"a":"{[,:\\"{[ é","b":[1,2]}');
    expect(jsonShapeProblem(json, { depth: 2, marks: 6 })).toBeNull();
    expect(jsonShapeProblem(json, { depth: 1, marks: 6 })).toBe('nests objects and lists more than 1 deep.');
    expect(jsonShapeProblem(json, { depth: 2, marks: 5 })).toBe('holds more than 5 values.');
  });

  it('refuses a pack.json nested past the limit before reading it as JSON', async () => {
    const { root, dir } = foundationCopy();
    // Not even JSON: what is counted first decides.
    writeFileSync(join(dir, 'pack.json'), '['.repeat(LIMITS.manifestDepth + 1));
    await expect(loadPackDir(dir, bundled(root))).rejects.toThrow(
      `pack.json nests objects and lists more than ${LIMITS.manifestDepth} deep.`
    );
    writeFileSync(join(dir, 'pack.json'), '['.repeat(LIMITS.manifestDepth));
    await expect(loadPackDir(dir, bundled(root))).rejects.toThrow(/pack.json is not valid JSON/);
  });

  it('leaves Foundation well within both limits', () => {
    const { dir } = foundationCopy();
    const raw = readFileSync(join(dir, 'pack.json'));
    expect(jsonShapeProblem(raw, { depth: LIMITS.manifestDepth / 4, marks: LIMITS.manifestMarks / 8 })).toBeNull();
  });
});
