// A Git publication's files named and searched off the main process (#4288, publication.ts publicationContents and
// publication-scan.ts): on real task threads (run from source, as tests/unit/thread-worker.test.ts runs them) with the
// names Git gives and the refusals the main process gives; each file read once, a few at once, the first refusal in
// order the one said; the main process taking over a file the threads refuse or fail, and text too large to search
// within their memory; a cancel heard mid-flight; and a file changed between its listing and its read refused.
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  publicationContents,
  publicationFiles,
  setPublicationFileRunner,
  treeOid,
  type PublicationFileRunner
} from '../../src/main/publication';
import { publicationFileWork, type PublicationFileOutput } from '../../src/main/publication-scan';
import { GitError } from '../../src/main/git/protocol';
import { createThreadPool, spawnThread, ThreadTaskError, type ThreadPool } from '../../src/main/thread-pool';
import type publicationFile from '../../src/main/thread-tasks/publication-file';

const FIXTURE = resolve('tests/unit/fixtures/thread-node-worker.ts');
const SECRET = 'source-secret-9876543210';
const CREDENTIAL = 'const url = "postgres://admin:hunter22@db.internal:5432/site";';
const LOCK = JSON.stringify({
  packages: { 'node_modules/x': { resolved: 'https://npm.example.com/x/-/x-1.0.0.tgz?access_token=abcdef123456' } }
});

const dirs: string[] = [];
let pool: ThreadPool | null = null;
afterEach(() => {
  setPublicationFileRunner(null);
  pool?.stop();
  pool = null;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function site(files: Record<string, string | Buffer>): string {
  const root = mkdtempSync(join(tmpdir(), 'publication-threads-'));
  dirs.push(root);
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), body);
  }
  return root;
}

/** Git's name for a blob, worked out here as `git hash-object` does. */
const gitBlob = (b: string | Buffer) =>
  createHash('sha1')
    .update(`blob ${Buffer.byteLength(b)}\0`)
    .update(b)
    .digest('hex');
const utf16 = (text: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);

const WEBSITE: Record<string, string | Buffer> = {
  'src/routes/+page.svelte': '<h1>Harbour Lane</h1>',
  'src/app.html': '<p>About &amp; us</p>',
  'static/empty.txt': '',
  'static/notes.txt': utf16('Plain notes'),
  'static/logo.png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 3]),
  'package.json': '{"name":"site"}'
};

async function listed(root: string) {
  const out = await publicationFiles(root);
  if (!out.ok) throw new Error(out.message);
  return out.files;
}

/** Real task threads, from source, as the app's runner: the outputs they answered with, and the runner set again. */
function threads(size = 2) {
  const p = createThreadPool(() => spawnThread(FIXTURE, { execArgv: ['--import', 'tsx'] }), { size });
  pool = p;
  const answered: PublicationFileOutput[] = [];
  const runner: PublicationFileRunner = async (run) => {
    const out = await p.run<typeof publicationFile>('publication-file', run);
    answered.push(out);
    return out;
  };
  const use = () => setPublicationFileRunner(runner);
  use();
  return { answered, use };
}

/**
 * A runner doing the work in this process, as the threads would: each file's input made (its read), then held until
 * `hold` lets it go; how many were in flight at most, and every path read.
 */
function gated(hold: (path: string) => Promise<void> = async () => undefined) {
  const seen = {
    inFlight: 0,
    most: 0,
    reads: [] as string[],
    bytes: [] as number[],
    asked: [] as Array<{ path: string; maxText: number; secrets: number }>,
    signals: [] as AbortSignal[]
  };
  const runner: PublicationFileRunner = async (run) => {
    seen.inFlight++;
    seen.most = Math.max(seen.most, seen.inFlight);
    seen.bytes.push(run.bytes);
    if (run.signal) seen.signals.push(run.signal);
    try {
      const { value } = await run.prepare(run.signal ?? new AbortController().signal);
      seen.reads.push(value.path);
      seen.asked.push({ path: value.path, maxText: value.maxText, secrets: value.secrets.length });
      await hold(value.path);
      return publicationFileWork(value);
    } finally {
      seen.inFlight--;
    }
  };
  setPublicationFileRunner(runner);
  return seen;
}

describe('a publication named and searched on the task threads', () => {
  it('names every file as Git does, on real threads, the same as the main process, and refuses as it does', async () => {
    const root = site(WEBSITE);
    chmodSync(join(root, 'package.json'), 0o755);
    const files = await listed(root);
    const onMain = await publicationContents(files, { secrets: [SECRET] });
    const { answered, use } = threads();
    const onThreads = await publicationContents(files, { secrets: [SECRET] });
    expect(answered).toHaveLength(files.length);
    expect(onThreads.ok && onMain.ok).toBe(true);
    if (!onThreads.ok || !onMain.ok) return;
    const named = onThreads.files.map((f) => [f.path, f.oid]);
    expect(named).toEqual(onMain.files.map((f) => [f.path, f.oid]));
    expect(Object.fromEntries(named)).toEqual(Object.fromEntries(Object.entries(WEBSITE).map(([p, b]) => [p, gitBlob(b)])));
    // The empty file is the empty blob Git knows, and the mode is the copy's.
    expect(onThreads.files.find((f) => f.path === 'static/empty.txt')?.oid).toBe('e69de29bb2d1d6434b8b29ae775ad8c2e48c5391');
    if (process.platform !== 'win32') expect(onThreads.files.filter((f) => f.executable).map((f) => f.path)).toEqual(['package.json']);
    expect(treeOid(onThreads.files)).toBe(treeOid(onMain.files));
    // A secret, in a file saved as UTF-16, and an address carrying a password, refused on a thread as on main.
    for (const [path, body, said] of [
      ['static/key.txt', utf16(`key: ${SECRET}`), 'static/key.txt holds one of your secrets.'],
      ['src/lib/db.js', CREDENTIAL, 'src/lib/db.js holds a web address or setting with a password or access token in it.'],
      // A lockfile is held to the rules for a token in an address's query, which only a lockfile is.
      ['package-lock.json', LOCK, 'package-lock.json holds a web address or setting with a password or access token in it.']
    ] as const) {
      const bad = await listed(site({ ...WEBSITE, [path]: body }));
      const threaded = await publicationContents(bad, { secrets: [SECRET] });
      setPublicationFileRunner(null);
      expect(await publicationContents(bad, { secrets: [SECRET] })).toEqual(threaded);
      use();
      expect(threaded).toMatchObject({ ok: false, message: expect.stringContaining(said) });
      expect(JSON.stringify(threaded)).not.toContain(SECRET);
    }
    // The same address in a file that is not a lockfile is the site's own, on a thread as on main.
    const notLock = await listed(site({ ...WEBSITE, 'src/lib/lock.json': LOCK }));
    expect(await publicationContents(notLock, { secrets: [SECRET] })).toMatchObject({ ok: true });
  });

  it('reads each file once, a few at once, searches only when asked, and says the first refusal in order', async () => {
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`static/page-${i}.txt`, `page ${i}`]));
    const root = site({ ...WEBSITE, ...many, 'src/lib/db.js': CREDENTIAL });
    const files = await listed(root);
    expect(files.length).toBeGreaterThan(16);
    // Named alone (a status): read once each, the credential not looked for, never more than the window at once.
    let seen = gated(() => new Promise((r) => setTimeout(r, 5)));
    const status = await publicationContents(files);
    expect(status.ok).toBe(true);
    expect(seen.reads.sort()).toEqual(files.map((f) => f.path).sort());
    expect(seen.most).toBeGreaterThan(1);
    // A slow file each: the window fills, eight at once and no more.
    expect(seen.most).toBe(8);
    // A file only named carries none of the secrets.
    seen = gated();
    await publicationContents(files, { secrets: undefined });
    expect(seen.asked.every((a) => a.secrets === 0)).toBe(true);
    // A search reserves what the text needs; a name alone, the bytes.
    const named = seen.bytes;
    seen = gated();
    expect(await publicationContents(files, { secrets: [] })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^src\/lib\/db\.js holds a web address/)
    });
    expect(seen.bytes[0]).toBeGreaterThan(named[0]);
    // A later file refused first never comes before an earlier one in order: the earlier is said.
    const two = await listed(site({ 'src/lib/first.js': CREDENTIAL, 'static/second.txt': `key: ${SECRET}` }));
    expect(two.map((f) => f.path)).toEqual(['src/lib/first.js', 'static/second.txt']);
    let letFirst: () => void = () => undefined;
    const firstHeld = new Promise<void>((r) => (letFirst = r));
    gated((path) => (path === 'src/lib/first.js' ? firstHeld : Promise.resolve()));
    const both = publicationContents(two, { secrets: [SECRET] });
    await new Promise((r) => setTimeout(r, 20));
    letFirst();
    expect(await both).toMatchObject({ ok: false, message: expect.stringMatching(/^src\/lib\/first\.js holds a web address/) });
    // A file named with a secret stops it before its bytes are read, without saying the name.
    seen = gated();
    const secretName = await listed(site({ [`static/${SECRET}.txt`]: 'nothing' }));
    const refused = await publicationContents(secretName, { secrets: [SECRET] });
    expect(refused).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^A file of the website is named with one of your secrets/)
    });
    expect(JSON.stringify(refused)).not.toContain(SECRET);
    expect(seen.reads).toEqual([]);
  });

  it('refuses a file changed between its listing and its read: replaced, grown, or made to run', async () => {
    const changes: Array<(root: string) => void> = [
      // The same length, a new file in its place.
      (root) => {
        writeFileSync(join(root, 'swap.html'), '<h1>Harbour Lanx</h1>');
        renameSync(join(root, 'swap.html'), join(root, 'src/routes/+page.svelte'));
      },
      (root) => writeFileSync(join(root, 'src/routes/+page.svelte'), '<h1>Harbour Lane, longer</h1>'),
      (root) => rmSync(join(root, 'src/routes/+page.svelte'))
    ];
    if (process.platform !== 'win32') changes.push((root) => chmodSync(join(root, 'src/routes/+page.svelte'), 0o755));
    for (const change of changes) {
      const root = site(WEBSITE);
      const files = await listed(root);
      change(root);
      gated();
      expect(await publicationContents(files, { secrets: [] })).toEqual({
        ok: false,
        message: 'src/routes/+page.svelte changed while the publication was being prepared. Prepare the publication again.'
      });
    }
  });

  it('reads a file again to commit it only while it is still the file named: grown, replaced or made to run since, it changed', async () => {
    const changes: Array<(root: string) => void> = [
      (root) => writeFileSync(join(root, 'src/routes/+page.svelte'), '<h1>Harbour Lane, much longer now</h1>'),
      (root) => {
        writeFileSync(join(root, 'swap.html'), '<h1>Harbour Lanx</h1>');
        renameSync(join(root, 'swap.html'), join(root, 'src/routes/+page.svelte'));
      }
    ];
    if (process.platform !== 'win32') changes.push((root) => chmodSync(join(root, 'src/routes/+page.svelte'), 0o755));
    for (const change of changes) {
      const root = site(WEBSITE);
      const named = await publicationContents(await listed(root), { secrets: [] });
      if (!named.ok) throw new Error(named.message);
      const page = named.files.find((f) => f.path === 'src/routes/+page.svelte')!;
      const bytes = await page.read();
      expect(Buffer.from(bytes).toString()).toBe(WEBSITE['src/routes/+page.svelte']);
      // A buffer of its own, exactly its size: handed to the Git worker as it is, never copied first.
      expect(bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength).toBe(true);
      change(root);
      await expect(page.read()).rejects.toMatchObject({
        code: 'changed',
        message: 'src/routes/+page.svelte changed while the publication was being prepared.'
      });
    }
  });

  it('takes over on the main process a file the threads refuse or fail, and text too large to search on them', async () => {
    const root = site({ ...WEBSITE, 'src/lib/db.js': CREDENTIAL });
    const files = await listed(root);
    // Refused (too large for their memory) or failed: the same work done here.
    for (const code of ['too-large', 'queue-full', 'worker-failed'] as const) {
      let asked = 0;
      setPublicationFileRunner(async () => {
        asked++;
        throw new ThreadTaskError(code, 'no');
      });
      expect(await publicationContents(files, { secrets: [] })).toMatchObject({
        ok: false,
        message: expect.stringMatching(/^src\/lib\/db\.js holds a web address/)
      });
      expect(asked).toBeGreaterThan(0);
    }
    // A file's own failure is not worked around.
    setPublicationFileRunner(async () => {
      throw new Error('unreadable');
    });
    await expect(publicationContents(files)).rejects.toThrow('unreadable');
    // Text the threads only named (larger than they can search) is searched here; a binary file of any size is not.
    expect(
      publicationFileWork({ bytes: Buffer.from(CREDENTIAL), length: CREDENTIAL.length, path: 'a.js', scan: true, secrets: [], maxText: 0 })
    ).toEqual({
      oid: gitBlob(CREDENTIAL),
      problem: null,
      unscanned: true
    });
    const png = WEBSITE['static/logo.png'] as Buffer;
    expect(publicationFileWork({ bytes: png, length: png.length, path: 'a.png', scan: true, secrets: [], maxText: 0 }).unscanned).toBe(
      false
    );
    const onlyNamed: PublicationFileRunner = async (run) => {
      const { value } = await run.prepare(new AbortController().signal);
      return publicationFileWork({ ...value, maxText: 0 });
    };
    setPublicationFileRunner(onlyNamed);
    expect(await publicationContents(files, { secrets: [] })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^src\/lib\/db\.js holds a web address/)
    });
    // Named as other bytes than those then searched here: the file changed in between.
    setPublicationFileRunner(async (run) => {
      const { value } = await run.prepare(new AbortController().signal);
      return { ...publicationFileWork({ ...value, maxText: 0 }), oid: 'f'.repeat(40) };
    });
    expect(await publicationContents(files, { secrets: [] })).toEqual({
      ok: false,
      message: 'package.json changed while the publication was being prepared. Prepare the publication again.'
    });
  });

  it('names text too large to search on the threads there, then searches it here; a large picture is only named there', async () => {
    const big = 17 * 1024 * 1024;
    const text = Buffer.alloc(big, 'a');
    Buffer.from(CREDENTIAL).copy(text, big - CREDENTIAL.length);
    const picture = Buffer.alloc(big + 1);
    const files = await listed(site({ 'static/data.txt': text, 'static/video.bin': picture }));
    const seen = gated();
    expect(await publicationContents(files, { secrets: [SECRET] })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^static\/data\.txt holds a web address/)
    });
    // Each asked of the threads with no text to search, and reserving only its bytes, never refused for its size.
    expect(seen.asked).toContainEqual({ path: 'static/data.txt', maxText: 0, secrets: 0 });
    expect(seen.asked.every((a) => a.maxText === 0 && a.secrets === 0)).toBe(true);
    expect(seen.bytes.every((b) => b < 2 * big)).toBe(true);
    // The picture alone is named on a thread, nothing searched here.
    const pictureOnly = await listed(site({ 'static/video.bin': picture }));
    const named = await publicationContents(pictureOnly, { secrets: [SECRET] });
    expect(named).toMatchObject({ ok: true, files: [{ path: 'static/video.bin', oid: gitBlob(picture) }] });
  });

  it('stops at once when called off, whatever work is still to answer', async () => {
    const files = await listed(site(WEBSITE));
    const stop = new AbortController();
    // Work that never answers: the cancel is heard all the same.
    const seen = gated(() => new Promise(() => undefined));
    const out = publicationContents(files, { secrets: [], signal: stop.signal });
    await new Promise((r) => setTimeout(r, 20));
    expect(seen.reads.length).toBeGreaterThan(0);
    stop.abort();
    await expect(out).rejects.toBeInstanceOf(GitError);
    await expect(out).rejects.toMatchObject({ code: 'cancelled' });
    // Every file's work is called off with it, so the threads end what they were running.
    expect(seen.signals.length).toBeGreaterThan(0);
    expect(seen.signals.every((signal) => signal.aborted)).toBe(true);
    // Already called off: nothing is read at all.
    const none = gated();
    await expect(publicationContents(files, { signal: AbortSignal.abort() })).rejects.toMatchObject({ code: 'cancelled' });
    expect(none.reads).toEqual([]);
  });
});
