import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, promises as fsp, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { HashMemo } from '../../src/main/project/hash-memo';
import { captureSnapshotInventory } from '../../src/main/project/snapshot-inventory';
import { VersionStore } from '../../src/main/project/versions';
import { stampOf } from '../../src/main/project/stable-read';

const dirs: string[] = [];
const temp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'so-hash-memo-')));
  dirs.push(d);
  return d;
};
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const write = (root: string, rel: string, data: string | Buffer) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), data);
};
const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Long enough after a write for its stat to have settled, with the memo's settle time of 20 ms. */
const SETTLE = 20;
const settled = () => sleep(SETTLE + 30);
const posix = process.platform !== 'win32';
/** How many times a path under `dir` was opened. */
const openedUnder = (spy: { mock: { calls: unknown[][] } }, path: string) => spy.mock.calls.filter(([p]) => p === path).length;

describe('the hash memo', () => {
  it('keeps a hash only for a settled stat, and gives it back only for that same stat', async () => {
    const root = temp();
    const file = join(root, 'a.jpg');
    writeFileSync(file, 'one');
    const memo = new HashMemo(() => SETTLE);
    const fresh = statSync(file, { bigint: true });
    // Taken the moment the file was written: not settled.
    memo.keep(file, fresh, Number(fresh.ctimeNs / 1_000_000n), sha('one'));
    expect(memo.get(file, stampOf(fresh))).toBeNull();
    await settled();
    const st = statSync(file, { bigint: true });
    memo.keep(file, st, Date.now(), sha('one'));
    expect(memo.get(file, stampOf(st))).toBe(sha('one'));
    // The same size, other bytes: a new change time, so nothing is given back.
    writeFileSync(file, 'two');
    expect(memo.get(file, stampOf(statSync(file, { bigint: true })))).toBeNull();
  });

  it('lets everything go once a file is found holding other bytes than its stat said', async () => {
    const root = temp();
    const [a, b] = [join(root, 'a.jpg'), join(root, 'b.jpg')];
    writeFileSync(a, 'one');
    writeFileSync(b, 'two');
    await settled();
    const memo = new HashMemo(() => SETTLE);
    const [sa, sb] = [statSync(a, { bigint: true }), statSync(b, { bigint: true })];
    memo.keep(a, sa, Date.now(), sha('one'));
    memo.keep(b, sb, Date.now(), sha('two'));
    memo.clear();
    expect(memo.get(a, stampOf(sa))).toBeNull();
    expect(memo.get(b, stampOf(sb))).toBeNull();
  });
});

describe('a snapshot with a hash memo', () => {
  it.runIf(posix)('reads a file left alone once, and a file changed in place again, holding its new bytes', async () => {
    const root = temp();
    write(root, 'static/assets/photo.jpg', Buffer.alloc(4096, 1));
    write(root, 'static/assets/other.jpg', Buffer.alloc(4096, 2));
    await settled();
    const memo = new HashMemo(() => SETTLE);
    const photo = join(root, 'static/assets/photo.jpg');
    const other = join(root, 'static/assets/other.jpg');
    const first = await captureSnapshotInventory(root, { settleMs: SETTLE, memo });
    expect(first.tree.find((f) => f.path === 'static/assets/photo.jpg')?.sha256).toBe(sha(Buffer.alloc(4096, 1)));

    const opened = vi.spyOn(fsp, 'open');
    const again = await captureSnapshotInventory(root, { settleMs: SETTLE, memo });
    expect(openedUnder(opened, photo)).toBe(0);
    expect(openedUnder(opened, other)).toBe(0);
    expect(again.tree.find((f) => f.path === 'static/assets/photo.jpg')?.sha256).toBe(sha(Buffer.alloc(4096, 1)));
    // Its bytes, when read, are still checked against the hash.
    expect((await again.tree.find((f) => f.path === 'static/assets/photo.jpg')!.read()).equals(Buffer.alloc(4096, 1))).toBe(true);

    // The same file, the same size, other bytes; left to settle, so only its stat tells.
    writeFileSync(photo, Buffer.alloc(4096, 3));
    await settled();
    opened.mockClear();
    const changed = await captureSnapshotInventory(root, { settleMs: SETTLE, memo });
    expect(openedUnder(opened, photo)).toBeGreaterThan(0);
    expect(openedUnder(opened, other)).toBe(0);
    expect(changed.tree.find((f) => f.path === 'static/assets/photo.jpg')?.sha256).toBe(sha(Buffer.alloc(4096, 3)));
  });

  it.runIf(posix)('never keeps the hash of a file changed too recently for its stat to stand for its bytes', async () => {
    const root = temp();
    write(root, 'static/assets/photo.jpg', 'fresh');
    const memo = new HashMemo(() => 60_000);
    await captureSnapshotInventory(root, { settleMs: 60_000, memo });
    const opened = vi.spyOn(fsp, 'open');
    await captureSnapshotInventory(root, { settleMs: 60_000, memo });
    expect(openedUnder(opened, join(root, 'static/assets/photo.jpg'))).toBeGreaterThan(0);
  });
});

describe('the plain store with a hash memo', () => {
  it.runIf(posix)('stores a file left alone without reading it again, and a file changed in place as it is now', async () => {
    const root = temp();
    const file = join(root, 'static/assets/photo.jpg');
    write(root, 'static/assets/photo.jpg', Buffer.alloc(8192, 1));
    await settled();
    const store = new VersionStore(join(root, '.siteorigin', 'versions'), root);
    const memo = new HashMemo(() => SETTLE);
    expect(await store.putFile(file, memo)).toBe(sha(Buffer.alloc(8192, 1)));
    const opened = vi.spyOn(fsp, 'open');
    const read = vi.spyOn(fsp, 'readFile');
    expect(await store.putFile(file, memo)).toBe(sha(Buffer.alloc(8192, 1)));
    expect(openedUnder(opened, file) + openedUnder(read, file)).toBe(0);

    writeFileSync(file, Buffer.alloc(8192, 2));
    await settled();
    const h = await store.putFile(file, memo);
    expect(h).toBe(sha(Buffer.alloc(8192, 2)));
    expect(readFileSync(join(root, '.siteorigin', 'versions', 'objects', h)).equals(Buffer.alloc(8192, 2))).toBe(true);
  });

  it.runIf(posix)('reads the file again when the store no longer holds its bytes', async () => {
    const root = temp();
    const file = join(root, 'static/assets/photo.jpg');
    write(root, 'static/assets/photo.jpg', Buffer.alloc(8192, 1));
    await settled();
    const memo = new HashMemo(() => SETTLE);
    const h = await new VersionStore(join(root, '.siteorigin', 'versions'), root).putFile(file, memo);
    rmSync(join(root, '.siteorigin', 'versions', 'objects', h));
    // A store opened afresh knows no objects: the file is read and stored again.
    const store = new VersionStore(join(root, '.siteorigin', 'versions'), root);
    await store.load();
    expect(await store.putFile(file, memo)).toBe(h);
    expect(readFileSync(join(root, '.siteorigin', 'versions', 'objects', h)).equals(Buffer.alloc(8192, 1))).toBe(true);
  });
});
