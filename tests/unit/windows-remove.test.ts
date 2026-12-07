/**
 * Recursive removal on Windows (runtime/windows-remove.ts): Electron's Node there goes through a junction and deletes
 * what it leads to, so the app removes a tree itself, a link as itself. Node's own build does not follow them, and no
 * other system has junctions, so here a `real` recursive removal stands in for Electron's, one that follows links; what
 * is under test is that it is never given a tree. tests/e2e/packaged.mjs checks the packaged app on Windows itself.
 */
import fs, {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { keepLinkTargetsOnRemove, removeFolderKeepingTargets, removeKeepingTargets } from '../../src/runtime/windows-remove';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await fs.promises.rm(d, { recursive: true, force: true });
});

/** A folder to remove holding junctions, one of them deeper in, beside the folder they lead to. */
function layout() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'so-win-remove-')));
  dirs.push(base);
  const kept = join(base, 'store');
  mkdirSync(join(kept, 'pkg', 'lib'), { recursive: true });
  writeFileSync(join(kept, 'pkg', 'lib', 'index.js'), 'kept');
  const tree = join(base, 'project');
  mkdirSync(join(tree, 'node_modules', '@scope'), { recursive: true });
  writeFileSync(join(tree, 'own.txt'), 'own');
  symlinkSync(join(kept, 'pkg'), join(tree, 'node_modules', 'pkg'), 'junction');
  symlinkSync(join(kept, 'pkg'), join(tree, 'node_modules', '@scope', 'pkg'), 'junction');
  const whole = () => existsSync(join(kept, 'pkg', 'lib', 'index.js'));
  return { base, kept, tree, whole };
}

// This system's own removals, held from before a test installs over them: a named import follows what is installed.
const system = { rmSync: fs.rmSync, rmdirSync: fs.rmdirSync };

/** A removal that follows links, as Electron's on Windows does. */
function follow(path: string): void {
  const st = statSync(path, { throwIfNoEntry: false });
  if (st?.isDirectory()) for (const name of readdirSync(path)) follow(join(path, name));
  if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) unlinkSync(path);
  else if (st?.isDirectory()) system.rmdirSync(path);
  else if (st) unlinkSync(path);
}

const asText = (path: fs.PathLike) => (path instanceof URL ? fileURLToPath(path) : String(path));
/** Electron's removals as they are on Windows: recursive ones follow links, the rest are the system's own. */
const following = () => ({
  lstatSync,
  readdirSync,
  unlinkSync,
  rmSync: ((path: fs.PathLike, options?: fs.RmOptions) =>
    options?.recursive ? follow(asText(path)) : system.rmSync(path, options)) as typeof rmSync,
  // A missing folder fails, as it does for the real one.
  rmdirSync: ((path: fs.PathLike, options?: fs.RmDirOptions) =>
    (options as fs.RmOptions | undefined)?.recursive && existsSync(path)
      ? follow(asText(path))
      : system.rmdirSync(path)) as typeof rmdirSync
});

const failing = (code: string) => Object.assign(new Error(`${code}: unlink`), { code });
const forced = { recursive: true, force: true };

describe('removing a folder with junctions in it', () => {
  it('would take what they lead to with it, without this', () => {
    const { tree, whole } = layout();
    follow(tree);
    expect(whole()).toBe(false);
  });

  it('removes the folder and its links, and leaves what they lead to, however the path is given', () => {
    const forms: Array<(tree: string) => fs.PathLike> = [
      (tree) => tree,
      (tree) => tree + sep,
      (tree) => pathToFileURL(tree),
      (tree) => Buffer.from(tree),
      (tree) => new Uint8Array(Buffer.from(tree)) as Buffer
    ];
    for (const form of forms) {
      for (const removal of [removeKeepingTargets, removeFolderKeepingTargets]) {
        const { tree, whole } = layout();
        removal(form(tree), forced, following());
        expect(existsSync(tree)).toBe(false);
        expect(whole()).toBe(true);
      }
    }
  });

  it('removes a link that is itself the path, and nothing behind it', () => {
    for (const end of ['', sep]) {
      const { tree, whole } = layout();
      removeKeepingTargets(join(tree, 'node_modules', 'pkg') + end, { recursive: true }, following());
      expect(existsSync(join(tree, 'node_modules', 'pkg'))).toBe(false);
      expect(existsSync(join(tree, 'node_modules', '@scope', 'pkg'))).toBe(true);
      expect(whole()).toBe(true);
    }
  });

  it('fails when a link cannot be removed, with nothing followed', () => {
    const { tree, whole } = layout();
    const refused = failing('EPERM');
    const real = {
      ...following(),
      unlinkSync: () => {
        throw refused;
      }
    };
    expect(() => removeKeepingTargets(tree, forced, real)).toThrow(refused);
    expect(existsSync(tree)).toBe(true);
    expect(whole()).toBe(true);
  });

  it('tries again for what is busy, as far as it is asked to', () => {
    const busy = (times: number) => {
      let left = times;
      return {
        ...following(),
        unlinkSync: (p: fs.PathLike) => {
          if (left-- > 0) throw failing('EBUSY');
          unlinkSync(p);
        }
      };
    };
    const once = layout();
    expect(() => removeKeepingTargets(once.tree, forced, busy(1))).toThrow('EBUSY');
    const again = layout();
    removeKeepingTargets(again.tree, { ...forced, maxRetries: 2, retryDelay: 1 }, busy(2));
    expect(existsSync(again.tree)).toBe(false);
    expect(again.whole()).toBe(true);
  });

  it('goes on when a link has gone meanwhile', () => {
    const { tree, whole } = layout();
    const gone = {
      ...following(),
      unlinkSync: (p: fs.PathLike) => {
        unlinkSync(p);
        throw failing('ENOENT');
      }
    };
    removeKeepingTargets(tree, { recursive: true }, gone);
    expect(existsSync(tree)).toBe(false);
    expect(whole()).toBe(true);
  });

  it('says a path is not there unless forced, as the removal it replaces does', () => {
    const { base } = layout();
    const missing = join(base, 'missing');
    expect(() => removeKeepingTargets(missing, forced, following())).not.toThrow();
    expect(() => removeKeepingTargets(missing, { recursive: true }, following())).toThrow('ENOENT');
    expect(() => removeFolderKeepingTargets(missing, { recursive: true } as fs.RmDirOptions, following())).toThrow('ENOENT');
  });

  it('is left to the real removal when it is not recursive, or the path is empty', () => {
    const { tree } = layout();
    const asked: unknown[][] = [];
    const real = {
      ...following(),
      rmSync: ((...args: unknown[]) => void asked.push(args)) as typeof rmSync,
      readdirSync: (() => {
        throw new Error('nothing is read');
      }) as unknown as typeof readdirSync
    };
    // Resolved, an empty path would be the working folder.
    removeKeepingTargets('', forced, real);
    removeKeepingTargets(tree, undefined, real);
    expect(asked).toEqual([
      ['', forced],
      [tree, undefined]
    ]);
    expect(existsSync(join(tree, 'node_modules', 'pkg'))).toBe(true);
  });

  it('is installed over this process’s own removals on Windows alone, once', async () => {
    const real = { rmSync: fs.rmSync, rmdirSync: fs.rmdirSync };
    const stand = following();
    try {
      Object.assign(fs, { rmSync: stand.rmSync, rmdirSync: stand.rmdirSync });
      keepLinkTargetsOnRemove('darwin');
      expect(fs.rmSync).toBe(stand.rmSync);
      keepLinkTargetsOnRemove('win32');
      const installed = fs.rmSync;
      expect(installed).not.toBe(stand.rmSync);
      keepLinkTargetsOnRemove('win32');
      expect(fs.rmSync).toBe(installed);
      // A module's named import is the guarded one too.
      expect((await import('node:fs')).rmSync).toBe(installed);
      const one = layout();
      fs.rmSync(one.tree, forced);
      const two = layout();
      fs.rmdirSync(two.tree, { recursive: true } as fs.RmDirOptions);
      for (const { tree, whole } of [one, two]) {
        expect(existsSync(tree)).toBe(false);
        expect(whole()).toBe(true);
      }
    } finally {
      Object.assign(fs, real);
      (await import('node:module')).syncBuiltinESMExports();
    }
  });
});
