// A built website's files hashed and searched for the user's secrets off the main process (#4285, publish.ts and
// hosting/deploy-scan.ts): on real task threads (run from source, as tests/unit/thread-worker.test.ts runs them) with the
// same digests and refusals as the main process gives; a few at once, the list still in order and the first refusal in
// that order the one said; the main process taking over a file the threads refuse or fail; a cancel heard mid-flight;
// and a file changed between its listing and its read never listed.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { HOSTING_CANCELLED } from '@shared/hosting';
import { DeployMemo, deployManifest, onMainProcess, setDeployFileRunner, type DeployFileRunner } from '../../src/main/hosting/publish';
import { deployFileWork, type DeployFileOutput } from '../../src/main/hosting/deploy-scan';
import { createThreadPool, spawnThread, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';
import type deployFile from '../../src/main/thread-tasks/deploy-file';

const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');
const SECRET = 'source-secret-9876543210';

const dirs: string[] = [];
let pool: ThreadPool | null = null;
afterEach(() => {
  setDeployFileRunner(null);
  pool?.stop();
  pool = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function site(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'deploy-threads-'));
  dirs.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

const sha = (algo: 'sha1' | 'sha256', b: string | Buffer) => createHash(algo).update(b).digest('hex');
const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

const WEBSITE: Record<string, string | Buffer> = {
  'index.html': '<h1>Harbour Lane</h1>',
  'about/index.html': '<p>About &amp; us</p>',
  '_app/app.js': 'console.log(1)',
  '_app/app.js.gz': gzipSync('console.log(1)'),
  '_app/app.js.br': brotliCompressSync('console.log(1)'),
  'notes.txt': utf16('Plain notes'),
  'img/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3])
};

/** Real task threads, from source, as the app's runner: the outputs they answered with, in the order they came. */
function threads(size = 2) {
  const p = createThreadPool(() => spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] }), { size });
  pool = p;
  const answered: DeployFileOutput[] = [];
  setDeployFileRunner(async (run) => {
    const out = await p.run<typeof deployFile>('deploy-file', run);
    answered.push(out);
    return out;
  });
  return answered;
}

/**
 * A runner doing the work in this process, as the threads would: each file's input made, then held until `hold`
 * lets it go; how many were in flight at most.
 */
function gated(hold: (path: string) => Promise<void> = async () => undefined) {
  const seen = { inFlight: 0, most: 0, prepared: [] as string[], ended: [] as string[] };
  const runner: DeployFileRunner = async (run) => {
    seen.most = Math.max(seen.most, ++seen.inFlight);
    try {
      const { value } = await run.prepare(run.signal!);
      seen.prepared.push(value.path);
      await hold(value.path);
      if (run.signal?.aborted) throw run.signal.reason;
      const out = deployFileWork(value);
      seen.ended.push(value.path);
      return out;
    } finally {
      seen.inFlight--;
    }
  };
  setDeployFileRunner(runner);
  return seen;
}

const listing = (root: string, memo = new DeployMemo(), secrets = [SECRET], signal?: AbortSignal) =>
  deployManifest(root, { memo, inspect: memo.inspector(secrets), signal });

describe('on real task threads', () => {
  it('lists a website with the digests and order the main process gives, and refuses what it refuses', async () => {
    const root = site(WEBSITE);
    const here = await listing(root);
    const answered = threads();
    const there = await listing(root);
    expect(answered).toHaveLength(Object.keys(WEBSITE).length);
    expect(there.map((f) => [f.path, f.size, f.sha1, f.sha256])).toEqual(here.map((f) => [f.path, f.size, f.sha1, f.sha256]));
    expect(there.map((f) => f.path)).toEqual(Object.keys(WEBSITE).sort());
    for (const f of there) {
      expect(f.sha256, f.path).toBe(sha('sha256', WEBSITE[f.path]));
      expect(f.sha1, f.path).toBe(sha('sha1', WEBSITE[f.path]));
    }

    // A secret only in what a precompressed file unpacks to, in UTF-16 text, or written with HTML's references.
    for (const [path, body] of [
      ['_app/app.js.br', brotliCompressSync(`const k = "${SECRET}"`)],
      ['_app/app.js.gz', gzipSync(`const k = "${SECRET}"`)],
      ['notes.txt', utf16(`key ${SECRET}`)],
      ['about/index.html', `<p>${SECRET.replace('-', '&#45;')}</p>`]
    ] as const)
      await expect(listing(site({ ...WEBSITE, [path]: body }))).rejects.toMatchObject({
        code: 'secret',
        message: `${path} holds one of your secrets. Take it out, then publish again.`
      });
  });

  it('refuses a precompressed file too large to search, unpacking it on the main process past what a thread takes', async () => {
    threads();
    // 65 MB of nothing compresses to a few dozen KB: far past what a thread unpacks a file that size to.
    const huge = gzipSync(Buffer.alloc(65 * 1024 * 1024));
    await expect(listing(site({ ...WEBSITE, 'data.bin.gz': huge }))).rejects.toMatchObject({
      code: 'secret',
      message: 'data.bin.gz unpacks to more than 64 MB, too much to search for your secrets. Remove it, then publish again.'
    });
    // And one that unpacks to more than a thread takes, but no more than can be searched, is listed.
    const big = gzipSync(Buffer.alloc(4 * 1024 * 1024));
    const files = await listing(site({ ...WEBSITE, 'data.bin.gz': big }));
    expect(files.find((f) => f.path === 'data.bin.gz')?.sha256).toBe(sha('sha256', big));
  });

  it('neither searches nor SHA-1 hashes again a website listed again unchanged', async () => {
    const answered = threads();
    const memo = new DeployMemo();
    await listing(site(WEBSITE), memo);
    expect(memo.searched).toBe(Object.keys(WEBSITE).length);
    expect(answered.every((o) => o.scanned && o.sha1Hashed)).toBe(true);
    answered.length = 0;
    await listing(site(WEBSITE), memo);
    expect(memo.searched).toBe(Object.keys(WEBSITE).length);
    expect(answered).toHaveLength(Object.keys(WEBSITE).length);
    expect(answered.some((o) => o.scanned || o.sha1Hashed)).toBe(false);
  });
});

describe('a few files at once', () => {
  it('keeps the list in order whatever order the work ends in', async () => {
    const paths = Array.from({ length: 30 }, (_, i) => `page-${String(i).padStart(2, '0')}.html`);
    const root = site(Object.fromEntries(paths.map((p) => [p, `<p>${p}</p>`])));
    // Each held a little less than the one before, so later files end first.
    const seen = gated((path) => new Promise((done) => setTimeout(done, 40 - paths.indexOf(path))));
    const files = await listing(root);
    expect(files.map((f) => f.path)).toEqual(paths);
    expect(seen.ended).not.toEqual(paths);
    expect(seen.most).toBeGreaterThan(1);
    expect(seen.most).toBeLessThanOrEqual(8);
  });

  it('says the first file refused in order, though a later one is refused first', async () => {
    const root = site({ 'a.html': `<p>${SECRET}</p>`, 'b.html': '<p>fine</p>', 'z.html': `<p>${SECRET}</p>` });
    // a.html is held until z.html has been searched and found to hold the secret.
    let zDone!: () => void;
    const z = new Promise<void>((done) => (zDone = done));
    const seen = gated((path) => (path === 'a.html' ? z : Promise.resolve()));
    const listed = listing(root);
    while (!seen.ended.includes('z.html')) await new Promise((done) => setTimeout(done, 5));
    zDone();
    await expect(listed).rejects.toMatchObject({
      code: 'secret',
      message: 'a.html holds one of your secrets. Take it out, then publish again.'
    });
  });

  it('has the main process do the work of a file the threads refuse or fail, still refusing a secret', async () => {
    let refused = 0;
    setDeployFileRunner(async () => {
      refused++;
      throw new ThreadTaskError(refused % 2 ? 'worker-failed' : 'queue-full', 'not here');
    });
    const files = await listing(site(WEBSITE));
    expect(refused).toBe(Object.keys(WEBSITE).length);
    for (const f of files) expect(f.sha256, f.path).toBe(sha('sha256', WEBSITE[f.path]));
    await expect(listing(site({ ...WEBSITE, 'index.html': `<h1>${SECRET}</h1>` }))).rejects.toMatchObject({ code: 'secret' });
  });

  it('stops at a cancel heard while files are being worked on', async () => {
    const root = site(WEBSITE);
    const cancel = new AbortController();
    const seen = gated(() => new Promise(() => undefined));
    const listed = listing(root, new DeployMemo(), [SECRET], cancel.signal);
    while (seen.prepared.length < 2) await new Promise((done) => setTimeout(done, 5));
    cancel.abort();
    await expect(listed).rejects.toThrow(HOSTING_CANCELLED);
  });

  it.each([
    ['grown', (root: string) => writeFileSync(join(root, 'about/index.html'), '<p>About us, now longer</p>')],
    [
      'replaced by another file of the same size',
      (root: string) => {
        writeFileSync(join(root, 'next.html'), String(WEBSITE['about/index.html']).replace('us', 'Us'));
        renameSync(join(root, 'next.html'), join(root, 'about/index.html'));
      }
    ]
  ])('never lists a file %s between being found and being read', async (_, change) => {
    const root = site(WEBSITE);
    let release!: () => void;
    const go = new Promise<void>((done) => (release = done));
    let asked = 0;
    // Every file's input made only once every file has been found, and one of them changed.
    setDeployFileRunner(async (run) => {
      asked++;
      await go;
      const { value } = await run.prepare(run.signal!);
      return deployFileWork(value);
    });
    const listed = listing(root);
    while (asked < Object.keys(WEBSITE).length) await new Promise((done) => setTimeout(done, 5));
    change(root);
    release();
    await expect(listed).rejects.toThrow('about/index.html changed after the website was checked, so it was not uploaded.');
  });

  it('does one file at a time on the main process, though one waiting its turn is called off', async () => {
    const started: string[] = [];
    let releaseA!: () => void;
    const a = new Promise<void>((done) => (releaseA = done));
    const job = (name: string, signal: AbortSignal, hold?: Promise<void>) =>
      onMainProcess({
        bytes: 1,
        signal,
        prepare: async () => {
          started.push(name);
          await hold;
          const bytes = new Uint8Array(new TextEncoder().encode(name));
          return { value: { bytes, length: bytes.length, path: `${name}.txt`, values: [], limit: 1, sha1: false, hint: null } };
        }
      });
    const b = new AbortController();
    const first = job('a', new AbortController().signal, a);
    const second = job('b', b.signal);
    const third = job('c', new AbortController().signal);
    second.catch(() => undefined);
    while (!started.includes('a')) await new Promise((done) => setTimeout(done, 5));
    b.abort();
    await new Promise((done) => setTimeout(done, 30));
    expect(started).toEqual(['a']);
    releaseA();
    await first;
    await third;
    await expect(second).rejects.toBeDefined();
    expect(started).toEqual(['a', 'c']);
  });
});
