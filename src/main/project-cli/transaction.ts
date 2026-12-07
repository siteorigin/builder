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
import {
  atomicWrite,
  ensureDir,
  RenameConflict,
  removeEmptyDirs,
  safeJoin,
  sha,
  stageWrite,
  syncDir,
  toJson,
  type StagedWrite
} from '../project/fsutil';
import { contentModeOn } from '@shared/content-mode';
import { CliError } from './envelope';
import { diskBytes, gate, readSnapshot, shaOf, type FileChange, type Snapshot } from './plan';
import { LOCAL_DIR, liveLockHost, lockedError } from './lock';

export const JOURNAL_DIR = `${LOCAL_DIR}/cli-journal`;
const HISTORY_FILE = 'history.json';
const PENDING_FILE = 'pending.json';
/** The last change that was put back whole after a failure: it marks the journal moved (cliJournalMark). */
const ROLLED_BACK_FILE = 'rolled-back.json';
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

interface JournalEntry {
  id: string;
  command: string;
  operations: string[];
  at: string;
  /** Whether the project was in Content mode when the change was made. */
  contentMode?: boolean;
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

/**
 * The journal's folders, each a folder of the project's own when there: one that is a link (to another project's
 * journal, say) is never read or written through.
 */
async function checkJournalFolder(dir: string): Promise<void> {
  for (const rel of [LOCAL_DIR, JOURNAL_DIR]) {
    const st = await fs.lstat(join(dir, rel)).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    if (st && !st.isDirectory())
      throw new CliError(
        'INVALID_PROJECT',
        `${rel} is not a folder of the project's own (a link, say), so the CLI does not use it. Move it out of the project, then run this again.`,
        {
          paths: [rel]
        }
      );
  }
}

async function readJournalJson(dir: string, file: string): Promise<unknown> {
  await checkJournalFolder(dir);
  let text: string;
  try {
    // Only a plain file is read: anything else (a pipe would wait for a writer forever) is a damaged record.
    if (!(await fs.lstat(journalPath(dir, file))).isFile()) throw damaged(file);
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

/**
 * Whether `pending` is a record with nothing left to put back, for the CLI's next change, which checks it under the
 * lock: its change completed (the history has it), or every one of its files holds what it held before (a change
 * rolled back whole by a process that had lost the lock, and so left its record). That change writes its own record
 * over it. The app is stricter (cliChangeCutShort).
 */
async function settled(dir: string, pending: Pending): Promise<boolean> {
  if ((await readHistory(dir)).lastTransactionId === pending.id) return true;
  for (const f of pending.files) if (shaOf(await diskBytes(dir, f.path).catch(() => UNREADABLE)) !== f.beforeSha256) return false;
  return true;
}

/**
 * A change of the CLI's own that was cut short: nothing else is written until `undo --apply` has put its files back.
 * Outside the lock (`holding` false), a record while someone holds the lock is that one's change still being made, so
 * the project is locked rather than a change cut short.
 */
export async function refusePending(dir: string, opts: { holding?: boolean } = {}): Promise<void> {
  const pending = await readPending(dir);
  if (!pending || (await settled(dir, pending))) return;
  const host = opts.holding ? null : await liveLockHost(dir);
  if (host !== null) throw lockedError(host);
  throw new CliError(
    'INTERRUPTED',
    'An earlier change made with the CLI was cut short. Run `siteorigin undo --apply` to put its files back first.',
    { paths: pending.files.map((f) => f.path).sort() }
  );
}

/** Remove a document, durably, and the folder it leaves empty (a component's). */
async function removeFile(dir: string, rel: string): Promise<void> {
  const abs = safeJoin(dir, rel);
  await fs.rm(abs, { force: true });
  await syncDir(dirname(abs));
  await removeEmptyDirs(dirname(abs), join(dir, DOC_DIR)).catch(() => undefined);
}

/**
 * Put back each of `files` that still holds what the transaction wrote; one already back is left. Returns the paths
 * that hold something else, which are left as they are.
 */
async function rollBack(dir: string, files: readonly JournalFile[]): Promise<string[]> {
  const conflicts: string[] = [];
  for (const f of [...files].reverse()) {
    const now = shaOf(await diskBytes(dir, f.path).catch(() => UNREADABLE));
    if (now === f.beforeSha256) continue;
    if (now !== f.afterSha256) {
      conflicts.push(f.path);
      continue;
    }
    const was = beforeBytes(f);
    // Still what the transaction wrote at the moment it is replaced: an edit saved meanwhile is kept. A file that cannot
    // be read is not taken for one that is gone.
    const ours = async () => shaOf(await diskBytes(dir, f.path).catch(() => UNREADABLE)) === f.afterSha256;
    try {
      if (was === null) {
        if (await ours()) await removeFile(dir, f.path);
        else conflicts.push(f.path);
      } else if (!(await atomicWrite(safeJoin(dir, f.path), was, { beforeReplace: ours, retryCheck: ours }))) conflicts.push(f.path);
    } catch {
      // One file that cannot be put back durably leaves the rest to be put back all the same; the record stays for it.
      conflicts.push(f.path);
    }
  }
  return conflicts.sort();
}

/** What an unreadable file reads as: never what a transaction wrote, nor nothing. */
const UNREADABLE = Buffer.from('\0unreadable');

/**
 * Let go of the record of transaction `id`, and only of it, and only while the lock is still this process's: one that
 * lost the lock while paused leaves the record for the next command, which finds it done, rather than remove the record
 * of a change made after it. With `strict` (a recovery, whose record is all that marks the project as needing one), a
 * record that cannot be removed is an error; otherwise it is left for the next command.
 */
async function removePending(dir: string, id: string, owned: () => Promise<boolean>, strict = false): Promise<void> {
  if (!(await owned())) {
    if (strict) throw new CliError('LOCKED', 'Another app took the project over, so the record of the change was left.');
    return;
  }
  const now = await readPending(dir).catch((e: unknown) => {
    if (strict) throw e;
    return null;
  });
  if (now?.id !== id) return;
  // Durably: a record that comes back after a power cut would hold the project as cut short again.
  await fs
    .rm(journalPath(dir, PENDING_FILE), { force: true })
    .then(() => syncDir(join(dir, JOURNAL_DIR)))
    .catch((e: unknown) => {
      if (strict) throw e;
    });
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
    const lost = () => new CliError('LOCKED', 'Another app took the project over, so the change stopped.');
    if (!(await owned())) throw lost();
    await checkJournalFolder(dir);
    // Made durably, each folder recorded in its parent, before any document is replaced: the record must survive what they do.
    await ensureDir(join(dir, JOURNAL_DIR), { durable: true });
    // Folders an earlier command made, and was stopped before recording in their parents, are recorded now.
    await syncDir(join(dir, LOCAL_DIR));
    await syncDir(dir);
    await writeJournal(dir, PENDING_FILE, { schemaVersion: JOURNAL_SCHEMA, id, action, files: journal } satisfies Pending);
    const staged = new Map<string, StagedWrite>();
    const done: JournalFile[] = [];
    try {
      for (const f of files) if (f.after !== null) staged.set(f.path, await stageWrite(safeJoin(dir, f.path), f.after));
      for (const [i, f] of files.entries()) {
        if (!(await owned())) throw lost();
        const unchanged = async () => shaOf(await diskBytes(dir, f.path)) === shaOf(f.before);
        if (f.after === null) {
          if (!(await unchanged())) throw conflict(f.path);
          // Counted as done before its folder's flush, which may fail with the file already gone.
          done.push(journal[i]);
          await removeFile(dir, f.path);
        } else {
          // Changed by another program while a rename Windows refused waited to be tried again: a conflict as well.
          const replaced = await staged
            .get(f.path)!
            .replace(unchanged)
            .catch((e: unknown) => Promise.reject(e instanceof RenameConflict ? conflict(f.path) : e));
          if (!replaced) throw conflict(f.path);
          done.push(journal[i]);
        }
      }
      for (const s of staged.values()) if (s.replaced) await syncDir(dirname(s.path));
      if (!(await owned())) throw lost();
      // The moment the change counts as done.
      await writeJournal(dir, HISTORY_FILE, nextHistory({ ...history, lastTransactionId: id }, id));
    } catch (e) {
      await Promise.all([...staged.values()].map((s) => s.discard()));
      // A history written whole before the error (its folder's flush failed, say) means the change is done. One that
      // cannot be read leaves it unknown: the record stays, for `undo --apply` to settle.
      const after = await readHistory(dir).catch(() => null);
      if (!after)
        throw new CliError(
          'INTERRUPTED',
          `The change failed part way (${(e as Error).message}), and whether it was made cannot be told. Run \`siteorigin undo --apply\` to put its files back.`,
          { paths: journal.map((f) => f.path).sort() }
        );
      if (after.lastTransactionId === id) {
        await removePending(dir, id, owned);
        return;
      }
      // No longer ours: whoever holds the project now may have put the change back and made it again, so nothing is put
      // back here. The record stays, and the app will not open the project until `undo --apply` settles it.
      if (!(await owned().catch(() => false)))
        throw new CliError(
          'LOCKED',
          'Another app took the project over part way through the change, so its files were left as they are. Run `siteorigin undo --apply` once the project is free to put them back.',
          { paths: journal.map((f) => f.path).sort() }
        );
      const conflicts = await rollBack(dir, done);
      if (!conflicts.length) {
        // Its files may have been read part way by an app reading without the lock: the mark it compares moves.
        await writeJournal(dir, ROLLED_BACK_FILE, { schemaVersion: JOURNAL_SCHEMA, id }).catch(() => undefined);
        await removePending(dir, id, owned);
      } else
        throw new CliError(
          'CONFLICT',
          `The change failed part way (${(e as Error).message}) and could not put back ${conflicts.join(', ')}, which changed meanwhile. Check those files, then run \`siteorigin undo --apply\`.`,
          { paths: conflicts }
        );
      throw e;
    }
    // Done once the history has it: a record left behind is recognised as done and removed by the next change.
    await removePending(dir, id, owned);
  });
}

const conflict = (path: string) =>
  new CliError('CONFLICT', `${path} changed after the project was read, so nothing was changed. Plan the change again.`, {
    paths: [path]
  });

/** The project as `snapshot` read it, still: no document added, removed or changed since. */
export async function checkUnchanged(snapshot: Snapshot): Promise<void> {
  const now = await readSnapshot(snapshot.dir).catch((e: unknown) => {
    // A document that no longer reads was changed since the plan read it: a conflict, not a damaged project.
    if (e instanceof CliError && e.code === 'INVALID_PROJECT')
      throw new CliError('CONFLICT', `The project changed after it was read: ${e.message} Nothing was changed.`, { paths: e.extra.paths });
    throw e;
  });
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
type UndoPlan =
  | { kind: 'nothing' }
  | { kind: 'recover'; files: FileChange[]; pending: Pending; leftAsIs: string[] }
  | { kind: 'undo'; entry: JournalEntry; files: FileChange[] };

/** The files that put `journal`'s before-bytes back, each from what it holds now, or a conflict for one that holds neither. */
async function restoring(dir: string, journal: readonly JournalFile[], strict: boolean, leftAsIs?: string[]): Promise<FileChange[]> {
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
  if (leftAsIs) leftAsIs.push(...conflicts.sort());
  else if (conflicts.length)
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
  // Any record the history does not have is finished first, even one with nothing left to put back: it is what the app
  // refuses to open over, and finishing it lets it go.
  // A file changed since by something else is left for `recover` to name: every other file is still put back.
  if (pending && history.lastTransactionId !== pending.id) {
    const leftAsIs: string[] = [];
    return { kind: 'recover', pending, files: await restoring(dir, pending.files, false, leftAsIs), leftAsIs };
  }
  const entry = history.entries.at(-1);
  if (!entry) return { kind: 'nothing' };
  const files = await restoring(dir, entry.files, true);
  const current = await readSnapshot(dir);
  // As the editor's Undo, never past the moment Content mode was turned on.
  if (contentModeOn(current.state) && !entry.contentMode)
    throw new CliError(
      'REFUSED',
      'Content mode was turned on after this change was made, so it cannot be undone. Turn Content mode off in SiteOrigin Builder first.'
    );
  // Put back, the project must still pass the save gate: a later change (in the app, say) may have come to need what
  // the undo would take away, such as a component the CLI made that a page now places. The bytes put back are ones the
  // project had: code among them is put back as it was, not authored.
  const overlay = new Map(files.map((f) => [f.path, f.after === null ? null : f.after.toString('utf8')] as const));
  const after = await readSnapshot(dir, { overlay });
  gate(current.state, after.state, [], { code: false });
  return { kind: 'undo', entry, files };
}

/** Put back the files of a change cut short, under the lock, and let its record go. */
export async function recover(dir: string, pending: Pending, owned: () => Promise<boolean>): Promise<void> {
  await shielded(async () => {
    if (!(await owned())) throw new CliError('LOCKED', 'Another app took the project over, so nothing was put back.');
    const conflicts = await rollBack(dir, pending.files);
    // What was put back is made durable before the record that could put it back again goes (or a conflict says to
    // delete it): a file already back from an earlier attempt may still be waiting on its folder's flush.
    // So is every folder up to the project's: one an earlier attempt made again may not be recorded in its parent yet.
    // A file left as it is was never touched, and its folder is not this change's to flush.
    const folders = new Set<string>();
    for (const f of pending.files.filter((f) => !conflicts.includes(f.path)))
      for (let d = dirname(safeJoin(dir, f.path)); !folders.has(d); d = dirname(d)) {
        folders.add(d);
        if (d === dir || dirname(d) === d) break;
      }
    for (const folder of folders)
      await syncDir(folder).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
    if (conflicts.length)
      throw new CliError(
        'CONFLICT',
        `${conflicts.join(', ')} changed after the interrupted change, so ${conflicts.length > 1 ? 'they were' : 'it was'} left as ${conflicts.length > 1 ? 'they are' : 'it is'}${pending.files.length > conflicts.length ? ' and the rest put back' : ''}. Check ${conflicts.length > 1 ? 'them' : 'it'}, then delete ${JOURNAL_DIR}/${PENDING_FILE}.`,
        { paths: conflicts }
      );
    await removePending(dir, pending.id, owned, true);
  });
}

/** Whether two undo plans are the same: the same change, putting the same files from the same bytes to the same bytes. */
export function sameUndo(a: UndoPlan, b: UndoPlan): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'nothing') return true;
  const id = (p: UndoPlan) => (p.kind === 'undo' ? p.entry.id : p.kind === 'recover' ? p.pending.id : '');
  const files = (p: UndoPlan) =>
    p.kind === 'nothing' ? '' : JSON.stringify(p.files.map((f) => [f.path, shaOf(f.before), shaOf(f.after)]));
  const leftAsIs = (p: UndoPlan) => (p.kind === 'recover' ? p.leftAsIs.join('\n') : '');
  return id(a) === id(b) && files(a) === files(b) && leftAsIs(a) === leftAsIs(b);
}

/** What the app says when it will not open a project the CLI left a change part way in. */
export const CLI_CHANGE_CUT_SHORT =
  'A change made to this project with the siteorigin command-line tool was cut short. Run `siteorigin undo --apply` in the project folder to put its files back, then open it again.';

/**
 * Whether the CLI left a change of its own cut short in `dir` (its record there, the change never completed), for the
 * app to refuse to open the project over: a record that cannot be read counts.
 */
export async function cliChangeCutShort(dir: string): Promise<boolean> {
  let pending: Pending | null;
  try {
    pending = await readPending(dir);
  } catch {
    return true;
  }
  if (!pending) return false;
  // Strict: a record with every file back as it was may still be a live change by a CLI the app's Unlock displaced.
  return (await readHistory(dir).catch(() => null))?.lastTransactionId !== pending.id;
}

/**
 * Where the CLI's journal stands: its folder's time, its pending record and its last completed change, or null while a
 * change is part way (a record the history does not have). The app reads a project it does not hold the lock of
 * (read-only) between two of these: unless both are the same and neither is null, a CLI change ran while it read.
 */
export async function cliJournalMark(dir: string): Promise<string | null> {
  if (await cliChangeCutShort(dir)) return null;
  // The folder's own time moves with every record made or removed in it, so a change that started and was put back
  // between the two reads is seen too.
  const folder = await fs.stat(join(dir, JOURNAL_DIR), { bigint: true }).then(
    (st) => String(st.mtimeNs),
    () => null
  );
  const pending = await readPending(dir).catch(() => ({ id: '\0damaged' }));
  const history = await readHistory(dir).catch(() => ({ lastTransactionId: '\0damaged' }));
  // And the last change put back whole, which the folder's time alone may not show where its clock is coarse.
  const back = (await readJournalJson(dir, ROLLED_BACK_FILE).catch(() => ({ id: '\0damaged' }))) as { id?: unknown } | undefined;
  return JSON.stringify([folder, pending?.id ?? null, history.lastTransactionId, back?.id ?? null]);
}

/** What the app says when a CLI change ran while it read the project without its lock. */
export const CLI_CHANGE_DURING_READ =
  'The project was being changed with the siteorigin command-line tool while it was read. Open it again.';

/** The history without its newest entry, which an undo just put back. */
export const popEntry = (h: History) => ({ ...h, entries: h.entries.slice(0, -1) });
