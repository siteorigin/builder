/**
 * The app's own pack writer (#3895): a pack and index the bundled Git reads and a stock Git verifies, holding only
 * objects that are their names' content.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import git from 'isomorphic-git';
import * as nodeFs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KEEP_NOTE, objectId, packHolds, packIndex, writePack, type PackObject } from '../../src/main/git/pack';
import { detectSystemGit } from '../../src/main/git/system-git';

const found = await detectSystemGit();
const GIT = found.status === 'present' ? found.path : null;

let gitdir: string;
beforeEach(async () => {
  gitdir = mkdtempSync(join(tmpdir(), 'so-git-pack-'));
  await git.init({ fs: nodeFs, gitdir, bare: true });
  mkdirSync(join(gitdir, 'objects', 'pack'), { recursive: true });
});
afterEach(() => rmSync(gitdir, { recursive: true, force: true }));

const packDir = () => join(gitdir, 'objects', 'pack');
const obj = (type: PackObject['type'], content: Uint8Array): PackObject => ({ oid: objectId(type, content), type, content });
const bytes = (n: number, seed: number) => Buffer.from(Array.from({ length: n }, (_, i) => (i * seed + (i >> 7)) % 256));

describe('writing a pack', () => {
  it('writes a pack and index that the bundled Git reads and a stock Git verifies', async () => {
    const small = obj('blob', Buffer.from('hello\n'));
    // Sizes that need one, two and three bytes of header.
    const mid = obj('blob', bytes(300, 7));
    const big = obj('blob', bytes(70_000, 13));
    const empty = obj('blob', new Uint8Array());
    const tree = obj('tree', Buffer.concat([Buffer.from('100644 a.txt\0'), Buffer.from(small.oid, 'hex')]));
    const commit = obj('commit', Buffer.from(`tree ${tree.oid}\nauthor A <a@x> 1 +0000\ncommitter A <a@x> 1 +0000\n\nm\n`));
    const all = [small, mid, big, empty, tree, commit];
    const written = await writePack(packDir(), all.length, all);
    expect(written?.oids.sort()).toEqual(all.map((o) => o.oid).sort());
    // Kept from a stock Git's repack until the caller removes its `.keep`.
    expect(readdirSync(packDir()).sort()).toEqual([`${written!.name}.idx`, `${written!.name}.keep`, `${written!.name}.pack`]);
    expect(written!.keep).toBe(join(packDir(), `${written!.name}.keep`));
    expect(readFileSync(written!.keep!, 'utf8')).toMatch(KEEP_NOTE);
    const offsets = packIndex(readFileSync(join(packDir(), `${written!.name}.idx`)))!;
    expect([...offsets.keys()].sort()).toEqual(all.map((o) => o.oid).sort());
    // Each entry, read back alone from where the index says it starts, is its object whole.
    const sorted = [...offsets].sort((a, b) => a[1] - b[1]);
    const packSize = readFileSync(join(packDir(), `${written!.name}.pack`)).byteLength;
    const handle = await nodeFs.promises.open(join(packDir(), `${written!.name}.pack`), 'r');
    try {
      for (const [i, [oid, at]] of sorted.entries()) {
        const end = i + 1 < sorted.length ? sorted[i + 1][1] : packSize - 20;
        expect(await packHolds(handle, at, end, oid)).toBe(true);
        // Not under another name, and not cut short.
        expect(await packHolds(handle, at, end, small.oid === oid ? mid.oid : small.oid)).toBe(false);
        expect(await packHolds(handle, at, end - 1, oid)).toBe(false);
      }
    } finally {
      await handle.close();
    }
    for (const o of all) {
      const read = await git.readObject({ fs: nodeFs, gitdir, oid: o.oid, format: 'content' });
      expect(read.type).toBe(o.type);
      expect(Buffer.from(read.object as Uint8Array).equals(Buffer.from(o.content))).toBe(true);
    }
    if (GIT) {
      const r = spawnSync(GIT, ['verify-pack', '-v', join(packDir(), `${written!.name}.idx`)], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
      const fsck = spawnSync(GIT, ['--git-dir', gitdir, 'fsck', '--strict', '--full', '--no-dangling'], { encoding: 'utf8' });
      expect(fsck.status, fsck.stderr).toBe(0);
    }
  });

  it('leaves out an object that is not its name’s content, and counts the pack by what it holds', async () => {
    const good = obj('blob', Buffer.from('good'));
    const liar = { ...obj('blob', Buffer.from('claimed')), content: Buffer.from('actual') };
    const written = await writePack(packDir(), 2, [liar, good]);
    expect(written?.oids).toEqual([good.oid]);
    const pack = readFileSync(join(packDir(), `${written!.name}.pack`));
    expect(pack.readUInt32BE(8)).toBe(1);
    await expect(git.readObject({ fs: nodeFs, gitdir, oid: good.oid })).resolves.toMatchObject({ type: 'blob' });
    if (GIT) expect(spawnSync(GIT, ['verify-pack', join(packDir(), `${written!.name}.idx`)], { encoding: 'utf8' }).status).toBe(0);
  });

  it('writes nothing when no object is its name’s content', async () => {
    const liar = { ...obj('blob', Buffer.from('claimed')), content: Buffer.from('actual') };
    await expect(writePack(packDir(), 1, [liar])).resolves.toBeNull();
    expect(readdirSync(packDir())).toEqual([]);
  });

  it('makes no .keep over one that is there, and leaves that one to its owner', async () => {
    const o = obj('blob', Buffer.from('kept'));
    const first = await writePack(packDir(), 1, [o]);
    const again = await writePack(packDir(), 1, [o]);
    expect(again).toMatchObject({ name: first!.name, keep: null });
    expect(existsSync(first!.keep!)).toBe(true);
  });

  it('reads no index it does not know, nor one of a pack the bundled Git cannot read', async () => {
    expect(packIndex(Buffer.from('not an index'))).toBeNull();
    const written = await writePack(packDir(), 1, [obj('blob', Buffer.from('x'))]);
    const idx = readFileSync(join(packDir(), `${written!.name}.idx`));
    // A table of large offsets, as a pack past 2 GiB has, before the two checksums.
    const withLarge = Buffer.concat([idx.subarray(0, idx.byteLength - 40), Buffer.alloc(8), idx.subarray(idx.byteLength - 40)]);
    expect(packIndex(idx)?.size).toBe(1);
    expect(packIndex(withLarge)).toBeNull();
    // An offset that points into a table of large offsets, even with no table there.
    const highBit = Buffer.from(idx);
    highBit.writeUInt32BE(0x80000000, 8 + 256 * 4 + 20 + 4);
    expect(packIndex(highBit)).toBeNull();
  });
});
