/**
 * What opening a project ZIP file leaves on the disk when the app is stopped before it is done (#6451). Unpacking makes
 * two folders beside each other: a hidden one the files go to, and at the end an empty one of the project's name, which
 * the hidden one then replaces (unpackProject). A stop part way leaves them with nothing to say what they are, so each
 * unpacking is recorded first, in the app's own data folder: never in the folder chosen, which may be synced or shared.
 *
 * One app runs per data folder (requestSingleInstanceLock), so a record this run isn't writing is one a stopped run
 * left. Welcome lists what is left of it, and clears it when asked: the hidden folder goes to the Trash, and only while
 * it holds nothing but what was unpacked, checked against the record; the empty folder is removed, and only while it is
 * empty. Anything added or changed since keeps both where they are.
 *
 * Nothing here depends on Electron, so it is unit tested directly.
 */
import { randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { crc32 } from 'node:zlib';
import { z } from 'zod';
import type { InterruptedUnpack } from '@shared/api';
import { atomicWrite } from './project/fsutil';
import { HANDOVER_MARKER, handoverMarked } from './project/handover-marker';
import { entryStartCrc, folderBase, isSystemClutter, MANIFEST, MAX_ENTRIES, PRIVATE_FOLDER, type UnpackLog } from './unzip';

/** A folder's name: one part of a path, so a record changed by hand never leads out of the folder it names. */
const FOLDER = z.string().refine((n) => n !== '' && n !== '.' && n !== '..' && !/[/\\\0]/.test(n));

const RECORD = z.object({
  /** The project's name, as the ZIP file has it. */
  name: z.string(),
  zip: z.string(),
  /** When it began (ISO time). */
  at: z.string(),
  /** The folder chosen for the working copy, and its number on its disk: another one there is another disk's. */
  parent: z.string().refine((p) => isAbsolute(p)),
  parentId: z.string().nullable(),
  /** The hidden folder. `id` is its number on its disk, which it keeps when it is moved into place. */
  files: z.object({ folder: z.string().regex(PRIVATE_FOLDER), id: z.string().nullable() }),
  /** The empty folder last made for it. With no `id` (it was still being made, or its disk numbers none) it may be anyone's, and is left alone. */
  final: z.object({ folder: FOLDER, id: z.string().nullable() }).nullable(),
  /** The folder a later unpacking of the same files made its working copy in. */
  copy: z.object({ dir: z.string(), id: z.string().nullable() }).nullable(),
  /** The folder in the ZIP file that holds the project ('' or 'name/'), and each file unpacked, in order: its path there, size and CRC-32. */
  root: z.string(),
  unpacked: z.array(z.tuple([z.string(), z.number(), z.number()])).max(MAX_ENTRIES)
});
type Kept = z.infer<typeof RECORD>;

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** How long Welcome waits for the disk an unpacking was on: a share that has stopped answering is left out. */
const LOOK_MS = 1500;

/**
 * What the app itself writes into the hidden folder once the files are there: the handover mark, the empty mark of the
 * backup records set aside (backup-archive.ts), and the temporary file either is written through.
 */
const APP_MARKS = new RegExp(`^(${HANDOVER_MARKER.replace('.', '\\.')}|\\.[0-9a-f]{12}\\.tmp|\\.siteorigin/unpacked-[0-9a-f]{32})$`);
const MAX_MARK_BYTES = 4096;

/** The trash's name where the app runs. */
const TRASH = process.platform === 'win32' ? 'Recycle Bin' : 'Trash';

/**
 * The folder at `path`, by its number on its disk: null when the disk gives none, undefined when no folder is there (a
 * link to one is not one). Throws when that can't be told.
 */
async function folderAt(path: string): Promise<string | null | undefined> {
  const st = await fs.lstat(path, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  });
  if (!st?.isDirectory()) return undefined;
  return st.ino === 0n || st.ino === 0xffffffffffffffffn ? null : String(st.ino);
}

/** The files a system makes by itself in a folder that is looked at: they hold nothing of anyone's. */
const VIEWED = new Set(['.DS_Store', 'Thumbs.db']);

/** Whether `dir` holds nothing but those. */
async function isEmpty(dir: string): Promise<boolean> {
  return (await fs.readdir(dir, { withFileTypes: true })).every((e) => e.isFile() && VIEWED.has(e.name));
}

/** Remove the empty folder `dir`, with what a system left in it: one that holds anything else by now stays (rmdir refuses it). */
async function removeEmpty(dir: string): Promise<void> {
  for (const e of await fs.readdir(dir, { withFileTypes: true }))
    if (e.isFile() && VIEWED.has(e.name)) await fs.rm(join(dir, e.name), { force: true });
  await fs.rmdir(dir);
}

interface Left {
  files: string | null;
  empty: string | null;
  finished: string | null;
}

/** What is left of the unpacking `r`; null when that can't be told now (its disk isn't connected, or can't be read). */
async function look(r: Kept): Promise<Left | null> {
  try {
    const parent = await folderAt(r.parent);
    // Nothing, or another disk, where its disk was: what it left may be back when that disk is.
    if (parent === undefined || (r.parentId !== null && parent !== r.parentId)) return null;
    const hidden = join(r.parent, r.files.folder);
    const files = (await folderAt(hidden)) === undefined ? null : hidden;
    const left: Left = { files, empty: null, finished: null };
    if (!r.final) return left;
    const dir = join(r.parent, r.final.folder);
    const id = await folderAt(dir);
    if (id === undefined) return left;
    // The hidden folder itself, moved into place: the project is whole. Until it is first opened, nothing has said so.
    if (!files && r.files.id !== null && id === r.files.id) {
      const manifest = await fs.lstat(join(dir, MANIFEST)).catch(() => null);
      return { ...left, finished: manifest?.isFile() && (await handoverMarked(dir)) ? dir : null };
    }
    return { ...left, empty: r.final.id !== null && id === r.final.id && (await isEmpty(dir)) ? dir : null };
  } catch {
    return null;
  }
}

const nothing = (left: Left) => !left.files && !left.empty && !left.finished;

/** The CRC-32 of the file at `path`. */
async function crcOf(path: string): Promise<number> {
  let crc = 0;
  for await (const chunk of createReadStream(path)) crc = crc32(chunk as Buffer, crc);
  return crc;
}

/**
 * Everything in `dir`, with what changes when any of it does: two looks that differ had something change between them.
 * Descend only into directories. Recursive readdir can also follow a link, even with withFileTypes. Check `dir`
 * itself last, as it changes when a file arrives.
 */
async function contents(dir: string): Promise<string> {
  const paths: string[] = [];
  const visit = async (folder: string): Promise<void> => {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      paths.push(path);
      if (entry.isDirectory()) await visit(path);
    }
  };
  await visit(dir);
  return JSON.stringify(await Promise.all([...paths.sort(), dir].map((p) => fs.lstat(p).then((s) => [p, s.ino, s.size, s.mtimeMs]))));
}

/**
 * Whether the hidden folder `dir` still holds only what unpacking `r` wrote there: 'changed' when anything was added or
 * changed since. Files are written one at a time, so only the last one there can have been cut short by the stop; it is
 * held against the ZIP file, and 'unchecked' when that has gone or changed.
 */
async function holdsOnlyUnpacked(dir: string, r: Kept): Promise<'unpacked' | 'changed' | 'unchecked'> {
  // A disk may keep an accented name in another form than the ZIP file's.
  const places = new Map(r.unpacked.map(([path], i) => [path.normalize('NFC'), i]));
  const found: { at: string; place: number; size: number }[] = [];
  const walk = async (rel: string): Promise<boolean> => {
    for (const e of await fs.readdir(join(dir, rel), { withFileTypes: true })) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!(await walk(path))) return false;
        continue;
      }
      if (!e.isFile()) return false;
      if (isSystemClutter(e.name)) continue;
      const { size } = await fs.lstat(join(dir, path));
      if (APP_MARKS.test(path) && size <= MAX_MARK_BYTES) continue;
      const place = places.get(path.normalize('NFC'));
      if (place === undefined) return false;
      found.push({ at: join(dir, path), place, size });
    }
    return true;
  };
  if (!(await walk(''))) return 'changed';
  found.sort((a, b) => a.place - b.place);
  for (const [i, f] of found.entries()) {
    const [path, size, crc] = r.unpacked[f.place];
    if (f.size === size) {
      if ((await crcOf(f.at)) !== crc) return 'changed';
      continue;
    }
    if (f.size > size || i < found.length - 1) return 'changed';
    if (f.size === 0) continue;
    const start = await entryStartCrc(r.zip, `${r.root}${path}`, { size, crc }, f.size).catch(() => null);
    if (start === null) return 'unchecked';
    if (start !== (await crcOf(f.at))) return 'changed';
  }
  return 'unpacked';
}

/** An unpacking being recorded: what `unpackProject` tells it, and its end. */
export interface UnpackRecording extends UnpackLog {
  /**
   * It is over: the project is in the folder `copy`, and has been told of, or it failed or was called off (null). Its
   * record goes, unless something of it could not be removed: then Welcome lists that.
   */
  end(copy: string | null): Promise<void>;
}

export class UnpackRecords {
  /** The unpackings under way now: nothing is listed, or cleared, of those. */
  private live = new Set<string>();
  /** The looks under way, by record: a disk that has stopped answering is asked once, however often Welcome asks. */
  private looks = new Map<string, Promise<InterruptedUnpack | null>>();

  constructor(private root: () => string) {}

  private file(id: string) {
    return join(this.root(), `${id}.json`);
  }

  /** The record `id`, or null when there is none that can be read as one. */
  private async read(id: string): Promise<Kept | null> {
    if (!ID.test(id) || this.live.has(id)) return null;
    try {
      const read = RECORD.safeParse(JSON.parse(await fs.readFile(this.file(id), 'utf8')));
      return read.success ? read.data : null;
    } catch {
      return null;
    }
  }

  private async write(id: string, r: Kept) {
    await atomicWrite(this.file(id), JSON.stringify(r), { mode: 0o600 });
  }

  /** The records stopped runs left. */
  private async kept(): Promise<string[]> {
    const names = await fs.readdir(this.root()).catch(() => [] as string[]);
    return names
      .filter((n) => n.endsWith('.json'))
      .map((n) => n.slice(0, -'.json'.length))
      .filter((id) => ID.test(id) && !this.live.has(id));
  }

  /**
   * Record the unpacking of `zip` into `parent` from before its first folder is made. A record that can't be written
   * never stops the unpacking: a stop would then leave folders nothing accounts for, as it did before there were any.
   */
  start(u: { name: string; zip: string; parent: string; root: string; unpacked: Kept['unpacked'] }): UnpackRecording {
    const id = randomUUID();
    this.live.add(id);
    let r: Kept | null = null;
    const numbered = async (dir: string) => (await folderAt(dir).catch(() => null)) ?? null;
    const save = async () => {
      if (r) await this.write(id, r).catch((e: unknown) => console.warn('An unpacking could not be recorded:', e));
    };
    return {
      making: async (kind, dir) => {
        const made = { folder: basename(dir), id: null };
        if (kind === 'files')
          r = { ...u, at: new Date().toISOString(), parentId: await numbered(u.parent), files: made, final: null, copy: null };
        else if (r) r.final = made;
        await save();
      },
      made: async (kind, dir) => {
        const folder = kind === 'files' ? r?.files : r?.final;
        if (folder) folder.id = await numbered(dir);
        await save();
      },
      end: async (copy) => {
        const left = r && copy === null ? await look(r) : null;
        // Kept when something is left of it, or that can't be told: look answers null then.
        if (!r || copy !== null || (left && nothing(left))) await this.forget(id).catch(() => undefined);
        this.live.delete(id);
        if (copy !== null) await this.copied(u, copy).catch(() => undefined);
      }
    };
  }

  /** Say on what is left of earlier unpackings of the same files into the same folder where their working copy is. */
  private async copied(u: Pick<Kept, 'parent' | 'unpacked'>, dir: string) {
    const copy = { dir, id: (await folderAt(dir)) ?? null };
    for (const id of await this.kept()) {
      const r = await this.read(id);
      if (r && r.parent === u.parent && JSON.stringify(r.unpacked) === JSON.stringify(u.unpacked)) await this.write(id, { ...r, copy });
    }
  }

  /** What stopped runs left, newest first. A record of which nothing is left goes. */
  async list(): Promise<InterruptedUnpack[]> {
    const found = await Promise.all((await this.kept()).map((id) => this.looked(id)));
    return found.filter((f) => f !== null).sort((a, b) => b.at.localeCompare(a.at));
  }

  private looked(id: string): Promise<InterruptedUnpack | null> {
    let asked = this.looks.get(id);
    if (!asked) {
      const started = this.entry(id).catch(() => null);
      asked = started;
      this.looks.set(id, started);
      void started.then(() => this.looks.get(id) === started && this.looks.delete(id));
    }
    const answer = asked;
    return new Promise((done) => {
      const wait = setTimeout(() => done(null), LOOK_MS);
      void answer.then((a) => {
        clearTimeout(wait);
        done(a);
      });
    });
  }

  private async entry(id: string): Promise<InterruptedUnpack | null> {
    const r = await this.read(id);
    const left = r && (await look(r));
    if (!r || !left) return null;
    if (nothing(left)) {
      await this.forget(id);
      return null;
    }
    const copy = r.copy?.id && (await folderAt(r.copy.dir).catch(() => undefined)) === r.copy.id ? r.copy.dir : null;
    return {
      id,
      name: r.name,
      zip: r.zip,
      at: r.at,
      ...(left.files ? { files: left.files } : {}),
      ...(left.empty ? { empty: left.empty } : {}),
      ...(left.finished ? { finished: left.finished } : {}),
      ...(copy ? { copy } : {})
    };
  }

  /** Forget what the unpacking `id` left: it stays on the disk as it is, and is not listed again. */
  async dismiss(id: string): Promise<void> {
    if (ID.test(id) && !this.live.has(id)) await this.forget(id);
  }

  private async forget(id: string) {
    this.looks.delete(id);
    await fs.rm(this.file(id), { force: true });
  }

  /**
   * Clear what the unpacking `id` left: its hidden folder to the Trash (`trash`), while it holds only what was unpacked,
   * and its empty folder. When either can't go, the answer says why, and what is still there stays listed.
   */
  async clear(id: string, trash: (path: string) => Promise<void>): Promise<{ ok: true } | { ok: false; message: string }> {
    const r = await this.read(id);
    if (!r) return { ok: true };
    this.looks.delete(id);
    const why = (e: unknown) => (e as Error)?.message || String(e);
    // A disk that has stopped answering is told of, rather than waited on for ever: nothing has been touched yet.
    const left = await Promise.race([look(r), new Promise<null>((done) => setTimeout(done, LOOK_MS, null).unref())]);
    if (!left)
      return { ok: false, message: `The folder ${r.parent} can’t be read now, so nothing was cleared. Connect its disk, then try again.` };
    if (left.files) {
      let held: Awaited<ReturnType<typeof holdsOnlyUnpacked>>;
      try {
        const before = await contents(left.files);
        held = await holdsOnlyUnpacked(left.files, r);
        // Checking takes a while: something may have arrived meanwhile, from another computer it is synced with, say.
        if (held === 'unpacked' && (await contents(left.files)) !== before) held = 'changed';
      } catch (e) {
        return { ok: false, message: `The unfinished files couldn’t be checked, so nothing was cleared: ${why(e)}` };
      }
      if (held === 'changed')
        return {
          ok: false,
          message:
            'Files there were added or changed after the unpacking stopped, so nothing was cleared. Look through the folder, then delete it yourself.'
        };
      if (held === 'unchecked')
        return {
          ok: false,
          message: `One file there was cut short, and it can’t be checked without ${r.zip} as it was, so nothing was cleared. Look through the folder, then delete it yourself.`
        };
      try {
        await trash(left.files);
      } catch (e) {
        return { ok: false, message: `The unfinished files couldn’t be moved to the ${TRASH}: ${why(e)}` };
      }
    }
    if (left.empty)
      try {
        await removeEmpty(left.empty);
      } catch (e) {
        // Gone already, or something is in it by now: then it isn't an empty folder that was left.
        const code = (e as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST')
          return { ok: false, message: `The empty folder ${left.empty} couldn’t be removed: ${why(e)}` };
      }
    await this.forget(id);
    return { ok: true };
  }

  /**
   * Before a project called `name` is unpacked into `parent`: remove the empty folder a stopped run made for one of that
   * name, so this copy gets the name that one would have had. Only the very folder it made, by its number on the disk,
   * and only while it is empty.
   */
  async freeName(parent: string, name: string): Promise<void> {
    const base = folderBase(name);
    for (const id of await this.kept()) {
      const r = await this.read(id);
      if (!r?.final || r.final.id === null || r.parent !== parent) continue;
      if (r.final.folder !== base && !(r.final.folder.startsWith(`${base}-`) && /^\d+$/.test(r.final.folder.slice(base.length + 1))))
        continue;
      const left = await look(r);
      if (!left?.empty) continue;
      try {
        await removeEmpty(left.empty);
        if (left.files) await this.write(id, { ...r, final: null });
        else await this.forget(id);
      } catch {
        // It stays, and the copy takes the next name.
      }
    }
  }
}
