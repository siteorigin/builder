/**
 * The project's bookkeeping records that opening reads beside its documents (#6421): the revision it last recorded,
 * History's list, and the manifest of the website files it generated. None of them is the site: one that is damaged
 * (not JSON, or not the shape this app writes) is set aside whole as a writable open finds it, named in what opening
 * says, and taken as missing, so the site opens from its documents.
 */
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { SCHEMA_VERSION } from '@shared/types';
import { ensureDir, safeJoin, syncDir } from './fsutil';
import { LOCAL_DIR } from './session-shared';
import { GENERATED_MANIFEST } from './snapshot-inventory';
import { handleStamp, readFileAt } from './stable-read';

export type RecordName = 'state' | 'history' | 'manifest';

/** Each record's project-relative path. */
export const RECORD_PATHS: Readonly<Record<RecordName, string>> = {
  state: `${LOCAL_DIR}/state.json`,
  history: `${LOCAL_DIR}/history/history.json`,
  manifest: GENERATED_MANIFEST
};

/** Where a damaged record is kept, relative to the project. */
const ASIDE_DIR = `${LOCAL_DIR}/recovery`;
/** A damaged History's list, kept in ASIDE_DIR: while one is, nothing its steps may name is collected. */
const HISTORY_ASIDE = /^history-damaged-.*\.json$/;

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** A map of project paths to hashes, each a file in the project, as generating the website reads it. */
function claims(dir: string, v: unknown): boolean {
  if (!isObject(v)) return false;
  return Object.entries(v).every(([path, hash]) => {
    if (typeof hash !== 'string') return false;
    try {
      safeJoin(dir, path);
      return true;
    } catch {
      return false;
    }
  });
}

/** Whether a generated-files manifest, as parsed, is one generating the website can take as its record. */
export function usableManifest(dir: string, parsed: unknown): boolean {
  return isObject(parsed) && claims(dir, parsed.files) && (parsed.pending === undefined || claims(dir, parsed.pending));
}

/** Whether a record, as parsed, is the shape this app writes. History in another format is usable: it is read as none. */
function usable(name: RecordName, dir: string, parsed: unknown): boolean {
  if (name === 'manifest') return usableManifest(dir, parsed);
  if (!isObject(parsed)) return false;
  if (name === 'state') return true;
  // A list without its format is damaged, never read as one in another format: its steps' copies stay kept.
  if (!Number.isSafeInteger(parsed.schemaVersion)) return false;
  if (parsed.schemaVersion !== SCHEMA_VERSION) return true;
  const { entries, cursor } = parsed;
  return (
    Array.isArray(entries) &&
    entries.every(isObject) &&
    Number.isSafeInteger(cursor) &&
    (cursor as number) >= 0 &&
    (cursor as number) <= entries.length
  );
}

/**
 * A record's text as parsed: null when there is none (no text, or only whitespace), 'damaged' when it is not a record
 * this app wrote.
 */
export function parseRecord(name: RecordName, dir: string, text: string | null | undefined): Record<string, unknown> | null | 'damaged' {
  if (!text?.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return 'damaged';
  }
  return usable(name, dir, parsed) ? (parsed as Record<string, unknown>) : 'damaged';
}

/** What opening says of a record it set aside, kept at `kept` (project-relative). */
function setAsideNote(name: RecordName, kept: string): string {
  const path = RECORD_PATHS[name];
  if (name === 'state')
    return `${path}, where SiteOrigin Studio records the project’s revision, was damaged, so it was set aside as ${kept} and the project opened from its own files. Your site was not changed.`;
  if (name === 'history')
    return `History’s file, ${path}, was damaged, so it was set aside as ${kept} and History starts again: earlier steps can’t be undone. What those steps saved is kept for as long as that file is.`;
  return `${path}, the record of the website files SiteOrigin Studio generated, was damaged, so it was set aside as ${kept}. Generated files that match what SiteOrigin Studio makes now are taken as its own again; any that differ are left as they are and listed in Project health.`;
}

/** What a read-only open says of a damaged record, which it leaves where it is. */
export function damagedNote(name: RecordName): string {
  return `${RECORD_PATHS[name]} is damaged, so the project was read without it. It is set aside when the project is opened for editing.`;
}

/**
 * Set aside each record that is there but damaged, before a writable open reads them: moved whole into
 * .siteorigin/recovery, unless it changed since it was read (a sync putting a good copy back), and then looked at again.
 * Returns what opening says of each one set aside. History that cannot be read just now is not damaged: opening says
 * so and leaves it (#6424). One that cannot be set aside stops the open, named, as nothing may write over it.
 */
export async function setAsideDamagedRecords(dir: string): Promise<string[]> {
  const notes: string[] = [];
  for (const name of Object.keys(RECORD_PATHS) as RecordName[]) {
    const abs = join(dir, RECORD_PATHS[name]);
    const stop = (why: string) =>
      new Error(`${RECORD_PATHS[name]} is damaged and ${why}. Move it out of the project folder, then open the project again.`);
    for (let look = 0; ; look++) {
      if (look === 3) throw stop('kept changing while the project opened');
      // One reached through a link is left where it is: what it leads to is not the project's to move.
      if (!(await plainFileHere(dir, RECORD_PATHS[name]))) break;
      const read = await readFileAt(abs);
      if (read === 'changed') continue;
      if (typeof read === 'string' || parseRecord(name, dir, read.bytes.toString('utf8')) !== 'damaged') break;
      const kept = `${ASIDE_DIR}/${basename(RECORD_PATHS[name], '.json')}-damaged-${Date.now()}-${randomBytes(3).toString('hex')}.json`;
      const keptAbs = join(dir, kept);
      try {
        await ensureDir(join(dir, ASIDE_DIR), { durable: true });
        if ((await handleStamp(abs)) !== read.stamp) continue;
        await fs.rename(abs, keptAbs);
      } catch (e) {
        throw stop(`could not be set aside (${(e as Error).message})`);
      }
      // A good copy put back just before the move is put back again, and looked at anew.
      if (!(await fs.readFile(keptAbs).catch(() => null))?.equals(read.bytes)) {
        await fs
          .link(keptAbs, abs)
          .then(
            () => fs.unlink(keptAbs),
            async () => {
              if (!(await fs.lstat(abs).catch(() => null))) await fs.rename(keptAbs, abs);
            }
          )
          .catch(() => undefined);
        continue;
      }
      await syncDir(dirname(abs));
      await syncDir(join(dir, ASIDE_DIR));
      notes.push(setAsideNote(name, kept));
      break;
    }
  }
  return notes;
}

/** Whether `rel` is a plain file in the project reached through no link on the way. */
async function plainFileHere(dir: string, rel: string): Promise<boolean> {
  const parts = rel.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const st = await fs.lstat(join(dir, ...parts.slice(0, i))).catch(() => null);
    if (!st || st.isSymbolicLink() || (i === parts.length && !st.isFile())) return false;
  }
  return true;
}

/** Whether a damaged History's list set aside at an earlier open is still kept, so its steps' copies are too. */
export async function historyKeptAside(dir: string): Promise<boolean> {
  // Not known is kept: a folder that cannot be listed just now may hold one.
  const names = await fs.readdir(join(dir, ASIDE_DIR)).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? [] : null));
  return !names || names.some((n) => HISTORY_ASIDE.test(n));
}
