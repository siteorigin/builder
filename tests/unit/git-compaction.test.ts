/**
 * Compacting the versions repository (#3895): once enough of the branches' history is loose, a batch of it is packed
 * and its loose copies removed, between writes. Every saved version, tag and file reads back the same; objects no
 * branch names yet and large files stay loose; a save of what a pack holds writes nothing loose again; and a stock
 * Git at work on the repository is left alone.
 */
import { spawnSync } from 'node:child_process';
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import git from 'isomorphic-git';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOST } from '../../src/main/git/fs';
import { keepNote, objectId, packIndex } from '../../src/main/git/pack';
import { GitError, VERSIONS_BRANCH, type GitReply, type Identity, type Oid } from '../../src/main/git/protocol';
import { openRepo, type CompactionLimits, type Repo } from '../../src/main/git/repo';
import { createGitService } from '../../src/main/git/service';
import { detectSystemGit } from '../../src/main/git/system-git';

const found = await detectSystemGit();
const GIT = found.status === 'present' ? found.path : null;
const APP: Identity = { name: 'SiteOrigin Builder', email: 'versions@siteorigin.invalid', timestamp: 1_790_000_000, timezoneOffset: 0 };
const SMALL: Partial<CompactionLimits> = { looseThreshold: 8, batchObjects: 1000, batchBytes: 4 * 1024 * 1024, maxObjectBytes: 64 * 1024 };

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'so-git-compact-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const gitdir = () => join(root, '.siteorigin', 'versions.git');
const packDir = () => join(gitdir(), 'objects', 'pack');
const text = (s: string) => new TextEncoder().encode(s);
const decode = (b: Uint8Array) => new TextDecoder().decode(b);
const loose = () =>
  readdirSync(join(gitdir(), 'objects'))
    .filter((d) => /^[0-9a-f]{2}$/.test(d))
    .flatMap((d) =>
      readdirSync(join(gitdir(), 'objects', d))
        .filter((f) => /^[0-9a-f]{38}$/.test(f))
        .map((f) => d + f)
    );
const isLoose = (oid: Oid) => existsSync(join(gitdir(), 'objects', oid.slice(0, 2), oid.slice(2)));
/** Every object the packs' indexes name. */
const packed = () => new Set(packs().flatMap((p) => [...packIndex(readFileSync(join(packDir(), p.replace(/pack$/, 'idx'))))!.keys()]));
const packs = () => (existsSync(packDir()) ? readdirSync(packDir()).filter((f) => f.endsWith('.pack')) : []);
/** A large file that does not compress: kept loose. */
const photo = (seed: number) => Buffer.from(Array.from({ length: 80_000 }, (_, i) => (Math.imul(i + seed, 2654435761) >>> 13) & 255));

/** Save a version of `files` on top of the branch's tip, and move the branch to it. */
async function save(repo: Repo, files: Record<string, Uint8Array>, message = 'Saved version\n'): Promise<Oid> {
  await repo.init();
  const tip = await repo.resolveRef(VERSIONS_BRANCH);
  const tree = await repo.writeFiles(Object.entries(files).map(([path, bytes]) => ({ path, bytes })));
  const commit = await repo.writeCommit({ tree, parents: tip ? [tip] : [], author: APP, committer: APP, message });
  await repo.advanceRef(VERSIONS_BRANCH, commit, tip);
  return commit;
}

/** Each version's files, as saved: page `i` changes in version `i`, the rest stay. */
const versionFiles = (n: number): Record<string, Uint8Array> => {
  const files: Record<string, Uint8Array> = { 'siteorigin/site.json': text(`{"version":${n}}\n`), 'static/photo.jpg': photo(1) };
  for (let i = 0; i < 6; i++) files[`siteorigin/pages/p${i}/page.json`] = text(`{"page":${i},"edit":${i === n % 6 ? n : 0}}\n`);
  return files;
};

async function compactAll(repo: Repo) {
  let packed = 0;
  for (let i = 0; i < 50; i++) {
    const r = await repo.compact();
    packed += r.packed;
    if (!r.more) break;
  }
  return packed;
}

/** Every version reads back as saved: its commit, its files' bytes, and its place in the history. */
async function expectHistory(repo: Repo, saved: Array<{ commit: Oid; files: Record<string, Uint8Array> }>) {
  const listed = await repo.listCommits(VERSIONS_BRANCH, 1000);
  expect(listed.map((c) => c.oid)).toEqual(saved.map((s) => s.commit).reverse());
  for (const { commit, files } of saved) {
    for (const [path, bytes] of Object.entries(files))
      expect(Buffer.from(await repo.readBlob(commit, path)).equals(Buffer.from(bytes))).toBe(true);
  }
}

describe('compacting the versions repository', () => {
  it('packs the history once enough is loose, and every version, tag and file reads back the same', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    const saved: Array<{ commit: Oid; files: Record<string, Uint8Array> }> = [];
    for (let n = 0; n < 12; n++) saved.push({ commit: await save(repo, versionFiles(n)), files: versionFiles(n) });
    // A lightweight tag, and an annotated tag that alone keeps a history of its own.
    const side = await repo.writeCommit({
      tree: await repo.writeFiles([{ path: 'side.txt', bytes: text('only on the tag') }]),
      parents: [],
      author: APP,
      committer: APP,
      message: 'Side\n'
    });
    mkdirSync(join(gitdir(), 'refs', 'tags'), { recursive: true });
    writeFileSync(join(gitdir(), 'refs', 'tags', 'light'), `${saved[3].commit}\n`);
    const annotated = await git.writeTag({
      fs: nodeFs,
      gitdir: gitdir(),
      tag: { object: side, type: 'commit', tag: 'annotated', tagger: APP, message: 'Tagged\n' }
    });
    writeFileSync(join(gitdir(), 'refs', 'tags', 'annotated'), `${annotated}\n`);
    const photoOid = objectId('blob', photo(1));
    const before = loose().length;

    const packed = await compactAll(repo);
    expect(packed).toBeGreaterThan(30);
    expect(packs()).toHaveLength(1);
    // Only the large file is left loose; the app's `.keep` is gone once its pass is done.
    expect(loose()).toEqual([photoOid]);
    expect(before).toBeGreaterThan(packed);
    expect(readdirSync(packDir()).filter((f) => f.endsWith('.keep'))).toEqual([]);
    expect(isLoose(annotated) || isLoose(side)).toBe(false);

    const fresh = openRepo(root);
    await expectHistory(fresh, saved);
    expect(decode(await fresh.readBlob(side, 'side.txt'))).toBe('only on the tag');
    expect((await git.readTag({ fs: nodeFs, gitdir: gitdir(), oid: annotated })).tag.object).toBe(side);
    if (GIT) {
      const fsck = spawnSync(GIT, ['--git-dir', gitdir(), 'fsck', '--strict', '--full', '--no-dangling', '--no-progress'], {
        encoding: 'utf8',
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', HOME: root }
      });
      expect(fsck.status, fsck.stderr).toBe(0);
      expect(fsck.stderr).not.toMatch(/error|warning|missing/i);
      const verify = spawnSync(GIT, ['verify-pack', join(packDir(), packs()[0].replace(/pack$/, 'idx'))], { encoding: 'utf8' });
      expect(verify.status, verify.stderr).toBe(0);
    }
  });

  it('does nothing below the threshold', async () => {
    const repo = openRepo(root, { compaction: { looseThreshold: 10_000 } });
    for (let n = 0; n < 3; n++) await save(repo, versionFiles(n));
    const before = loose().sort();
    await expect(repo.compact()).resolves.toEqual({ packed: 0, removed: 0, more: false });
    expect(loose().sort()).toEqual(before);
    expect(packs()).toEqual([]);
  });

  it('leaves loose what no branch names yet: a version being saved is never packed or removed', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    for (let n = 0; n < 6; n++) await save(repo, versionFiles(n));
    // Written, not yet published: the save's next request moves the branch to it.
    const tip = await repo.resolveRef(VERSIONS_BRANCH);
    const tree = await repo.writeFiles([{ path: 'pending.txt', bytes: text('not yet on the branch') }]);
    const pending = await repo.writeCommit({ tree, parents: [tip!], author: APP, committer: APP, message: 'Pending\n' });
    const blob = objectId('blob', text('not yet on the branch'));
    await compactAll(repo);
    expect(packs().length).toBeGreaterThan(0);
    for (const oid of [pending, tree, blob]) expect(isLoose(oid)).toBe(true);
    // In no pack either, while what the branch reaches is packed and gone from the loose objects.
    for (const oid of [pending, tree, blob]) expect(packed().has(oid)).toBe(false);
    const older = (await repo.readCommit(tip!)).parents[0];
    for (const oid of [tip!, older]) {
      expect(packed().has(oid)).toBe(true);
      expect(isLoose(oid)).toBe(false);
    }
    await repo.advanceRef(VERSIONS_BRANCH, pending, tip);
    expect(decode(await openRepo(root).readBlob(pending, 'pending.txt'))).toBe('not yet on the branch');
  });

  it('writes nothing loose again when a save holds what a pack has', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    for (let n = 0; n < 6; n++) await save(repo, versionFiles(n));
    await compactAll(repo);
    const after = loose().sort();
    // The same files again (every blob and tree packed already), and a commit identical to one packed.
    const tree = await repo.writeFiles(Object.entries(versionFiles(5)).map(([path, bytes]) => ({ path, bytes })));
    expect(isLoose(tree)).toBe(false);
    const tip = (await repo.resolveRef(VERSIONS_BRANCH))!;
    const { parents, message } = await repo.readCommit(tip);
    expect(await repo.writeCommit({ tree, parents, author: APP, committer: APP, message })).toBe(tip);
    expect(await repo.writeBlob({ bytes: versionFiles(5)['siteorigin/site.json'] })).toBe(
      objectId('blob', versionFiles(5)['siteorigin/site.json'])
    );
    // A tree that names a packed blob by its name, as a save of an unchanged file does.
    const byName = await repo.writeFiles([{ path: 'again.json', oid: objectId('blob', versionFiles(5)['siteorigin/site.json']) }]);
    expect(loose().sort()).toEqual([...after, byName].sort());
    // And a new version on top reads back whole.
    const next = await repo.writeCommit({ tree: byName, parents: [tip], author: APP, committer: APP, message: 'Next\n' });
    await repo.advanceRef(VERSIONS_BRANCH, next, tip);
    expect(decode(await openRepo(root).readBlob(next, 'again.json'))).toBe('{"version":5}\n');
  });

  it('removes loose copies of what a pack holds, as a pass stopped part way leaves them', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    for (let n = 0; n < 6; n++) await save(repo, versionFiles(n));
    const tip = (await repo.resolveRef(VERSIONS_BRANCH))!;
    const bytes = readFileSync(join(gitdir(), 'objects', tip.slice(0, 2), tip.slice(2)));
    await compactAll(repo);
    expect(isLoose(tip)).toBe(false);
    writeFileSync(join(gitdir(), 'objects', tip.slice(0, 2), tip.slice(2)), bytes);
    await expect(repo.compact()).resolves.toMatchObject({ removed: 1, packed: 0 });
    expect(isLoose(tip)).toBe(false);
  });

  it('never packs a damaged loose object, and leaves it where a save can repair it', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    for (let n = 0; n < 6; n++) await save(repo, versionFiles(n));
    const damaged = objectId('blob', versionFiles(0)['siteorigin/site.json']);
    writeFileSync(join(gitdir(), 'objects', damaged.slice(0, 2), damaged.slice(2)), deflateSync(Buffer.from('blob 5\0wrong')));
    await compactAll(repo);
    expect(isLoose(damaged)).toBe(true);
    // A save of the same bytes writes it whole again.
    await openRepo(root).writeBlob({ bytes: versionFiles(0)['siteorigin/site.json'] });
    expect(decode(await openRepo(root).readBlob(damaged))).toBe('{"version":0}\n');
  });

  it('neither removes a loose copy nor skips a write on the word of an index whose pack is cut short', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    for (let n = 0; n < 6; n++) await save(repo, versionFiles(n));
    const bytes = versionFiles(2)['siteorigin/site.json'];
    const oid = objectId('blob', bytes);
    const path = join(gitdir(), 'objects', oid.slice(0, 2), oid.slice(2));
    const copy = readFileSync(path);
    await compactAll(repo);
    expect(packed().has(oid)).toBe(true);
    // The pack cut short after its header, its index left as it was; and the loose copy back.
    const pack = join(packDir(), packs()[0]);
    writeFileSync(pack, readFileSync(pack).subarray(0, 12));
    writeFileSync(path, copy);
    const fresh = openRepo(root, { compaction: SMALL });
    await expect(fresh.compact()).resolves.toMatchObject({ removed: 0 });
    expect(isLoose(oid)).toBe(true);
    // Gone loose too: a save of the same bytes writes them again rather than relying on the pack.
    rmSync(path);
    expect(await fresh.writeBlob({ bytes })).toBe(oid);
    expect(isLoose(oid)).toBe(true);
    expect(Buffer.from(await openRepo(root).readBlob(oid)).equals(Buffer.from(bytes))).toBe(true);
  });

  it('relies on no pack whose checksum is wrong, as the bundled Git reads nothing from one', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    for (let n = 0; n < 6; n++) await save(repo, versionFiles(n));
    const bytes = versionFiles(3)['siteorigin/site.json'];
    const oid = objectId('blob', bytes);
    const path = join(gitdir(), 'objects', oid.slice(0, 2), oid.slice(2));
    const copy = readFileSync(path);
    await compactAll(repo);
    // Every entry whole, only the closing checksum changed.
    const pack = join(packDir(), packs()[0]);
    const damaged = readFileSync(pack);
    damaged[damaged.byteLength - 1] ^= 0xff;
    writeFileSync(pack, damaged);
    writeFileSync(path, copy);
    const fresh = openRepo(root, { compaction: SMALL });
    await expect(fresh.compact()).resolves.toMatchObject({ removed: 0 });
    expect(isLoose(oid)).toBe(true);
    rmSync(path);
    await fresh.writeBlob({ bytes });
    expect(isLoose(oid)).toBe(true);
  });

  it('leaves the repository alone while a stock Git is repacking it, its files untouched', async () => {
    const repo = openRepo(root, { compaction: SMALL });
    for (let n = 0; n < 6; n++) await save(repo, versionFiles(n));
    for (const busy of ['gc.pid', 'packed-refs.lock']) {
      writeFileSync(join(gitdir(), busy), 'held by stock Git');
      const before = loose().sort();
      await expect(repo.compact()).resolves.toMatchObject({ busy: true, packed: 0 });
      expect(loose().sort()).toEqual(before);
      expect(readFileSync(join(gitdir(), busy), 'utf8')).toBe('held by stock Git');
      rmSync(join(gitdir(), busy));
    }
    expect(await compactAll(repo)).toBeGreaterThan(0);
  });

  it('clears what a pass of an exited process left, and never another Git’s .keep', async () => {
    const repo = openRepo(root, { compaction: SMALL, processAlive: (pid) => pid === process.pid });
    await save(repo, versionFiles(0));
    mkdirSync(packDir(), { recursive: true });
    const name = `pack-${'1'.repeat(40)}`;
    writeFileSync(join(packDir(), `tmp_pack_${HOST}_999999_abcdef`), 'half');
    writeFileSync(join(packDir(), `tmp_idx_${HOST}_999999_abcdef`), 'half');
    writeFileSync(join(packDir(), `${name}.keep`), keepNote(HOST, 999999));
    writeFileSync(join(packDir(), `pack-${'2'.repeat(40)}.keep`), 'kept by hand\n');
    writeFileSync(join(packDir(), `pack-${'3'.repeat(40)}.keep`), keepNote(HOST, process.pid));
    // Another computer's, a live process's temporary pack, and a stock Git's.
    writeFileSync(join(packDir(), `pack-${'4'.repeat(40)}.keep`), keepNote('0badf00d' === HOST ? 'feedf00d' : '0badf00d', 999999));
    writeFileSync(join(packDir(), `tmp_pack_${HOST}_${process.pid}_abcdef`), 'being written');
    writeFileSync(join(packDir(), 'tmp_pack_XXXXXX'), 'stock Git');
    writeFileSync(join(packDir(), `tmp_keep_${HOST}_999999_abcdef`), keepNote(HOST, 999999));
    // The pack an exited pass named but never gave an index stays: another writer may be about to name its index.
    writeFileSync(join(packDir(), `${name}.pack`), 'orphan');
    await openRepo(root, { processAlive: (pid) => pid === process.pid }).compact();
    expect(readdirSync(packDir()).sort()).toEqual(
      [
        `${name}.pack`,
        `pack-${'2'.repeat(40)}.keep`,
        `pack-${'3'.repeat(40)}.keep`,
        `pack-${'4'.repeat(40)}.keep`,
        `tmp_pack_${HOST}_${process.pid}_abcdef`,
        'tmp_pack_XXXXXX'
      ].sort()
    );
  });

  it('keeps the loose count bounded over many saves, with the history whole', async () => {
    const repo = openRepo(root, { compaction: { ...SMALL, looseThreshold: 24 } });
    const saved: Array<{ commit: Oid; files: Record<string, Uint8Array> }> = [];
    let most = 0;
    for (let n = 0; n < 60; n++) {
      saved.push({ commit: await save(repo, versionFiles(n)), files: versionFiles(n) });
      await compactAll(repo);
      most = Math.max(most, loose().length);
    }
    // Under the threshold, plus a save's own objects, plus the large file.
    expect(most).toBeLessThanOrEqual(24 + 4 + 1);
    expect(packs().length).toBeLessThanOrEqual(60 / 4);
    await expectHistory(openRepo(root), saved);
  });
});

describe('compaction in the Git worker', () => {
  it('runs after a branch moves, once the save has its answer, and a save asked for meanwhile goes between passes', async () => {
    const replies: GitReply[] = [];
    const service = createGitService((r) => replies.push(r), { compaction: { ...SMALL, batchObjects: 4 }, compactAfterMs: 0 });
    let id = 0;
    const ask = async (op: Record<string, unknown>) => {
      const n = ++id;
      await service.handle({ id: n, ...op } as never);
      const r = replies.find((x) => x.id === n)!;
      if (!r.ok) throw new GitError(r.code, r.message);
      return r.value as Oid;
    };
    await ask({ op: 'init', root });
    let tip: Oid | null = null;
    for (let n = 0; n < 6; n++) {
      const tree = await ask({ op: 'writeFiles', root, files: Object.entries(versionFiles(n)).map(([path, bytes]) => ({ path, bytes })) });
      const commit = await ask({
        op: 'writeCommit',
        root,
        commit: { tree, parents: tip ? [tip] : [], author: APP, committer: APP, message: `V${n}\n` }
      });
      await ask({ op: 'advanceRef', root, ref: VERSIONS_BRANCH, next: commit, expected: tip });
      tip = commit;
      // The save has its answer before anything is packed.
      if (n === 0) expect(packs()).toEqual([]);
    }
    await expect.poll(() => packs().length, { timeout: 5000 }).toBeGreaterThan(1);
    // Packs of four at a time, a save between them still answered.
    const tree = await ask({ op: 'writeFiles', root, files: [{ path: 'between.txt', bytes: text('between') }] });
    expect(tree).toMatch(/^[0-9a-f]{40}$/);
    await expect.poll(() => loose().length, { timeout: 5000 }).toBeLessThanOrEqual(SMALL.looseThreshold! + 2);
    expect((await openRepo(root).listCommits(VERSIONS_BRANCH, 100)).map((c) => c.message)).toEqual([
      'V5\n',
      'V4\n',
      'V3\n',
      'V2\n',
      'V1\n',
      'V0\n'
    ]);
  });

  it('never compacts when told not to', async () => {
    const replies: GitReply[] = [];
    const service = createGitService((r) => replies.push(r), { compaction: SMALL, compactAfterMs: null });
    await service.handle({ id: 1, op: 'init', root });
    let tip: Oid | null = null;
    for (let n = 0; n < 6; n++) {
      const tree = (await service.handle({
        id: n * 3 + 2,
        op: 'writeFiles',
        root,
        files: Object.entries(versionFiles(n)).map(([path, bytes]) => ({ path, bytes }))
      }),
      replies.at(-1)!) as { value: Oid };
      const commit = (await service.handle({
        id: n * 3 + 3,
        op: 'writeCommit',
        root,
        commit: { tree: tree.value, parents: tip ? [tip] : [], author: APP, committer: APP, message: 'V\n' }
      }),
      replies.at(-1)!) as { value: Oid };
      await service.handle({ id: n * 3 + 4, op: 'advanceRef', root, ref: VERSIONS_BRANCH, next: commit.value, expected: tip });
      tip = commit.value;
    }
    await new Promise((r) => setTimeout(r, 50));
    expect(packs()).toEqual([]);
  });
});
