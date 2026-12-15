/**
 * The project's own code files, for the code workspace (#1483): listed, read and saved as an outside code editor
 * would, never through the project's documents. Only a plain file the project holds as its own is reached (see
 * @shared/code-workspace): every folder on the way is looked at without following links and must be spelled as the
 * disk spells it, so neither a link nor another spelling of a name (on a disk that ignores case) leads anywhere else,
 * the app's own files included. A save replaces the file only while it still holds what the editor read, checked again
 * just before the new file takes its place. A new file (#1873) never replaces anything, and a rename or delete acts only
 * on the file the editor read, as it read it.
 */
import { constants as fsConstants, promises as fs, type BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { trashName } from '@shared/chrome-platform';
import {
  MAX_CODE_FILE_BYTES,
  MAX_CODE_FILES,
  codePathProblem,
  isAppCodePath,
  type CodeFileEntry,
  type CodeFileRefusal
} from '@shared/code-workspace';
import { RUNTIME_DIR, SITE_HANDLE, SITE_HANDLE_FILE } from '@generator/index';
import { atomicWrite, RenameConflict, sha, syncDir } from './fsutil';
import { isPrivateFileName } from './private-files';

/** Opens a file to read, never through a link at its own name, and never waiting on a pipe. */
const OPEN_FILE = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0) | (fsConstants.O_NONBLOCK ?? 0);
/** Folders the listing never goes into, at any depth. */
const SKIPPED_DIRS = new Set(['node_modules']);
/** How deep the listing goes below src/. */
const MAX_DEPTH = 24;

type Refused = { ok: false; reason: CodeFileRefusal; message: string };
const refuse = (reason: CodeFileRefusal, message: string): Refused => ({ ok: false, reason, message });

/** Whether the app writes a project-relative path, or holds it as its own (see ProjectSession.appWrites). */
export type AppWrites = (path: string) => boolean;

/** A name a listing leaves out: hidden ones, and anything named like a credential or key. */
const hidden = (name: string) => name.startsWith('.') || isPrivateFileName(name);

/**
 * The project's own code files under src/, sorted by path: every plain file with a code file's extension, outside the
 * app's folder, that the app does not write. Links, hidden names, credentials and `node_modules` are passed by. A
 * project with more than MAX_CODE_FILES of them is listed in part (`truncated`).
 */
export async function listCodeFiles(
  dir: string,
  appWrites: AppWrites,
  options: {
    /** Files listed besides the workspace's own kinds, named as its own are (the package scan's JSX and Sass, #4633). */
    extra?: RegExp;
  } = {}
): Promise<{ files: CodeFileEntry[]; truncated: boolean; partial: boolean }> {
  const files: CodeFileEntry[] = [];
  let truncated = false;
  // A folder too deep, or one that couldn't be read, was passed by: the listing doesn't hold every file there is.
  let partial = false;
  const listed = (path: string) =>
    !codePathProblem(path) || (!!options.extra?.test(path) && !codePathProblem(path.replace(/\.[^./]+$/, '.ts')));
  const walk = async (rel: string, depth: number): Promise<void> => {
    if (truncated) return;
    if (depth > MAX_DEPTH) return void (partial = true);
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fs.readdir(join(dir, ...rel.split('/')), { withFileTypes: true });
    } catch {
      // A folder that cannot be read lists nothing.
      partial = true;
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      if (truncated) return;
      const path = `${rel}/${e.name}`;
      if (hidden(e.name)) continue;
      // A link reports itself as one here, whatever it points at: it is never followed.
      if (e.isDirectory()) {
        if (!SKIPPED_DIRS.has(e.name) && !isAppCodePath(path)) await walk(path, depth + 1);
        continue;
      }
      if (!e.isFile() || !listed(path) || appWrites(path)) continue;
      let size: number;
      try {
        size = (await fs.lstat(join(dir, ...path.split('/')))).size;
      } catch {
        partial = true;
        continue;
      }
      if (files.length >= MAX_CODE_FILES) {
        truncated = true;
        return;
      }
      files.push({ path, size });
    }
  };
  // src/ itself is the project's own folder, never a link to another.
  const root = await fs.lstat(join(dir, 'src')).catch(() => null);
  if (root?.isDirectory()) await walk('src', 0);
  return { files, truncated, partial };
}

/**
 * The project file at `path` (checked by codePathProblem), reached part by part without following links: each folder
 * one of its own and the file a plain file, each spelled exactly as its folder lists it. Its own stat, or why not.
 */
async function checkedFile(dir: string, path: string): Promise<{ ok: true; abs: string; st: BigIntStats } | Refused> {
  const parts = path.split('/');
  let at = dir;
  for (let i = 0; i < parts.length; i++) {
    let names: string[];
    try {
      names = await fs.readdir(at);
    } catch {
      return refuse('gone', `${path} is no longer in the project.`);
    }
    // Another spelling of a name the disk would take for it (a folder named in other capitals) leads nowhere.
    if (!names.includes(parts[i])) return refuse('gone', `${path} is no longer in the project.`);
    at = join(at, parts[i]);
    let st: BigIntStats;
    try {
      st = await fs.lstat(at, { bigint: true });
    } catch {
      return refuse('gone', `${path} is no longer in the project.`);
    }
    const last = i === parts.length - 1;
    if (st.isSymbolicLink())
      return refuse('refused', `${path} is reached through a link, so the workspace does not open it. Open it in your own code editor.`);
    if (!last && !st.isDirectory()) return refuse('gone', `${path} is no longer in the project.`);
    if (last) return st.isFile() ? { ok: true, abs: at, st } : refuse('refused', `${path} is not a file the workspace can open.`);
  }
  return refuse('gone', `${path} is no longer in the project.`);
}

/** The policy every read and save starts with: a code path of the project's own, not one the app writes. */
function policy(path: unknown, appWrites: AppWrites): Refused | null {
  const problem = codePathProblem(path);
  if (problem) return refuse('refused', problem);
  if ((path as string).split('/').some(isPrivateFileName))
    return refuse('refused', 'That file is named like a credential or key, so the workspace does not open it.');
  if (appWrites(path as string))
    return refuse('claimed', `SiteOrigin Studio writes ${path as string} from your pages, so it can’t be edited here.`);
  return null;
}

/** The file's bytes, read through one checked handle: the same file `st` describes, at most MAX_CODE_FILE_BYTES of it. */
async function readChecked(path: string, abs: string, st: BigIntStats): Promise<{ ok: true; bytes: Buffer } | Refused> {
  if (st.size > BigInt(MAX_CODE_FILE_BYTES)) return tooLarge(path);
  let handle: import('node:fs/promises').FileHandle;
  try {
    handle = await fs.open(abs, OPEN_FILE);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return refuse('gone', `${path} is no longer in the project.`);
    return refuse('refused', `${path} could not be read: ${(e as Error).message}`);
  }
  try {
    const now = await handle.stat({ bigint: true });
    if (!now.isFile() || now.dev !== st.dev || now.ino !== st.ino)
      return refuse('changed', `${path} changed while it was being read. Try again.`);
    // One byte more than a file may hold tells a file that grew past it since it was looked at.
    const buf = Buffer.alloc(MAX_CODE_FILE_BYTES + 1);
    let total = 0;
    for (;;) {
      const { bytesRead } = await handle.read(buf, total, buf.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
      if (total === buf.length) break;
    }
    if (total > MAX_CODE_FILE_BYTES) return tooLarge(path);
    return { ok: true, bytes: buf.subarray(0, total) };
  } catch (e) {
    return refuse('refused', `${path} could not be read: ${(e as Error).message}`);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

const tooLarge = (path: string) =>
  refuse('too-large', `${path} is larger than the workspace opens (${MAX_CODE_FILE_BYTES / 1024} KB). Open it in your own code editor.`);

const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
const utf8 = new TextDecoder('utf-8', { fatal: true });

/** The file's text as the editor holds it (line breaks as `\n`, no byte order mark), or null when it is not UTF-8 text. */
export function editorText(bytes: Buffer): string | null {
  let text: string;
  try {
    text = utf8.decode(bytes);
  } catch {
    return null;
  }
  if (text.includes('\0')) return null;
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
}

/**
 * `text` from the editor as the file's bytes, written the way the file was: with its line breaks (`\r\n` when its first
 * line ended so) and its byte order mark, if it had one.
 */
export function fileBytes(text: string, was: Buffer): Buffer {
  const nl = was.indexOf(0x0a);
  const crlf = nl > 0 && was[nl - 1] === 0x0d;
  const body = text.replace(/\r\n?/g, '\n');
  const out = Buffer.from(crlf ? body.replace(/\n/g, '\r\n') : body, 'utf8');
  return was.subarray(0, 3).equals(BOM) ? Buffer.concat([BOM, out]) : out;
}

/** The absolute path of the project file at `rel`, reached without a link and spelled as the disk spells it, or why not. */
export async function projectFile(dir: string, rel: string): Promise<{ ok: true; abs: string } | Refused> {
  const found = await checkedFile(dir, rel);
  return found.ok ? { ok: true, abs: found.abs } : found;
}

/** The absolute path of one of the project's own code files, checked as a read is, for a hand-off to the developer's editor. */
export async function codeFilePath(dir: string, path: unknown, appWrites: AppWrites): Promise<{ ok: true; abs: string } | Refused> {
  return policy(path, appWrites) ?? (await projectFile(dir, path as string));
}

/** Read one of the project's own code files for the editor. */
export async function readCodeFile(
  dir: string,
  path: unknown,
  appWrites: AppWrites
): Promise<{ ok: true; path: string; text: string; hash: string } | Refused> {
  const refused = policy(path, appWrites);
  if (refused) return refused;
  const rel = path as string;
  const found = await checkedFile(dir, rel);
  if (!found.ok) return found;
  const read = await readChecked(rel, found.abs, found.st);
  if (!read.ok) return read;
  const text = editorText(read.bytes);
  if (text === null) return refuse('binary', `${rel} is not text the workspace can show. Open it in your own code editor.`);
  return { ok: true, path: rel, text, hash: sha(read.bytes) };
}

export interface SaveCodeFileOptions {
  appWrites: AppWrites;
  /**
   * Runs the write while the project is still this opening's and its lock still this app's (Controller.writeFence):
   * false when it is not, and nothing was written.
   */
  fence: (write: () => Promise<void>) => Promise<boolean>;
  /** Whether the opening the save was asked in is still open: asked again just before the new file takes its place. */
  open: () => boolean;
}

/**
 * Save `text` over one of the project's own code files, only while it still holds the bytes whose hash is
 * `expectedHash` (what the editor read). The file keeps its line breaks, byte order mark and mode. Everything is
 * checked again just before the new file takes its place, and again before each retry of that on Windows: the
 * opening, that the app does not write the path, that the same file is there, and that it holds what was read. An
 * outside editor saving at that very moment can still be overtaken: the check and the replacement are two steps.
 */
export async function saveCodeFile(
  dir: string,
  path: unknown,
  text: unknown,
  expectedHash: unknown,
  opts: SaveCodeFileOptions
): Promise<{ ok: true; hash: string } | Refused> {
  if (typeof text !== 'string' || typeof expectedHash !== 'string') return refuse('refused', 'That is not a save the workspace can make.');
  // Saves of one file take turns, so two made from the same read can never both find it as read before either lands.
  return inTurn(dir, [path], () => saveNow(dir, path, text, expectedHash, opts));
}

/** The change of each file under way (a save, create, rename or delete), by its path, which the next change of it waits for. */
const turns = new Map<string, Promise<void>>();

/**
 * Run `fn` once every change under way of each of `paths` has ended, and hold their turns until it ends. The turns are
 * all taken at once, before anything is awaited, so two changes naming the same paths in any order never wait on each
 * other.
 */
async function inTurn<T>(dir: string, paths: unknown[], fn: () => Promise<T>): Promise<T> {
  const keys = [...new Set(paths.map((p) => join(dir, typeof p === 'string' ? p : '')))];
  const before = Promise.all(keys.map((k) => turns.get(k)));
  const mine = before.then(fn);
  const settled = mine.then(
    () => undefined,
    () => undefined
  );
  for (const k of keys) turns.set(k, settled);
  try {
    return await mine;
  } finally {
    for (const k of keys) if (turns.get(k) === settled) turns.delete(k);
  }
}

async function saveNow(
  dir: string,
  path: unknown,
  text: string,
  expectedHash: string,
  opts: SaveCodeFileOptions
): Promise<{ ok: true; hash: string } | Refused> {
  const refused = policy(path, opts.appWrites);
  if (refused) return refused;
  const rel = path as string;
  const found = await checkedFile(dir, rel);
  if (!found.ok) return found;
  const read = await readChecked(rel, found.abs, found.st);
  if (!read.ok) return read;
  if (sha(read.bytes) !== expectedHash) return changedOnDisk(rel);
  const data = fileBytes(text, read.bytes);
  if (data.length > MAX_CODE_FILE_BYTES) return tooLarge(rel);
  const mode = Number(found.st.mode & 0o7777n);
  let late: Refused | null = null;
  const stop = (why: Refused) => ((late = why), false);
  /** Still the same file, still holding what was read, still the project's own, in an opening still open. */
  const still = async (): Promise<boolean> => {
    if (!opts.open()) return stop(refuse('closed', 'The project was closed before this file could be saved.'));
    const again = policy(rel, opts.appWrites);
    if (again) return stop(again);
    const now = await checkedFile(dir, rel);
    if (!now.ok) return stop(now);
    if (now.st.dev !== found.st.dev || now.st.ino !== found.st.ino) return stop(changedOnDisk(rel));
    const bytes = await readChecked(rel, now.abs, now.st);
    if (!bytes.ok) return stop(bytes);
    if (sha(bytes.bytes) !== expectedHash) return stop(changedOnDisk(rel));
    // Asked once more after those reads: the opening may have closed (or Developer mode gone) while they ran.
    return opts.open() || stop(refuse('closed', 'The project was closed before this file could be saved.'));
  };
  let replaced = false;
  let failed: Error | null = null;
  const fenced = await opts.fence(async () => {
    try {
      replaced = await atomicWrite(found.abs, data, { mode, beforeReplace: still, retryCheck: still, within: dir });
    } catch (e) {
      // Saved outside the app while its rename waited to be tried again: changed on disk, as a check would have found.
      if (!(e instanceof RenameConflict)) failed = e as Error;
    }
  });
  if (!fenced) return refuse('closed', 'The project was closed before this file could be saved.');
  if (failed) return refuse('refused', `${rel} could not be saved: ${(failed as Error).message}`);
  if (!replaced) return late ?? changedOnDisk(rel);
  return { ok: true, hash: sha(data) };
}

const changedOnDisk = (path: string) => refuse('changed', `${path} changed on disk since it was opened, so it was not saved.`);

/**
 * What a new file starts with: the server hook runs the site's beside its own, a test file has one to fill in (for
 * Vitest, unless `ownRunner`: the project runs its tests with a runner of its own, so the file starts empty).
 */
export function starterText(path: string, ownRunner = false): string {
  if (path === 'src/hooks.server.ts')
    return `import type { Handle } from '@sveltejs/kit';
import { sequence } from '@sveltejs/kit/hooks';
import { ${SITE_HANDLE} } from '#lib/${RUNTIME_DIR.slice('src/lib/'.length)}/${SITE_HANDLE_FILE}';

// The site's own server hook runs first: it serves the not-found page at any address and gives each page its language.
const yourHandle: Handle = async ({ event, resolve }) => {
  return resolve(event);
};

export const handle = sequence(${SITE_HANDLE}, yourHandle);
`;
  const test = /^(.*\/)?([^/]+)\.(?:test|spec)\.[cm]?[jt]s$/.exec(path);
  if (test && ownRunner) return '';
  if (test)
    return `import { describe, expect, it } from 'vitest';

describe('${test[2].replace(/['\\]/g, '')}', () => {
  it('works', () => {
    expect(true).toBe(true);
  });
});
`;
  return '';
}

export interface CodeChangeOptions extends SaveCodeFileOptions {
  /** Move a file to the system's Trash (Electron's shell.trashItem): a delete the developer can take back. */
  trash?: (abs: string) => Promise<void>;
  /** Told, inside the fence, the moment the change has landed on disk: nothing is told of a change refused. */
  landed?: () => void;
  /** The project runs its tests with a runner of its own (not Vitest): a new test file starts empty (starterText). */
  ownTestRunner?: boolean;
}

/** A refusal about the name a new or renamed file would take, rather than the file itself: the name is to fix. */
type RefusedName = Refused & { target: true };
const ofName = (r: Refused): RefusedName => ({ ...r, target: true });

/** Why nothing was changed: something is already at the path a new or renamed file would take. */
const taken = (path: string) => ofName(refuse('exists', `${path} is already in the project. Choose another name.`));

/** A file changed on disk since the editor read it, so a rename or delete left it as it is. */
const changedSince = (path: string) => refuse('changed', `${path} changed on disk since it was opened, so it was left as it is.`);

/**
 * The policy for a path a new or renamed file takes: a read's, and no folder on the way a path the app writes (a
 * folder made at the generated server hook's name would keep the app from writing it again).
 */
function namePolicy(path: unknown, appWrites: AppWrites): RefusedName | null {
  const refused = policy(path, appWrites);
  if (refused) return ofName(refused);
  const parts = (path as string).split('/');
  for (let i = 2; i < parts.length; i++) {
    const folder = parts.slice(0, i).join('/');
    if (appWrites(folder)) return ofName(refuse('claimed', `SiteOrigin Studio writes ${folder}, so nothing can be made inside it.`));
  }
  return null;
}

/**
 * The folder `path` (checked by codePathProblem) goes in, made where it is missing, one folder at a time: each one
 * already there a folder of its own, spelled as the disk spells it, never a link. `made` gathers the folders made, the
 * deepest last, for a change that does not land to take away again. A folder swapped for a link between this look and
 * the change that follows can still be overtaken, as a save can (see saveCodeFile).
 */
async function folderFor(dir: string, path: string, made: string[]): Promise<{ ok: true; abs: string } | RefusedName> {
  const parts = path.split('/').slice(0, -1);
  const failed = (e: unknown) => ofName(refuse('refused', `${path} could not be made: ${(e as Error).message}`));
  let at = dir;
  for (const part of parts) {
    const next = join(at, part);
    let names: string[];
    try {
      names = await fs.readdir(at);
    } catch (e) {
      return failed(e);
    }
    if (!names.includes(part)) {
      try {
        await fs.mkdir(next);
        made.push(next);
        await syncDir(at);
      } catch (e) {
        // Another spelling of the name already there (on a disk that ignores case), or a folder made meanwhile: looked at below.
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') return failed(e);
        if (!(await fs.readdir(at).catch(() => [] as string[])).includes(part))
          return ofName(
            refuse('refused', `${path} is spelled differently from a folder already in the project. Use the folder’s own spelling.`)
          );
      }
    }
    const st = await fs.lstat(next).catch(() => null);
    if (!st) return ofName(refuse('refused', `${path} could not be made: a folder on the way went missing.`));
    if (st.isSymbolicLink())
      return ofName(refuse('refused', `${path} is reached through a link, so the workspace does not make it. Use your own code editor.`));
    if (!st.isDirectory())
      return ofName(
        refuse(
          'refused',
          `${path} can’t be made: ${next
            .slice(dir.length + 1)
            .split(/[\\/]/)
            .join('/')} is a file, not a folder.`
        )
      );
    at = next;
  }
  return { ok: true, abs: at };
}

/** Take away the folders a change made that did not land, the deepest first, only while each is still empty. */
async function unmake(made: string[]): Promise<void> {
  for (const d of [...made].reverse()) await fs.rmdir(d).catch(() => undefined);
}

/** A file as the disk numbers it, to tell it from another put at its name since. */
type FileId = { dev: bigint; ino: bigint };

/**
 * Write `data` as a new file at `abs`, never over anything there (a link included), with exactly `mode` when given:
 * the file made, as the disk numbers it, or false when something is there. A write that fails part way takes away the
 * file it made, while that is still the file at its name, so nothing half written stays and nobody else's goes.
 */
async function writeNew(abs: string, data: Buffer, mode?: number): Promise<FileId | false> {
  let handle: import('node:fs/promises').FileHandle;
  try {
    handle = await fs.open(
      abs,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0),
      mode ?? 0o666
    );
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
  let made: FileId | null = null;
  try {
    const st = await handle.stat({ bigint: true });
    made = { dev: st.dev, ino: st.ino };
    await handle.writeFile(data);
    // The umask can only take bits away from the mode asked for: chmod makes it exact.
    if (mode !== undefined) await handle.chmod(mode);
    await handle.sync();
  } catch (e) {
    await handle.close().catch(() => undefined);
    if (made && (await stillThere(abs, made))) await fs.rm(abs, { force: true }).catch(() => undefined);
    throw e;
  }
  // Written and on disk: a close that fails now loses nothing.
  await handle.close().catch(() => undefined);
  return made;
}

/** Whether `abs` is still the file `was` describes (the same one on the disk, reached without a link). */
async function stillThere(abs: string, was: FileId): Promise<boolean> {
  const st = await fs.lstat(abs, { bigint: true }).catch(() => null);
  return !!st && st.isFile() && st.dev === was.dev && st.ino === was.ino;
}

/** Whether something other than `was` is at `abs`, or nothing is: false when that cannot be told (a look that failed). */
async function replaced(abs: string, was: FileId): Promise<boolean> {
  try {
    const st = await fs.lstat(abs, { bigint: true });
    return !st.isFile() || st.dev !== was.dev || st.ino !== was.ino;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

/** What landPackageFiles made, for an import that does not land to take away again. */
export interface LandedFiles {
  /** The paths it made, which were not in the project before. */
  made: string[];
  /** Take away what it made, while each file still holds what it wrote and each folder is still empty. */
  discard: () => Promise<void>;
}

/**
 * Bring a component package's helper files into the project (#2233), each at its own path, never over anything there:
 * one already there holding the same text is the package's file already, and one holding other text refuses the lot
 * before anything is written. Every path is checked as the workspace checks a new file's, folders reached without
 * links and spelled as the disk spells them. A write that fails part way takes away what it made, and so does
 * `discard`, each file only while it is still the one written, holding what was written.
 */
export async function landPackageFiles(
  dir: string,
  files: ReadonlyArray<{ path: string; text: string }>,
  fence: (write: () => Promise<void>) => Promise<boolean>
): Promise<({ ok: true } & LandedFiles) | Refused> {
  const mine = () => false;
  const fresh: Array<{ path: string; data: Buffer }> = [];
  for (const f of files) {
    const refused = namePolicy(f.path, mine);
    if (refused) return refused;
    const found = await checkedFile(dir, f.path);
    if (found.ok) {
      const read = await readChecked(f.path, found.abs, found.st);
      if (!read.ok) return read;
      if (editorText(read.bytes) !== f.text.replace(/\r\n?/g, '\n'))
        return refuse('exists', `${f.path} is already in this project, with other code. Rename or remove it, then import again.`);
      continue;
    }
    if (found.reason !== 'gone') return found;
    fresh.push({ path: f.path, data: Buffer.from(f.text, 'utf8') });
  }
  const made: Array<{ abs: string; id: FileId; data: Buffer }> = [];
  const folders: string[] = [];
  // A file saved over since (in place, by another editor) is someone's work now, and stays.
  const unchanged = async (m: { abs: string; id: FileId; data: Buffer }) =>
    (await stillThere(m.abs, m.id)) &&
    (await fs.readFile(m.abs).then(
      (b) => b.equals(m.data),
      () => false
    ));
  const discard = async () => {
    for (const m of made.splice(0).reverse()) if (await unchanged(m)) await fs.rm(m.abs, { force: true }).catch(() => undefined);
    await unmake(folders.splice(0));
  };
  let outcome: Refused | null = refuse('closed', 'The project was closed before the component could be imported.');
  const fenced = await fence(async () => {
    try {
      for (const f of fresh) {
        const folder = await folderFor(dir, f.path, folders);
        if (!folder.ok) return void (outcome = folder);
        const abs = join(folder.abs, f.path.slice(f.path.lastIndexOf('/') + 1));
        const id = await writeNew(abs, f.data);
        if (!id)
          return void (outcome = refuse(
            'exists',
            `${f.path} was made in this project while the component was being imported. Import it again.`
          ));
        made.push({ abs, id, data: f.data });
        await syncDir(folder.abs).catch(() => undefined);
      }
      outcome = null;
    } catch (e) {
      outcome = refuse('refused', `its files could not be written: ${(e as Error).message}`);
    }
  });
  if (!fenced || outcome) {
    await discard();
    return outcome ?? refuse('closed', 'The project was closed before the component could be imported.');
  }
  return { ok: true, made: fresh.map((f) => f.path), discard };
}

/**
 * Create one of the project's own code files at `path`, never over anything there, in folders made as needed. It starts
 * as starterText says. Checked again inside the fence, just before anything is made: the opening, and that the app
 * does not write the path.
 */
export async function createCodeFile(
  dir: string,
  path: unknown,
  opts: CodeChangeOptions
): Promise<{ ok: true; path: string; hash: string } | Refused> {
  return inTurn(dir, [path], async () => {
    const refused = namePolicy(path, opts.appWrites);
    if (refused) return refused;
    const rel = path as string;
    const data = Buffer.from(starterText(rel, opts.ownTestRunner), 'utf8');
    let outcome: { ok: true; path: string; hash: string } | Refused = refuse(
      'closed',
      'The project was closed before this file could be made.'
    );
    const fenced = await opts.fence(async () => {
      if (!opts.open()) return;
      const again = namePolicy(rel, opts.appWrites);
      if (again) return void (outcome = again);
      const made: string[] = [];
      try {
        const folder = await folderFor(dir, rel, made);
        if (!folder.ok) return void (outcome = folder);
        const abs = join(folder.abs, rel.slice(rel.lastIndexOf('/') + 1));
        if (!opts.open()) return;
        if (!(await writeNew(abs, data))) return void (outcome = taken(rel));
        made.length = 0;
        outcome = { ok: true, path: rel, hash: sha(data) };
        opts.landed?.();
        // The file itself is on disk already; a folder that cannot be flushed loses nothing more.
        await syncDir(folder.abs).catch(() => undefined);
      } catch (e) {
        outcome = refuse('refused', `${rel} could not be made: ${(e as Error).message}`);
      } finally {
        await unmake(made);
      }
    });
    return fenced ? outcome : refuse('closed', 'The project was closed before this file could be made.');
  });
}

/**
 * The file at `rel` read for a rename or delete: one of the project's own, holding the bytes whose hash is
 * `expectedHash` (what the editor read). `still` asks again, just before the change, that it is the same file holding
 * the same bytes, in an opening still open, and (unless `owned` is false) that it is still the project's own.
 */
async function readForChange(
  dir: string,
  rel: string,
  expectedHash: string,
  opts: CodeChangeOptions
): Promise<{ ok: true; abs: string; st: BigIntStats; bytes: Buffer; still: (owned?: boolean) => Promise<Refused | null> } | Refused> {
  const found = await checkedFile(dir, rel);
  if (!found.ok) return found;
  const read = await readChecked(rel, found.abs, found.st);
  if (!read.ok) return read;
  if (sha(read.bytes) !== expectedHash) return changedSince(rel);
  const closed = () => refuse('closed', 'The project was closed before this file could be changed.');
  const still = async (owned = true): Promise<Refused | null> => {
    if (!opts.open()) return closed();
    const again = owned ? policy(rel, opts.appWrites) : null;
    if (again) return again;
    const now = await checkedFile(dir, rel);
    if (!now.ok) return now;
    if (now.st.dev !== found.st.dev || now.st.ino !== found.st.ino) return changedSince(rel);
    const bytes = await readChecked(rel, now.abs, now.st);
    if (!bytes.ok) return bytes;
    if (sha(bytes.bytes) !== expectedHash) return changedSince(rel);
    return opts.open() ? null : closed();
  };
  return { ok: true, abs: found.abs, st: found.st, bytes: read.bytes, still };
}

/**
 * Move one of the project's own code files to `to`, never over anything there (another spelling of the same name, on a
 * disk that ignores case, included), only while it still holds what the editor read. The file is linked at its new
 * name and then let go of at its old one where the disk can, so it is at one name or both but never half written, and
 * copied (with its mode) where it can't. The old name goes only once the new one is on disk and still holds what this
 * rename put there; a rename that does not land takes away only the name it made, and only while that still holds it.
 * Refusals about the new name say so (`target`).
 */
export async function renameCodeFile(
  dir: string,
  from: unknown,
  to: unknown,
  expectedHash: unknown,
  opts: CodeChangeOptions
): Promise<{ ok: true; path: string } | Refused | RefusedName> {
  if (typeof expectedHash !== 'string') return refuse('refused', 'That is not a change the workspace can make.');
  return inTurn(dir, [from, to], async () => {
    const refused = policy(from, opts.appWrites) ?? namePolicy(to, opts.appWrites);
    if (refused) return refused;
    const src = from as string;
    const dest = to as string;
    if (src === dest) return ofName(refuse('refused', 'The new name is the same as the old one.'));
    const read = await readForChange(dir, src, expectedHash, opts);
    if (!read.ok) return read;
    let outcome: { ok: true; path: string } | Refused = refuse('closed', 'The project was closed before this file could be renamed.');
    const fenced = await opts.fence(async () => {
      const before = (await read.still()) ?? namePolicy(dest, opts.appWrites);
      if (before) return void (outcome = before);
      const made: string[] = [];
      // The new name, once this rename has made it, and the file it names.
      let placed: ({ abs: string } & FileId) | null = null;
      try {
        const folder = await folderFor(dir, dest, made);
        if (!folder.ok) return void (outcome = folder);
        const abs = join(folder.abs, dest.slice(dest.lastIndexOf('/') + 1));
        let linked = false;
        try {
          await fs.link(read.abs, abs);
          linked = true;
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code ?? '';
          if (code === 'EEXIST') return void (outcome = taken(dest));
          if (!NO_LINKS.has(code)) return void (outcome = ofName(refuse('refused', `${dest} could not be made: ${(e as Error).message}`)));
          let copied: FileId | false;
          try {
            copied = await writeNew(abs, read.bytes, Number(read.st.mode & 0o7777n));
          } catch (err) {
            return void (outcome = ofName(refuse('refused', `${dest} could not be made: ${(err as Error).message}`)));
          }
          if (!copied) return void (outcome = taken(dest));
          placed = { abs, ...copied };
        }
        if (linked) {
          // Taken as the file read until shown otherwise, so a look that fails still leaves the name to take away.
          placed = { abs, dev: read.st.dev, ino: read.st.ino };
          // A link names whatever file was at the old name just then. When that is no longer the one read, the name
          // made names that other file (still at the old name too), which is the name to take away; when the new name
          // names neither, something else took its place meanwhile, and it stays.
          const st = await fs.lstat(abs, { bigint: true });
          if (st.dev !== read.st.dev || st.ino !== read.st.ino) {
            const old = await fs.lstat(read.abs, { bigint: true }).catch(() => null);
            placed = old && old.dev === st.dev && old.ino === st.ino ? { abs, dev: st.dev, ino: st.ino } : null;
            return void (outcome = changedSince(src));
          }
        }
        // Set by the link or the copy above, whichever made the new name.
        const ours: { abs: string } & FileId = placed as unknown as { abs: string } & FileId;
        // The new name is on disk before the old one goes, so a power loss leaves the file at one name or both.
        await syncDir(folder.abs);
        // Then, before the old name goes: the new name still holds what this rename put there, as it put it, and (last)
        // the old one still holds what was read (asked whether, not whether the app holds it now: with a server hook's
        // new name in place, the old one, src/hooks.server.js, is the generated one's).
        const here = await stillThere(abs, ours);
        const kept = here ? await readChecked(dest, abs, await fs.lstat(abs, { bigint: true })) : null;
        if (!kept?.ok || sha(kept.bytes) !== expectedHash) {
          // Another file at the new name, or bytes written into this one since, stay; a look or read that failed
          // leaves the name this rename made to take away.
          if ((kept?.ok && sha(kept.bytes) !== expectedHash) || (!here && (await replaced(abs, ours)))) placed = null;
          return void (outcome = refuse('changed', `${dest} changed while ${src} was being renamed to it, so ${src} was kept.`));
        }
        const late = await read.still(false);
        if (late) return void (outcome = late);
        // And the new name once more, quickly, for anything put there while the old one was read.
        if (!(await stillThere(abs, ours))) {
          if (await replaced(abs, ours)) placed = null;
          return void (outcome = refuse('changed', `${dest} changed while ${src} was being renamed to it, so ${src} was kept.`));
        }
        await fs.rm(read.abs);
        placed = null;
        made.length = 0;
        outcome = { ok: true, path: dest };
        opts.landed?.();
        await syncDir(join(read.abs, '..')).catch(() => undefined);
      } catch (e) {
        outcome = refuse('refused', `${src} could not be renamed: ${(e as Error).message}`);
      } finally {
        // A rename that did not land leaves the file at its old name only: the new name this rename made goes, while
        // it still names what this rename put there.
        if (placed && (await stillThere(placed.abs, placed))) await fs.rm(placed.abs).catch(() => undefined);
        await unmake(made);
      }
    });
    return fenced ? outcome : refuse('closed', 'The project was closed before this file could be renamed.');
  });
}

/** Errors a hard link meets on a disk that has none, or will not make one here: the file is copied instead. */
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EXDEV', 'EINVAL', 'EISDIR', 'UNKNOWN', 'EMLINK']);

/**
 * Move one of the project's own code files to the system's Trash, only while it still holds what the editor read,
 * checked again just before it goes (a file saved over at that very moment goes to the Trash with it, where it can be
 * taken back). A Trash that cannot take it leaves it where it is.
 */
export async function deleteCodeFile(
  dir: string,
  path: unknown,
  expectedHash: unknown,
  opts: CodeChangeOptions
): Promise<{ ok: true } | Refused> {
  if (typeof expectedHash !== 'string') return refuse('refused', 'That is not a change the workspace can make.');
  const trash = opts.trash;
  if (!trash) return refuse('refused', 'Files can’t be deleted from here.');
  return inTurn(dir, [path], async () => {
    const refused = policy(path, opts.appWrites);
    if (refused) return refused;
    const rel = path as string;
    const read = await readForChange(dir, rel, expectedHash, opts);
    if (!read.ok) return read;
    let outcome: { ok: true } | Refused = refuse('closed', 'The project was closed before this file could be deleted.');
    const fenced = await opts.fence(async () => {
      const late = await read.still();
      if (late) return void (outcome = late);
      try {
        await trash(read.abs);
      } catch (e) {
        return void (outcome = refuse(
          'refused',
          `${rel} could not be moved to the ${trashName(process.platform)}, so it was kept: ${(e as Error).message}`
        ));
      }
      outcome = { ok: true };
      opts.landed?.();
    });
    return fenced ? outcome : refuse('closed', 'The project was closed before this file could be deleted.');
  });
}
