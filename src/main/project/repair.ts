/**
 * Repairing a project that won't open from its own saved versions (#3837). Versions are read straight from
 * .siteorigin/versions/, with no session, since a project whose documents can't be read never gets one. A version is
 * offered only when every document it holds reads back by its hash and the project they make reads and validates. Restoring
 * one keeps every document the folder holds now, and the save and assistant records that would otherwise be replayed
 * over it, in a folder of their own under .siteorigin/recovery/, so nothing is deleted.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { BRIEF_FILE } from '@shared/brief';
import { PUBLISHED_FILE } from '@shared/published';
import type { RepairVersion } from '@shared/api';
import { formatRefusal, isOtherFormat } from '@shared/format';
import { validateState } from '@pipeline/validate';
import { ASSETS_DOC, DOC_DIR, MANIFEST_FILE, foreignDocument, isCanonicalPath, readProject } from './documents';
import { assetSearchText } from './asset-files';
import { atomicWrite, ensureDir, ensureParents, safeJoin, sha, syncDir } from './fsutil';
import { FATAL_CODES, LOCAL_DIR } from './session-shared';
import { GENERATED_MANIFEST } from './snapshot-inventory';
import { type SavedVersion, VERSION_DAMAGED, VersionStore, claimedFiles, heldAsMedia, heldHere } from './versions';

/** The most versions offered, newest first. Every version is looked at until there are this many, however many can't be read. */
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

export type RepairResult = { ok: true; name: string; archive: string } | { ok: false; message: string };

/** A name for this repair's folder that sorts by when it was made: 2026-12-06T10-30-00Z-3f2a. */
const archiveName = () =>
  `repair-${new Date()
    .toISOString()
    .replace(/\.\d+Z$/, 'Z')
    .replace(/:/g, '-')}-${randomBytes(2).toString('hex')}`;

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
 * before then leaves a project that still won't open (and is offered the repair again), never a mix that does. A file
 * changed since it was copied stops the restore, so nothing is replaced that the copy doesn't hold. Media files the
 * version holds that are missing are put back, never over a file that is there.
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
  const name = archiveName();
  const kept = new Map<string, string>();
  let archive: string;
  let live: string[];
  try {
    // Never through a link: the copies stay in this project's own folder.
    archive = safeJoin(dir, `${REPAIR_DIR}/${name}`);
    if (await linkOnTheWay(dir, `${REPAIR_DIR}/${name}`)) throw new Error(`${REPAIR_DIR} is a link`);
    live = await documentFiles(dir);
    for (const rel of live) kept.set(rel, await keep(dir, archive, rel));
    await keepUnnamedImports(dir, archive, docs);
  } catch (e) {
    return { ok: false, message: `The project’s files could not be set aside, so nothing was changed: ${(e as Error).message}` };
  }
  try {
    for (const rel of REPLAYED) {
      const at = `${LOCAL_DIR}/${rel}`;
      if (!(await fs.lstat(join(dir, at)).catch(() => null))) continue;
      if (await linkOnTheWay(dir, at)) throw new Error(`${at} is reached through a link, so it was left where it is`);
      const from = safeJoin(dir, at);
      const to = join(archive, at);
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
      if (docs.has(rel)) continue;
      const twin = byCase.get(rel.toLowerCase());
      if (!twin || !(await sameFile(rel, twin))) obsolete.push(rel);
    }
    const last = (rel: string) => (rel === MANIFEST_FILE ? 2 : rel === damaged ? 1 : 0);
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
        ...(st ? { mode: st.mode & 0o777 } : {}),
        beforeReplace: () => holdsCopy(rel),
        retryCheck: () => holdsCopy(rel)
      });
      if (!replaced) throw changed(rel);
    }
  } catch (e) {
    return {
      ok: false,
      message: `The saved version could not be restored: ${(e as Error).message.replace(/[.\s]+$/, '')}. Everything the project held is kept in ${REPAIR_DIR}/${name}.`
    };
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
 * Copy aside each imported file in static/assets/ that no restored document names, as the sweep of unused files reads
 * them (an edit's source file only by its whole path): the restored project no longer uses it and History, which may,
 * is set aside, so the next sweep would remove it.
 */
async function keepUnnamedImports(dir: string, archive: string, docs: Map<string, string>): Promise<void> {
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
    await keep(dir, archive, `static/assets/${e.name}`);
  }
}
