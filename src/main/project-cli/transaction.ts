/**
 * Writing a planned change to a project from the CLI (#4576), and its undo journal under `.siteorigin/cli-journal/`.
 *
 * A change is one transaction: a record of every file's bytes before it (`pending.json`) is written first, then each
 * file is replaced or removed only while it still holds the bytes the plan read, then the journal's history takes the
 * change (`history.json`, replaced whole: that is the moment it counts as done), then the record goes. A failure part
 * way puts back every file the change had already written, and a change cut short (the process killed) leaves its
 * record, which `undo --apply` uses to put the files back before anything else is written. A file someone else changed
 * meanwhile is never overwritten, written or put back: it is reported as a conflict instead.
 *
 * The history keeps the last MAX_ENTRIES changes, each with the bytes its files had before it, so `undo` can put
 * exactly those back while the files still hold what the change wrote.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { isCanonicalPath, DOC_DIR } from '../project/documents';
import { atomicWrite, removeEmptyDirs, safeJoin, sha, stageWrite, syncDir, toJson, type StagedWrite } from '../project/fsutil';
import { CliError } from './envelope';
import { diskBytes, gate, readSnapshot, shaOf, type FileChange, type Snapshot } from './plan';
import { LOCAL_DIR } from './lock';

export const JOURNAL_DIR = `${LOCAL_DIR}/cli-journal`;
const HISTORY_FILE = 'history.json';
const PENDING_FILE = 'pending.json';
/** How many changes `undo` can go back through. */
export const MAX_ENTRIES = 20;
const JOURNAL_SCHEMA = 1;

/** A file as the journal keeps it: its bytes before (base64; null, absent) and the SHA-256 of before and after. */
interface JournalFile {
  path: string;
  before: string | null;
  beforeSha256: string | null;
  afterSha256: string | null;
}

export interface JournalEntry {
  id: string;
  command: string;
  operations: string[];
  at: string;
  files: JournalFile[];
}

interface History {
  schemaVersion: number;
  /** The last transaction that completed, an undo included. */
  lastTransactionId: string | null;
  entries: JournalEntry[];
}

interface Pending {
  schemaVersion: number;
  id: string;
  action: 'apply' | 'undo';
  files: JournalFile[];
}

const journalPath = (dir: string, file: string) => join(dir, JOURNAL_DIR, file);
const HEX64 = /^[0-9a-f]{64}$/;

const damaged = (file: string) =>
  new CliError(
    'INTERRUPTED',
    `The CLI's journal (${JOURNAL_DIR}/${file}) is damaged, so nothing was changed. Check the project's files, then delete that file.`,
    { paths: [`${JOURNAL_DIR}/${file}`] }
  );

/** A journal file's record, checked: a canonical path, hashes that are hashes, and before-bytes that are what they say. */
function checkedFile(raw: unknown): JournalFile | null {
  const f = raw as Partial<JournalFile> | null;
  if (!f || typeof f.path !== 'string' || !isCanonicalPath(f.path)) return null;
  const hash = (h: unknown) => h === null || (typeof h === 'string' && HEX64.test(h));
  if (!hash(f.beforeSha256) || !hash(f.afterSha256)) return null;
  if (f.before === null) return f.beforeSha256 === null ? (f as JournalFile) : null;
  if (typeof f.before !== 'string' || sha(Buffer.from(f.before, 'base64')) !== f.beforeSha256) return null;
  return f as JournalFile;
}

function checkedFiles(raw: unknown): JournalFile[] | null {
  if (!Array.isArray(raw)) return null;
  const files = raw.map(checkedFile);
  if (files.some((f) => !f) || new Set(files.map((f) => f!.path)).size !== files.length) return null;
  return files as JournalFile[];
}

async function readJournalJson(dir: string, file: string): Promise<unknown> {
  let text: string;
  try {
    text = await fs.readFile(journalPath(dir, file), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw damaged(file);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw damaged(file);
  }
}

export async function readHistory(dir: string): Promise<History> {
  const raw = (await readJournalJson(dir, HISTORY_FILE)) as Partial<History> | undefined;
  if (raw === undefined) return { schemaVersion: JOURNAL_SCHEMA, lastTransactionId: null, entries: [] };
  if (!raw || raw.schemaVersion !== JOURNAL_SCHEMA || !Array.isArray(raw.entries)) throw damaged(HISTORY_FILE);
  if (raw.lastTransactionId !== null && typeof raw.lastTransactionId !== 'string') throw damaged(HISTORY_FILE);
  for (const e of raw.entries as Partial<JournalEntry>[])
    if (!e || typeof e.id !== 'string' || typeof e.command !== 'string' || !Array.isArray(e.operations) || !checkedFiles(e.files))
      throw damaged(HISTORY_FILE);
  return raw as History;
}

async function readPending(dir: string): Promise<Pending | null> {
  const raw = (await readJournalJson(dir, PENDING_FILE)) as Partial<Pending> | undefined;
  if (raw === undefined) return null;
  if (!raw || raw.schemaVersion !== JOURNAL_SCHEMA || typeof raw.id !== 'string' || (raw.action !== 'apply' && raw.action !== 'undo'))
    throw damaged(PENDING_FILE);
  if (!checkedFiles(raw.files)) throw damaged(PENDING_FILE);
  return raw as Pending;
}

const writeJournal = (dir: string, file: string, value: unknown) => atomicWrite(journalPath(dir, file), toJson(value), { mode: 0o600 });

const journalFile = (f: FileChange): JournalFile => ({
  path: f.path,
  before: f.before === null ? null : f.before.toString('base64'),
  beforeSha256: shaOf(f.before),
  afterSha256: shaOf(f.after)
});

const beforeBytes = (f: JournalFile) => (f.before === null ? null : Buffer.from(f.before, 'base64'));

/**
 * Something the app left part way that it finishes when the project is next opened: an interrupted save, or an
 * assistant run's. The CLI writes nothing over it.
 */
export function refuseAppPending(dir: string): void {
  if (existsSync(join(dir, LOCAL_DIR, 'journal.json')) || existsSync(join(dir, LOCAL_DIR, 'sessions', 'active-run.json')))
    throw new CliError(
      'INTERRUPTED',
      'SiteOrigin Builder has an interrupted save to finish in this project, so nothing was changed. Open the project in SiteOrigin Builder, then close it and try again.'
    );
}

/** A change of the CLI's own that was cut short: nothing else is written until `undo --apply` has put its files back. */
export async function refusePending(dir: string): Promise<void> {
  const pending = await readPending(dir);
  if (!pending) return;
  // It completed, and only its record is left: that goes, as the next transaction would remove it anyway.
  if ((await readHistory(dir)).lastTransactionId === pending.id) return;
  throw new CliError(
    'INTERRUPTED',
    'An earlier change made with the CLI was cut short. Run `siteorigin undo --apply` to put its files back first.',
    { paths: pending.files.map((f) => f.path).sort() }
  );
}

/** The files and folders a removed document leaves: its folder, when the document was all it held (a component's). */
async function removeFile(dir: string, rel: string): Promise<void> {
  const abs = safeJoin(dir, rel);
  await fs.rm(abs, { force: true });
  await syncDir(dirname(abs)).catch(() => undefined);
  await removeEmptyDirs(dirname(abs), join(dir, DOC_DIR)).catch(() => undefined);
}

/**
 * Put back each of `files` that still holds what the transaction wrote; one already back is left. Returns the paths
 * that hold something else, which are left as they are.
 */
async function rollBack(dir: string, files: readonly JournalFile[]): Promise<string[]> {
  const conflicts: string[] = [];
  for (const f of [...files].reverse()) {
    const now = shaOf(await diskBytes(dir, f.path).catch(() => Buffer.from('\0unreadable')));
    if (now === f.beforeSha256) continue;
    if (now !== f.afterSha256) {
      conflicts.push(f.path);
      continue;
    }
    const was = beforeBytes(f);
    if (was === null) await removeFile(dir, f.path);
    else await atomicWrite(safeJoin(dir, f.path), was);
  }
  return conflicts.sort();
}

/** Signals that arrive while files are being written wait for the write to finish or be put back. */
let signalled: NodeJS.Signals | null = null;
export const signalDuringWrite = () => signalled;

async function shielded<T>(fn: () => Promise<T>): Promise<T> {
  const note = (s: NodeJS.Signals) => {
    signalled ??= s;
  };
  process.on('SIGINT', note);
  process.on('SIGTERM', note);
  try {
    return await fn();
  } finally {
    process.off('SIGINT', note);
    process.off('SIGTERM', note);
  }
}

/**
 * Write `files` as one transaction, with the history `nextHistory` makes of the one there now. Each file is written
 * only while it holds `before`; `owned` is asked before each, and says whether the project's lock is still ours.
 */
export async function commit(
  dir: string,
  files: readonly FileChange[],
  action: 'apply' | 'undo',
  nextHistory: (h: History, id: string) => History,
  owned: () => Promise<boolean>
): Promise<void> {
  await shielded(async () => {
    const history = await readHistory(dir);
    const id = randomBytes(8).toString('hex');
    const journal = files.map(journalFile);
    await fs.mkdir(join(dir, JOURNAL_DIR), { recursive: true });
    await writeJournal(dir, PENDING_FILE, { schemaVersion: JOURNAL_SCHEMA, id, action, files: journal } satisfies Pending);
    const staged = new Map<string, StagedWrite>();
    const done: JournalFile[] = [];
    try {
      for (const f of files) if (f.after !== null) staged.set(f.path, await stageWrite(safeJoin(dir, f.path), f.after));
      for (const [i, f] of files.entries()) {
        if (!(await owned()))
          throw new CliError('LOCKED', 'Another app took the project over part way through the change, so it was put back.');
        const unchanged = async () => shaOf(await diskBytes(dir, f.path)) === shaOf(f.before);
        if (f.after === null) {
          if (!(await unchanged())) throw conflict(f.path);
          await removeFile(dir, f.path);
        } else if (!(await staged.get(f.path)!.replace(unchanged))) throw conflict(f.path);
        done.push(journal[i]);
      }
      for (const s of staged.values()) if (s.replaced) await syncDir(dirname(s.path));
      // The moment the change counts as done.
      await writeJournal(dir, HISTORY_FILE, nextHistory({ ...history, lastTransactionId: id }, id));
    } catch (e) {
      await Promise.all([...staged.values()].map((s) => s.discard()));
      // A history written whole before the error (its folder's flush failed, say) means the change is done.
      if ((await readHistory(dir).catch(() => null))?.lastTransactionId === id) {
        await fs.rm(journalPath(dir, PENDING_FILE), { force: true });
        return;
      }
      const conflicts = await rollBack(dir, done);
      if (!conflicts.length) await fs.rm(journalPath(dir, PENDING_FILE), { force: true });
      else
        throw new CliError(
          'CONFLICT',
          `The change failed part way (${(e as Error).message}) and could not put back ${conflicts.join(', ')}, which changed meanwhile. Check those files, then run \`siteorigin undo --apply\`.`,
          { paths: conflicts }
        );
      throw e;
    }
    await fs.rm(journalPath(dir, PENDING_FILE), { force: true });
  });
}

const conflict = (path: string) =>
  new CliError('CONFLICT', `${path} changed after the project was read, so nothing was changed. Plan the change again.`, {
    paths: [path]
  });

/** The project as `snapshot` read it, still: no document added, removed or changed since. */
export async function checkUnchanged(snapshot: Snapshot): Promise<void> {
  const now = await readSnapshot(snapshot.dir);
  const paths = [...new Set([...snapshot.raw.keys(), ...now.raw.keys()])].sort();
  const moved = paths.filter((p) => snapshot.raw.get(p) !== now.raw.get(p));
  if (moved.length)
    throw new CliError(
      'CONFLICT',
      `The project changed after it was read (${moved.slice(0, 5).join(', ')}${moved.length > 5 ? ', …' : ''}), so nothing was changed. Plan the change again.`,
      { paths: moved }
    );
}

/** The history with `entry` added as the newest, keeping the last MAX_ENTRIES. */
export const pushEntry = (entry: Omit<JournalEntry, 'id' | 'files'>, files: readonly FileChange[]) => (h: History, id: string) => ({
  ...h,
  entries: [...h.entries, { id, ...entry, files: files.map(journalFile) }].slice(-MAX_ENTRIES)
});

/** What `undo` would do: put back the newest change, or finish putting back one cut short. */
export type UndoPlan =
  | { kind: 'nothing' }
  | { kind: 'recover'; files: FileChange[]; pending: Pending }
  | { kind: 'undo'; entry: JournalEntry; files: FileChange[] };

/** The files that put `journal`'s before-bytes back, each from what it holds now, or a conflict for one that holds neither. */
async function restoring(dir: string, journal: readonly JournalFile[], strict: boolean): Promise<FileChange[]> {
  const out: FileChange[] = [];
  const conflicts: string[] = [];
  for (const f of journal) {
    const now = await diskBytes(dir, f.path);
    const at = shaOf(now);
    if (at === f.beforeSha256 && !strict) continue;
    if (at !== f.afterSha256) {
      conflicts.push(f.path);
      continue;
    }
    out.push({ path: f.path, before: now, after: beforeBytes(f) });
  }
  if (conflicts.length)
    throw new CliError(
      'CONFLICT',
      `${conflicts.sort().join(', ')} changed after the CLI wrote ${conflicts.length > 1 ? 'them' : 'it'}, so nothing was undone.`,
      { paths: conflicts }
    );
  return out.sort((a, b) => (a.path < b.path ? -1 : 1));
}

export async function planUndo(dir: string): Promise<UndoPlan> {
  const pending = await readPending(dir);
  const history = await readHistory(dir);
  if (pending && history.lastTransactionId !== pending.id)
    return { kind: 'recover', pending, files: await restoring(dir, pending.files, false) };
  const entry = history.entries.at(-1);
  if (!entry) return { kind: 'nothing' };
  const files = await restoring(dir, entry.files, true);
  // Put back, the project must still pass the save gate: a later change (in the app, say) may have come to need what
  // the undo would take away, such as a component the CLI made that a page now places.
  const current = await readSnapshot(dir);
  const overlay = new Map(files.map((f) => [f.path, f.after === null ? null : f.after.toString('utf8')] as const));
  const after = await readSnapshot(dir, { overlay });
  gate(current.state, after.state, []);
  return { kind: 'undo', entry, files };
}

/** Put back the files of a change cut short, under the lock, and let its record go. */
export async function recover(dir: string, pending: Pending, owned: () => Promise<boolean>): Promise<void> {
  await shielded(async () => {
    if (!(await owned())) throw new CliError('LOCKED', 'Another app took the project over, so nothing was put back.');
    const conflicts = await rollBack(dir, pending.files);
    if (conflicts.length)
      throw new CliError(
        'CONFLICT',
        `${conflicts.join(', ')} changed after the interrupted change, so ${conflicts.length > 1 ? 'they were' : 'it was'} left as ${conflicts.length > 1 ? 'they are' : 'it is'}. Check ${conflicts.length > 1 ? 'them' : 'it'}, then delete ${JOURNAL_DIR}/${PENDING_FILE}.`,
        { paths: conflicts }
      );
    await fs.rm(journalPath(dir, PENDING_FILE), { force: true });
  });
}

/** The newest entry is still `entry` (no other change was made or undone meanwhile). */
export async function checkHead(dir: string, entry: JournalEntry): Promise<void> {
  if ((await readHistory(dir)).entries.at(-1)?.id !== entry.id)
    throw new CliError('CONFLICT', 'The CLI history changed after it was read, so nothing was undone. Run the undo again.');
}

/** The history without its newest entry, which an undo just put back. */
export const popEntry = (h: History) => ({ ...h, entries: h.entries.slice(0, -1) });

/** Does a change cut short wait to be put back? (`pending.json` there, and its change never completed.) */
export async function pendingRecord(dir: string): Promise<Pending | null> {
  const pending = await readPending(dir);
  return pending && (await readHistory(dir)).lastTransactionId !== pending.id ? pending : null;
}
