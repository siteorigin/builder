// The dictation model downloads (#4535, main/dictation/models.ts): exact size and SHA-256 before a file takes its name,
// resuming with Range from what an earlier download left, and a server that ignores Range or cuts a download short.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DictationModels, storedName, type ModelFetch } from '../../src/main/dictation/models';
import { DICTATION_TIER_INFO, DICTATION_TIERS, tierBytes, type DictationFile, type DictationModelStatus } from '@shared/dictation';

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

interface Served {
  body: Buffer;
  /** Ignore Range and send the whole file. */
  noRange?: boolean;
  /** Close the connection after this many bytes of the body. */
  cutAt?: number;
  /** Send these bytes instead (same length): a corrupted copy. */
  wrong?: Buffer;
  status?: number;
  /** Answer a Range request with a Content-Range that starts somewhere else, or names another size. */
  badRange?: 'start' | 'end' | 'size';
}

let server: Server;
let base = '';
let root = '';
const served = new Map<string, Served>();
const ranges: Array<string | undefined> = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'so-dictation-models-'));
  served.clear();
  ranges.length = 0;
  server = createServer((req, res) => {
    const s = served.get(req.url ?? '');
    ranges.push(req.headers.range);
    if (!s) return void res.writeHead(404).end();
    if (s.status) return void res.writeHead(s.status).end();
    const body = s.wrong ?? s.body;
    const m = /^bytes=(\d+)-$/.exec(req.headers.range ?? '');
    const start = m && !s.noRange ? Number(m[1]) : 0;
    const slice = body.subarray(start);
    res.writeHead(start ? 206 : 200, {
      'content-length': String(slice.length),
      ...(start
        ? {
            'content-range':
              s.badRange === 'size'
                ? `bytes ${start}-${body.length - 1}/${body.length + 10}`
                : s.badRange === 'end'
                  ? `bytes ${start}-${body.length}/${body.length}`
                  : `bytes ${start + (s.badRange ? 1 : 0)}-${body.length - 1}/${body.length}`
          }
        : {})
    });
    if (s.cutAt !== undefined) {
      res.write(slice.subarray(0, s.cutAt));
      setTimeout(() => res.destroy(), 20);
      return;
    }
    res.end(slice);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
});

const fetcher: ModelFetch = (url, init) => fetch(url, init);

/** A tier of two files served from the test server. */
function twoFiles(a = randomBytes(300_000), b = randomBytes(120_000)) {
  served.set('/a.onnx', { body: a });
  served.set('/b.txt', { body: b });
  const files: DictationFile[] = [
    { role: 'encoder', name: 'a.onnx', url: `${base}/a.onnx`, bytes: a.length, sha256: sha(a) },
    { role: 'tokens', name: 'b.txt', url: `${base}/b.txt`, bytes: b.length, sha256: sha(b) }
  ];
  // Where each is kept once checked.
  return { a, b, files, A: join(root, 'fast', storedName(files[0]!)), B: join(root, 'fast', storedName(files[1]!)) };
}

function models(files: DictationFile[], changes: Array<[string, DictationModelStatus]> = []) {
  return new DictationModels({ root, fetch: fetcher, files: { fast: files }, progressMs: 0, onChange: (t, s) => changes.push([t, s]) });
}

describe('the pinned models', () => {
  it('pin every file to one revision, with its size and SHA-256, and give every tier the voice detector', () => {
    for (const tier of DICTATION_TIERS) {
      const files = DICTATION_TIER_INFO[tier].files;
      expect(files.map((f) => f.role).sort()).toEqual(['decoder', 'encoder', 'tokens', 'vad']);
      for (const f of files) {
        expect(f.url).toMatch(/^https:\/\/huggingface\.co\/csukuangfj\/[\w-]+\/resolve\/[0-9a-f]{40}\//);
        expect(f.url.endsWith(`/${f.name}`)).toBe(true);
        expect(f.sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(f.bytes).toBeGreaterThan(0);
      }
    }
    // Fast, Balanced and Best get larger in that order.
    expect(tierBytes('fast')).toBeLessThan(tierBytes('balanced'));
    expect(tierBytes('balanced')).toBeLessThan(tierBytes('best'));
    expect(tierBytes('fast')).toBe(12_937_772 + 89_855_401 + 816_730 + 2_313_101);
  });
});

describe('downloading a tier', () => {
  it('fetches every file, checks it, and is ready with nothing partial left', async () => {
    const { files, a, b, A, B } = twoFiles();
    const changes: Array<[string, DictationModelStatus]> = [];
    const m = models(files, changes);
    expect(await m.status('fast')).toEqual({ state: 'none' });
    expect(await m.download('fast')).toEqual({ ok: true });
    expect(await m.status('fast')).toEqual({ state: 'ready' });
    expect(readFileSync(A).equals(a)).toBe(true);
    expect(readFileSync(B).equals(b)).toBe(true);
    expect(readdirSync(join(root, 'fast')).sort()).toEqual(
      [`${files[0]!.sha256.slice(0, 16)}-a.onnx`, `${files[1]!.sha256.slice(0, 16)}-b.txt`].sort()
    );
    const progress = changes.filter(([, s]) => s.state === 'downloading').map(([, s]) => (s as { received: number }).received);
    expect(progress.length).toBeGreaterThan(1);
    expect(progress).toEqual([...progress].sort((x, y) => x - y));
    expect(progress.at(-1)).toBe(a.length + b.length);
    await expect.poll(() => changes.at(-1)).toEqual(['fast', { state: 'ready' }]);
    expect(await m.paths('fast')).toEqual({ encoder: A, tokens: B });
  });

  it('never takes a file checked against an earlier pin for the model pinned now, even at the same name and size', async () => {
    const { files, a } = twoFiles();
    const m = models(files);
    expect(await m.download('fast')).toEqual({ ok: true });
    // The same file name and size, other bytes: pinned again.
    const repinned = randomBytes(a.length);
    served.set('/a.onnx', { body: repinned });
    const again: DictationFile[] = [{ ...files[0]!, sha256: sha(repinned) }, files[1]!];
    const m2 = models(again);
    expect(await m2.status('fast')).toMatchObject({ state: 'paused' });
    expect(await m2.paths('fast')).toBeNull();
    expect(await m2.download('fast')).toEqual({ ok: true });
    expect(readFileSync((await m2.paths('fast'))!.encoder).equals(repinned)).toBe(true);
    // The earlier pin's file is gone.
    expect(readdirSync(join(root, 'fast'))).toHaveLength(2);
  });

  it('refuses a file whose SHA-256 does not match, deleting it, and stays not ready', async () => {
    const { files, a, A } = twoFiles();
    const wrong = Buffer.from(a);
    wrong[1000] ^= 0xff;
    served.set('/a.onnx', { body: a, wrong });
    const m = models(files);
    const r = await m.download('fast');
    expect(r).toEqual({ ok: false, message: expect.stringMatching(/didn’t match/) });
    expect(existsSync(A)).toBe(false);
    expect(existsSync(`${A}.part`)).toBe(false);
    expect(await m.paths('fast')).toBeNull();
  });

  it('keeps what a cut-off download received, and resumes it with a Range request to a complete, checked file', async () => {
    const { files, a, A } = twoFiles();
    served.set('/a.onnx', { body: a, cutAt: 100_000 });
    const m = models(files);
    const first = await m.download('fast');
    expect(first).toEqual({ ok: false, message: expect.stringMatching(/stopped before|internet/) });
    const paused = await m.status('fast');
    expect(paused).toMatchObject({ state: 'paused', total: files[0]!.bytes + files[1]!.bytes });
    const kept = (paused as { received: number }).received;
    expect(kept).toBeGreaterThan(0);
    expect(kept).toBeLessThan(a.length);
    served.set('/a.onnx', { body: a });
    ranges.length = 0;
    expect(await m.download('fast')).toEqual({ ok: true });
    expect(ranges[0]).toBe(`bytes=${kept}-`);
    expect(readFileSync(A).equals(a)).toBe(true);
  });

  it('starts a file again when the server ignores Range and sends all of it', async () => {
    const { files, a, A } = twoFiles();
    mkdirSync(join(root, 'fast'), { recursive: true });
    writeFileSync(`${A}.part`, a.subarray(0, 50_000));
    served.set('/a.onnx', { body: a, noRange: true });
    const m = models(files);
    expect(await m.download('fast')).toEqual({ ok: true });
    expect(ranges[0]).toBe('bytes=50000-');
    expect(readFileSync(A).equals(a)).toBe(true);
  });

  it('starts again from nothing when a partial file is longer than the model, or a whole-named one is the wrong size', async () => {
    const { files, a, b, A, B } = twoFiles();
    mkdirSync(join(root, 'fast'), { recursive: true });
    writeFileSync(`${A}.part`, Buffer.concat([a, Buffer.alloc(10)]));
    writeFileSync(B, b.subarray(0, 10));
    // A model file of an earlier pin, and its partial: they go. Something the author put there is left alone.
    writeFileSync(join(root, 'fast', '0123456789abcdef-a.onnx'), 'from another version');
    writeFileSync(join(root, 'fast', '0123456789abcdef-b.txt.part'), 'from another version');
    writeFileSync(join(root, 'fast', 'notes.txt'), 'mine');
    writeFileSync(join(root, 'fast', '0123456789abcdef-notes.txt'), 'mine too');
    mkdirSync(join(root, 'fast', 'backup'));
    mkdirSync(join(root, 'fast', 'fedcba9876543210-a.onnx'));
    const m = models(files);
    expect(await m.download('fast')).toEqual({ ok: true });
    expect(ranges).toEqual([undefined, undefined]);
    expect(readdirSync(join(root, 'fast')).sort()).toEqual(
      [...[A, B].map((p) => p.split(/[\\/]/).pop()), 'backup', 'notes.txt', '0123456789abcdef-notes.txt', 'fedcba9876543210-a.onnx'].sort()
    );
    expect(readFileSync(A).equals(a)).toBe(true);
  });

  it('hashes a model again before it is first loaded, deleting a file damaged since, for the next download to replace', async () => {
    const { files, a, A, B } = twoFiles();
    const changes: Array<[string, DictationModelStatus]> = [];
    const m = models(files, changes);
    expect(await m.download('fast')).toEqual({ ok: true });
    expect(await m.paths('fast')).toEqual({ encoder: A, tokens: B });
    // One byte changed, the size the same: still "ready" by size alone.
    const damaged = Buffer.from(a);
    damaged[5000] ^= 0x01;
    writeFileSync(A, damaged);
    expect(await m.status('fast')).toEqual({ state: 'ready' });
    expect(await m.paths('fast')).toBeNull();
    expect(existsSync(A)).toBe(false);
    expect(changes.at(-1)).toEqual(['fast', { state: 'paused', received: files[1]!.bytes, total: files[0]!.bytes + files[1]!.bytes }]);
    ranges.length = 0;
    expect(await m.download('fast')).toEqual({ ok: true });
    expect(ranges).toEqual([undefined]);
    expect(await m.paths('fast')).toEqual({ encoder: A, tokens: B });
  });

  it('starts a file again on the next try when the server resumes it from the wrong place, or as another file', async () => {
    for (const badRange of ['start', 'end', 'size'] as const) {
      const { files, a, A } = twoFiles();
      rmSync(join(root, 'fast'), { recursive: true, force: true });
      mkdirSync(join(root, 'fast'), { recursive: true });
      writeFileSync(`${A}.part`, a.subarray(0, 50_000));
      served.set('/a.onnx', { body: a, badRange });
      const m = models(files);
      expect(await m.download('fast'), badRange).toEqual({ ok: false, message: expect.stringMatching(/can’t be resumed/) });
      expect(existsSync(`${A}.part`), badRange).toBe(false);
      ranges.length = 0;
      expect(await m.download('fast'), badRange).toEqual({ ok: true });
      expect(ranges[0], badRange).toBeUndefined();
      expect(readFileSync(A).equals(a), badRange).toBe(true);
    }
  });

  it('answers two starts asking for a damaged file at once alike, and calls a tier deleted meanwhile not ready', async () => {
    const { files, a, A } = twoFiles();
    const m = models(files);
    expect(await m.download('fast')).toEqual({ ok: true });
    const damaged = Buffer.from(a);
    damaged[10] ^= 0x01;
    writeFileSync(A, damaged);
    expect(await Promise.all([m.paths('fast'), m.paths('fast')])).toEqual([null, null]);
    expect(existsSync(A)).toBe(false);
    expect(await m.download('fast')).toEqual({ ok: true });
    // Asked for while its files are deleted: not ready, never an error.
    const asking = m.paths('fast');
    rmSync(join(root, 'fast'), { recursive: true, force: true });
    expect(await asking).toBeNull();
  });

  it('says what the server answered when it refuses the file', async () => {
    const { files } = twoFiles();
    served.set('/a.onnx', { body: Buffer.alloc(0), status: 503 });
    expect(await models(files).download('fast')).toEqual({ ok: false, message: expect.stringMatching(/error 503/) });
  });

  it('pauses on Cancel, keeping what arrived, and answers a second ask for the same tier with the same download', async () => {
    const { files, a, A } = twoFiles(randomBytes(4_000_000));
    // Slow enough to cancel part way: a body that trickles in.
    let releaseServer: () => void = () => {};
    served.delete('/a.onnx');
    server.removeAllListeners('request');
    server.on('request', (req, res) => {
      ranges.push(req.headers.range);
      if (req.url === '/b.txt') return void res.end(served.get('/b.txt')!.body);
      const start = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
      res.writeHead(start ? 206 : 200, start ? { 'content-range': `bytes ${start}-${a.length - 1}/${a.length}` } : {});
      res.write(a.subarray(start, start + 64_000));
      void new Promise<void>((r) => (releaseServer = r)).then(() => res.end(a.subarray(start + 64_000)));
    });
    const changes: Array<[string, DictationModelStatus]> = [];
    const m = models(files, changes);
    const running = m.download('fast');
    expect(m.download('fast')).toBe(running);
    await expect.poll(() => changes.some(([, s]) => s.state === 'downloading' && s.received >= 64_000)).toBe(true);
    expect(await m.status('fast')).toMatchObject({ state: 'downloading' });
    await m.pause('fast');
    expect(await running).toEqual({ ok: false, paused: true });
    releaseServer();
    const paused = await m.status('fast');
    expect(paused).toMatchObject({ state: 'paused', received: 64_000 });
    // Resume: carries on from the bytes kept.
    const resumed = m.download('fast');
    await expect.poll(() => ranges.at(-1)).toBe('bytes=64000-');
    releaseServer();
    expect(await resumed).toEqual({ ok: true });
    expect(readFileSync(A).equals(a)).toBe(true);
  });

  it('removes a tier’s files, a partial download’s too', async () => {
    const { files, a } = twoFiles();
    served.set('/a.onnx', { body: a, cutAt: 1000 });
    const m = models(files);
    await m.download('fast');
    expect((await m.status('fast')).state).toBe('paused');
    await m.remove('fast');
    expect(await m.status('fast')).toEqual({ state: 'none' });
    expect(existsSync(join(root, 'fast'))).toBe(false);
    served.set('/a.onnx', { body: a });
    await m.download('fast');
    await m.remove('fast');
    expect(await m.status('fast')).toEqual({ state: 'none' });
  });
});
