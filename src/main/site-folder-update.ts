/**
 * Website folders exported earlier, updated in place by the next export into them (#2300). Authors who deploy by
 * syncing a folder (GitHub Desktop, rsync, a local web root) export into the same folder again and again; it often
 * holds files of theirs too (`.git`, CNAME, a README). This app records, per folder it exported a website to, which
 * files it delivered there and what they held. An export into a recorded folder of the same project replaces the
 * files it delivered, removes the ones the website no longer has, and leaves every other file where it is. A file it
 * did not deliver, or one edited since, standing where the new website puts a file stops the update before anything
 * changes. Nothing is written into the exported website itself: the record is this computer's, in userData.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { dirname, join, relative, sep, isAbsolute } from 'node:path';
import { atomicWrite, renameReplacing } from './project/fsutil';

/** One exported website folder: the project it came from, which folder it is, and each file delivered, by hashes. */
export interface SiteFolderRecord {
  projectId: string;
  /** The folder itself (its device and inode), so one deleted and made again at the same path is not this one. */
  dev: string;
  ino: string;
  /** Each delivered file, by path relative to the folder with forward slashes, and the contents it may hold. */
  files: Record<string, string[]>;
}

const RECORDS = 'site-exports.json';

/** What an update would do, or the paths that stop it. */
export interface SiteFolderPlan {
  /** Files the new website puts where something not delivered (or edited since) stands. */
  conflicts: string[];
  /** Delivered files the new website no longer has, unchanged since: removed. */
  remove: string[];
  /** Delivered files the new website no longer has, edited since: kept, and no longer counted as delivered. */
  kept: string[];
}

let queue: Promise<unknown> = Promise.resolve();
/** Record changes one at a time, so two exports never lose each other's. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = queue.then(fn, fn);
  queue = run.catch(() => undefined);
  return run;
}

const key = (folder: string) => (process.platform === 'win32' || process.platform === 'darwin' ? folder.toLowerCase() : folder);

async function realFolder(folder: string): Promise<string | null> {
  return fs.realpath(folder).catch(() => null);
}

function valid(r: unknown): r is SiteFolderRecord {
  if (!r || typeof r !== 'object') return false;
  const v = r as Record<string, unknown>;
  if (typeof v.projectId !== 'string' || typeof v.dev !== 'string' || typeof v.ino !== 'string' || !v.files || typeof v.files !== 'object') return false;
  return Object.entries(v.files as Record<string, unknown>).every(([p, h]) => safeRelative(p) && Array.isArray(h) && h.every((x) => typeof x === 'string'));
}

/** A relative path that stays inside its folder. */
function safeRelative(p: string): boolean {
  if (!p || isAbsolute(p) || p.includes('\\') || p.includes('\0')) return false;
  return p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

async function readRecords(userData: string): Promise<Record<string, SiteFolderRecord>> {
  try {
    const raw = JSON.parse(await fs.readFile(join(userData, RECORDS), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter((e): e is [string, SiteFolderRecord] => valid(e[1])));
  } catch {
    return {};
  }
}

async function identity(folder: string): Promise<{ dev: string; ino: string } | null> {
  const st = await fs.lstat(folder, { bigint: true }).catch(() => null);
  return st?.isDirectory() ? { dev: String(st.dev), ino: String(st.ino) } : null;
}

/** The record of `folder` when it is a website folder this app exported (from any project), as it still is; else null. */
export async function recordedFolder(userData: string, folder: string): Promise<SiteFolderRecord | null> {
  const real = await realFolder(folder);
  if (!real) return null;
  const record = (await readRecords(userData))[key(real)];
  if (!record) return null;
  const id = await identity(real);
  return id && id.dev === record.dev && id.ino === record.ino ? record : null;
}

/** The record of `folder` when it is a website folder this app exported from `projectId`, as it still is; else null. */
export async function recordedSiteFolder(userData: string, folder: string, projectId: string): Promise<SiteFolderRecord | null> {
  const record = await recordedFolder(userData, folder);
  return record?.projectId === projectId ? record : null;
}

/** The recorded website folder (of any project) that `folder` is inside (not the folder itself), if any. */
export async function enclosingSiteFolder(userData: string, folder: string): Promise<string | null> {
  const real = await realFolder(folder);
  if (!real) return null;
  for (let up = dirname(real); up !== dirname(up); up = dirname(up)) if (await recordedFolder(userData, up)) return up;
  return null;
}

/** Remember that `folder` now holds the website files `files` delivered from `projectId`. */
export function recordSiteFolder(userData: string, folder: string, projectId: string, files: ReadonlyMap<string, string> | Record<string, string[]>): Promise<void> {
  return serial(async () => {
    const real = await fs.realpath(folder);
    const id = await identity(real);
    if (!id) throw new Error(`${folder} is not a folder.`);
    const records = await readRecords(userData);
    records[key(real)] = { projectId, ...id, files: files instanceof Map ? Object.fromEntries([...files].map(([p, h]) => [p, [h]])) : (files as Record<string, string[]>) };
    await atomicWrite(join(userData, RECORDS), JSON.stringify(records));
  });
}

async function hashFile(path: string): Promise<string> {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest('hex');
}

/** Every file of a finished website build, by forward-slash path, with its contents' hash. */
export async function hashSiteFiles(dir: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (at: string) => {
    for (const e of await fs.readdir(at, { withFileTypes: true })) {
      const p = join(at, e.name);
      if (e.isDirectory()) await walk(p);
      else out.set(relative(dir, p).split(sep).join('/'), await hashFile(p));
    }
  };
  await walk(dir);
  return out;
}

/**
 * Whether each folder on the way to `rel` in `root` is a real folder or not there yet. A file, or a link that would
 * lead the write somewhere else, in the way is the path that stops it.
 */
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
  const st = await fs.lstat(join(root, rel)).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
  if (!st) return null;
  return st.isFile() ? hashFile(join(root, rel)) : 'other';
}

/** What putting the website files `next` into the recorded website folder `root` would change, as it is now. */
export async function planSiteFolderUpdate(root: string, record: SiteFolderRecord, next: ReadonlyMap<string, string>): Promise<SiteFolderPlan> {
  const conflicts: string[] = [];
  const remove: string[] = [];
  const kept: string[] = [];
  for (const rel of next.keys()) {
    const blocked = await blockedOnTheWay(root, rel);
    if (blocked) {
      if (!conflicts.includes(blocked)) conflicts.push(blocked);
      continue;
    }
    const now = await current(root, rel);
    if (now === null) continue;
    // A file already holding what the website puts there is no one's loss.
    if (now === 'other' || (now !== next.get(rel) && !record.files[rel]?.includes(now))) conflicts.push(rel);
  }
  // On a disk that does not tell names apart by case, `About.html` is the `about.html` the website now writes: never
  // removed as stale.
  const written = new Set([...next.keys()].map((p) => p.toLowerCase()));
  for (const rel of Object.keys(record.files)) {
    if (written.has(rel.toLowerCase()) || (await blockedOnTheWay(root, rel))) continue;
    const now = await current(root, rel);
    if (now === null || now === 'other') continue;
    if (record.files[rel].includes(now)) remove.push(rel);
    else kept.push(rel);
  }
  return { conflicts: conflicts.sort(), remove: remove.sort(), kept: kept.sort() };
}

/**
 * Put the website build `from` (whose files are `next`) into the recorded website folder `root`, as `plan` says.
 * The record first accepts both the old and the new contents of each file, so a folder left half updated (the app
 * quit) is still one the next export updates; each file is replaced in one step; the record then names only the new.
 */
export async function applySiteFolderUpdate(userData: string, projectId: string, from: string, root: string, record: SiteFolderRecord, next: ReadonlyMap<string, string>, plan: SiteFolderPlan): Promise<void> {
  const pending: Record<string, string[]> = {};
  for (const [rel, hashes] of Object.entries(record.files)) if (!plan.kept.includes(rel)) pending[rel] = [...hashes];
  for (const [rel, hash] of next) pending[rel] = [...new Set([...(pending[rel] ?? []), hash])];
  await recordSiteFolder(userData, root, projectId, pending);
  // Looked at again just before each change: a file someone changed since the plan was made is theirs.
  const changed = (rel: string) => Object.assign(new Error(`${rel} changed while the website folder was being updated.`), { changedPath: rel });
  for (const [rel, hash] of next) {
    const target = join(root, rel);
    if (await blockedOnTheWay(root, rel)) throw changed(rel);
    const now = await current(root, rel);
    if (now === 'other' || (now !== null && now !== hash && !pending[rel]?.includes(now))) throw changed(rel);
    await fs.mkdir(dirname(target), { recursive: true });
    const tmp = join(dirname(target), `.${randomUUID()}.siteorigin-tmp`);
    try {
      await fs.copyFile(join(from, rel), tmp);
      await renameReplacing(tmp, target);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  }
  const emptied = new Set<string>();
  for (const rel of plan.remove) {
    if (await blockedOnTheWay(root, rel)) continue;
    const now = await current(root, rel);
    if (now === null || now === 'other' || !record.files[rel].includes(now)) continue;
    await fs.rm(join(root, rel), { force: true });
    for (let d = dirname(rel); d !== '.'; d = dirname(d)) emptied.add(d);
  }
  // Folders left empty by what was removed go too, deepest first; never the website folder itself, nor one with
  // anything else in it.
  for (const d of [...emptied].sort((a, b) => b.split('/').length - a.split('/').length)) await fs.rmdir(join(root, d)).catch(() => undefined);
  await recordSiteFolder(userData, root, projectId, next);
}

/** The export note naming files an earlier export delivered that were edited since, so the update kept them. */
export function keptSiteFilesNote(kept: string[]): string {
  const names = kept.length > 5 ? `${kept.slice(0, 5).join(', ')} and ${kept.length - 5} more` : kept.join(', ');
  return `${kept.length === 1 ? `${names} was` : `These files were`} exported before and edited since, so the update kept ${kept.length === 1 ? 'it' : 'them'} although the website no longer has ${kept.length === 1 ? 'it' : 'them'}${kept.length === 1 ? '' : `: ${names}`}. A host still serves ${kept.length === 1 ? 'it' : 'them'} from the folder: delete ${kept.length === 1 ? 'it' : 'them'} if ${kept.length === 1 ? 'it is' : 'they are'} no longer wanted.`;
}

/** Whether `name` is an export folder's name for `base`: `base` itself, or `base-2`, `base-3`, … */
export function exportFolderName(name: string, base: string): boolean {
  const n = name.toLowerCase();
  const b = base.toLowerCase();
  return n === b || (n.startsWith(`${b}-`) && /^[1-9]\d*$/.test(n.slice(b.length + 1)));
}
