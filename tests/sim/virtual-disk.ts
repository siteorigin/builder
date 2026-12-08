/**
 * An in-memory disk for the edit pipeline simulator (#4574): the real ProjectSession reads and writes a project
 * through it, with no file reaching the operating system, and the simulator injects faults (a full disk, an I/O error,
 * a folder that cannot be flushed, a file held busy) and external edits at named calls.
 *
 * It keeps what POSIX keeps and the session relies on: a file is an inode that several names (hard links) and open
 * handles can hold, so a handle opened before a rename-over still reads the file it opened; stats carry a device,
 * inode, size and nanosecond modification and change times, so a stamp (stampOf) changes with every write; a file's
 * data and a folder's entries are flushed separately, so what a power loss would keep (`durableFiles`) can be told
 * from what is visible (`files`). Symbolic links are not modelled: the link cases are tests/unit/atomic-write-targets'.
 *
 * `mount` installs it under the real `node:fs` and `node:fs/promises`, in place, so every module sees it, the ones the
 * unit test setup loaded before any test file could mock them included. Paths under the disk's root are the disk's;
 * any other path still reaches the real file system (the test runner's own reads), but is recorded as a violation
 * while the disk is armed, as is any file system call the disk does not implement on one of its paths.
 */
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { constants as osConstants } from 'node:os';
import { isAbsolute, resolve as resolvePath, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
type FsModule = typeof import('node:fs');
const realFs = require('node:fs') as FsModule;
const C = realFs.constants;

/** Which kind of call a fault or hook is for. `write` is any write through a handle, `sync` a flush of a file or folder. */
export type DiskOp = 'open' | 'read' | 'write' | 'sync' | 'rename' | 'remove' | 'mkdir' | 'link' | 'chmod' | 'utimes';

/** A one-shot failure: the `nth` call (1 by default) of `op` on a path matching `path` fails with `code`. */
export interface Fault {
  label: string;
  op: DiskOp;
  /** The project-relative POSIX path (for a rename, where the file goes), exactly or by pattern. */
  path: string | RegExp;
  code: string;
  nth?: number;
  /** Run as the fault fires, before the call fails, with the path: an external edit landing while the app waits, say. */
  also?: (rel: string) => void;
}

/** A one-shot interleaving: `run` is called just before (or just after) the first call of `op` on a matching path. */
export interface Hook {
  label: string;
  op: DiskOp;
  path: string | RegExp;
  when: 'before' | 'after';
  run: (rel: string) => void;
}

interface Inode {
  ino: number;
  dir: boolean;
  mode: number;
  nlink: number;
  mtimeNs: bigint;
  ctimeNs: bigint;
  birthNs: bigint;
  data: Buffer;
  /** The data as last flushed; null for a file never flushed. */
  flushed: Buffer | null;
  entries: Map<string, Inode>;
  /** A folder's entries as last flushed. */
  flushedEntries: Map<string, Inode>;
}

const UID = 1000;
const GID = 1000;
const UMASK = 0o022;
let devices = 0;

function errnoOf(code: string): number {
  const n = (osConstants.errno as Record<string, number | undefined>)[code];
  return n === undefined ? -1 : -n;
}

function failure(code: string, syscall: string, path?: string, dest?: string): NodeJS.ErrnoException {
  const e = new Error(`${code}: simulated, ${syscall}${path ? ` '${path}'` : ''}${dest ? ` -> '${dest}'` : ''}`) as NodeJS.ErrnoException;
  e.code = code;
  e.errno = errnoOf(code);
  e.syscall = syscall;
  if (path) e.path = path;
  if (dest) (e as { dest?: string }).dest = dest;
  return e;
}

const matches = (pattern: string | RegExp, rel: string) => (typeof pattern === 'string' ? pattern === rel : pattern.test(rel));

/** A stat of an inode as Node gives it, numbers or (with `bigint`) bigints, with the predicates the session calls. */
function statOf(node: Inode, dev: number, bigint: boolean) {
  const type = node.dir ? C.S_IFDIR : C.S_IFREG;
  const size = node.dir ? 64 : node.data.length;
  const ms = (ns: bigint) => Number(ns / 1_000_000n) + Number(ns % 1_000_000n) / 1e6;
  const n = (v: number) => (bigint ? BigInt(v) : v);
  const base = {
    dev: n(dev),
    ino: n(node.ino),
    mode: n(type | node.mode),
    nlink: n(node.nlink),
    uid: n(UID),
    gid: n(GID),
    rdev: n(0),
    size: n(size),
    blksize: n(4096),
    blocks: n(Math.ceil(size / 512)),
    atimeMs: bigint ? node.mtimeNs / 1_000_000n : ms(node.mtimeNs),
    mtimeMs: bigint ? node.mtimeNs / 1_000_000n : ms(node.mtimeNs),
    ctimeMs: bigint ? node.ctimeNs / 1_000_000n : ms(node.ctimeNs),
    birthtimeMs: bigint ? node.birthNs / 1_000_000n : ms(node.birthNs),
    atime: new Date(Number(node.mtimeNs / 1_000_000n)),
    mtime: new Date(Number(node.mtimeNs / 1_000_000n)),
    ctime: new Date(Number(node.ctimeNs / 1_000_000n)),
    birthtime: new Date(Number(node.birthNs / 1_000_000n)),
    isFile: () => !node.dir,
    isDirectory: () => node.dir,
    isSymbolicLink: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false
  };
  return bigint ? { ...base, atimeNs: node.mtimeNs, mtimeNs: node.mtimeNs, ctimeNs: node.ctimeNs, birthtimeNs: node.birthNs } : base;
}

function direntOf(name: string, parent: string, node: Inode) {
  return {
    name,
    parentPath: parent,
    path: parent,
    isFile: () => !node.dir,
    isDirectory: () => node.dir,
    isSymbolicLink: () => false,
    isFIFO: () => false,
    isSocket: () => false,
    isBlockDevice: () => false,
    isCharacterDevice: () => false
  };
}

function encodingOf(options: unknown): BufferEncoding | null {
  if (typeof options === 'string') return options as BufferEncoding;
  if (options && typeof options === 'object' && 'encoding' in options)
    return ((options as { encoding?: BufferEncoding | null }).encoding ?? null) as BufferEncoding | null;
  return null;
}

const bytesOf = (data: unknown, encoding: BufferEncoding | null = 'utf8'): Buffer =>
  typeof data === 'string'
    ? Buffer.from(data, encoding ?? 'utf8')
    : Buffer.isBuffer(data)
      ? Buffer.from(data)
      : ArrayBuffer.isView(data)
        ? Buffer.from(data.buffer, data.byteOffset, data.byteLength)
        : Buffer.from(String(data));

interface OpenFlags {
  read: boolean;
  write: boolean;
  create: boolean;
  exclusive: boolean;
  truncate: boolean;
  append: boolean;
}

function flagsOf(flags: unknown): OpenFlags {
  if (flags === undefined || flags === null) flags = 'r';
  if (typeof flags === 'string') {
    const table: Record<string, OpenFlags> = {
      r: { read: true, write: false, create: false, exclusive: false, truncate: false, append: false },
      rs: { read: true, write: false, create: false, exclusive: false, truncate: false, append: false },
      'r+': { read: true, write: true, create: false, exclusive: false, truncate: false, append: false },
      'rs+': { read: true, write: true, create: false, exclusive: false, truncate: false, append: false },
      w: { read: false, write: true, create: true, exclusive: false, truncate: true, append: false },
      wx: { read: false, write: true, create: true, exclusive: true, truncate: true, append: false },
      'w+': { read: true, write: true, create: true, exclusive: false, truncate: true, append: false },
      'wx+': { read: true, write: true, create: true, exclusive: true, truncate: true, append: false },
      a: { read: false, write: true, create: true, exclusive: false, truncate: false, append: true },
      ax: { read: false, write: true, create: true, exclusive: true, truncate: false, append: true },
      'a+': { read: true, write: true, create: true, exclusive: false, truncate: false, append: true }
    };
    const f = table[flags];
    if (!f) throw new Error(`The simulated disk does not know the open flags "${flags}".`);
    return f;
  }
  if (typeof flags !== 'number') throw new Error(`The simulated disk does not know the open flags ${String(flags)}.`);
  const access = flags & (C.O_WRONLY | C.O_RDWR);
  return {
    read: access !== C.O_WRONLY,
    write: access !== C.O_RDONLY,
    create: (flags & C.O_CREAT) !== 0,
    exclusive: (flags & C.O_EXCL) !== 0,
    truncate: (flags & C.O_TRUNC) !== 0,
    append: (flags & C.O_APPEND) !== 0
  };
}

/** A handle on an open file or folder: holds its inode whatever happens to the name it was opened by. */
class Handle {
  private position = 0;
  private open = true;

  constructor(
    private readonly disk: VirtualDisk,
    private readonly node: Inode,
    private readonly flags: OpenFlags,
    private readonly id: number,
    readonly rel: string,
    private readonly abs: string
  ) {}

  get fd(): number {
    return this.open ? this.id : -1;
  }

  private live(syscall: string) {
    if (!this.open) throw failure('EBADF', syscall, this.abs);
  }

  async stat(options?: { bigint?: boolean }) {
    this.live('fstat');
    return statOf(this.node, this.disk.dev, !!options?.bigint);
  }

  async readFile(options?: unknown) {
    this.live('read');
    if (this.node.dir) throw failure('EISDIR', 'read', this.abs);
    if (!this.flags.read) throw failure('EBADF', 'read', this.abs);
    this.disk.step('read', this.rel, 'read', this.abs);
    const bytes = Buffer.from(this.node.data.subarray(this.position));
    this.position = this.node.data.length;
    const enc = encodingOf(options);
    return enc ? bytes.toString(enc) : bytes;
  }

  async read(
    buffer: Buffer | { buffer?: Buffer; offset?: number; length?: number; position?: number | null },
    offset?: number,
    length?: number,
    position?: number | null
  ) {
    this.live('read');
    if (this.node.dir) throw failure('EISDIR', 'read', this.abs);
    if (!Buffer.isBuffer(buffer)) ({ buffer, offset, length, position } = { buffer: Buffer.alloc(16384), ...buffer });
    const target = buffer as Buffer;
    const at = position ?? this.position;
    const from = offset ?? 0;
    const want = length ?? target.length - from;
    const bytesRead = Math.max(0, Math.min(want, this.node.data.length - at));
    this.node.data.copy(target, from, at, at + bytesRead);
    if (position === null || position === undefined) this.position = at + bytesRead;
    return { bytesRead, buffer: target };
  }

  private put(bytes: Buffer, at: number) {
    this.disk.step('write', this.rel, 'write', this.abs);
    const data = this.node.data;
    const end = at + bytes.length;
    const next = Buffer.alloc(Math.max(data.length, end));
    data.copy(next, 0, 0, data.length);
    bytes.copy(next, at);
    this.node.data = next;
    this.disk.touch(this.node);
    return end;
  }

  async writeFile(data: unknown, options?: unknown) {
    this.writeNow(bytesOf(data, encodingOf(options) ?? 'utf8'));
  }

  /** Write `bytes` at the handle's position (its end, when appending), at once. */
  writeNow(bytes: Buffer) {
    this.live('write');
    if (!this.flags.write) throw failure('EBADF', 'write', this.abs);
    const at = this.flags.append ? this.node.data.length : this.position;
    this.position = this.put(bytes, at);
  }

  async write(data: unknown, a?: unknown, b?: unknown, c?: unknown) {
    this.live('write');
    if (!this.flags.write) throw failure('EBADF', 'write', this.abs);
    let bytes: Buffer;
    let position: number | null | undefined;
    if (typeof data === 'string') {
      bytes = Buffer.from(data, (typeof b === 'string' ? b : 'utf8') as BufferEncoding);
      position = typeof a === 'number' ? a : null;
    } else {
      const buf = bytesOf(data);
      const offset = typeof a === 'number' ? a : 0;
      const length = typeof b === 'number' ? b : buf.length - offset;
      bytes = buf.subarray(offset, offset + length);
      position = typeof c === 'number' ? c : null;
    }
    const at = this.flags.append ? this.node.data.length : (position ?? this.position);
    const end = this.put(bytes, at);
    if (position === null || position === undefined) this.position = end;
    return { bytesWritten: bytes.length, buffer: data };
  }

  async truncate(len = 0) {
    this.live('ftruncate');
    this.disk.step('write', this.rel, 'ftruncate', this.abs);
    this.node.data = Buffer.from(this.node.data.subarray(0, len));
    this.disk.touch(this.node);
  }

  async chmod(mode: number) {
    this.live('fchmod');
    this.disk.step('chmod', this.rel, 'fchmod', this.abs);
    this.node.mode = mode & 0o7777;
    this.node.ctimeNs = this.disk.tick();
  }

  async chown() {
    this.live('fchown');
    // Every file of the disk has one owner and group: there is nothing another could be given.
    throw failure('EPERM', 'fchown', this.abs);
  }

  async sync() {
    this.live('fsync');
    this.disk.step('sync', this.rel, 'fsync', this.abs);
    if (this.node.dir) this.node.flushedEntries = new Map(this.node.entries);
    else this.node.flushed = Buffer.from(this.node.data);
  }

  async datasync() {
    return this.sync();
  }

  async utimes(_atime: unknown, mtime: unknown) {
    this.live('futimes');
    this.disk.setTimes(this.node, mtime, this.rel, this.abs);
  }

  async close() {
    this.closeNow();
  }

  closeNow() {
    if (!this.open) return;
    this.open = false;
    this.disk.closed(this);
  }
}

/** A path as the disk sees it: under its root (`parts` from the root), one of the root's own parent folders, or elsewhere. */
type Place = { kind: 'inside'; parts: string[]; rel: string } | { kind: 'above' } | { kind: 'outside' };

export class VirtualDisk {
  /** The native absolute path of the project folder the disk holds. */
  readonly root: string;
  readonly dev: number;
  /** Calls the simulation must never make; checked by the driver between steps. */
  readonly violations: string[] = [];
  /** The labels of faults and hooks that fired, in order. */
  readonly fired: string[] = [];
  /** Every change the app made to a path, and every external edit, in order: `op path`, project-relative. */
  readonly log: string[] = [];
  /** While true, a call outside the disk is a violation. */
  armed = false;
  private readonly top: Inode;
  /** What the root's own parent folders look like: folders, there before the disk was. */
  private readonly aboveNode: Inode;
  private nextIno = 2;
  private nextFd = 1000;
  private seq = 0;
  private faults: Array<Fault & { left: number }> = [];
  private hooks: Hook[] = [];
  private readonly handles = new Set<Handle>();

  constructor(
    root: string,
    private readonly nowMs: () => number = () => Date.now()
  ) {
    if (!isAbsolute(root) || resolvePath(root) !== root)
      throw new Error(`The disk's root must be a normalized absolute path, not ${root}.`);
    this.root = root;
    this.dev = 0x5100 + ++devices;
    this.aboveNode = this.inode(true, 0o755);
    this.top = this.inode(true, 0o755);
  }

  /** A modification time no earlier change on this disk has, never a whole second: the clock's millisecond and a count. */
  tick(): bigint {
    this.seq++;
    return BigInt(Math.trunc(this.nowMs())) * 1_000_000n + BigInt((this.seq % 999_983) + 1);
  }

  private inode(dir: boolean, mode: number): Inode {
    const t = this.tick();
    return {
      ino: this.nextIno++,
      dir,
      mode,
      nlink: 1,
      mtimeNs: t,
      ctimeNs: t,
      birthNs: t,
      data: Buffer.alloc(0),
      flushed: null,
      entries: new Map(),
      flushedEntries: new Map()
    };
  }

  touch(node: Inode) {
    node.mtimeNs = node.ctimeNs = this.tick();
  }

  setTimes(node: Inode, mtime: unknown, rel: string, abs: string) {
    this.step('utimes', rel, 'utime', abs);
    const ms = typeof mtime === 'number' ? mtime * 1000 : mtime instanceof Date ? mtime.getTime() : Number(new Date(String(mtime)));
    node.mtimeNs = BigInt(Math.trunc(ms)) * 1_000_000n;
    node.ctimeNs = this.tick();
  }

  // --- Faults, hooks and checks -------------------------------------------------------------------------------------

  /** Make a call fail once (Fault). */
  arm(fault: Fault) {
    this.faults.push({ ...fault, left: fault.nth ?? 1 });
  }

  /** Run something once just before or after a call (Hook). */
  hook(hook: Hook) {
    this.hooks.push(hook);
  }

  /** Drop every fault and hook that did not fire, saying which. */
  disarm(): string[] {
    const left = [...this.faults.map((f) => f.label), ...this.hooks.map((h) => h.label)];
    this.faults = [];
    this.hooks = [];
    return left;
  }

  /** Called by every operation before it changes or reads anything: hooks run, and an armed fault fails the call. */
  step(op: DiskOp, rel: string, syscall: string, abs: string, dest?: string) {
    const hook = this.hooks.findIndex((h) => h.op === op && h.when === 'before' && matches(h.path, rel));
    if (hook >= 0) {
      const [h] = this.hooks.splice(hook, 1);
      this.fired.push(h.label);
      h.run(rel);
    }
    const at = this.faults.findIndex((f) => f.op === op && matches(f.path, rel));
    if (at < 0) return;
    const f = this.faults[at];
    if (--f.left > 0) return;
    this.faults.splice(at, 1);
    this.fired.push(f.label);
    f.also?.(rel);
    throw failure(f.code, syscall, abs, dest);
  }

  private after(op: DiskOp, rel: string) {
    const at = this.hooks.findIndex((h) => h.op === op && h.when === 'after' && matches(h.path, rel));
    if (at < 0) return;
    const [h] = this.hooks.splice(at, 1);
    this.fired.push(h.label);
    h.run(rel);
  }

  get openHandles(): number {
    return this.handles.size;
  }

  closed(h: Handle) {
    this.handles.delete(h);
  }

  violation(what: string) {
    if (this.violations.length < 50) this.violations.push(what);
  }

  // --- Paths --------------------------------------------------------------------------------------------------------

  place(path: unknown): Place {
    let p: string;
    if (typeof path === 'string') p = path;
    else if (Buffer.isBuffer(path)) p = path.toString('utf8');
    else if (path instanceof URL) p = fileURLToPath(path);
    else return { kind: 'outside' };
    if (!isAbsolute(p)) return { kind: 'outside' };
    p = resolvePath(p);
    if (p === this.root) return { kind: 'inside', parts: [], rel: '' };
    if (p.startsWith(this.root + sep)) {
      const parts = p
        .slice(this.root.length + 1)
        .split(/[\\/]+/)
        .filter(Boolean);
      return { kind: 'inside', parts, rel: parts.join('/') };
    }
    if (this.root.startsWith(p.endsWith(sep) ? p : p + sep)) return { kind: 'above' };
    return { kind: 'outside' };
  }

  /** The native absolute path of the project-relative POSIX path `rel`. */
  abs(rel: string): string {
    return rel ? this.root + sep + rel.split('/').join(sep) : this.root;
  }

  private parentOf(parts: string[], syscall: string, abs: string): Inode {
    let node = this.top;
    for (const part of parts.slice(0, -1)) {
      const next = node.entries.get(part);
      if (!next) throw failure('ENOENT', syscall, abs);
      if (!next.dir) throw failure('ENOTDIR', syscall, abs);
      node = next;
    }
    return node;
  }

  private lookup(parts: string[], syscall: string, abs: string): Inode {
    if (!parts.length) return this.top;
    const node = this.parentOf(parts, syscall, abs).entries.get(parts[parts.length - 1]);
    if (!node) throw failure('ENOENT', syscall, abs);
    return node;
  }

  private find(parts: string[]): Inode | null {
    try {
      return this.lookup(parts, 'lookup', '');
    } catch {
      return null;
    }
  }

  // --- What the simulator reads and does directly -------------------------------------------------------------------

  /** The visible regular files under `prefix` (project-relative), sorted. */
  files(prefix = ''): string[] {
    const out: string[] = [];
    const walk = (node: Inode, at: string) => {
      for (const [name, child] of node.entries) {
        const rel = at ? `${at}/${name}` : name;
        if (child.dir) walk(child, rel);
        else out.push(rel);
      }
    };
    const start = prefix ? this.find(prefix.split('/')) : this.top;
    if (start?.dir) walk(start, prefix);
    return out.sort();
  }

  /** What a power loss would leave: every file reachable through flushed folder entries, with its flushed data (null: none). */
  durableFiles(prefix = ''): Map<string, Buffer | null> {
    const out = new Map<string, Buffer | null>();
    const walk = (node: Inode, at: string) => {
      for (const [name, child] of node.flushedEntries) {
        const rel = at ? `${at}/${name}` : name;
        if (child.dir) walk(child, rel);
        else if (!prefix || rel.startsWith(prefix)) out.set(rel, child.flushed);
      }
    };
    walk(this.top, '');
    return new Map([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  }

  /**
   * The power goes: every folder keeps only the entries it last flushed, and every file only the bytes it last flushed
   * (one whose name was flushed but whose bytes never were comes back empty). The process goes with it, so a handle
   * still open is an error of the run's, which waits for its commands first.
   */
  powerLoss() {
    if (this.openHandles) throw new Error('A power loss with file handles open is not simulated.');
    const seen = new Set<Inode>();
    const walk = (node: Inode) => {
      seen.add(node);
      node.entries = new Map(node.flushedEntries);
      for (const child of node.entries.values()) {
        if (seen.has(child)) continue;
        if (child.dir) walk(child);
        else {
          seen.add(child);
          child.data = child.flushed ? Buffer.from(child.flushed) : Buffer.alloc(0);
          child.flushed = Buffer.from(child.data);
        }
      }
    };
    walk(this.top);
    // A file's links are the names that came back for it.
    const links = new Map<Inode, number>();
    const count = (node: Inode) => {
      for (const child of node.entries.values()) {
        if (child.dir) count(child);
        else links.set(child, (links.get(child) ?? 0) + 1);
      }
    };
    count(this.top);
    for (const [node, n] of links) node.nlink = n;
    this.log.push('power-loss');
  }

  read(rel: string): Buffer | null {
    const node = this.find(rel.split('/'));
    return node && !node.dir ? Buffer.from(node.data) : null;
  }

  readText(rel: string): string | null {
    return this.read(rel)?.toString('utf8') ?? null;
  }

  /** Another program saves `data` at `rel`, as an editor does: a new file put in place, flushed. */
  /**
   * Another program writes `rel`: by default as most editors save, a new file renamed over the old one (a new inode);
   * `inPlace`, into the file that is there (the same inode, new times), as others do. Either way the bytes are flushed.
   */
  externalWrite(rel: string, data: string | Buffer, opts: { inPlace?: boolean } = {}) {
    const parts = rel.split('/');
    let dir = this.top;
    for (const part of parts.slice(0, -1)) {
      let next = dir.entries.get(part);
      if (!next) {
        next = this.inode(true, 0o755);
        dir.entries.set(part, next);
        dir.flushedEntries.set(part, next);
      }
      dir = next;
    }
    const name = parts[parts.length - 1];
    const there = dir.entries.get(name);
    if (opts.inPlace && there && !there.dir) {
      there.data = bytesOf(data);
      there.flushed = Buffer.from(there.data);
      this.touch(there);
      this.log.push(`external-write-in-place ${rel}`);
      return;
    }
    const node = this.inode(false, 0o644);
    node.data = bytesOf(data);
    node.flushed = Buffer.from(node.data);
    const old = dir.entries.get(name);
    if (old) old.nlink--;
    dir.entries.set(name, node);
    dir.flushedEntries.set(name, node);
    this.touch(dir);
    this.log.push(`external-write ${rel}`);
  }

  /** Make the folder `rel` and its parents, flushed: a project folder as it was before the app opened it. */
  makeFolder(rel: string) {
    let dir = this.top;
    for (const part of rel.split('/').filter(Boolean)) {
      let next = dir.entries.get(part);
      if (!next) {
        next = this.inode(true, 0o755);
        dir.entries.set(part, next);
        dir.flushedEntries.set(part, next);
      }
      dir = next;
    }
  }

  // --- The node:fs operations ---------------------------------------------------------------------------------------

  private inside(path: unknown, syscall: string): { parts: string[]; rel: string; abs: string } {
    const at = this.place(path);
    const abs = resolvePath(String(path instanceof URL ? fileURLToPath(path) : path));
    if (at.kind === 'inside') return { parts: at.parts, rel: at.rel, abs };
    // The other operand of a rename or link that names the disk: off it, it would move a file across the boundary.
    if (this.armed) this.violation(`${syscall} across the simulated disk's boundary: ${abs}`);
    // The root's own parents are there, and nothing else is: the disk holds one folder.
    throw failure(at.kind === 'above' ? 'EACCES' : 'ENOENT', syscall, abs);
  }

  statPath(path: unknown, options: { bigint?: boolean } | undefined, syscall: string) {
    if (this.place(path).kind === 'above') return statOf(this.aboveNode, this.dev, !!options?.bigint);
    const { parts, abs } = this.inside(path, syscall);
    return statOf(this.lookup(parts, syscall, abs), this.dev, !!options?.bigint);
  }

  exists(path: unknown): boolean {
    const at = this.place(path);
    if (at.kind === 'above') return true;
    return at.kind === 'inside' && this.find(at.parts) !== null;
  }

  realpath(path: unknown): string {
    if (this.place(path).kind === 'above') return resolvePath(String(path));
    const { parts, abs } = this.inside(path, 'realpath');
    this.lookup(parts, 'realpath', abs);
    return abs;
  }

  readdir(path: unknown, options?: { withFileTypes?: boolean; encoding?: string } | string) {
    const { parts, abs } = this.inside(path, 'scandir');
    const node = this.lookup(parts, 'scandir', abs);
    if (!node.dir) throw failure('ENOTDIR', 'scandir', abs);
    const names = [...node.entries.keys()].sort();
    if (typeof options === 'object' && options?.withFileTypes) return names.map((n) => direntOf(n, abs, node.entries.get(n)!));
    return names;
  }

  readFile(path: unknown, options?: unknown): string | Buffer {
    const { parts, rel, abs } = this.inside(path, 'open');
    const node = this.lookup(parts, 'open', abs);
    if (node.dir) throw failure('EISDIR', 'read', abs);
    this.step('read', rel, 'read', abs);
    const enc = encodingOf(options);
    return enc ? node.data.toString(enc) : Buffer.from(node.data);
  }

  open(path: unknown, flags?: unknown, mode?: number): Handle {
    const { parts, rel, abs } = this.inside(path, 'open');
    const f = flagsOf(flags);
    this.step('open', rel, 'open', abs);
    let node = this.find(parts);
    if (node && f.create && f.exclusive) throw failure('EEXIST', 'open', abs);
    if (!node) {
      if (!f.create) throw failure('ENOENT', 'open', abs);
      const parent = this.parentOf(parts, 'open', abs);
      node = this.inode(false, (mode ?? 0o666) & ~UMASK & 0o7777);
      parent.entries.set(parts[parts.length - 1], node);
      this.touch(parent);
      this.log.push(`create ${rel}`);
    } else if (node.dir && f.write) throw failure('EISDIR', 'open', abs);
    else if (f.truncate && f.write && !node.dir) {
      node.data = Buffer.alloc(0);
      this.touch(node);
    }
    const h = new Handle(this, node, f, this.nextFd++, rel, abs);
    this.handles.add(h);
    return h;
  }

  mkdir(path: unknown, options?: { recursive?: boolean; mode?: number } | number): string | undefined {
    if (this.place(path).kind === 'above') {
      if (typeof options === 'object' && options?.recursive) return undefined;
      throw failure('EEXIST', 'mkdir', resolvePath(String(path)));
    }
    const { parts, rel, abs } = this.inside(path, 'mkdir');
    const recursive = typeof options === 'object' && !!options?.recursive;
    this.step('mkdir', rel, 'mkdir', abs);
    if (!recursive) {
      const parent = this.parentOf(parts, 'mkdir', abs);
      if (parent.entries.has(parts[parts.length - 1])) throw failure('EEXIST', 'mkdir', abs);
      parent.entries.set(parts[parts.length - 1], this.inode(true, 0o755));
      this.touch(parent);
      this.log.push(`mkdir ${rel}`);
      return undefined;
    }
    let node = this.top;
    let first: string | undefined;
    for (const [i, part] of parts.entries()) {
      let next = node.entries.get(part);
      if (!next) {
        next = this.inode(true, 0o755);
        node.entries.set(part, next);
        this.touch(node);
        const made = parts.slice(0, i + 1).join('/');
        first ??= this.abs(made);
        this.log.push(`mkdir ${made}`);
      } else if (!next.dir) throw failure('EEXIST', 'mkdir', abs);
      node = next;
    }
    return first;
  }

  rename(from: unknown, to: unknown) {
    const a = this.inside(from, 'rename');
    const b = this.inside(to, 'rename');
    this.step('rename', b.rel, 'rename', a.abs, b.abs);
    const fromParent = this.parentOf(a.parts, 'rename', a.abs);
    const name = a.parts[a.parts.length - 1];
    const node = fromParent.entries.get(name);
    if (!node) throw failure('ENOENT', 'rename', a.abs, b.abs);
    const toParent = this.parentOf(b.parts, 'rename', b.abs);
    const toName = b.parts[b.parts.length - 1];
    const old = toParent.entries.get(toName);
    if (old === node) return;
    if (old) {
      if (old.dir && !node.dir) throw failure('EISDIR', 'rename', a.abs, b.abs);
      if (!old.dir && node.dir) throw failure('ENOTDIR', 'rename', a.abs, b.abs);
      if (old.dir && old.entries.size) throw failure('ENOTEMPTY', 'rename', a.abs, b.abs);
      old.nlink--;
      old.ctimeNs = this.tick();
    }
    fromParent.entries.delete(name);
    toParent.entries.set(toName, node);
    node.ctimeNs = this.tick();
    this.touch(fromParent);
    this.touch(toParent);
    this.log.push(`rename ${a.rel} ${b.rel}`);
    this.after('rename', b.rel);
  }

  remove(path: unknown, how: 'rm' | 'rmdir' | 'unlink', options?: { force?: boolean; recursive?: boolean }) {
    const syscall = how === 'rm' ? 'rm' : how;
    const { parts, rel, abs } = this.inside(path, syscall);
    const node = this.find(parts);
    if (!node) {
      if (how === 'rm' && options?.force) return;
      throw failure('ENOENT', syscall, abs);
    }
    if (!parts.length) throw failure('EBUSY', syscall, abs);
    if (how === 'unlink' && node.dir) throw failure('EISDIR', 'unlink', abs);
    if (how === 'rmdir' && !node.dir) throw failure('ENOTDIR', 'rmdir', abs);
    if (how === 'rm' && node.dir && !options?.recursive) {
      throw Object.assign(new Error(`Path is a directory: rm returned EISDIR (is a directory) ${abs}`), { code: 'ERR_FS_EISDIR' });
    }
    if (node.dir && node.entries.size && how !== 'rm') throw failure('ENOTEMPTY', syscall, abs);
    this.step('remove', rel, syscall, abs);
    const parent = this.parentOf(parts, syscall, abs);
    parent.entries.delete(parts[parts.length - 1]);
    node.nlink--;
    node.ctimeNs = this.tick();
    this.touch(parent);
    this.log.push(`remove ${rel}`);
    this.after('remove', rel);
  }

  link(existing: unknown, newPath: unknown) {
    const a = this.inside(existing, 'link');
    const b = this.inside(newPath, 'link');
    this.step('link', b.rel, 'link', a.abs, b.abs);
    const node = this.lookup(a.parts, 'link', a.abs);
    if (node.dir) throw failure('EPERM', 'link', a.abs, b.abs);
    const parent = this.parentOf(b.parts, 'link', b.abs);
    if (parent.entries.has(b.parts[b.parts.length - 1])) throw failure('EEXIST', 'link', a.abs, b.abs);
    parent.entries.set(b.parts[b.parts.length - 1], node);
    node.nlink++;
    node.ctimeNs = this.tick();
    this.touch(parent);
    this.log.push(`link ${a.rel} ${b.rel}`);
  }

  utimes(path: unknown, _atime: unknown, mtime: unknown) {
    const { parts, rel, abs } = this.inside(path, 'utime');
    this.setTimes(this.lookup(parts, 'utime', abs), mtime, rel, abs);
  }

  chmod(path: unknown, mode: number) {
    const { parts, rel, abs } = this.inside(path, 'chmod');
    const node = this.lookup(parts, 'chmod', abs);
    this.step('chmod', rel, 'chmod', abs);
    node.mode = mode & 0o7777;
    node.ctimeNs = this.tick();
  }

  writeFile(path: unknown, data: unknown, options?: unknown) {
    const flags = typeof options === 'object' && options && 'flag' in options ? (options as { flag?: string }).flag : 'w';
    const mode = typeof options === 'object' && options && 'mode' in options ? (options as { mode?: number }).mode : undefined;
    const h = this.open(path, flags ?? 'w', mode);
    try {
      h.writeNow(bytesOf(data, encodingOf(options) ?? 'utf8'));
    } finally {
      h.closeNow();
    }
  }
}

// --- Mounting -------------------------------------------------------------------------------------------------------

const PROMISE_OPS = [
  'access',
  'mkdir',
  'lstat',
  'stat',
  'realpath',
  'readdir',
  'readFile',
  'writeFile',
  'open',
  'rename',
  'rm',
  'rmdir',
  'unlink',
  'link',
  'utimes',
  'chmod'
] as const;
const SYNC_OPS = ['existsSync', 'accessSync', 'lstatSync', 'statSync', 'readdirSync', 'readFileSync', 'realpathSync'] as const;

/** The disk's own version of each promise-returning call it implements, each run in full before its promise settles. */
function promiseOps(disk: VirtualDisk): Record<(typeof PROMISE_OPS)[number], (...a: never[]) => Promise<unknown>> {
  const run =
    <A extends unknown[]>(fn: (...a: A) => unknown) =>
    async (...a: A) =>
      fn(...a);
  return {
    access: run((p: unknown) => void disk.statPath(p, undefined, 'access')),
    mkdir: run((p: unknown, o?: { recursive?: boolean }) => disk.mkdir(p, o)),
    lstat: run((p: unknown, o?: { bigint?: boolean }) => disk.statPath(p, o, 'lstat')),
    stat: run((p: unknown, o?: { bigint?: boolean }) => disk.statPath(p, o, 'stat')),
    realpath: run((p: unknown) => disk.realpath(p)),
    readdir: run((p: unknown, o?: { withFileTypes?: boolean }) => disk.readdir(p, o)),
    readFile: run((p: unknown, o?: unknown) => disk.readFile(p, o)),
    writeFile: run((p: unknown, d: unknown, o?: unknown) => disk.writeFile(p, d, o)),
    open: run((p: unknown, f?: unknown, m?: number) => disk.open(p, f, m)),
    rename: run((a: unknown, b: unknown) => disk.rename(a, b)),
    rm: run((p: unknown, o?: { force?: boolean; recursive?: boolean }) => disk.remove(p, 'rm', o)),
    rmdir: run((p: unknown) => disk.remove(p, 'rmdir')),
    unlink: run((p: unknown) => disk.remove(p, 'unlink')),
    link: run((a: unknown, b: unknown) => disk.link(a, b)),
    utimes: run((p: unknown, a: unknown, m: unknown) => disk.utimes(p, a, m)),
    chmod: run((p: unknown, m: number) => disk.chmod(p, m))
  };
}

function syncOps(disk: VirtualDisk): Record<(typeof SYNC_OPS)[number], (...a: never[]) => unknown> {
  const realpathSync = Object.assign((p: unknown) => disk.realpath(p), { native: (p: unknown) => disk.realpath(p) });
  return {
    existsSync: (p: unknown) => disk.exists(p),
    accessSync: (p: unknown) => void disk.statPath(p, undefined, 'access'),
    lstatSync: (p: unknown, o?: { bigint?: boolean; throwIfNoEntry?: boolean }) => {
      if (o?.throwIfNoEntry === false && !disk.exists(p)) return undefined;
      return disk.statPath(p, o, 'lstat');
    },
    statSync: (p: unknown, o?: { bigint?: boolean; throwIfNoEntry?: boolean }) => {
      if (o?.throwIfNoEntry === false && !disk.exists(p)) return undefined;
      return disk.statPath(p, o, 'stat');
    },
    readdirSync: (p: unknown, o?: { withFileTypes?: boolean }) => disk.readdir(p, o),
    readFileSync: (p: unknown, o?: unknown) => disk.readFile(p, o),
    realpathSync
  };
}

let mounted: VirtualDisk | null = null;

/**
 * Put `disk` under `node:fs` and `node:fs/promises` until the returned function is called. Paths under its root reach
 * the disk; others the real file system, except while the disk is armed, when each is a violation and refused. A call
 * the disk does not implement, made on one of its paths, is a violation and fails.
 */
export function mount(disk: VirtualDisk): () => void {
  if (mounted) throw new Error('A simulated disk is already mounted.');
  mounted = disk;
  const fs = realFs as unknown as Record<string, unknown> & { promises: Record<string, unknown> };
  const restore: Array<() => void> = [];
  const replace = (obj: Record<string, unknown>, name: string, fn: unknown) => {
    const was = Object.getOwnPropertyDescriptor(obj, name);
    Object.defineProperty(obj, name, { value: fn, writable: true, configurable: true, enumerable: was?.enumerable ?? true });
    restore.push(() => (was ? Object.defineProperty(obj, name, was) : delete obj[name]));
  };
  const ours = (a: unknown[]) => a.some((x) => disk.place(x).kind !== 'outside');
  // Any path off the disk while a run is armed (absolute or relative, a string, a Buffer or a URL) is recorded, which
  // fails the run, and refused, so it never reaches the real disk. (A number is a descriptor, which only an open off the
  // disk, itself refused, could have given.)
  const offDisk = (name: string, a: unknown[], promise: boolean): { refused: unknown } | null => {
    const p = a[0];
    if (!disk.armed || !(typeof p === 'string' || Buffer.isBuffer(p) || p instanceof URL)) return null;
    disk.violation(`${name} outside the simulated disk: ${String(p)}`);
    const refused = failure('EACCES', name, String(p));
    if (promise) return { refused: Promise.reject(refused) };
    throw refused;
  };
  const wrap = (obj: Record<string, unknown>, prefix: string, implemented: Record<string, (...a: never[]) => unknown>) => {
    for (const name of Object.keys(obj)) {
      const real = obj[name];
      if (typeof real !== 'function' || /^[A-Z]/.test(name) || name === 'promises') continue;
      const own = implemented[name];
      const fn = function (this: unknown, ...a: unknown[]) {
        if (ours(a.slice(0, 2))) {
          if (own) return (own as (...x: unknown[]) => unknown)(...a);
          disk.violation(`${prefix}${name} is not simulated`);
          const refused = failure('ENOSYS', name, String(a[0]));
          // A promise call fails as one does, by rejecting; a synchronous or callback call throws at once.
          if (prefix) return Promise.reject(refused);
          throw refused;
        }
        const off = offDisk(`${prefix}${name}`, a, !!prefix);
        if (off) return off.refused;
        return (real as (...x: unknown[]) => unknown).apply(this, a);
      };
      if (name === 'realpathSync') {
        const native = (real as unknown as { native: (...x: unknown[]) => unknown }).native;
        Object.assign(fn, {
          native: (...a: unknown[]) => {
            if (ours(a.slice(0, 1))) return (own as unknown as { native: (p: unknown) => string }).native(a[0]);
            offDisk('realpathSync.native', a, false);
            return native(...a);
          }
        });
      }
      replace(obj, name, fn);
    }
  };
  wrap(fs.promises, 'promises.', promiseOps(disk));
  wrap(fs, '', syncOps(disk));
  syncBuiltinESMExports();
  return () => {
    for (const undo of restore.reverse()) undo();
    syncBuiltinESMExports();
    mounted = null;
  };
}
