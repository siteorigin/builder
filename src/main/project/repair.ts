/**
 * Repairing a project that won't open from its own saved versions (#3837). Versions are read straight from
 * .siteorigin/versions/, with no session, since a project whose documents can't be read never gets one. A version is
 * offered only when every document it holds reads back by its hash and the project they make reads and validates. Restoring
 * one keeps every document the folder holds now, and the save and assistant records that would otherwise be replayed
 * over it, in a folder of their own under .siteorigin/recovery/, so nothing is deleted.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { BRIEF_FILE } from '@shared/brief';
import { PUBLISHED_FILE } from '@shared/published';
import type { RepairVersion } from '@shared/api';
import { formatRefusal, isOtherFormat } from '@shared/format';
import { validateState } from '@engine/validate';
import { DOC_DIR, MANIFEST_FILE, isCanonicalPath, readProject } from './documents';
import { atomicWrite, ensureParents, removeDurable, safeJoin } from './fsutil';
import { FATAL_CODES, LOCAL_DIR } from './session-shared';
import { GENERATED_MANIFEST } from './snapshot-inventory';
import { type SavedVersion, VERSION_DAMAGED, VersionStore, claimedFiles, heldAsMedia, heldHere } from './versions';

/** The most versions looked at, newest first: enough to reach back past any run of damaged ones. */
export const MAX_REPAIR_VERSIONS = 50;

/** Where a repair keeps what it set aside, relative to the project. */
export const REPAIR_DIR = `${LOCAL_DIR}/recovery`;

/**
 * The project's records that a writable open replays over its documents, or that would undo back to the damaged ones,
 * by path in .siteorigin: an interrupted save and assistant run, held conflicts, History, and a restore stopped part
 * way. A version being recorded (versions/recording.json) stays: it only lists a version, and what it names is kept.
 */
const REPLAYED = ['journal.json', 'sessions/active-run.json', 'conflicts.json', 'history', 'versions/restoring.json'];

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
  const own = new Map<string, string>();
  for (const rel of [MANIFEST_FILE, BRIEF_FILE, PUBLISHED_FILE]) {
    const text = await liveDocument(dir, rel);
    if (text !== null) own.set(rel, text);
  }
  const check = async (only: Map<string, string>) => {
    const { state } = await readProject(dir, { only });
    // Reading fills a component's missing code with nothing: a version without it is damaged, not empty.
    for (const def of Object.values(state.components)) if (def.sourcePath && !only.has(def.sourcePath)) throw new Error(VERSION_DAMAGED);
    const fatal = validateState(state, { sectionLinks: false }).find((d) => d.severity === 'error' && FATAL_CODES.has(d.code));
    if (fatal) throw new Error(fatal.message);
    return only;
  };
  if (own.size) {
    const kept = await check(new Map([...docs, ...own])).catch(() => null);
    if (kept) return kept;
  }
  try {
    return await check(docs);
  } catch (e) {
    throw new Error((e as Error).message === VERSION_DAMAGED ? VERSION_DAMAGED : `“${v.name}” can’t be restored: ${(e as Error).message}`);
  }
}

/** The project's saved versions, newest first (the order Saved versions lists them in). */
function newestFirst(versions: readonly SavedVersion[]): SavedVersion[] {
  const at = (v: SavedVersion) => Date.parse(v.time) || 0;
  return versions.map((v, i) => ({ v, i })).sort((a, b) => at(b.v) - at(a.v) || b.i - a.i).map(({ v }) => v);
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
  for (const v of newestFirst(versions.versions).slice(0, MAX_REPAIR_VERSIONS)) {
    if (await restoredDocuments(dir, versions, v, reads).then(() => true, () => false)) out.push({ id: v.id, name: v.name, time: v.time });
  }
  return out;
}

export type RepairResult = { ok: true; name: string; archive: string } | { ok: false; message: string };

/** A name for this repair's folder that sorts by when it was made: 2026-12-06T10-30-00Z-3f2a. */
const archiveName = () => `repair-${new Date().toISOString().replace(/\.\d+Z$/, 'Z').replace(/:/g, '-')}-${randomBytes(2).toString('hex')}`;

/** Copy the file at `rel` into `archive` under the same path, durably. */
async function keep(dir: string, archive: string, rel: string): Promise<void> {
  await atomicWrite(join(archive, rel), await fs.readFile(safeJoin(dir, rel)));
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
 * Restore the saved version `id` of the project in `dir`, which must hold the project's lock (the caller's to take):
 * every document file the folder holds now is copied to a folder of its own under .siteorigin/recovery/ and the records a
 * writable open would replay over the restored documents (an interrupted save or assistant run, held conflicts, History,
 * a restore part way) are moved there, then the version's documents are written and the folder's documents it doesn't
 * hold removed (their copies are kept). Media files the version holds that are missing are put back, never over a file
 * that is there, and imported files no restored document names are copied aside too, so nothing that goes later is lost.
 * Every original stays in that folder whatever stops part way.
 */
export async function restoreForRepair(dir: string, id: string): Promise<RepairResult> {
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
  const name = archiveName();
  const archive = join(dir, REPAIR_DIR, name);
  const live = await documentFiles(dir);
  try {
    // Copies first: once they are there, every original is kept whatever happens to the folder after. Imported files
    // only the documents set aside name go too, before History (which keeps them from the sweep) is moved.
    for (const rel of live) await keep(dir, archive, rel);
    await keepUnnamedImports(dir, archive, [...docs.values()].join('\n'));
    for (const rel of REPLAYED) {
      const from = join(dir, LOCAL_DIR, rel);
      if (!(await fs.lstat(from).catch(() => null))) continue;
      const to = join(archive, LOCAL_DIR, rel);
      await fs.mkdir(dirname(to), { recursive: true });
      await fs.rename(from, to);
    }
    // The manifest last, so the folder is a project throughout.
    const order = [...docs.keys()].sort((a, b) => Number(a === MANIFEST_FILE) - Number(b === MANIFEST_FILE));
    for (const rel of order) {
      if (await linkOnTheWay(dir, rel)) throw new Error(`${rel} is reached through a link, so it can’t be restored.`);
      await atomicWrite(safeJoin(dir, rel), docs.get(rel)!);
    }
    for (const rel of live) if (!docs.has(rel)) await removeDurable(safeJoin(dir, rel));
  } catch (e) {
    return { ok: false, message: `The saved version could not be restored: ${(e as Error).message} Everything the project held is kept in ${REPAIR_DIR}/${name}.` };
  }
  await putBackMedia(dir, versions, v);
  return { ok: true, name: v.name, archive };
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
 * Copy aside each imported file in static/assets/ that no restored document names: the restored project no longer
 * uses it and History was set aside, so the next sweep of unused files would remove it.
 */
async function keepUnnamedImports(dir: string, archive: string, text: string): Promise<void> {
  const folder = join(dir, 'static', 'assets');
  if (!(await fs.lstat(folder).catch(() => null))?.isDirectory()) return;
  for (const e of await fs.readdir(folder, { withFileTypes: true }).catch(() => [])) {
    if (!e.isFile() || namesFile(text, e.name)) continue;
    await keep(dir, archive, `static/assets/${e.name}`);
  }
}
