/**
 * Website folders exported earlier, updated in place by the next export into them (#2300). Authors who deploy by
 * syncing a folder (GitHub Desktop, rsync, a local web root) export into the same folder again and again; it often
 * holds files of theirs too (`.git`, CNAME, a README). This app records, per folder it exported a website to, which
 * files it delivered there and what they held. An export into a recorded folder of the same project replaces the
 * files it delivered, removes the ones the website no longer has, and leaves every other file where it is. A file it
 * did not deliver, or one edited since, standing where the new website puts a file stops the update before anything
 * changes. Nothing is written into the exported website itself: the record is this computer's, in userData.
 *
 * A folder is known by its identity on disk (device and inode), not its path: renamed or moved on the same disk, it is
 * still the folder exported; deleted and made again at the same path, it is not.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { basename, dirname, join, relative, sep, isAbsolute } from 'node:path';
import { atomicWrite, RenameConflict, renameReplacing, RenameWithdrawn, syncDir } from './project/fsutil';

/** One exported website folder: the project it came from, and each file delivered, by the contents it may hold. */
export interface SiteFolderRecord {
  projectId: string;
  /** Where it was when last exported to; for people reading the file, never to find it by. */
  path: string;
  /** Each delivered file, by path relative to the folder with forward slashes, and the contents it may hold. */
  files: Record<string, string[]>;
}

const RECORDS = 'site-exports.json';
/** A file an update was writing when the app went away: never the author's, so the next update clears it. */
const TMP = /^\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.siteorigin-tmp$/;

/** What an update would do, or the paths that stop it. */
export interface SiteFolderPlan {
  /** Paths where something not delivered (or edited since) stands in the way of the new website's files. */
  conflicts: string[];
  /** Delivered files the new website no longer has, unchanged since: removed. */
  remove: string[];
  /** Delivered files the new website no longer has, edited since: kept, and no longer counted as delivered. */
  kept: string[];
}

/** A finished website build's files, by forward-slash path, with their contents' hash; `others`: anything not a file or folder. */
export interface SiteFiles {
  files: Map<string, string>;
  others: string[];
}

/** What applySiteFolderUpdate did. */
export interface SiteFolderUpdated {
  /** Whether the folder's new record was written. */
  recorded: boolean;
  /**
   * Temporary files an earlier update the app quit during left in the folder, which could not be removed: copies of
   * website files, perhaps of pages the website no longer publishes. By forward-slash path.
   */
  leftovers: string[];
}

/** An update stopped because the folder changed under it; `changedPath` names what changed. */
export class SiteFolderChanged extends Error {
  constructor(readonly changedPath: string) {
    super(`${changedPath} changed while the website folder was being updated.`);
  }
}

let queue: Promise<unknown> = Promise.resolve();
/** Record changes one at a time, so two exports never lose each other's. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

function valid(r: unknown): r is SiteFolderRecord {
  if (!r || typeof r !== 'object') return false;
  const v = r as Record<string, unknown>;
  if (typeof v.projectId !== 'string' || typeof v.path !== 'string' || !v.files || typeof v.files !== 'object' || Array.isArray(v.files))
    return false;
  return Object.entries(v.files as Record<string, unknown>).every(
    ([p, h]) => safeRelative(p) && Array.isArray(h) && h.every((x) => typeof x === 'string')
  );
}

/** A relative path that stays inside its folder. */
function safeRelative(p: string): boolean {
  if (!p || isAbsolute(p) || p.includes('\\') || p.includes('\0')) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/**
 * The records, by folder identity. A records file that cannot be read as records is set aside when one is about to be
 * written (never overwritten by the next export's one record), so the folders it named can be recovered from it.
 */
async function readRecords(userData: string, setAside = false): Promise<Record<string, SiteFolderRecord>> {
  const file = join(userData, RECORDS);
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
  try {
    const raw = JSON.parse(text) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not records');
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, SiteFolderRecord] => valid(e[1])));
  } catch {
    if (setAside) await fs.rename(file, `${file}.unreadable-${Date.now()}`);
    return {};
  }
}

/** The identity of the folder at `folder` (not following a link), or null when it is not a folder. */
export async function folderIdentity(folder: string): Promise<string | null> {
  const st = await fs.lstat(folder, { bigint: true }).catch(() => null);
  // A disk that gives no file numbers cannot tell one folder from another.
  return st?.isDirectory() && st.ino !== 0n ? `${st.dev}:${st.ino}` : null;
}

/** The record of `folder` when it is a website folder this app exported (from any project); else null. */
export async function recordedFolder(userData: string, folder: string): Promise<SiteFolderRecord | null> {
  const real = await fs.realpath(folder).catch(() => null);
  const id = real && (await folderIdentity(real));
  if (!id) return null;
  const records = await readRecords(userData).catch(() => ({}) as Record<string, SiteFolderRecord>);
  return Object.hasOwn(records, id) ? records[id] : null;
}

/** The record of `folder` when it is a website folder this app exported from `projectId`; else null. */
export async function recordedSiteFolder(userData: string, folder: string, projectId: string): Promise<SiteFolderRecord | null> {
  const record = await recordedFolder(userData, folder);
  return record?.projectId === projectId ? record : null;
}

/** The recorded website folder (of any project) that `folder` is inside (not the folder itself), with its record. */
export async function enclosingSiteFolder(userData: string, folder: string): Promise<{ root: string; record: SiteFolderRecord } | null> {
  const real = await fs.realpath(folder).catch(() => null);
  if (!real) return null;
  for (let up = dirname(real); up !== dirname(up); up = dirname(up)) {
    const record = await recordedFolder(userData, up);
    if (record) return { root: up, record };
  }
  return null;
}

/**
 * Remember that `folder` holds the website files `files` delivered from `projectId`. With `expect`, the folder must
 * still be the one of that identity: one put at its path meanwhile is never recorded as the export.
 */
export function recordSiteFolder(
  userData: string,
  folder: string,
  projectId: string,
  files: ReadonlyMap<string, string> | Record<string, string[]>,
  expect?: string
): Promise<string> {
  return serial(async () => {
    const real = await fs.realpath(folder);
    const id = await folderIdentity(real);
    if (!id) throw new Error(`${folder} is not a folder.`);
    if (expect && id !== expect) throw new SiteFolderChanged(basename(folder));
    const records = await readRecords(userData, true);
    records[id] = {
      projectId,
      path: real,
      files: files instanceof Map ? Object.fromEntries([...files].map(([p, h]) => [p, [h]])) : { ...(files as Record<string, string[]>) }
    };
    await atomicWrite(join(userData, RECORDS), JSON.stringify(records));
    return id;
  });
}

async function hashFile(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/**
 * Every regular file of a finished website build, by forward-slash path, with its contents' hash, and anything else
 * in it (a link, say). `stopped` ends the walk early (the export was called off): what it returns then means nothing.
 */
export async function hashSiteFiles(dir: string, stopped?: () => boolean): Promise<SiteFiles> {
  const files = new Map<string, string>();
  const others: string[] = [];
  const walk = async (at: string) => {
    for (const e of await fs.readdir(at, { withFileTypes: true })) {
      if (stopped?.()) return;
      const p = join(at, e.name);
      const rel = relative(dir, p).split(sep).join('/');
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) files.set(rel, await hashFile(p));
      else others.push(rel);
    }
  };
  await walk(dir);
  return { files, others };
}

/**
 * The hashes recorded for `rel` in `root`: by its exact name, or by a name differing only in case when the two are one
 * entry on disk (a disk that folds case). A file of the author's that only shares a name's letters is never ours.
 */
async function recordedHashes(root: string, record: SiteFolderRecord, rel: string): Promise<string[]> {
  if (Object.hasOwn(record.files, rel)) return record.files[rel];
  const lower = rel.toLowerCase();
  for (const [p, hashes] of Object.entries(record.files)) if (p.toLowerCase() === lower && (await sameEntry(root, p, rel))) return hashes;
  return [];
}

/** The first thing on the way to `rel` in `root` that is not a real folder (a file, or a link), if any. */
async function blockedOnTheWay(root: string, rel: string): Promise<string | null> {
  const parts = rel.split('/');
  for (let i = 1; i < parts.length; i++) {
    const at = parts.slice(0, i).join('/');
    const st = await fs.lstat(join(root, at)).catch(() => null);
    if (!st) return null;
    if (!st.isDirectory()) return at;
  }
  return null;
}

/** The current hash of the regular file at `rel` in `root`, null when nothing is there, or 'other' for anything else. */
async function current(root: string, rel: string): Promise<string | null | 'other'> {
  const look = () =>
    fs
      .lstat(join(root, rel), { bigint: true })
      .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : Promise.reject(e)));
  const st = await look();
  if (!st) return null;
  if (!st.isFile()) return 'other';
  const hash = await hashFile(join(root, rel));
  // Replaced or written while it was read: what was read is not what is there.
  const after = await look();
  return after && after.ino === st.ino && after.size === st.size && after.mtimeNs === st.mtimeNs && after.ctimeNs === st.ctimeNs
    ? hash
    : 'other';
}

/** Whether `a` and `b` in `root` are one entry on disk (names differing only in case, on a disk that folds them). */
async function sameEntry(root: string, a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([
    fs.lstat(join(root, a), { bigint: true }).catch(() => null),
    fs.lstat(join(root, b), { bigint: true }).catch(() => null)
  ]);
  // One name for one file: two links to it are two entries, whatever they hold.
  return !!x && !!y && x.ino !== 0n && x.nlink === 1n && x.dev === y.dev && x.ino === y.ino;
}

/** What putting the website files `next` into the recorded website folder `root` would change, as it is now. */
export async function planSiteFolderUpdate(
  root: string,
  record: SiteFolderRecord,
  next: ReadonlyMap<string, string>
): Promise<SiteFolderPlan> {
  const conflicts = new Set<string>();
  const remove = new Set<string>();
  const kept: string[] = [];
  /** A delivered file, unchanged, that the new website no longer has. */
  const stale = async (rel: string) => {
    if (next.has(rel) || !Object.hasOwn(record.files, rel)) return false;
    const now = await current(root, rel);
    return now !== null && now !== 'other' && record.files[rel].includes(now);
  };
  for (const rel of next.keys()) {
    const blocked = await blockedOnTheWay(root, rel);
    if (blocked) {
      // A file it delivered that the website now has as a folder gives way to it.
      if (await stale(blocked)) remove.add(blocked);
      else conflicts.add(blocked);
      continue;
    }
    const now = await current(root, rel);
    if (now === null) continue;
    if (now === 'other' || !(await recordedHashes(root, record, rel)).includes(now)) conflicts.add(rel);
  }
  const byCase = new Map<string, string[]>();
  for (const p of next.keys()) byCase.set(p.toLowerCase(), [...(byCase.get(p.toLowerCase()) ?? []), p]);
  for (const rel of Object.keys(record.files)) {
    // A temporary file an update could not remove, recorded only so its folder is swept again: never the website's.
    if (TMP.test(basename(rel))) continue;
    if (next.has(rel) || remove.has(rel) || (await blockedOnTheWay(root, rel))) continue;
    // On a disk that does not tell names apart by case, `About.html` is the `about.html` the website now writes.
    let written = false;
    for (const p of byCase.get(rel.toLowerCase()) ?? []) if (await sameEntry(root, p, rel)) written = true;
    if (written) continue;
    const now = await current(root, rel);
    if (now === null || now === 'other') continue;
    if (record.files[rel].includes(now)) remove.add(rel);
    else kept.push(rel);
  }
  return { conflicts: [...conflicts].sort(), remove: [...remove].sort(), kept: kept.sort() };
}

/**
 * Record, before anything in the folder changes, that each delivered path may hold its old or its new contents, so a
 * folder an update leaves part way (the app quit) is still one the next export updates. Nothing in the folder changes
 * here: an update called off after this leaves a folder the record still describes.
 */
export async function prepareSiteFolderUpdate(
  userData: string,
  projectId: string,
  root: string,
  id: string,
  record: SiteFolderRecord,
  next: ReadonlyMap<string, string>,
  plan: SiteFolderPlan
): Promise<string> {
  const pending = Object.create(null) as Record<string, string[]>;
  // A kept file stays named, vouching for nothing, so an update stopped before its folder is swept still looks there.
  for (const [rel, hashes] of Object.entries(record.files)) pending[rel] = plan.kept.includes(rel) ? [] : [...hashes];
  for (const [rel, hash] of next)
    pending[rel] = [...new Set([...(Object.hasOwn(pending, rel) ? pending[rel] : await recordedHashes(root, record, rel)), hash])];
  return recordSiteFolder(userData, root, projectId, pending, id);
}

/**
 * Put the website build `from` (whose files are `next`) into the recorded website folder `root` of identity `id`, as
 * `plan` says, once prepareSiteFolderUpdate has recorded it as pending. Each change looks again at what it replaces or
 * removes just before making it, and at the folder itself, so a file someone changed meanwhile, or another folder put
 * in its place, stops it (SiteFolderChanged) with that file kept. Each file is replaced in one step, and everything is
 * on disk before the record names only the new contents. Temporary files an earlier update left (the app quit during
 * it) go too, from every folder the website or the earlier record has files in, so a page the website withdrew leaves
 * no copy behind (#6464); any that cannot be removed are returned, and stay recorded so the next update looks again.
 */
export async function applySiteFolderUpdate(
  userData: string,
  projectId: string,
  from: string,
  root: string,
  id: string,
  record: SiteFolderRecord,
  next: ReadonlyMap<string, string>,
  plan: SiteFolderPlan
): Promise<SiteFolderUpdated> {
  // What the earlier export delivered, unchanged: a file that appeared meanwhile is someone's, whatever it holds.
  const ours = async (rel: string, now: string | null | 'other') =>
    now === null || (now !== 'other' && (await recordedHashes(root, record, rel)).includes(now));
  const stillRoot = async (rel: string) => {
    if ((await folderIdentity(root)) !== id) throw new SiteFolderChanged(rel);
  };
  const touched = new Set<string>();
  const swept = new Set<string>();
  const emptied = new Set<string>();
  const leftovers = new Set<string>();
  /** Clear the folder `dir` (relative, `.` for the website folder) of what an update the app quit during left behind. */
  const sweep = async (dir: string) => {
    if (swept.has(dir)) return;
    swept.add(dir);
    const at = dir === '.' ? root : join(root, dir);
    // Only in the folder listed, through real folders: one put in its place, or a link, leads somewhere else.
    const folder = () => fs.lstat(at, { bigint: true }).catch(() => null);
    const listed = await folder();
    const here = async () => {
      await stillRoot(dir);
      if (await blockedOnTheWay(root, `${dir}/-`)) return false;
      const now = await folder();
      return !!listed && !!now && now.isDirectory() && now.dev === listed.dev && now.ino === listed.ino;
    };
    if (!(await here())) return;
    const names = await fs
      .readdir(at)
      .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? [] : Promise.reject(e)));
    for (const name of names) {
      const rel = dir === '.' ? name : `${dir}/${name}`;
      // A file the website delivers is never taken for one, whatever its name.
      if (!TMP.test(name) || next.has(rel) || (Object.hasOwn(record.files, rel) && record.files[rel].length)) continue;
      // Only a file an update writes, in the folder listed, looked at again just before it goes.
      const st = await fs.lstat(join(at, name)).catch(() => null);
      if (!st?.isFile() || !(await here())) continue;
      if (
        await fs.rm(join(at, name), { force: true }).then(
          () => true,
          () => false
        )
      ) {
        touched.add(at);
        for (let d = dir; d !== '.'; d = dirname(d)) emptied.add(d);
      } else leftovers.add(rel);
    }
  };
  const removeStale = async (rel: string) => {
    await stillRoot(rel);
    if (await blockedOnTheWay(root, rel)) return;
    const now = await current(root, rel);
    if (now === null || now === 'other' || !record.files[rel].includes(now)) return;
    await fs.rm(join(root, rel), { force: true });
    touched.add(dirname(join(root, rel)));
    for (let d = dirname(rel); d !== '.'; d = dirname(d)) emptied.add(d);
  };
  // A delivered file standing where the website now has a folder goes first; every other stale file goes once the new
  // files are in place, so the website a host serves meanwhile never loses a file its pages still use.
  const folders = new Set<string>();
  for (const p of next.keys()) for (let d = dirname(p); d !== '.'; d = dirname(d)) folders.add(d);
  const blockers = plan.remove.filter((rel) => folders.has(rel));
  const written = new Set<string>();
  try {
    await writeAll();
  } catch (e) {
    // Stopped part way: the record accepts the new contents only of the files actually written, so nothing else that
    // appears where the website would have put a file is ever taken for one it delivered.
    const files = Object.create(null) as Record<string, string[]>;
    for (const [rel, hashes] of Object.entries(record.files)) files[rel] = plan.kept.includes(rel) ? [] : [...hashes];
    for (const rel of written) files[rel] = [...new Set([...(Object.hasOwn(files, rel) ? files[rel] : []), next.get(rel)!])];
    for (const rel of leftovers) files[rel] = [];
    await recordSiteFolder(userData, root, projectId, files, id).catch(() => undefined);
    throw e;
  }
  // A temporary file that could not be removed stays recorded, holding nothing of the website's, so the next update
  // sweeps its folder again.
  const files = Object.create(null) as Record<string, string[]>;
  for (const [rel, hash] of next) files[rel] = [hash];
  for (const rel of leftovers) files[rel] = [];
  const recorded = await recordSiteFolder(userData, root, projectId, files, id).then(
    () => true,
    () => false
  );
  return { recorded, leftovers: [...leftovers].sort() };

  async function writeAll() {
    for (const rel of blockers) await removeStale(rel);
    for (const rel of next.keys()) {
      const target = join(root, rel);
      await stillRoot(rel);
      if (await blockedOnTheWay(root, rel)) throw new SiteFolderChanged(rel);
      if (!(await ours(rel, await current(root, rel)))) throw new SiteFolderChanged(rel);
      const dir = dirname(target);
      await fs.mkdir(dir, { recursive: true });
      await sweep(dirname(rel));
      const tmp = join(dir, `.${randomUUID()}.siteorigin-tmp`);
      try {
        await fs.copyFile(join(from, rel), tmp);
        // Flushed with write access, which a build's read-only file would not give, then given its own mode back.
        const mode = (await fs.stat(tmp)).mode & 0o7777;
        if (!(mode & 0o200)) await fs.chmod(tmp, mode | 0o200);
        const handle = await fs.open(tmp, 'r+');
        try {
          await handle.sync();
        } finally {
          await handle.close();
        }
        if (!(mode & 0o200)) await fs.chmod(tmp, mode);
        // Looked at again with the new file ready, and before each retry Windows needs: what is there is still ours.
        const still = async () =>
          (await folderIdentity(root)) === id && !(await blockedOnTheWay(root, rel)) && (await ours(rel, await current(root, rel)));
        if (!(await still())) throw new SiteFolderChanged(rel);
        // Called off, or the file there changed while the rename waited to try again: either way, no longer ours.
        await renameReplacing(tmp, target, { again: still }).catch((e: unknown) => {
          throw e instanceof RenameWithdrawn || e instanceof RenameConflict ? new SiteFolderChanged(rel) : e;
        });
        written.add(rel);
        for (let d = dir; d !== root && d.startsWith(root); d = dirname(d)) touched.add(d);
        touched.add(root);
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => leftovers.add(relative(root, tmp).split(sep).join('/')));
        throw e;
      }
    }
    for (const rel of plan.remove) if (!blockers.includes(rel)) await removeStale(rel);
    // Folders the website no longer writes to may hold a temporary copy too: a withdrawn page's, say.
    for (const rel of Object.keys(record.files)) await sweep(dirname(rel));
    // Folders left empty by what was removed go too, deepest first; never the website folder itself, nor one with
    // anything else in it.
    await stillRoot('.');
    for (const d of [...emptied].sort((a, b) => b.split('/').length - a.split('/').length)) {
      // Only through real folders: one that became a link meanwhile leads somewhere else.
      if (await blockedOnTheWay(root, `${d}/-`)) continue;
      if (
        await fs.rmdir(join(root, d)).then(
          () => true,
          () => false
        )
      )
        touched.add(dirname(join(root, d)));
    }
    // Everything on disk, new folders' entries too, before the record forgets the old contents.
    for (const d of touched) {
      const there = await fs.lstat(d).then(
        (st) => st.isDirectory(),
        (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? false : Promise.reject(e))
      );
      if (there) await syncDir(d);
    }
  }
}

/** Up to five paths, then how many more. */
export function namesList(paths: string[]): string {
  if (paths.length > 5) return `${paths.slice(0, 5).join(', ')} and ${paths.length - 5} more`;
  return paths.length < 2 ? (paths[0] ?? '') : `${paths.slice(0, -1).join(', ')} and ${paths[paths.length - 1]}`;
}

/** The export note naming files an earlier export delivered that were edited since, so the update kept them. */
export function keptSiteFilesNote(kept: string[]): string {
  return kept.length === 1
    ? `${kept[0]} was exported before and edited since, so the update kept it although the website no longer has it. A host may still serve it from the folder: delete it if it is no longer wanted.`
    : `These files were exported before and edited since, so the update kept them although the website no longer has them: ${namesList(kept)}. A host may still serve them from the folder: delete them if they are no longer wanted.`;
}

/**
 * The export note naming temporary files an earlier update left in the website folder `name` that this one could not
 * remove (applySiteFolderUpdate's leftovers): hidden copies of website files, perhaps of pages no longer published.
 */
export function leftoverSiteFilesNote(name: string, leftovers: string[]): string {
  return `An earlier update of ${name} stopped part way and left hidden temporary copies of website files that SiteOrigin Studio couldn’t remove, which may hold pages the website no longer publishes: ${namesList(leftovers)}. Delete them, or export again, before handing the folder over.`;
}

/** Whether `name` is an export folder's name for `base`: `base` itself, or `base-2`, `base-3`, … */
export function exportFolderName(name: string, base: string): boolean {
  const n = name.toLowerCase();
  const b = base.toLowerCase();
  return n === b || (n.startsWith(`${b}-`) && /^[2-9]$|^[1-9]\d+$/.test(n.slice(b.length + 1)));
}
