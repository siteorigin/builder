/**
 * Repairing a project that won't open from its own saved versions (#3837). Versions are read straight from
 * .siteorigin/versions/, with no session, since a project whose documents can't be read never gets one. A version is
 * offered only when every document it holds reads back by its hash and the project they make reads and validates. Restoring
 * one keeps every document the folder holds now, and the save and assistant records that would otherwise be replayed
 * over it, in a folder of their own under .siteorigin/recovery/, so nothing is deleted. Each attempt is listed in
 * repairs.json there before it changes anything (#6383), so one tried again after it stopped part way, or opened since,
 * still says which folder holds the files from before the first attempt.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { BRIEF_FILE } from '@shared/brief';
import { PUBLISHED_FILE } from '@shared/published';
import type { RepairFolder, RepairVersion } from '@shared/api';
import { formatRefusal, isOtherFormat } from '@shared/format';
import { validateState } from '@pipeline/validate';
import { ASSETS_DOC, DOC_DIR, MANIFEST_FILE, foreignDocument, isCanonicalPath, readProject } from './documents';
import { assetSearchText } from './asset-files';
import { atomicWrite, ensureDir, ensureParents, refusalOf, safeJoin, sha, syncDir, toJson } from './fsutil';
import { SAVED_DOCUMENTS_FILE } from './saved-documents';
import { BACKUP_OWED, FATAL_CODES, LOCAL_DIR } from './session-shared';
import { GENERATED_MANIFEST } from './snapshot-inventory';
import { isMissing } from './stable-read';
import { type SavedVersion, VERSION_DAMAGED, VersionStore, claimedFiles, heldAsMedia, heldHere } from './versions';

/** The most versions offered, newest first. Every version is looked at until there are this many, however many can't be read. */
export const MAX_REPAIR_VERSIONS = 50;

/** Where a repair keeps what it set aside, relative to the project. */
export const REPAIR_DIR = `${LOCAL_DIR}/recovery`;

/**
 * The project's records that a writable open replays over its documents, or that would undo back to the damaged ones,
 * by path in .siteorigin: an interrupted save and assistant run, held conflicts, History and the record of the
 * documents saved with it (which names what the version put back never had), and a restore stopped part way. A version being recorded (versions/recording.json) stays: it only lists a version, and what it names is kept.
 * The backup a finished save owed (BACKUP_OWED, #6494) goes too: its save is set aside, so the version put back owes none.
 */
const REPLAYED = [
  'journal.json',
  'sessions/active-run.json',
  'conflicts.json',
  'history',
  SAVED_DOCUMENTS_FILE,
  'versions/restoring.json',
  BACKUP_OWED
];

/** The site document: the one a restore of a project with no damaged file puts back second to last. */
const SITE_DOC = `${DOC_DIR}/site.json`;

/** The document folders the project reads every file of. */
const DOC_FOLDERS = ['pages', 'components', 'collections', 'sources'].map((f) => `${DOC_DIR}/${f}`);

const store = (dir: string) => new VersionStore(join(dir, LOCAL_DIR, 'versions'), dir);

/** Whether a project-relative path is a document file the folder holds: what a repair sets aside and replaces. */
function isDocumentFile(rel: string): boolean {
  if (rel === GENERATED_MANIFEST) return false;
  if (isCanonicalPath(rel)) return true;
  // A file in a document folder under a name the app would never write (a page saved as "home copy.json") is set aside too.
  return rel.endsWith('.json') && (DOC_FOLDERS.some((f) => rel.startsWith(`${f}/`)) || /^siteorigin\/[^/]+\.json$/.test(rel));
}

/** Every document file in the project folder now, as project-relative paths. Links are never followed. */
async function documentFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (rel: string, deep: boolean) => {
    const entries = await fs.readdir(join(dir, rel), { withFileTypes: true }).catch(() => []);
    for (const e of entries) {
      const path = `${rel}/${e.name}`;
      if (e.isFile() && isDocumentFile(path)) out.push(path);
      else if (deep && e.isDirectory()) await walk(path, true);
    }
  };
  if ((await fs.lstat(join(dir, MANIFEST_FILE)).catch(() => null))?.isFile()) out.push(MANIFEST_FILE);
  await walk(DOC_DIR, false);
  for (const f of DOC_FOLDERS) if ((await fs.lstat(join(dir, f)).catch(() => null))?.isDirectory()) await walk(f, true);
  await walk('src/lib/siteorigin/custom', false);
  return out;
}

/** A document of the folder's own that a version doesn't hold, kept when it still reads as a document. */
async function liveDocument(dir: string, rel: string): Promise<string | null> {
  const path = join(dir, rel);
  if (!(await fs.lstat(path).catch(() => null))?.isFile()) return null;
  const text = await fs.readFile(path, 'utf8').catch(() => null);
  if (text === null) return null;
  try {
    const doc: unknown = JSON.parse(text);
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? text : null;
  } catch {
    return null;
  }
}

/** Reads each object once for every version that holds it, a failure included. */
type Reads = Map<string, Promise<string>>;

/**
 * The documents restoring `v` writes, every one read back by its hash, making a project that reads and has none of the
 * problems that stop an open. The project keeps its own manifest (its identity), brief and record of what was published
 * while they still read as documents and the project still reads with them; otherwise the version's manifest is used,
 * and the brief and record go aside with the rest. Throws a sentence saying why it can't be restored.
 */
async function restoredDocuments(dir: string, versions: VersionStore, v: SavedVersion, reads: Reads): Promise<Map<string, string>> {
  if (isOtherFormat(v.schemaVersion)) throw new Error(formatRefusal(`“${v.name}”`, v.schemaVersion));
  const docs = new Map<string, string>();
  for (const [path, h] of Object.entries(v.docs)) {
    // Never part of a version of the site (a version saved before that was so is restored without them).
    if (path === BRIEF_FILE || path === PUBLISHED_FILE) continue;
    const key = v.git && !heldHere(v, path) ? `${v.git.commit}\0${path}\0${h}` : h;
    let read = reads.get(key);
    if (!read) reads.set(key, (read = versions.readFile(v, path, h).then((b) => b.toString('utf8'))));
    docs.set(path, await read);
  }
  const check = async (only: Map<string, string>) => {
    const { state } = await readProject(dir, { only });
    // Reading fills a component's missing code with nothing: a version without it is damaged, not empty.
    for (const def of Object.values(state.components)) if (def.sourcePath && !only.has(def.sourcePath)) throw new Error(VERSION_DAMAGED);
    const fatal = validateState(state, { sectionLinks: false }).find((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
    if (fatal) throw new Error(fatal.message);
    return only;
  };
  let kept: Map<string, string>;
  try {
    kept = await check(docs);
  } catch (e) {
    throw new Error((e as Error).message === VERSION_DAMAGED ? VERSION_DAMAGED : `“${v.name}” can’t be restored: ${(e as Error).message}`);
  }
  // Each of the project's own is judged alone, so one that is damaged never takes another with it.
  for (const rel of [MANIFEST_FILE, BRIEF_FILE, PUBLISHED_FILE]) {
    const text = await liveDocument(dir, rel);
    if (text === null) continue;
    const next = new Map(kept).set(rel, text);
    if (
      await check(next).then(
        () => true,
        () => false
      )
    )
      kept = next;
  }
  return kept;
}

/**
 * Whether the project in `dir` reads, with none of the problems that stop an open: nothing to repair. Never said of one
 * with held conflicts, whose open reads the versions they hold in place of the files.
 */
async function opensNow(dir: string): Promise<boolean> {
  if (
    await fs.lstat(join(dir, LOCAL_DIR, 'conflicts.json')).then(
      () => true,
      () => false
    )
  )
    return false;
  try {
    const { state } = await readProject(dir);
    return !validateState(state, { sectionLinks: false }).some((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
  } catch {
    return false;
  }
}

/** The project's saved versions, newest first (the order Saved versions lists them in). */
function newestFirst(versions: readonly SavedVersion[]): SavedVersion[] {
  const at = (v: SavedVersion) => Date.parse(v.time) || 0;
  return versions
    .map((v, i) => ({ v, i }))
    .sort((a, b) => at(b.v) - at(a.v) || b.i - a.i)
    .map(({ v }) => v);
}

/**
 * The saved versions of the project in `dir` that could be restored to open it, newest first: those whose every
 * document reads back by its hash and makes a project that opens. None when its list of versions can't be read.
 */
export async function repairVersions(dir: string): Promise<RepairVersion[]> {
  const versions = store(dir);
  await versions.load().catch(() => undefined);
  if (versions.problem) return [];
  const reads: Reads = new Map();
  const out: RepairVersion[] = [];
  for (const v of newestFirst(versions.versions)) {
    if (out.length >= MAX_REPAIR_VERSIONS) break;
    if (
      await restoredDocuments(dir, versions, v, reads).then(
        () => true,
        () => false
      )
    )
      out.push({ id: v.id, name: v.name, time: v.time });
  }
  return out;
}

/**
 * A restore done: the version's name and the folder holding the files from before it, which is the first attempt's when
 * this one was tried again after one that stopped part way (`retried`).
 */
export type RepairResult = { ok: true; name: string; archive: string; retried?: true } | { ok: false; message: string };

/** The list of repairs, in REPAIR_DIR. */
const REPAIRS_FILE = 'repairs.json';
/** Its copy, read when the list is damaged or gone, so which folder is the first attempt's isn't lost with one file. */
const REPAIRS_COPY = 'repairs-copy.json';

/** One try at a repair: the folder in REPAIR_DIR it kept the project's files in, when, and the version it restores. */
interface RepairAttempt {
  folder: string;
  at: number;
  version: string;
}

/**
 * A repair as listed in REPAIRS_FILE, oldest first: its attempts, the first of which kept the files from before it.
 * An attempt after one that stopped part way is part of the same repair until it is `restored`, or the project has
 * been `opened` to edit since (put right by hand, or stopped once the project could be read).
 */
interface RepairRecord {
  attempts: RepairAttempt[];
  restored?: true;
  opened?: true;
}

const isAttempt = (a: unknown): a is RepairAttempt => {
  const o = a as Partial<RepairAttempt> | null;
  return (
    !!o &&
    typeof o.folder === 'string' &&
    /^repair-[\w-]+$/.test(o.folder) &&
    Number.isFinite(o.at) &&
    Math.abs(o.at!) <= 8.64e15 &&
    typeof o.version === 'string'
  );
};

/** The repairs listed in the project in `dir`: null when the list is there but is no such list. Throws when it can't be read now. */
async function readRepairs(dir: string): Promise<RepairRecord[] | null> {
  if (await linkOnTheWay(dir, REPAIR_DIR)) return [];
  const list = await readList(join(dir, REPAIR_DIR, REPAIRS_FILE));
  if (list?.length) return list;
  const copy = await readList(join(dir, REPAIR_DIR, REPAIRS_COPY)).catch(() => null);
  return copy?.length ? copy : list;
}

/** The repairs `file` lists, as readRepairs says. */
async function readList(file: string): Promise<RepairRecord[] | null> {
  try {
    if (!(await fs.lstat(file)).isFile()) return null;
    const list = (JSON.parse(await fs.readFile(file, 'utf8')) as { repairs?: unknown } | null)?.repairs;
    if (!Array.isArray(list)) return null;
    const usable = (r: Partial<RepairRecord> | null) => Array.isArray(r?.attempts) && r.attempts.length > 0 && r.attempts.every(isAttempt);
    return list.every(usable) ? (list as RepairRecord[]) : null;
  } catch (e) {
    if (isMissing(e)) return [];
    if (e instanceof SyntaxError) return null;
    throw e;
  }
}

async function writeRepairs(dir: string, repairs: RepairRecord[]): Promise<void> {
  for (const file of [REPAIRS_FILE, REPAIRS_COPY]) await atomicWrite(join(dir, REPAIR_DIR, file), toJson({ repairs }));
}

/** Whether `name` is a folder in REPAIR_DIR now, never one reached through a link. */
const keptFolder = async (dir: string, name: string) =>
  !(await linkOnTheWay(dir, REPAIR_DIR)) && !!(await fs.lstat(join(dir, REPAIR_DIR, name)).catch(() => null))?.isDirectory();

/**
 * The folders repairs kept the project's files in that are still there, for Project health (#6383): the newest repair
 * first, and each one's first attempt before those after it. Any the list doesn't name (it was damaged) come last.
 */
export async function repairFolders(dir: string): Promise<RepairFolder[]> {
  const out: RepairFolder[] = [];
  for (const { attempts } of ((await readRepairs(dir).catch(() => null)) ?? []).reverse())
    for (const [i, a] of attempts.entries())
      if (await keptFolder(dir, a.folder))
        out.push({ folder: `${REPAIR_DIR}/${a.folder}`, at: a.at, version: a.version, attempt: i + 1, attempts: attempts.length });
  for (const name of (await fs.readdir(join(dir, REPAIR_DIR)).catch(() => [])).sort().reverse()) {
    const at = (await fs.lstat(join(dir, REPAIR_DIR, name)).catch(() => null))?.mtimeMs;
    const folder = `${REPAIR_DIR}/${name}`;
    if (isAttempt({ folder: name, at, version: '' }) && !out.some((f) => f.folder === folder) && (await keptFolder(dir, name)))
      out.push({ folder, at: at!, version: '', attempt: 0, attempts: 0 });
  }
  return out;
}

/**
 * The project in `dir` was opened to edit, its lock held: what to tell of each repair since it last was, said once, as
 * Project health goes on listing what they kept. A repair that stopped part way is over too, since the project opens:
 * one after this starts from the files it finds then. Recorded only once it is `attached` (in the editor): until then
 * the author can still keep the project open before it, and is told at the next opening.
 */
export async function repairsOpened(dir: string, attached = false): Promise<string[]> {
  const repairs = (await readRepairs(dir).catch(() => null)) ?? [];
  const since = repairs.filter((r) => !r.opened);
  if (!since.length) return [];
  const notes: string[] = [];
  for (const r of since) {
    r.opened = true;
    const [first] = r.attempts;
    if (!(await keptFolder(dir, first.folder))) continue;
    const version = `“${r.attempts[r.attempts.length - 1].version}”`;
    const what = r.restored
      ? `This project was restored from ${version}.`
      : `This project opens now, though restoring it from ${version} may not have finished.`;
    const before = r.attempts.length > 1 ? 'before the first attempt' : 'before';
    notes.push(`${what} Its files as they were ${before} are kept in ${join(dir, REPAIR_DIR, first.folder)}. Project health lists them.`);
  }
  // Not written, it is told again at the next opening.
  if (attached) await writeRepairs(dir, repairs).catch(() => undefined);
  return notes;
}

/** A name for a repair's folder that sorts by when it was made: repair-2026-12-06T10-30-00Z-3f2a. */
const archiveName = (at: number) =>
  `repair-${new Date(at)
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/:/g, '-')}-${randomBytes(2).toString('hex')}`;

/** A name for the folder of an attempt after the one that kept `first`, beside it and told from it: {first}-retry-1. */
async function retryName(dir: string, first: string, listed: RepairAttempt[]): Promise<string> {
  for (let n = 1; ; n++) {
    const name = `${first}-retry-${n}`;
    if (listed.some((a) => a.folder === name)) continue;
    if (!(await fs.lstat(join(dir, REPAIR_DIR, name)).catch(() => null))) return name;
  }
}

/** Copy the file at `rel` into `archive` under the same path, durably and readable by no one it wasn't: the hash of what was copied. */
async function keep(dir: string, archive: string, rel: string): Promise<string> {
  const abs = safeJoin(dir, rel);
  const [bytes, st] = await Promise.all([fs.readFile(abs), fs.stat(abs)]);
  await atomicWrite(join(archive, rel), bytes, { mode: st.mode & 0o777 });
  return sha(bytes);
}

/** Whether `text` names `file` as a whole file name. */
function namesFile(text: string, file: string): boolean {
  for (let i = text.indexOf(file); i >= 0; i = text.indexOf(file, i + 1)) if (i === 0 || !/[\w.-]/.test(text[i - 1])) return true;
  return false;
}

/** Whether a part of project path `rel` that is there is a link, so nothing is written through it. */
async function linkOnTheWay(root: string, rel: string): Promise<boolean> {
  let at = root;
  for (const part of rel.split('/')) {
    const st = await fs.lstat((at = join(at, part))).catch(() => null);
    if (!st) return false;
    if (st.isSymbolicLink()) return true;
  }
  return false;
}

/**
 * Restore the saved version `id` of the project in `dir`, which must hold the project's lock (the caller's to take),
 * unless the project opens now (it was put right since it was found damaged). Every document file the folder holds is
 * copied to a folder of its own under .siteorigin/recovery/ first, with the imported files no restored document names
 * (History, set aside next, is what keeps them from the sweep); then the records a writable open would replay over the
 * restored documents (an interrupted save or assistant run, held conflicts, History, a restore part way) are moved
 * there; then the version's documents are written and the folder's documents it doesn't hold removed. `damaged`, the
 * file that stopped the project opening, is put right second to last and the manifest last: whatever stops part way
 * before then leaves a project that still won't open (and is offered the repair again), never a mix that does. With no
 * such file (its documents are inconsistent, #6377), the site document is taken out of the folder before any document
 * changes and is the one put back second to last, so the same holds: a version's site document written early could
 * make the folder's other documents open as a mix of the two. A file
 * changed since it was copied stops the restore, so nothing is replaced that the copy doesn't hold. Media files the
 * version holds that are missing are put back, never over a file that is there.
 *
 * Tried again after an attempt that stopped part way (#6383), the documents it finds can be the version's already, so
 * they are kept in a folder of this attempt's own, and the first attempt's stays the one with the files from before the
 * repair: what that attempt stopped before setting aside (History, say) joins them there, never over what it holds.
 */
export async function restoreForRepair(dir: string, id: string, damaged?: string): Promise<RepairResult> {
  if (await opensNow(dir)) return { ok: false, message: 'This project opens now, so nothing was restored. Open it again.' };
  // A document of a newer format is never written over, as a writable open never changes such a folder.
  const foreign = await foreignDocument(dir).catch(() => null);
  if (foreign) return { ok: false, message: formatRefusal(foreign.path, foreign.version) };
  const versions = store(dir);
  await versions.load().catch(() => undefined);
  if (versions.problem) return { ok: false, message: versions.problem };
  const v = versions.versions.find((x) => x.id === id);
  if (!v) return { ok: false, message: 'That saved version is no longer in the project. Choose another.' };
  let docs: Map<string, string>;
  try {
    docs = await restoredDocuments(dir, versions, v, new Map());
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
  const kept = new Map<string, string>();
  let name: string;
  let archive: string;
  let live: string[];
  let takenOut: string | undefined;
  let repairs: RepairRecord[];
  let repair: RepairRecord;
  // The first attempt's folder, when this is one after it.
  let first: string | null = null;
  // Where a record or import goes: with the files from before the repair while that folder has none there, else with this attempt's.
  const home = async (rel: string) => {
    if (first === null || (await linkOnTheWay(first, rel))) return archive;
    return fs.lstat(join(first, rel)).then(
      () => archive,
      (e: unknown) => (isMissing(e) ? first! : archive)
    );
  };
  try {
    // Never through a link: the copies stay in this project's own folder.
    if (await linkOnTheWay(dir, REPAIR_DIR)) throw new Error(`${REPAIR_DIR} is a link`);
    const listed = await readRepairs(dir);
    // Something else in the list's place is kept under another name: it never stops a project being restored.
    if (!listed) await fs.rename(join(dir, REPAIR_DIR, REPAIRS_FILE), join(dir, REPAIR_DIR, `repairs-unreadable-${Date.now()}.json`));
    repairs = listed ?? [];
    const last = repairs.at(-1);
    const again = last && !last.restored && !last.opened && (await keptFolder(dir, last.attempts[0].folder)) ? last : null;
    const at = Date.now();
    name = again ? await retryName(dir, again.attempts[0].folder, again.attempts) : archiveName(at);
    archive = safeJoin(dir, `${REPAIR_DIR}/${name}`);
    if (again) first = join(dir, REPAIR_DIR, again.attempts[0].folder);
    live = await documentFiles(dir);
    if (damaged === undefined) {
      takenOut = live.includes(SITE_DOC) ? SITE_DOC : live.find((rel) => rel.toLowerCase() === SITE_DOC);
      // One that can't be taken out would be reached only once the folder's other documents had changed.
      const st = await fs.lstat(join(dir, takenOut ?? SITE_DOC), { bigint: true }).catch(() => null);
      if (st && (!takenOut || refusalOf(st)))
        throw new Error(`${SITE_DOC} can’t be replaced (it is a link, is read-only or has another name)`);
    }
    for (const rel of live) kept.set(rel, await keep(dir, archive, rel));
    await keepUnnamedImports(dir, home, docs);
    // Listed once its copies are whole and before anything changes, so whatever stops from here on leaves them found.
    repair = again ?? { attempts: [] };
    if (!again) repairs.push(repair);
    repair.attempts.push({ folder: name, at, version: v.name });
    await writeRepairs(dir, repairs);
  } catch (e) {
    return { ok: false, message: `The project’s files could not be set aside, so nothing was changed: ${(e as Error).message}` };
  }
  try {
    for (const rel of REPLAYED) {
      const at = `${LOCAL_DIR}/${rel}`;
      if (!(await fs.lstat(join(dir, at)).catch(() => null))) continue;
      if (await linkOnTheWay(dir, at)) throw new Error(`${at} is reached through a link, so it was left where it is`);
      const from = safeJoin(dir, at);
      const to = join(await home(at), at);
      // Made durably, every folder on the way recorded in its parent, so the only copy is never left unreachable.
      await ensureDir(dirname(to), { durable: true });
      await fs.rename(from, to);
      await syncDir(dirname(from));
      await syncDir(dirname(to));
    }
    // A live file is replaced or removed only while it still holds what was copied.
    // On a disk that ignores case, a file copied as SITE.json is the one written as site.json.
    const keptFolded = new Map([...kept].map(([rel, h]) => [rel.toLowerCase(), h]));
    const holdsCopy = async (rel: string) => {
      const bytes = await fs.readFile(safeJoin(dir, rel)).catch(() => null);
      return bytes === null ? !kept.has(rel) : sha(bytes) === (kept.get(rel) ?? keptFolded.get(rel.toLowerCase()));
    };
    const changed = (rel: string) => new Error(`${rel} changed while the project was being restored, so it was left as it is`);
    // With no one file that stopped the open, the site document is the one put back second to last, and the folder's
    // own (by whatever case the disk gave its name) is taken out first: the folder reads as damaged from then until it
    // is back, through a retry after a restore cut short too, which finds it out already.
    const keystone = damaged ?? SITE_DOC;
    // Out already (a retry), it goes back with the mode of the manifest beside it.
    let takenMode = ((await fs.stat(join(dir, MANIFEST_FILE)).catch(() => null))?.mode ?? 0o644) & 0o777;
    if (takenOut) {
      if (await linkOnTheWay(dir, takenOut)) throw new Error(`${takenOut} is reached through a link, so it can’t be restored`);
      if (!(await holdsCopy(takenOut))) throw changed(takenOut);
      const abs = safeJoin(dir, takenOut);
      takenMode = (await fs.stat(abs)).mode & 0o777;
      // Moved over its copy, as a document the version doesn't hold is, so whatever it holds by then is what is kept.
      await fs.rename(abs, join(archive, takenOut));
      await syncDir(dirname(abs));
      await syncDir(dirname(join(archive, takenOut)));
      kept.delete(takenOut);
      keptFolded.delete(SITE_DOC);
    }
    // A live file named as a version's document but for case is that document's own file only where the disk ignores
    // case: its folder then lists one of the two names, where a disk that minds case lists both.
    const byCase = new Map([...docs.keys()].map((p) => [p.toLowerCase(), p]));
    const sameFile = async (rel: string, twin: string) => {
      const names = await fs.readdir(join(dir, dirname(twin))).catch(() => [] as string[]);
      return (
        !names.includes(basename(twin)) &&
        (await fs.stat(join(dir, twin)).then(
          () => true,
          () => false
        ))
      );
    };
    const obsolete: string[] = [];
    for (const rel of live) {
      if (docs.has(rel) || rel === takenOut) continue;
      const twin = byCase.get(rel.toLowerCase());
      if (!twin || !(await sameFile(rel, twin))) obsolete.push(rel);
    }
    const last = (rel: string) => (rel === MANIFEST_FILE ? 2 : rel === keystone ? 1 : 0);
    const steps = [...[...docs.keys()].map((rel) => ({ rel, write: true })), ...obsolete.map((rel) => ({ rel, write: false }))];
    steps.sort((a, b) => last(a.rel) - last(b.rel));
    for (const { rel, write } of steps) {
      if (await linkOnTheWay(dir, rel)) throw new Error(`${rel} is reached through a link, so it can’t be restored`);
      if (!(await holdsCopy(rel))) throw changed(rel);
      const abs = safeJoin(dir, rel);
      if (!write) {
        // Moved over its copy rather than deleted, so whatever it holds by then is what the folder keeps.
        await fs.rename(abs, join(archive, rel));
        await syncDir(dirname(abs));
        await syncDir(dirname(join(archive, rel)));
        continue;
      }
      const st = await fs.lstat(abs).catch(() => null);
      // A document that already holds the text (the project's own manifest or brief, kept) is left as it is.
      if (st && (await fs.readFile(abs, 'utf8').catch(() => null)) === docs.get(rel)) continue;
      // Checked again the moment before the new file takes its place (and before each retry Windows needs), and with
      // the mode of the file it replaces.
      const replaced = await atomicWrite(abs, docs.get(rel)!, {
        ...(st ? { mode: st.mode & 0o777 } : rel === keystone ? { mode: takenMode } : {}),
        beforeReplace: () => holdsCopy(rel),
        retryCheck: () => holdsCopy(rel)
      });
      if (!replaced) throw changed(rel);
    }
  } catch (e) {
    return {
      ok: false,
      message: `The saved version could not be restored: ${(e as Error).message.replace(/[.\s]+$/, '')}. ${
        first === null
          ? `Everything the project held is kept in ${REPAIR_DIR}/${name}.`
          : `The project’s files as they were before the first attempt are kept in ${REPAIR_DIR}/${basename(first)}, and as this attempt found them in ${REPAIR_DIR}/${name}.`
      }`
    };
  }
  await putBackMedia(dir, versions, v);
  repair.restored = true;
  // Not written, the opening says the restore stopped part way, and where the files are all the same.
  await writeRepairs(dir, repairs).catch(() => undefined);
  return { ok: true, name: v.name, archive: first ?? archive, ...(first === null ? {} : { retried: true as const }) };
}

/** Put back each media file `v` holds that is missing, best effort: a file that can't be read back stays missing. */
async function putBackMedia(dir: string, versions: VersionStore, v: SavedVersion): Promise<void> {
  const generated = new Set(claimedFiles(await fs.readFile(join(dir, GENERATED_MANIFEST), 'utf8').catch(() => null)));
  for (const [rel, h] of Object.entries(v.media)) {
    if (h === null || !heldAsMedia(rel) || generated.has(rel)) continue;
    try {
      const abs = safeJoin(dir, rel);
      if ((await fs.lstat(abs).catch(() => null)) || (await linkOnTheWay(dir, rel))) continue;
      const bytes = await versions.readFile(v, rel, h);
      await ensureParents(dir, [rel]);
      // Created only where nothing is: never over a file another program put there meanwhile.
      await fs.writeFile(abs, bytes, { flag: 'wx' });
    } catch {
      /* Left missing: the restored project says which files it lacks, as for any other. */
    }
  }
}

/**
 * Copy aside, into the folder `home` picks for it, each imported file in static/assets/ that no restored document names,
 * as the sweep of unused files reads them (an edit's source file only by its whole path): the restored project no longer
 * uses it and History, which may, is set aside, so the next sweep would remove it.
 */
async function keepUnnamedImports(dir: string, home: (rel: string) => Promise<string>, docs: Map<string, string>): Promise<void> {
  const folder = join(dir, 'static', 'assets');
  // Only a folder that isn't there has nothing to keep: one that can't be looked at stops the repair.
  const st = await fs.lstat(folder).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  });
  if (!st?.isDirectory()) return;
  const search = assetSearchText(docs.get(ASSETS_DOC) ?? '');
  const text = [...docs].map(([p, t]) => (p === ASSETS_DOC && search ? search.text : t)).join('\n');
  // A folder that can't be listed stops the repair: History, which may be all that keeps an import, stays.
  for (const e of await fs.readdir(folder, { withFileTypes: true })) {
    if (!e.isFile() || namesFile(text, e.name) || search?.sources.has(`static/assets/${e.name}`.toLowerCase())) continue;
    await keep(dir, await home(`static/assets/${e.name}`), `static/assets/${e.name}`);
  }
}
