/**
 * Native binaries kept once per Mac (#3436): each `.node` file a project's tools hold is a hard link to one stored copy
 * for its package, version and content, so macOS checks it once for every project. Hard links behave alike on Linux,
 * where spotexec runs these.
 */
import {
  chmodSync,
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  writeSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nativeModules, nativeStore, shareNatives } from '../../src/main/runtime/native-store';

let root = '';
let store = '';
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'so-native-store-')));
  store = join(root, 'userData', 'native-binaries');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
const BINDING = join('node_modules', '@rolldown', 'binding-darwin-arm64', 'rolldown-binding.darwin-arm64.node');
const WATCHER = join('node_modules', 'fsevents', 'fsevents.node');
/** A project whose tools hold Rolldown's binding and the file watcher's, as npm installs them. */
const project = (name: string, opts: { version?: string; bytes?: string } = {}) => {
  const dir = join(root, name);
  const pkg = join(dir, 'node_modules', '@rolldown', 'binding-darwin-arm64');
  write(join(pkg, 'package.json'), JSON.stringify({ name: '@rolldown/binding-darwin-arm64', version: opts.version ?? '1.0.0-beta.9' }));
  write(join(dir, BINDING), opts.bytes ?? 'rolldown native code');
  write(join(dir, 'node_modules', 'fsevents', 'package.json'), JSON.stringify({ name: 'fsevents', version: '2.3.3' }));
  write(join(dir, WATCHER), 'fsevents native code');
  write(join(dir, 'node_modules', 'vite', 'package.json'), JSON.stringify({ name: 'vite', version: '7.0.0' }));
  return dir;
};
const ino = (file: string) => statSync(file).ino;
/** Every file in the store, by path within it. */
const stored = (): string[] =>
  existsSync(store)
    ? readdirSync(store, { recursive: true })
        .map(String)
        .filter((p) => statSync(join(store, p)).isFile())
        .sort()
    : [];

/** The stored copy of Rolldown's binding. */
const storedBinding = () =>
  join(
    store,
    stored().find((p) => p.includes('rolldown'))!
  );
const EXDEV = () => Object.assign(new Error('EXDEV: cross-device link not permitted'), { code: 'EXDEV' });

describe('the store', () => {
  it('is kept on macOS only, in the app data folder', () => {
    expect(nativeStore('/data', 'darwin')).toBe(join('/data', 'native-binaries'));
    expect(nativeStore('/data', 'linux')).toBeNull();
    expect(nativeStore('/data', 'win32')).toBeNull();
  });
});

describe('sharing a project’s native binaries', () => {
  it('links two projects set up from the same lock to one stored file', async () => {
    const a = project('a');
    const b = project('b');
    expect(await nativeModules(a)).toEqual([BINDING, WATCHER]);
    const npmWrote = ino(join(a, BINDING));
    // New to this Mac: a copy of each is stored, and the project's file is a link to it.
    expect(await shareNatives(a, store)).toEqual({ linked: [], added: [BINDING, WATCHER], own: [] });
    // Already stored: the second project's own copies give way to links to the stored ones.
    expect(await shareNatives(b, store)).toEqual({ linked: [BINDING, WATCHER], added: [], own: [] });
    for (const f of [BINDING, WATCHER]) {
      expect(statSync(join(b, f)).dev).toBe(statSync(join(a, f)).dev);
      expect(ino(join(b, f))).toBe(ino(join(a, f)));
      expect(statSync(join(a, f)).nlink).toBe(3);
    }
    // The stored file is the store's own copy, never the one npm wrote.
    expect(ino(join(a, BINDING))).not.toBe(npmWrote);
    expect(ino(storedBinding())).toBe(ino(join(a, BINDING)));
    expect(readFileSync(join(b, BINDING), 'utf8')).toBe('rolldown native code');
    expect(stored()).toHaveLength(2);
    expect(stored().every((p) => /^(@rolldown\+binding-darwin-arm64@1\.0\.0-beta\.9|fsevents@2\.3\.3)\.[0-9a-f]{64}\.node$/.test(p))).toBe(
      true
    );
    // Nothing is left beside them: no half-made copy or link in the store or the projects.
    expect(readdirSync(store).sort()).toEqual(stored());
    expect(readdirSync(dirname(join(b, BINDING))).sort()).toEqual(['package.json', 'rolldown-binding.darwin-arm64.node']);
  });

  it('links a reinstall to the stored file again, and leaves a project already linked as it is', async () => {
    const a = project('a');
    await shareNatives(a, store);
    const shared = ino(join(a, BINDING));
    expect(await shareNatives(a, store)).toEqual({ linked: [BINDING, WATCHER], added: [], own: [] });
    expect(ino(join(a, BINDING))).toBe(shared);
    // npm removes the tools and writes them again: a new file, linked back to the stored one.
    rmSync(join(a, 'node_modules'), { recursive: true });
    project('a');
    expect(ino(join(a, BINDING))).not.toBe(shared);
    expect((await shareNatives(a, store)).linked).toEqual([BINDING, WATCHER]);
    expect(ino(join(a, BINDING))).toBe(shared);
  });

  it('stores a different version apart, even with the same bytes, and different bytes apart', async () => {
    const a = project('a');
    const b = project('b', { version: '1.0.0-beta.10' });
    // Bytes of the same length, so only their hash tells them apart.
    const c = project('c', { bytes: 'rolldown native cod3' });
    await shareNatives(a, store);
    expect((await shareNatives(b, store)).added).toEqual([BINDING]);
    expect((await shareNatives(c, store)).added).toEqual([BINDING]);
    expect(new Set([a, b, c].map((p) => ino(join(p, BINDING)))).size).toBe(3);
    expect(readFileSync(join(b, BINDING), 'utf8')).toBe('rolldown native code');
    expect(readFileSync(join(c, BINDING), 'utf8')).toBe('rolldown native cod3');
    expect(stored()).toHaveLength(4);
    // The file watcher is the same in all three.
    expect(new Set([a, b, c].map((p) => ino(join(p, WATCHER)))).size).toBe(1);
  });

  it('leaves a project on another volume its own copies, as npm wrote them', async () => {
    await shareNatives(project('a'), store);
    const b = project('b');
    const before = [BINDING, WATCHER].map((f) => ({ ino: ino(join(b, f)), mode: statSync(join(b, f)).mode }));
    // The store is on one volume and the project on another.
    const stat = fsp.stat.bind(fsp);
    vi.spyOn(fsp, 'stat').mockImplementation(async (p, ...rest) => {
      const st = await stat(p, ...(rest as []));
      return String(p) === store ? Object.assign(st, { dev: st.dev + 1 }) : st;
    });
    expect(await shareNatives(b, store)).toEqual({ linked: [], added: [], own: [BINDING, WATCHER] });
    expect([BINDING, WATCHER].map((f) => ({ ino: ino(join(b, f)), mode: statSync(join(b, f)).mode }))).toEqual(before);
    expect(readFileSync(join(b, BINDING), 'utf8')).toBe('rolldown native code');
    expect(stored()).toHaveLength(2);
  });

  it('leaves a project its own copies wherever a link cannot be made, whether the store has the binary or not', async () => {
    const a = project('a');
    const before = [BINDING, WATCHER].map((f) => ({ ino: ino(join(a, f)), mode: statSync(join(a, f)).mode }));
    vi.spyOn(fsp, 'link').mockRejectedValue(EXDEV());
    // Not stored yet: there is nothing in the store to link to.
    expect(await shareNatives(a, store)).toEqual({ linked: [], added: [], own: [BINDING, WATCHER] });
    expect([BINDING, WATCHER].map((f) => ({ ino: ino(join(a, f)), mode: statSync(join(a, f)).mode }))).toEqual(before);
    expect(stored()).toEqual([]);
    vi.restoreAllMocks();
    await shareNatives(project('b'), store);
    // Stored: the link to it cannot be made.
    vi.spyOn(fsp, 'link').mockRejectedValue(EXDEV());
    expect(await shareNatives(a, store)).toEqual({ linked: [], added: [], own: [BINDING, WATCHER] });
    expect([BINDING, WATCHER].map((f) => ({ ino: ino(join(a, f)), mode: statSync(join(a, f)).mode }))).toEqual(before);
    expect(readdirSync(dirname(join(a, BINDING))).sort()).toEqual(['package.json', 'rolldown-binding.darwin-arm64.node']);
  });

  it.skipIf(process.getuid?.() === 0)('never lets a write through one project’s path change the binary the others load', async () => {
    const a = project('a');
    const b = project('b');
    await shareNatives(a, store);
    await shareNatives(b, store);
    expect(() => writeFileSync(join(a, BINDING), 'tampered')).toThrow(/EACCES|EPERM/);
    expect(() => writeFileSync(join(a, BINDING), 'tampered', { flag: 'a' })).toThrow(/EACCES|EPERM/);
    for (const p of stored()) expect(statSync(join(store, p)).mode & 0o222).toBe(0);
    expect(readFileSync(join(b, BINDING), 'utf8')).toBe('rolldown native code');
    expect(readFileSync(storedBinding(), 'utf8')).toBe('rolldown native code');
    // What replaces a project's file (npm writing it again) unlinks its name only: the stored binary stays.
    rmSync(join(a, BINDING));
    writeFileSync(join(a, BINDING), 'reinstalled');
    expect(readFileSync(join(b, BINDING), 'utf8')).toBe('rolldown native code');
    expect(readFileSync(storedBinding(), 'utf8')).toBe('rolldown native code');
  });

  // Windows will not rename over a file held open, so there the project keeps its own: the store is macOS's alone.
  it.skipIf(process.getuid?.() === 0 || process.platform === 'win32')(
    'never stores the file npm wrote, so a write through one already open cannot reach the others',
    async () => {
      const a = project('a');
      // Something in the project held its binding open for writing as it was shared.
      const fd = openSync(join(a, BINDING), 'r+');
      try {
        await shareNatives(a, store);
        writeSync(fd, 'tampered', 0);
      } finally {
        closeSync(fd);
      }
      const b = project('b');
      expect((await shareNatives(b, store)).linked).toEqual([BINDING, WATCHER]);
      expect(readFileSync(join(b, BINDING), 'utf8')).toBe('rolldown native code');
      expect(readFileSync(join(a, BINDING), 'utf8')).toBe('rolldown native code');
      expect(readFileSync(storedBinding(), 'utf8')).toBe('rolldown native code');
    }
  );

  it('never links a project to a stored binary that is not what its name says, and leaves it alone', async () => {
    const a = project('a');
    await shareNatives(a, store);
    const entry = storedBinding();
    chmodSync(entry, 0o644);
    writeFileSync(entry, 'tampered native code');
    const b = project('b');
    const own = ino(join(b, BINDING));
    expect(await shareNatives(b, store)).toEqual({ linked: [WATCHER], added: [], own: [BINDING] });
    expect(ino(join(b, BINDING))).toBe(own);
    expect(readFileSync(join(b, BINDING), 'utf8')).toBe('rolldown native code');
    expect(readFileSync(entry, 'utf8')).toBe('tampered native code');
    expect(readdirSync(dirname(join(b, BINDING))).sort()).toEqual(['package.json', 'rolldown-binding.darwin-arm64.node']);
  });

  it('never stores a copy whose bytes are not the binary’s', async () => {
    const a = project('a');
    const copy = fsp.copyFile.bind(fsp);
    vi.spyOn(fsp, 'copyFile').mockImplementation(async (from, to, mode) => {
      await copy(from, to, mode);
      // A copy that came out wrong (a disk error, or the file changing as it was read).
      if (String(from) === join(a, BINDING)) writeFileSync(to, 'rolldown native cod3');
    });
    const shared = await shareNatives(a, store);
    expect(shared.own).toEqual([BINDING]);
    expect(stored().filter((p) => p.includes('rolldown'))).toEqual([]);
    expect(readdirSync(store).sort()).toEqual(stored());
    expect(readFileSync(join(a, BINDING), 'utf8')).toBe('rolldown native code');
  });

  it('puts nothing in a project it may no longer write to, asking before each binary', async () => {
    await shareNatives(project('a'), store);
    const b = project('b');
    const before = [BINDING, WATCHER].map((f) => ino(join(b, f)));
    const asked: number[] = [];
    // Yes for the first, then no: the project taken over meanwhile.
    expect(await shareNatives(b, store, async () => (asked.push(asked.length), asked.length === 1))).toEqual({
      linked: [BINDING],
      added: [],
      own: [WATCHER]
    });
    expect(asked).toHaveLength(2);
    expect(ino(join(b, WATCHER))).toBe(before[1]);
    expect(readdirSync(dirname(join(b, WATCHER))).sort()).toEqual(['fsevents.node', 'package.json']);
    // Nor a binary new to the store: it may be stored, but nothing is written beside the project's own.
    const c = project('c', { version: '2.0.0' });
    const own = ino(join(c, BINDING));
    vi.spyOn(fsp, 'link');
    expect(await shareNatives(c, store, async () => false)).toEqual({ linked: [], added: [], own: [BINDING, WATCHER] });
    expect(ino(join(c, BINDING))).toBe(own);
    expect(vi.mocked(fsp.link).mock.calls.filter(([, to]) => String(to).startsWith(c))).toEqual([]);
  });

  it('uses a stored binary made writable but unchanged, and makes it read-only again', async () => {
    await shareNatives(project('a'), store);
    chmodSync(storedBinding(), 0o644);
    const b = project('b');
    expect((await shareNatives(b, store)).linked).toEqual([BINDING, WATCHER]);
    expect(ino(join(b, BINDING))).toBe(ino(storedBinding()));
    expect(statSync(storedBinding()).mode & 0o222).toBe(0);
  });

  it('shares one stored file between two projects set up at the same time', async () => {
    const [a, b] = [project('a'), project('b')];
    const [x, y] = await Promise.all([shareNatives(a, store), shareNatives(b, store)]);
    for (const f of [BINDING, WATCHER]) expect(ino(join(a, f))).toBe(ino(join(b, f)));
    expect(stored()).toHaveLength(2);
    expect(readdirSync(store).sort()).toEqual(stored());
    // Each binary was stored by one of them and linked by the other.
    expect([...x.added, ...y.added].sort()).toEqual([BINDING, WATCHER]);
    expect([...x.linked, ...y.linked].sort()).toEqual([BINDING, WATCHER]);
    expect([...x.own, ...y.own]).toEqual([]);
  });

  it('keeps as the project’s own a binary with no package to name it by, or that is a link', async () => {
    const a = project('a');
    write(join(a, 'node_modules', 'loose', 'loose.node'), 'loose native code');
    write(join(a, 'node_modules', 'unversioned', 'package.json'), JSON.stringify({ name: 'unversioned' }));
    // A damaged package.json names nothing, and the walk does not go on past it to a package above.
    write(join(a, 'node_modules', 'outer', 'package.json'), JSON.stringify({ name: 'outer', version: '1.0.0' }));
    write(join(a, 'node_modules', 'outer', 'inner', 'package.json'), '{ not json');
    write(join(a, 'node_modules', 'outer', 'inner', 'inner.node'), 'inner native code');
    write(join(a, 'node_modules', 'unversioned', 'unversioned.node'), 'unversioned native code');
    // A folder's own settings name no package: the package above them does.
    write(join(a, 'node_modules', 'deep', 'package.json'), JSON.stringify({ name: 'deep', version: '3.0.0' }));
    write(join(a, 'node_modules', 'deep', 'build', 'package.json'), JSON.stringify({ type: 'commonjs' }));
    write(join(a, 'node_modules', 'deep', 'build', 'Release', 'deep.node'), 'deep native code');
    symlinkSync(join(a, WATCHER), join(a, 'node_modules', 'fsevents', 'linked.node'));
    const shared = await shareNatives(a, store);
    const deep = join('node_modules', 'deep', 'build', 'Release', 'deep.node');
    expect(shared.added).toEqual([BINDING, deep, WATCHER]);
    expect(shared.own).toEqual([
      join('node_modules', 'fsevents', 'linked.node'),
      join('node_modules', 'loose', 'loose.node'),
      join('node_modules', 'outer', 'inner', 'inner.node'),
      join('node_modules', 'unversioned', 'unversioned.node')
    ]);
    expect(stored().some((p) => p.startsWith('deep@3.0.0.'))).toBe(true);
    expect(stored().some((p) => /loose|unversioned|outer|inner/.test(p))).toBe(false);
    expect(lstatSync(join(a, 'node_modules', 'fsevents', 'linked.node')).isSymbolicLink()).toBe(true);
  });

  it('stores any package by a name of its own in the store: never a path out of it, never too long, never one another version has', async () => {
    const a = project('a');
    write(join(a, 'node_modules', 'odd', 'package.json'), JSON.stringify({ name: '../../escape', version: '1.0.0' }));
    write(join(a, 'node_modules', 'odd', 'odd.node'), 'same native code');
    write(
      join(a, 'node_modules', 'long', 'package.json'),
      JSON.stringify({ name: `@${'s'.repeat(100)}/${'n'.repeat(113)}`, version: `1.0.0-${'a'.repeat(200)}` })
    );
    write(join(a, 'node_modules', 'long', 'long.node'), 'same native code');
    // Two versions apart only in case, with the same bytes: on a disk that ignores case, one name would serve both.
    write(join(a, 'node_modules', 'upper', 'package.json'), JSON.stringify({ name: 'cased', version: '1.0.0-beta.A' }));
    write(join(a, 'node_modules', 'upper', 'cased.node'), 'same native code');
    write(join(a, 'node_modules', 'lower', 'package.json'), JSON.stringify({ name: 'cased', version: '1.0.0-beta.a' }));
    write(join(a, 'node_modules', 'lower', 'cased.node'), 'same native code');
    // Two names one label stands for.
    write(join(a, 'node_modules', 'scoped', 'package.json'), JSON.stringify({ name: '@x/y', version: '1.0.0' }));
    write(join(a, 'node_modules', 'scoped', 'xy.node'), 'same native code');
    write(join(a, 'node_modules', 'plus', 'package.json'), JSON.stringify({ name: '@x+y', version: '1.0.0' }));
    write(join(a, 'node_modules', 'plus', 'xy.node'), 'same native code');
    const shared = await shareNatives(a, store);
    expect(shared.own).toEqual([]);
    expect(stored()).toHaveLength(8);
    for (const p of stored()) {
      expect(p).not.toMatch(/[/\\]/);
      expect(Buffer.byteLength(p)).toBeLessThan(255);
      expect(p.toLowerCase()).toMatch(/\.[0-9a-f]{64}\.node$/);
    }
    expect(new Set(stored().map((p) => p.toLowerCase())).size).toBe(8);
    expect(ino(join(a, 'node_modules', 'upper', 'cased.node'))).not.toBe(ino(join(a, 'node_modules', 'lower', 'cased.node')));
    expect(ino(join(a, 'node_modules', 'scoped', 'xy.node'))).not.toBe(ino(join(a, 'node_modules', 'plus', 'xy.node')));
    expect(readdirSync(root).sort()).toEqual(['a', 'userData']);
  });

  it('never looks in a package npm linked to a folder of the author’s own, nor changes its binary', async () => {
    const a = project('a');
    // `file:../addon`: npm links the package to where it is.
    const addon = join(root, 'addon');
    write(join(addon, 'package.json'), JSON.stringify({ name: 'addon', version: '1.0.0' }));
    write(join(addon, 'build', 'Release', 'addon.node'), 'addon native code');
    symlinkSync(join('..', '..', 'addon'), join(a, 'node_modules', 'addon'), 'dir');
    const before = lstatSync(join(addon, 'build', 'Release', 'addon.node'));
    expect(await nativeModules(a)).toEqual([BINDING, WATCHER]);
    expect(await shareNatives(a, store)).toEqual({ linked: [], added: [BINDING, WATCHER], own: [] });
    const after = lstatSync(join(addon, 'build', 'Release', 'addon.node'));
    expect([after.ino, after.mode, after.nlink]).toEqual([before.ino, before.mode, before.nlink]);
    expect(stored().some((p) => p.startsWith('addon@'))).toBe(false);
  });

  it('never links a project to what a link in the store leads to', async () => {
    await shareNatives(project('a'), store);
    const entry = storedBinding();
    // The stored file swapped for a link to a file of the same bytes elsewhere.
    const elsewhere = join(root, 'elsewhere.node');
    writeFileSync(elsewhere, 'rolldown native code');
    rmSync(entry);
    symlinkSync(elsewhere, entry);
    const b = project('b');
    const own = ino(join(b, BINDING));
    expect(await shareNatives(b, store)).toEqual({ linked: [WATCHER], added: [], own: [BINDING] });
    expect(ino(join(b, BINDING))).toBe(own);
    expect(statSync(elsewhere).nlink).toBe(1);
    expect(statSync(elsewhere).mode & 0o200).toBe(0o200);
  });

  it('shares nothing through a link: tools or a store that lead elsewhere are left alone', async () => {
    const a = project('a');
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    mkdirSync(dirname(store), { recursive: true });
    symlinkSync(elsewhere, store, 'dir');
    expect(await shareNatives(a, store)).toEqual({ linked: [], added: [], own: [BINDING, WATCHER] });
    expect(readdirSync(elsewhere)).toEqual([]);
    rmSync(store);
    const b = join(root, 'b');
    mkdirSync(b);
    symlinkSync(join(a, 'node_modules'), join(b, 'node_modules'), 'dir');
    expect(await shareNatives(b, store)).toEqual({ linked: [], added: [], own: [BINDING, WATCHER] });
    expect(stored()).toEqual([]);
    expect(statSync(join(a, BINDING)).nlink).toBe(1);
  });

  it('has nothing to share in tools with no native binaries, or none at all', async () => {
    const a = join(root, 'a');
    write(join(a, 'node_modules', 'vite', 'package.json'), '{"name":"vite","version":"7.0.0"}');
    const none = { linked: [], added: [], own: [] };
    expect(await shareNatives(a, store)).toEqual(none);
    expect(await shareNatives(join(root, 'none'), store)).toEqual(none);
    expect(existsSync(store)).toBe(false);
  });

  it('keeps a binary that changed after it was read as the project’s own', async () => {
    const a = project('a');
    const copy = fsp.copyFile.bind(fsp);
    vi.spyOn(fsp, 'copyFile').mockImplementation(async (from, to, mode) => {
      await copy(from, to, mode);
      // npm, or anything, writing the file again while it is being stored.
      if (String(from) === join(a, BINDING)) {
        rmSync(join(a, BINDING));
        // As long as it was, and possibly in the same millisecond: only the file itself tells.
        writeFileSync(join(a, BINDING), 'rolldown native cod3');
        utimesSync(join(a, BINDING), was.atime, was.mtime);
      }
    });
    const was = statSync(join(a, BINDING));
    const shared = await shareNatives(a, store);
    expect(shared.own).toEqual([BINDING]);
    expect(readFileSync(join(a, BINDING), 'utf8')).toBe('rolldown native cod3');
    expect(statSync(join(a, BINDING)).nlink).toBe(1);
    expect(readdirSync(dirname(join(a, BINDING))).sort()).toEqual(['package.json', 'rolldown-binding.darwin-arm64.node']);
  });
});
