import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  chmodSync,
  chownSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  promises as fsp,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  atomicWrite,
  landingDir,
  renameReplacing,
  RenameConflict,
  stageWrite,
  stageWrites,
  syncStaged,
  WriteNotDurable,
  WriteRefused
} from '../../src/main/project/fsutil';
import { isInside } from '../../src/main/controller/shared';

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent', isPackaged: false } }));

const posix = process.platform !== 'win32';
const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  dirs.splice(0).forEach((d) => {
    // A read-only file inside a read-only folder is the only thing rm could trip on; nothing here makes one.
    rmSync(d, { recursive: true, force: true });
  });
});

/** A new folder, by its real path (macOS's temporary folder is reached through a link), so paths compare as written. */
function folder(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'so-atomic-')));
  dirs.push(dir);
  return dir;
}

const fail = (code: string) => Object.assign(new Error(`${code}: resource busy or locked, rename`), { code });
const leftovers = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.tmp'));

/** Every way a durable write replaces a file: whole, and staged then replaced and flushed. */
const writers = {
  atomicWrite: async (path: string, data: string, mode?: number) => {
    expect(await atomicWrite(path, data, mode === undefined ? {} : { mode })).toBe(true);
  },
  stageWrite: async (path: string, data: string, mode?: number) => {
    const staged = await stageWrite(path, data, mode === undefined ? {} : { mode });
    expect(await staged.replace()).toBe(true);
    await syncStaged([staged]);
  }
};

describe.each(Object.entries(writers))('%s onto what is already there (#4571)', (_name, write) => {
  it.skipIf(!posix)('writes through a link to a file, leaving the link a link', async () => {
    const dir = folder();
    const elsewhere = join(dir, 'elsewhere');
    mkdirSync(elsewhere);
    const real = join(elsewhere, 'real.json');
    writeFileSync(real, 'old');
    const link = join(dir, 'link.json');
    symlinkSync(real, link);
    await write(link, 'new');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(real);
    expect(readFileSync(real, 'utf8')).toBe('new');
    // The new file was made beside the one it replaced, not beside the link.
    expect(readdirSync(dir).sort()).toEqual(['elsewhere', 'link.json']);
    expect(readdirSync(elsewhere)).toEqual(['real.json']);
  });

  it.skipIf(!posix)('writes through a chain of links, and a relative one', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'real.json'), 'old');
    symlinkSync('real.json', join(dir, 'middle.json'));
    symlinkSync(join(dir, 'middle.json'), join(dir, 'first.json'));
    await write(join(dir, 'first.json'), 'new');
    expect(readFileSync(join(dir, 'real.json'), 'utf8')).toBe('new');
    expect(lstatSync(join(dir, 'first.json')).isSymbolicLink()).toBe(true);
    expect(lstatSync(join(dir, 'middle.json')).isSymbolicLink()).toBe(true);
    expect(leftovers(dir)).toEqual([]);
  });

  it.skipIf(!posix)('refuses a link to nothing, leaving it as it is', async () => {
    const dir = folder();
    const link = join(dir, 'link.json');
    symlinkSync(join(dir, 'missing.json'), link);
    await expect(write(link, 'new')).rejects.toBeInstanceOf(WriteRefused);
    await expect(write(link, 'new')).rejects.toMatchObject({ reason: 'dangling-link' });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readdirSync(dir)).toEqual(['link.json']);
    // A link that leads round in a circle is no link to nothing: the system's own error, not a refusal.
    const loop = join(dir, 'loop.json');
    symlinkSync(loop, loop);
    await expect(write(loop, 'new')).rejects.toMatchObject({ code: 'ELOOP' });
  });

  it.skipIf(!posix)('refuses a file with another name (a hard link), leaving both as they are', async () => {
    const dir = folder();
    const a = join(dir, 'a.json');
    writeFileSync(a, 'shared');
    linkSync(a, join(dir, 'b.json'));
    await expect(write(a, 'new')).rejects.toMatchObject({ name: 'WriteRefused', reason: 'hard-link' });
    expect(readFileSync(a, 'utf8')).toBe('shared');
    expect(readFileSync(join(dir, 'b.json'), 'utf8')).toBe('shared');
    expect(statSync(a).nlink).toBe(2);
    expect(readdirSync(dir).sort()).toEqual(['a.json', 'b.json']);
    linkSync(a, join(dir, 'c.json'));
    await expect(write(join(dir, 'c.json'), 'new')).rejects.toMatchObject({ reason: 'hard-link' });
    expect(readFileSync(a, 'utf8')).toBe('shared');
  });

  it.skipIf(!posix)('refuses a link that leads to a file it would refuse, leaving both as they are', async () => {
    const dir = folder();
    const a = join(dir, 'a.json');
    writeFileSync(a, 'shared');
    linkSync(a, join(dir, 'b.json'));
    symlinkSync(a, join(dir, 'to-a.json'));
    await expect(write(join(dir, 'to-a.json'), 'new')).rejects.toMatchObject({ reason: 'hard-link' });
    const locked = join(dir, 'locked.json');
    writeFileSync(locked, 'old');
    chmodSync(locked, 0o444);
    symlinkSync(locked, join(dir, 'to-locked.json'));
    await expect(write(join(dir, 'to-locked.json'), 'new')).rejects.toMatchObject({ reason: 'read-only' });
    expect(readFileSync(a, 'utf8')).toBe('shared');
    expect(readFileSync(locked, 'utf8')).toBe('old');
    expect(leftovers(dir)).toEqual([]);
    chmodSync(locked, 0o644);
    // Writable by anyone at all is not read-only, though its owner may not write it.
    const grouped = join(dir, 'grouped.json');
    writeFileSync(grouped, 'old');
    chmodSync(grouped, 0o464);
    symlinkSync(grouped, join(dir, 'to-grouped.json'));
    await write(join(dir, 'to-grouped.json'), 'new');
    expect(readFileSync(grouped, 'utf8')).toBe('new');
    expect(statSync(grouped).mode & 0o777).toBe(0o464);
  });

  it('refuses anything but a file, leaving it as it is', async () => {
    const dir = folder();
    mkdirSync(join(dir, 'page.json'));
    await expect(write(join(dir, 'page.json'), 'new')).rejects.toMatchObject({ name: 'WriteRefused', reason: 'not-a-file' });
    expect(statSync(join(dir, 'page.json')).isDirectory()).toBe(true);
    expect(readdirSync(dir)).toEqual(['page.json']);
    if (!posix) return;
    execFileSync('mkfifo', [join(dir, 'pipe.json')]);
    await expect(write(join(dir, 'pipe.json'), 'new')).rejects.toMatchObject({ reason: 'not-a-file' });
    expect(lstatSync(join(dir, 'pipe.json')).isFIFO()).toBe(true);
  });

  it('refuses a read-only file, leaving it as it is', async () => {
    const dir = folder();
    const path = join(dir, 'locked.json');
    writeFileSync(path, 'old');
    chmodSync(path, 0o444);
    await expect(write(path, 'new')).rejects.toMatchObject({ name: 'WriteRefused', reason: 'read-only' });
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['locked.json']);
    // Refused even when the write asks for a mode of its own.
    await expect(write(path, 'new', 0o600)).rejects.toMatchObject({ reason: 'read-only' });
    chmodSync(path, 0o644);
  });

  it.skipIf(!posix)('keeps the permission bits of the file it replaces, even ones the umask would take away', async () => {
    const dir = folder();
    const path = join(dir, 'tool.sh');
    writeFileSync(path, 'old');
    // 0o464 is writable by its group alone, and 0o200 by its owner alone: neither is read-only.
    for (const mode of [0o755, 0o666, 0o640, 0o600, 0o464, 0o200]) {
      chmodSync(path, mode);
      await write(path, `new ${mode}`);
      expect(statSync(path).mode & 0o777).toBe(mode);
      // A file its owner may not read is still written: read back once it may be.
      chmodSync(path, 0o600);
      expect(readFileSync(path, 'utf8')).toBe(`new ${mode}`);
    }
    expect(leftovers(dir)).toEqual([]);
  });

  it.skipIf(!posix)('keeps the set-group bit of the file it replaces', async ({ skip }) => {
    const dir = folder();
    const path = join(dir, 'tool');
    writeFileSync(path, 'old');
    chmodSync(path, 0o2755);
    if ((statSync(path).mode & 0o7777) !== 0o2755) skip(); // A system that takes it away from its owner here.
    await write(path, 'new');
    expect(statSync(path).mode & 0o7777).toBe(0o2755);
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it.skipIf(!posix)('refuses a file whose set-group bit its replacement would silently lose, leaving it as it is', async ({ skip }) => {
    const dir = folder();
    const path = join(dir, 'tool');
    writeFileSync(path, 'old');
    chmodSync(path, 0o2755);
    if ((statSync(path).mode & 0o7777) !== 0o2755) skip();
    // As Linux does for an owner outside the file's group: the bit is dropped, and the change still succeeds.
    const handle = await fsp.open(path, 'r');
    const proto = Object.getPrototypeOf(handle) as { chmod: (mode: number) => Promise<void> };
    await handle.close();
    const chmod = proto.chmod;
    vi.spyOn(proto, 'chmod').mockImplementation(function (this: unknown, m: number) {
      return chmod.call(this, m & ~0o6000);
    });
    await expect(write(path, 'new')).rejects.toMatchObject({ name: 'WriteRefused', reason: 'mode' });
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(statSync(path).mode & 0o7777).toBe(0o2755);
    expect(leftovers(dir)).toEqual([]);
  });

  it.skipIf(!posix)('gives a new file the mode a write asks for over the one it replaces', async () => {
    const dir = folder();
    const path = join(dir, 'secret.json');
    writeFileSync(path, 'old');
    for (const mode of [0o600, 0o640]) {
      chmodSync(path, 0o644);
      await write(path, 'new', mode);
      expect(statSync(path).mode & 0o777).toBe(mode);
    }
  });

  it.skipIf(!posix)('keeps the group of the file it replaces', async ({ skip }) => {
    const dir = folder();
    const probe = join(dir, 'probe');
    writeFileSync(probe, '');
    const fresh = statSync(probe).gid;
    rmSync(probe);
    const path = join(dir, 'shared.json');
    writeFileSync(path, 'old');
    // Any other group this user is in, which the owner may give a file without any privilege.
    const other = (process.getgroups?.() ?? []).find((g) => {
      if (g === fresh) return false;
      try {
        chownSync(path, process.getuid!(), g);
        return true;
      } catch {
        return false;
      }
    });
    if (other === undefined) skip(); // A user in one group only: nothing to tell apart.
    await write(path, 'new');
    expect(statSync(path).gid).toBe(other);
    expect(statSync(path).uid).toBe(process.getuid!());
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it.skipIf(!posix)('refuses a file whose owner it cannot keep, leaving it as it is', async () => {
    const dir = folder();
    const path = join(dir, 'theirs.json');
    writeFileSync(path, 'old');
    const st = statSync(path);
    // The file reads as someone else's, and giving the new file to them is refused, as it is without privilege.
    const lstat = fsp.lstat.bind(fsp);
    vi.spyOn(fsp, 'lstat').mockImplementation((async (p: string, o?: object) => {
      const got = await lstat(p, o as never);
      if (p !== path) return got;
      return Object.assign(got, { uid: typeof got.uid === 'bigint' ? got.uid + 1n : got.uid + 1 });
    }) as typeof fsp.lstat);
    const handle = await fsp.open(path, 'r');
    const proto = Object.getPrototypeOf(handle) as { chown: (uid: number, gid: number) => Promise<void> };
    await handle.close();
    const chown = vi
      .spyOn(proto, 'chown')
      .mockRejectedValue(Object.assign(new Error('EPERM: operation not permitted, fchown'), { code: 'EPERM' }));
    await expect(write(path, 'new')).rejects.toMatchObject({ name: 'WriteRefused', reason: 'owner' });
    // Only what differs is changed: -1 leaves the group as it is.
    expect(chown).toHaveBeenCalledWith(st.uid + 1, -1);
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(readdirSync(dir)).toEqual(['theirs.json']);
  });

  it('writes a new file, and an ordinary one, as before', async () => {
    const dir = folder();
    const path = join(dir, 'nested', 'page.json');
    await write(path, 'first');
    expect(readFileSync(path, 'utf8')).toBe('first');
    await write(path, 'second');
    expect(readFileSync(path, 'utf8')).toBe('second');
    expect(leftovers(join(dir, 'nested'))).toEqual([]);
  });
});

describe('rename retries (#4571)', () => {
  it('waits out a busy file on every platform, and only that on macOS and Linux', async () => {
    for (const platform of ['darwin', 'linux', 'win32'] as const) {
      let calls = 0;
      const codes = ['EBUSY'];
      let t = 0;
      await renameReplacing('a.tmp', 'a.json', {
        platform,
        rename: async () => {
          calls++;
          const code = codes.shift();
          if (code) throw fail(code);
        },
        now: () => t,
        sleep: async (ms) => void (t += ms)
      });
      expect(calls).toBe(2);
    }
    for (const platform of ['darwin', 'linux'] as const) {
      for (const code of ['EPERM', 'EACCES']) {
        let calls = 0;
        await expect(
          renameReplacing('a.tmp', 'a.json', {
            platform,
            rename: async () => {
              calls++;
              throw fail(code);
            },
            sleep: async () => undefined
          })
        ).rejects.toMatchObject({ code });
        expect(calls).toBe(1);
      }
    }
  });

  it('stops with a conflict, renaming nothing more, when the file it would replace changes between tries', async () => {
    const dir = folder();
    const target = join(dir, 'page.json');
    writeFileSync(target, 'old');
    writeFileSync(join(dir, 'page.tmp'), 'new');
    let calls = 0;
    await expect(
      renameReplacing(join(dir, 'page.tmp'), target, {
        platform: 'linux',
        rename: async () => {
          calls++;
          // Someone else saves the file while it is held.
          writeFileSync(target, 'saved by another program');
          throw fail('EBUSY');
        },
        sleep: async () => undefined
      })
    ).rejects.toBeInstanceOf(RenameConflict);
    expect(calls).toBe(1);
    expect(readFileSync(target, 'utf8')).toBe('saved by another program');
  });

  it('counts a change that keeps the size, and one on a later try, as a change', async () => {
    for (const on of [1, 2]) {
      const dir = folder();
      const target = join(dir, 'page.json');
      writeFileSync(target, 'old');
      let calls = 0;
      await expect(
        renameReplacing(join(dir, 'page.tmp'), target, {
          platform: 'linux',
          rename: async () => {
            if (++calls === on) {
              // The same number of bytes, saved at a time of its own (a clock too coarse could give the same one).
              writeFileSync(target, 'odd');
              utimesSync(target, new Date(2000, 0, 1), new Date(2000, 0, 1));
            }
            throw fail('EBUSY');
          },
          sleep: async () => undefined
        })
      ).rejects.toBeInstanceOf(RenameConflict);
      expect(calls).toBe(on);
      expect(readFileSync(target, 'utf8')).toBe('odd');
    }
  });

  it('counts a file that appears, or goes, between tries as a change', async () => {
    for (const before of [true, false]) {
      const dir = folder();
      const target = join(dir, 'page.json');
      if (before) writeFileSync(target, 'old');
      let calls = 0;
      await expect(
        renameReplacing(join(dir, 'page.tmp'), target, {
          platform: 'linux',
          rename: async () => {
            calls++;
            if (before) rmSync(target);
            else writeFileSync(target, 'made by another program');
            throw fail('EBUSY');
          },
          sleep: async () => undefined
        })
      ).rejects.toMatchObject({ name: 'RenameConflict' });
      expect(calls).toBe(1);
    }
  });

  it('retries while the file it would replace stays as it was', async () => {
    const dir = folder();
    const target = join(dir, 'page.json');
    writeFileSync(target, 'old');
    writeFileSync(join(dir, 'page.tmp'), 'new');
    let refused = 0;
    await renameReplacing(join(dir, 'page.tmp'), target, {
      platform: 'linux',
      rename: async (from, to) => {
        if (refused++ < 2) throw fail('EBUSY');
        await fsp.rename(from, to);
      },
      sleep: async () => undefined
    });
    expect(refused).toBe(3);
    expect(readFileSync(target, 'utf8')).toBe('new');
  });

  it('leaves another program’s save in place when it lands while a write waits, and no temporary file', async () => {
    const dir = folder();
    const path = join(dir, 'page.json');
    writeFileSync(path, 'old');
    const rename = vi.spyOn(fsp, 'rename').mockImplementation(async () => {
      writeFileSync(path, 'saved by another program');
      throw fail('EBUSY');
    });
    await expect(atomicWrite(path, 'new')).rejects.toBeInstanceOf(RenameConflict);
    expect(rename).toHaveBeenCalledTimes(1);
    expect(readFileSync(path, 'utf8')).toBe('saved by another program');
    expect(readdirSync(dir)).toEqual(['page.json']);
    const staged = await stageWrite(path, 'new');
    await expect(staged.replace()).rejects.toBeInstanceOf(RenameConflict);
    expect(staged.replaced).toBe(false);
    expect(readdirSync(dir)).toEqual(['page.json']);
  });

  it.skipIf(!posix)(
    'replaces nothing when a link it writes through is led to another file, before the first try or between tries',
    async () => {
      const dir = folder();
      const [a, b, link] = ['a.json', 'b.json', 'current.json'].map((f) => join(dir, f));
      writeFileSync(a, 'a');
      writeFileSync(b, 'b');
      const retarget = () => {
        rmSync(link);
        symlinkSync(b, link);
      };
      symlinkSync(a, link);
      const staged = await stageWrite(link, 'new');
      retarget();
      await expect(staged.replace()).rejects.toBeInstanceOf(RenameConflict);
      symlinkSync(a, join(dir, 'next.json'));
      const rename = vi.spyOn(fsp, 'rename').mockImplementationOnce(async () => {
        rmSync(join(dir, 'next.json'));
        symlinkSync(b, join(dir, 'next.json'));
        throw fail('EBUSY');
      });
      await expect(atomicWrite(join(dir, 'next.json'), 'new')).rejects.toBeInstanceOf(RenameConflict);
      expect(rename).toHaveBeenCalledTimes(1);
      expect(readFileSync(a, 'utf8')).toBe('a');
      expect(readFileSync(b, 'utf8')).toBe('b');
      expect(leftovers(dir)).toEqual([]);
    }
  );

  it('asks a staged write’s own check again before each retry, replacing nothing once it says no', async () => {
    const dir = folder();
    const path = join(dir, 'journal.json');
    writeFileSync(path, 'old');
    const staged = await stageWrite(path, 'new');
    vi.spyOn(fsp, 'rename').mockRejectedValueOnce(fail('EBUSY'));
    const answers = [true, false];
    const check = vi.fn(async () => answers.shift()!);
    expect(await staged.replace(check)).toBe(false);
    expect(check).toHaveBeenCalledTimes(2);
    expect(staged.replaced).toBe(false);
    expect(readFileSync(path, 'utf8')).toBe('old');
    expect(leftovers(dir)).toEqual([]);
  });
});

describe('writing several files together (#4571)', () => {
  it.skipIf(!posix)('refuses two that lead to one file, writing neither', async () => {
    const dir = folder();
    const [pkg, lock] = ['package.json', 'package-lock.json'].map((f) => join(dir, f));
    writeFileSync(pkg, 'pkg');
    symlinkSync(pkg, lock);
    await expect(
      stageWrites([
        { path: lock, data: 'new lock' },
        { path: pkg, data: 'new pkg' }
      ])
    ).rejects.toMatchObject({ name: 'WriteRefused', reason: 'same-file', path: pkg });
    expect(readFileSync(pkg, 'utf8')).toBe('pkg');
    expect(leftovers(dir)).toEqual([]);
    // Two paths to one file through a linked folder, and the third of a batch.
    mkdirSync(join(dir, 'real'));
    writeFileSync(join(dir, 'real', 'page.json'), 'page');
    symlinkSync(join(dir, 'real'), join(dir, 'alias'));
    await expect(
      stageWrites([
        { path: join(dir, 'other.json'), data: 'other' },
        { path: join(dir, 'real', 'page.json'), data: 'one' },
        { path: join(dir, 'alias', 'page.json'), data: 'two' }
      ])
    ).rejects.toMatchObject({ reason: 'same-file', path: join(dir, 'alias', 'page.json') });
    expect(readFileSync(join(dir, 'real', 'page.json'), 'utf8')).toBe('page');
    expect(leftovers(join(dir, 'real'))).toEqual([]);
    // And two paths to one new file.
    await expect(
      stageWrites([
        { path: join(dir, 'real', 'new.json'), data: 'one' },
        { path: join(dir, 'alias', 'new.json'), data: 'two' }
      ])
    ).rejects.toMatchObject({ reason: 'same-file' });
    expect(readdirSync(join(dir, 'real')).sort()).toEqual(['page.json']);
  });

  it.skipIf(!posix)('follows a link only into the folder it is told to keep to, checked as the write starts', async () => {
    const project = folder();
    const outside = folder();
    writeFileSync(join(project, 'inner.json'), 'inner');
    writeFileSync(join(outside, 'theirs.json'), 'theirs');
    symlinkSync(join(project, 'inner.json'), join(project, 'in.json'));
    symlinkSync(join(outside, 'theirs.json'), join(project, 'out.json'));
    expect(await atomicWrite(join(project, 'in.json'), 'new', { within: project })).toBe(true);
    expect(readFileSync(join(project, 'inner.json'), 'utf8')).toBe('new');
    await expect(atomicWrite(join(project, 'out.json'), 'new', { within: project })).rejects.toMatchObject({
      name: 'WriteRefused',
      reason: 'outside'
    });
    await expect(stageWrites([{ path: join(project, 'out.json'), data: 'new' }], { within: project })).rejects.toMatchObject({
      reason: 'outside'
    });
    // A sibling folder whose name starts with the project's is not in it.
    const sibling = `${project}-copy`;
    mkdirSync(sibling);
    dirs.push(sibling);
    writeFileSync(join(sibling, 'near.json'), 'near');
    symlinkSync(join(sibling, 'near.json'), join(project, 'near.json'));
    await expect(atomicWrite(join(project, 'near.json'), 'new', { within: project })).rejects.toMatchObject({ reason: 'outside' });
    expect(readFileSync(join(outside, 'theirs.json'), 'utf8')).toBe('theirs');
    expect(readFileSync(join(sibling, 'near.json'), 'utf8')).toBe('near');
    expect(leftovers(project)).toEqual([]);
  });
});

describe('the project’s own folder (#4571)', () => {
  it.skipIf(!posix)('replaces whatever is in .siteorigin as it is, never writing through a link there', async () => {
    const project = folder();
    const outside = folder();
    const store = join(project, '.siteorigin');
    mkdirSync(store);
    writeFileSync(join(outside, 'other.json'), 'someone else’s');
    symlinkSync(join(outside, 'other.json'), join(store, 'sync-status.json'));
    symlinkSync(join(outside, 'other.json'), join(store, 'journal.json'));
    writeFileSync(join(store, 'state.json'), 'old');
    chmodSync(join(store, 'state.json'), 0o444);
    expect(await atomicWrite(join(store, 'sync-status.json'), 'status')).toBe(true);
    const [journal] = await stageWrites([{ path: join(store, 'journal.json'), data: 'journal' }]);
    expect(await journal.replace()).toBe(true);
    await syncStaged([journal]);
    expect(await atomicWrite(join(store, 'state.json'), 'state')).toBe(true);
    // Whatever its case, as a case-insensitive disk finds it.
    const shouted = join(folder(), '.SITEORIGIN');
    mkdirSync(shouted);
    symlinkSync(join(outside, 'other.json'), join(shouted, 'cache.json'));
    expect(await atomicWrite(join(shouted, 'cache.json'), 'cache')).toBe(true);
    expect(lstatSync(join(shouted, 'cache.json')).isFile()).toBe(true);
    // A folder whose name only holds a backslash and the name (one name on macOS and Linux) is no app folder.
    if (posix) {
      const odd = join(folder(), 'client\\.siteorigin\\handoff');
      mkdirSync(odd);
      writeFileSync(join(odd, 'page.json'), 'old');
      chmodSync(join(odd, 'page.json'), 0o444);
      await expect(atomicWrite(join(odd, 'page.json'), 'new')).rejects.toMatchObject({ reason: 'read-only' });
      chmodSync(join(odd, 'page.json'), 0o644);
    }
    expect(readFileSync(join(outside, 'other.json'), 'utf8')).toBe('someone else’s');
    for (const [name, text] of [
      ['sync-status.json', 'status'],
      ['journal.json', 'journal'],
      ['state.json', 'state']
    ]) {
      expect(lstatSync(join(store, name)).isFile()).toBe(true);
      expect(readFileSync(join(store, name), 'utf8')).toBe(text);
    }
    // The folder flushed for one written there is its own, never one a link there led to.
    symlinkSync(join(outside, 'other.json'), join(store, 'thumbs.json'));
    expect(await landingDir(join(store, 'thumbs.json'), project)).toBe(store);
  });

  it.skipIf(!posix)('flushes the folder a link elsewhere leads to, for what was written through it', async () => {
    const dir = folder();
    mkdirSync(join(dir, 'real'));
    writeFileSync(join(dir, 'real', 'page.json'), '');
    symlinkSync(join(dir, 'real', 'page.json'), join(dir, 'page.json'));
    expect(await landingDir(join(dir, 'page.json'), dir)).toBe(join(dir, 'real'));
    expect(await landingDir(join(dir, 'real', 'page.json'), dir)).toBe(join(dir, 'real'));
    expect(await landingDir(join(dir, 'missing.json'), dir)).toBe(dir);
    // A link to nowhere, and one that leads out of the project, which no write went through: the link's own folder.
    symlinkSync(join(dir, 'gone.json'), join(dir, 'nowhere.json'));
    expect(await landingDir(join(dir, 'nowhere.json'), dir)).toBe(dir);
    const outside = folder();
    writeFileSync(join(outside, 'theirs.json'), '');
    symlinkSync(join(outside, 'theirs.json'), join(dir, 'out.json'));
    expect(await landingDir(join(dir, 'out.json'), dir)).toBe(dir);
    // One that leads to the project's own folder, never a file a write went through: never the folder above it.
    symlinkSync(dir, join(dir, 'root.json'));
    expect(await landingDir(join(dir, 'root.json'), dir)).toBe(dir);
  });
});

/**
 * Make flushing `dir` (or any path `dir` says yes to) fail with `code`, as a disk does that cannot complete it; every
 * other open is real. The paths it failed are in `failed`.
 */
function failFlushOf(dir: string | ((path: string) => boolean), code: string) {
  const open = fsp.open.bind(fsp);
  const failed: string[] = [];
  const spy = vi.spyOn(fsp, 'open').mockImplementation((async (...args: Parameters<typeof fsp.open>) => {
    const handle = await open(...args);
    const path = String(args[0]);
    if (typeof dir === 'string' ? path !== dir : !dir(path)) return handle;
    failed.push(path);
    handle.sync = async () => {
      throw Object.assign(new Error(`${code}: i/o error, fsync`), { code });
    };
    return handle;
  }) as typeof fsp.open);
  return Object.assign(spy, { failed });
}

describe('a folder that cannot be flushed once the file is in place (#4571)', () => {
  it('says the write is not durable, with the file replaced and nothing left behind', async () => {
    const dir = folder();
    const path = join(dir, 'page.json');
    writeFileSync(path, 'old');
    failFlushOf(dir, 'EIO');
    const error = await atomicWrite(path, 'new').then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(WriteNotDurable);
    expect(error).toMatchObject({ code: 'not-durable', dir, paths: [path], cause: { code: 'EIO' } });
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['page.json']);
  });

  it.skipIf(!posix)('names the link it was asked to write, and the folder of the file it leads to', async () => {
    const dir = folder();
    const real = join(dir, 'real');
    mkdirSync(real);
    writeFileSync(join(real, 'page.json'), 'old');
    const link = join(dir, 'page.json');
    symlinkSync(join(real, 'page.json'), link);
    failFlushOf(real, 'EIO');
    await expect(atomicWrite(link, 'new')).rejects.toMatchObject({ code: 'not-durable', dir: real, paths: [link] });
    const [staged] = await stageWrites([{ path: link, data: 'newer' }]);
    expect(await staged.replace()).toBe(true);
    await expect(syncStaged([staged])).rejects.toMatchObject({ code: 'not-durable', dir: real, paths: [link] });
    expect(readFileSync(join(real, 'page.json'), 'utf8')).toBe('newer');
  });

  it('flushes every folder even once one cannot be, naming only the files in those that could not', async () => {
    const dir = folder();
    const [a, b] = ['a', 'b'].map((f) => join(dir, f));
    const files = [join(a, '1.json'), join(a, '2.json'), join(b, '3.json')];
    const staged = await stageWrites(files.map((path) => ({ path, data: 'new' })));
    for (const s of staged) expect(await s.replace()).toBe(true);
    const flush = failFlushOf(a, 'EIO');
    const error = await syncStaged(staged).then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toMatchObject({ code: 'not-durable', dir: a });
    expect((error as WriteNotDurable).paths.sort()).toEqual(files.slice(0, 2).sort());
    expect(flush.mock.calls.map(([p]) => p)).toContain(b);
  });

  it('says so for staged writes, naming each file replaced in that folder', async () => {
    const dir = folder();
    const files = [join(dir, 'a.json'), join(dir, 'b.json')];
    const staged = await stageWrites(files.map((path) => ({ path, data: 'new' })));
    for (const s of staged) expect(await s.replace()).toBe(true);
    failFlushOf(dir, 'EIO');
    const error = await syncStaged(staged).then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toBeInstanceOf(WriteNotDurable);
    expect((error as WriteNotDurable).dir).toBe(dir);
    expect((error as WriteNotDurable).paths.sort()).toEqual(files.sort());
    expect(staged.every((s) => s.replaced)).toBe(true);
    for (const f of files) expect(readFileSync(f, 'utf8')).toBe('new');
  });

  it('still takes a folder the system cannot flush at all for flushed, as before', async () => {
    const dir = folder();
    const path = join(dir, 'page.json');
    const flush = failFlushOf(dir, 'EINVAL');
    expect(await atomicWrite(path, 'new')).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('new');
    expect(flush.failed).toContain(dir);
  });

  it('is an ordinary failure, not a not-durable one, when nothing was replaced yet', async () => {
    const dir = folder();
    const path = join(dir, 'new-folder', 'page.json');
    // The new folder's parent cannot be flushed: that happens before any file takes the path.
    failFlushOf(dir, 'EIO');
    const error = await atomicWrite(path, 'new').then(
      () => null,
      (e: unknown) => e
    );
    expect(error).toMatchObject({ code: 'EIO' });
    expect(error).not.toBeInstanceOf(WriteNotDurable);
    // Nor when it is the new file itself that cannot be flushed: the old one is still in place.
    vi.restoreAllMocks();
    const page = join(dir, 'page.json');
    writeFileSync(page, 'old');
    failFlushOf((p) => p.endsWith('.tmp'), 'EIO');
    const second = await atomicWrite(page, 'new').then(
      () => null,
      (e: unknown) => e
    );
    expect(second).toMatchObject({ code: 'EIO' });
    expect(second).not.toBeInstanceOf(WriteNotDurable);
    expect(readFileSync(page, 'utf8')).toBe('old');
    expect(leftovers(dir)).toEqual([]);
  });

  it('never flushes the folder of a write that was not asked to be durable', async () => {
    const dir = folder();
    const path = join(dir, 'variant.svelte');
    // Neither the folder nor the new file itself.
    failFlushOf(() => true, 'EIO');
    expect(await atomicWrite(path, 'new', { durable: false })).toBe(true);
    expect(readFileSync(path, 'utf8')).toBe('new');
  });
});

describe('replacing whatever is at the path, for a copy of the app’s own (#4571)', () => {
  it.skipIf(!posix)('replaces a link, a file with other names and a read-only file by a new file, as a rename alone would', async () => {
    const dir = folder();
    const outside = folder();
    writeFileSync(join(outside, 'original.jpg'), 'original');
    symlinkSync(join(outside, 'original.jpg'), join(dir, 'linked.jpg'));
    linkSync(join(outside, 'original.jpg'), join(dir, 'hard.jpg'));
    writeFileSync(join(dir, 'locked.json'), 'old');
    chmodSync(join(dir, 'locked.json'), 0o444);
    expect(await atomicWrite(join(dir, 'linked.jpg'), 'cleaned', { replaceEntry: true })).toBe(true);
    expect(await atomicWrite(join(dir, 'hard.jpg'), 'cleaned', { replaceEntry: true })).toBe(true);
    expect(await atomicWrite(join(dir, 'locked.json'), 'new', { replaceEntry: true, mode: 0o444 })).toBe(true);
    expect(readFileSync(join(outside, 'original.jpg'), 'utf8')).toBe('original');
    expect(lstatSync(join(dir, 'linked.jpg')).isFile()).toBe(true);
    expect(readFileSync(join(dir, 'linked.jpg'), 'utf8')).toBe('cleaned');
    expect(statSync(join(dir, 'hard.jpg')).nlink).toBe(1);
    expect(statSync(join(dir, 'locked.json')).mode & 0o777).toBe(0o444);
    expect(readFileSync(join(dir, 'locked.json'), 'utf8')).toBe('new');
    expect(leftovers(dir)).toEqual([]);
    chmodSync(join(dir, 'locked.json'), 0o644);
  });
});

describe('a chosen place to save that is a link (#4571)', () => {
  it.skipIf(!posix)('is judged by the file the link leads to, which a write now reaches', () => {
    const project = folder();
    const outside = folder();
    writeFileSync(join(project, 'page.json'), 'the project’s own');
    symlinkSync(join(project, 'page.json'), join(outside, 'export.csv'));
    expect(isInside(project, join(outside, 'export.csv'))).toBe(true);
    // A link out of the project, or one that leads nowhere, is judged as before.
    writeFileSync(join(outside, 'elsewhere.csv'), '');
    symlinkSync(join(outside, 'elsewhere.csv'), join(outside, 'plain.csv'));
    expect(isInside(project, join(outside, 'plain.csv'))).toBe(false);
    symlinkSync(join(project, 'missing.json'), join(outside, 'nowhere.csv'));
    expect(isInside(project, join(outside, 'nowhere.csv'))).toBe(false);
    expect(isInside(project, join(project, 'new.csv'))).toBe(true);
    expect(isInside(project, join(outside, 'new.csv'))).toBe(false);
    // A link in the project that leads out of it is still in it: a ZIP or review sheet saved there replaces the link.
    symlinkSync(join(outside, 'elsewhere.csv'), join(project, 'out.csv'));
    expect(isInside(project, join(project, 'out.csv'))).toBe(true);
  });

  it.skipIf(!posix)('follows a link as the system does, even through `..` after a linked folder', async () => {
    const project = folder();
    const outside = folder();
    mkdirSync(join(project, 'sub'));
    for (const d of [project, outside]) writeFileSync(join(d, 'data.csv'), 'old');
    symlinkSync(join(project, 'sub'), join(outside, 'portal'));
    symlinkSync('portal/../data.csv', join(outside, 'export.csv'));
    expect(isInside(project, join(outside, 'export.csv'))).toBe(true);
    // Where a write through it lands, as the check said.
    await atomicWrite(join(outside, 'export.csv'), 'new');
    expect(readFileSync(join(project, 'data.csv'), 'utf8')).toBe('new');
    expect(readFileSync(join(outside, 'data.csv'), 'utf8')).toBe('old');
  });
});
