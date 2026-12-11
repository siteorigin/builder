/**
 * What the last publication of a project's website files left behind, kept so the project's next opening can take
 * those files as they are without generating them again or reading them back (#4395): everything they were generated
 * from, as one key, and each file's hash with its stat once that stat could stand for its bytes (stable-read.ts).
 *
 * The record is disposable, under .siteorigin/cache/, and only ever a shortcut to the answer the full publication
 * (publishGeneratedNow) would give: an opening takes it only when it proves that publication would write, remove and
 * report nothing, and anything it cannot prove is left to that publication. It owns nothing: which files are the
 * app's is the generated manifest's to say, and taking the record writes and removes nothing. A digest of it kept in
 * the app's own profile says this app wrote it, so a record put in the project by anything else is never taken.
 */
import { promises as fs, lstatSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { GENERATOR_VERSION, type ProjectState } from '@shared/types';
import { listThemes, packsGeneration } from '@catalogue/index';
import { packFileCopies, SERVER_HOOK_FILE } from '@generator/index';
import type { GenerationCache } from '@generator/cache';
import { todayDate } from '@shared/dates';
import { packFileInfo, readPackFile } from '../packs/files';
import { atomicWrite, FolderPass, inBatches, safeJoin, safeJoinLooking, sha, syncDir } from './fsutil';
import { isMissing, lookAt, readTextAt, stampOf, statTrusted } from './stable-read';
import { openRegularFile, readAtMost } from '../regular-file';
import { ownServerHook } from './server-hook';
import { ownRouteFiles } from './page-module';
import { type IconInput, SITE_ICON_PATHS, type SiteIconMaker, siteIconRecord } from './site-icons';
import { stateToDocs } from './documents';
import { LOCAL_DIR, manifestText } from './session-shared';
import type { Conflict, GeneratedManifest, ReadOnlyInfo } from './session-types';
import { perf } from '../perf';
import { scheduleClock } from '@shared/collections';

/** The record's file in the project's cache folder. */
export const REOPEN_RECORD = 'reopen-publication.json';
/** Changed whenever what the record holds, or what its key covers, changes: a record of another format is no record. */
const FORMAT = 1;

/**
 * The build of the app that keeps records, and where its digests of them go (its profile): set as the app starts.
 * None for a build run from its sources, whose code can change under the same name, so it keeps none.
 */
let keeping: { id: string; records: string } | null = null;
export function setReopenRecords(next: { id: string; records: string } | null): void {
  keeping = next;
}

/** A file's hash as generated, and its stat when that stood for those bytes as the record was written (else null). */
type Entry = [hash: string, stamp: string | null];

/** The record, as written to REOPEN_RECORD. */
interface ReopenRecord {
  format: number;
  /** Everything the files were generated from (reopenKey). */
  key: string;
  /** The day the files list dated entries on (#4227). */
  day: string;
  /** The project's generated files the manifest claims, each with its hash as claimed. */
  clean: Record<string, Entry>;
  /** Their preview variants, under .siteorigin/cache/dev. */
  dev: Record<string, Entry>;
  /** The SHA-256 of the record of the app's own files the preview reads (CLEAN_HASHES), as written, and its length. */
  cleanHashes: string;
  cleanHashesSize: number;
  /** Every page route module the generation made (generator/static-pages.ts), and those the project's own route files kept out. */
  pageModules: string[];
  kept: string[];
  /** The project's own server hook as the publication found it, or null when it had none. */
  hook: string | null;
  /** Files generated where a file of the project's own was found and given way to (yieldsToOwnFile): the generated hash, and the stamp of the file found when its stat stood for it. */
  yielded: Record<string, Entry>;
  /** What the icons published were made from (SiteIconMaker.input) and by which renderer. */
  icons: { key: string; renderer: string | null };
}

/** The parts of the session the record reads and, once it is taken, sets: ProjectSession, as session-writes.ts hands it over. */
export interface ReopenHost {
  readonly dir: string;
  local: (...parts: string[]) => string;
  readonly absentSources: Set<string>;
  conflicts: Conflict[];
  readonly pending: Map<string, string | null>;
  unsettled: boolean;
  readonly readOnly: ReadOnlyInfo | null;
  state: ProjectState;
  generated: GeneratedManifest;
  manifestRead: { text: string; stamp: string } | null;
  readonly generation: GenerationCache;
  readonly settleMs: number;
  readonly siteIcons: SiteIconMaker;
  readonly seenOnDisk: Map<string, { stamp: string; hash: string; written?: true }>;
  contentHashes: Map<string, { content?: string | Buffer; hash: string }>;
  readHash: (abs: string) => Promise<{ hash: string | null; stamp: string | null }>;
  readonly untouched: Set<string>;
  cleanRecord: string | null;
  keptPageModules: string[];
  filesDay: string | undefined;
  filesAt: number | undefined;
  lateConflict: boolean;
  iconsAsked: string | null;
  iconsPublished: { key: string; id: number | null } | null;
  readonly reopen: ReopenMemo;
}

/** What a session keeps between its records: each document's hash by its text, and the record as last read or written. */
export class ReopenMemo {
  private docs = new Map<string, { text: string; hash: string }>();
  /** The record's text as this session last wrote or found it: undefined before it has looked, null once there is none. */
  text: string | null | undefined = undefined;

  /** The SHA-256 of a document's text, worked out again only when its text changed. */
  docHash(path: string, text: string): string {
    const known = this.docs.get(path);
    if (known && known.text === text) return known.hash;
    const hash = sha(text);
    this.docs.set(path, { text, hash });
    return hash;
  }

  /** Forget the documents no longer in `docs`. */
  keep(docs: Map<string, string>): void {
    for (const path of this.docs.keys()) if (!docs.has(path)) this.docs.delete(path);
  }
}

/**
 * Everything a publication's files are generated from, as one SHA-256: this build of the app and its generator, every
 * loaded theme pack (each named by the digest of its release, and whether its signature held: a signed release's
 * plain-HTML checks count, an unsigned copy's do not), the day, the collation the generation sorts by, the
 * documents as the project stores them, the order the project's records were read in (the generator reads some in
 * that order), and the code components' files that were missing as they were read. Null when there is no build to
 * name, or a pack has no digest to name it by.
 */
export function reopenKey(
  memo: ReopenMemo,
  state: ProjectState,
  absentSources: Iterable<string>,
  day: string,
  at: number = Date.now()
): string | null {
  if (!keeping) return null;
  const packs = listThemes();
  if (packs.some((p) => !p.digest)) return null;
  const docs = stateToDocs(state);
  const hash = createHash('sha256');
  const line = (s: string) => hash.update(s).update('\n');
  line(`format ${FORMAT}`);
  line(`generator ${GENERATOR_VERSION}`);
  line(`build ${JSON.stringify(keeping.id)}`);
  line(`day ${day}`);
  // Which scheduled entries the files have on the website (#5504): one whose time has come since makes them again.
  line(`schedule ${scheduleClock(state, at)}`);
  line(`collation ${new Intl.Collator().resolvedOptions().locale} ${process.versions.icu ?? ''}`);
  line(`packs ${JSON.stringify(packs.map((p) => [p.id, p.version, p.digest, p.source ?? null, p.signed === true]))}`);
  line(
    `order ${JSON.stringify([
      Object.keys(state.pages),
      Object.keys(state.components),
      Object.entries(state.collections ?? {}).map(([id, c]) => [id, Object.keys(c.entries)]),
      Object.keys(state.sources ?? {})
    ])}`
  );
  line(`absent ${JSON.stringify([...absentSources].sort())}`);
  for (const path of [...docs.keys()].sort()) line(`doc ${JSON.stringify(path)} ${memo.docHash(path, docs.get(path)!)}`);
  memo.keep(docs);
  return hash.digest('hex');
}

const HASH = /^[0-9a-f]{64}$/;
const STAMP = /^-?\d+:\d+:\d+:-?\d+:-?\d+$/;
/** A project-relative path as the generator writes one: parts joined by `/`, none empty, `.` or `..`. */
const plainPath = (p: unknown): p is string =>
  typeof p === 'string' &&
  p.length > 0 &&
  !p.includes('\0') &&
  !p.includes('\\') &&
  p.split('/').every((s) => s !== '' && s !== '.' && s !== '..');

function entries(v: unknown): Record<string, Entry> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out: Record<string, Entry> = {};
  for (const [path, e] of Object.entries(v)) {
    if (!plainPath(path) || !Array.isArray(e) || e.length !== 2) return null;
    const [hash, stamp] = e as unknown[];
    if (typeof hash !== 'string' || !HASH.test(hash) || (stamp !== null && (typeof stamp !== 'string' || !STAMP.test(stamp)))) return null;
    out[path] = [hash, stamp as string | null];
  }
  return out;
}

const paths = (v: unknown): string[] | null => (Array.isArray(v) && v.every(plainPath) ? (v as string[]) : null);

/** The record in `text`, or null when it is anything but a well-formed one of this format. */
function parseRecord(text: string): ReopenRecord | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object' || raw.format !== FORMAT) return null;
  const clean = entries(raw.clean);
  const dev = entries(raw.dev);
  const yielded = entries(raw.yielded);
  const pageModules = paths(raw.pageModules);
  const kept = paths(raw.kept);
  const icons = raw.icons as Record<string, unknown> | null;
  if (
    typeof raw.key !== 'string' ||
    typeof raw.day !== 'string' ||
    typeof raw.cleanHashes !== 'string' ||
    !HASH.test(raw.cleanHashes) ||
    typeof raw.cleanHashesSize !== 'number' ||
    !Number.isSafeInteger(raw.cleanHashesSize) ||
    raw.cleanHashesSize < 0 ||
    !clean ||
    !dev ||
    !yielded ||
    !pageModules ||
    !kept ||
    !kept.every((p) => pageModules.includes(p)) ||
    (raw.hook !== null && !plainPath(raw.hook)) ||
    !icons ||
    typeof icons !== 'object' ||
    typeof icons.key !== 'string' ||
    (icons.renderer !== null && typeof icons.renderer !== 'string') ||
    Object.keys(yielded).some((p) => Object.hasOwn(clean, p))
  )
    return null;
  return {
    format: FORMAT,
    key: raw.key,
    day: raw.day,
    clean,
    dev,
    cleanHashes: raw.cleanHashes,
    cleanHashesSize: raw.cleanHashesSize,
    pageModules,
    kept,
    hook: raw.hook as string | null,
    yielded,
    icons: { key: icons.key, renderer: icons.renderer as string | null }
  };
}

/** Where this app keeps its digest of the project's record: in its own profile, by the project's folder. Null when it keeps none. */
const digestFile = (dir: string) => (keeping ? join(keeping.records, `${sha(dir)}.json`) : null);

/** The digest as writeRecord writes it: the record's SHA-256 and its length in bytes. */
function parseDigest(text: string | undefined): { hash: string; length: number } | null {
  const m = text === undefined ? null : /^([0-9a-f]{64}) (\d{1,12})$/.exec(text);
  return m ? { hash: m[1], length: Number(m[2]) } : null;
}

/**
 * A file of `size` bytes as recorded, read through one handle, never more than a byte past that (to tell it grew): its
 * text and the handle's stamp, when it is a regular file of that size (no link at the path) that did not change while
 * read; else null.
 */
async function readSized(abs: string, size: number): Promise<{ text: string; stamp: string } | null> {
  perf.count('files.read');
  let handle: Awaited<ReturnType<typeof openRegularFile>>['handle'];
  try {
    handle = (await openRegularFile(abs)).handle;
  } catch {
    return null;
  }
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size !== BigInt(size)) return null;
    const bytes = await readAtMost(handle, size, size);
    const after = await handle.stat({ bigint: true });
    return bytes && stampOf(after) === stampOf(before) ? { text: bytes.toString('utf8'), stamp: stampOf(before) } : null;
  } catch {
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

/** Whether the project-relative `rel` still leads to `abs` within the project, as the publication finds it (safeJoin). */
function within(dir: string, rel: string, abs: string): boolean {
  try {
    return safeJoin(dir, rel) === abs;
  } catch {
    return false;
  }
}

/** Whether nothing at all is at `abs` now, looked at without waiting. */
function goneNow(abs: string): boolean {
  try {
    return lstatSync(abs, { throwIfNoEntry: false }) === undefined;
  } catch (e) {
    return isMissing(e);
  }
}

/**
 * The stamp of what `abs` reaches now (as `lookAt` looks, following a link at the path), or with `own` of the regular
 * file at the path itself (as writeManifest looks), looked at without waiting; null when there is none.
 */
function stampNow(abs: string, own = false): string | null {
  try {
    const st = own ? lstatSync(abs, { bigint: true, throwIfNoEntry: false }) : statSync(abs, { bigint: true, throwIfNoEntry: false });
    return st && (!own || st.isFile()) ? stampOf(st) : null;
  } catch {
    return null;
  }
}

/** A small file of the app's own (a record, a digest): its text, read through one handle, else undefined. */
async function readMeta(abs: string): Promise<string | undefined> {
  perf.count('files.read');
  return (await readTextAt(abs))?.text;
}

/** Whether a stamp's change and modification times were left alone more than `settleMs` before `now` (statTrusted). */
function stampSettled(stamp: string, now: number, settleMs: number): boolean {
  const [, , , mtime, ctime] = stamp.split(':');
  try {
    return statTrusted({ mtimeNs: BigInt(mtime), ctimeNs: BigInt(ctime) }, now, settleMs);
  } catch {
    return false;
  }
}

/** A regular file of the project's own at the project-relative `rel`, reached with no link on the way: its path and stat, else null. */
function ownFile(dir: string, rel: string, pass?: FolderPass) {
  try {
    const { abs, st } = safeJoinLooking(dir, rel, pass);
    return st ? { abs, st } : null;
  } catch {
    return null;
  }
}

/**
 * Whether the record of the icons the last publication carried (recordSiteIcons, in the app's profile) names this very
 * drawing, as the opening's publication would find it (recallSiteIcons): the same renderer, folder and input, and each
 * icon the hash the manifest claims. The icons themselves are proven by the outputs' check.
 */
async function iconsRecorded(dir: string, input: IconInput, files: Record<string, string>): Promise<boolean> {
  const where = siteIconRecord(dir);
  if (!where) return false;
  const text = await readMeta(where.file);
  let record: { renderer?: unknown; dir?: unknown; key?: unknown; files?: Record<string, unknown> } | null = null;
  try {
    record = text ? JSON.parse(text) : null;
  } catch {
    return false;
  }
  if (!record || record.renderer !== where.renderer || record.dir !== dir || record.key !== input.key) return false;
  if (!record.files || typeof record.files !== 'object') return false;
  return input.icons.every(({ path }) => {
    const want = Object.hasOwn(record.files!, path) ? record.files![path] : undefined;
    return typeof want === 'string' && files[path] === want;
  });
}

/**
 * On opening, take the website's files as the last publication left them when its record proves the full publication
 * would change nothing (#4395): the record is this app's (its digest in the app's profile), of this build, these
 * packs, this day and these documents; the generated manifest is as that publication wrote it, with nothing pending,
 * and claims exactly the files it lists; the project's own server hook and route files, the files of its own the
 * publication gave way to, its icons' input and record, and the theme's font sources are as it found them; and every
 * generated file and preview variant is a regular file of the project's own (no link on the way) whose stat is the
 * one recorded or whose bytes are those generated. Sets the session as that publication left it, without the files'
 * contents, and returns true; returns false otherwise, leaving the full publication to run as ever.
 */
export async function reopenPublished(host: ReopenHost, cleanHashesFile: string): Promise<boolean> {
  const memo = host.reopen;
  if (!keeping || host.readOnly || host.unsettled || host.conflicts.length || host.pending.size) return false;
  const day = todayDate();
  // And one moment (#5504): the files are taken as made for it, so the key is checked for it and it is theirs.
  const moment = Date.now();
  const packs = packsGeneration();
  const manifest = host.manifestRead;
  const { files, pending } = host.generated;
  if (!manifest || host.generated.generator !== GENERATOR_VERSION || (pending && Object.keys(pending).length)) return false;
  if (manifest.text !== manifestText(files)) return false;
  const local = `${LOCAL_DIR}/cache`;
  // Only a record this app wrote counts as one: its digest, in the app's profile, is looked for first and names the
  // record's length, so no other file there is read whole. Any other record is written over by the publication.
  const digest = digestFile(host.dir);
  const signed = digest ? parseDigest(await readMeta(digest)) : null;
  const at = signed && ownFile(host.dir, `${local}/${REOPEN_RECORD}`);
  const read = at && at.st.size === BigInt(signed.length) ? await readSized(at.abs, signed.length) : null;
  memo.text = read && signed && sha(read.text) === signed.hash ? read.text : null;
  if (memo.text === null) return false;
  const rec = parseRecord(memo.text);
  if (!rec || rec.day !== day || rec.key !== reopenKey(memo, host.state, host.absentSources, day, moment)) return false;
  // The manifest claims exactly the files the record lists, each as the record has it.
  const clean = Object.entries(rec.clean);
  if (clean.length !== Object.keys(files).length || clean.some(([path, [hash]]) => files[path] !== hash)) return false;
  const known = (path: string) => Object.hasOwn(files, path);
  // A file of the project's own that the publication gave way to is still there, still read as it is, and still not
  // what it generates (it would claim one that is).
  const yieldedRead: Array<{ path: string; abs: string }> = [];
  const yieldedSeen: Array<{ path: string; abs: string; stamp: string }> = [];
  for (const [path, [hash, stamp]] of Object.entries(rec.yielded)) {
    let abs: string;
    try {
      abs = safeJoin(host.dir, path);
    } catch {
      return false;
    }
    const st = await lookAt(abs);
    if (st === 'missing') return false;
    if (stamp !== null && typeof st !== 'string' && stampOf(st) === stamp) {
      yieldedSeen.push({ path, abs, stamp });
      continue;
    }
    const there = await host.readHash(abs);
    if (there.hash === null || there.hash === hash || !HASH.test(there.hash) || there.stamp === null) return false;
    yieldedRead.push({ path, abs });
    yieldedSeen.push({ path, abs, stamp: there.stamp });
  }
  // The theme's font copies are still what their pack supplies, read and checked as the publication reads them
  // (readPackFile), and held as it holds them, so the next save copies them from those bytes as it would.
  const copies = packFileCopies(host.state, host.generation).filter((c) => known(c.path));
  if (copies.some((c) => packFileInfo(c.pack, c.file, c.digest)?.sha256 !== files[c.path])) return false;
  const copied = await inBatches(copies, (c) => readPackFile(c.pack, c.file, c.digest).catch(() => null));
  if (copied.some((bytes) => !bytes)) return false;
  const fonts = new Map(copies.map((c, i) => [c.path, copied[i]!]));
  // The icons are made from what they were, and the record of them names that drawing.
  const input = await host.siteIcons.input(host.dir, host.state);
  if (input.key !== rec.icons.key || (siteIconRecord(host.dir)?.renderer ?? null) !== rec.icons.renderer) return false;
  if (SITE_ICON_PATHS.some(known) && !(await iconsRecorded(host.dir, input, files))) return false;
  // The record of the app's own files the preview reads: a regular file of the project's own of the length written,
  // read as it stood, as written (as the publication finds it before leaving it as it is).
  const cleanHashesAt = `${local}/dev/${cleanHashesFile}`;
  const recordAt = ownFile(host.dir, cleanHashesAt);
  const cleanRecord = recordAt ? await readSized(recordAt.abs, rec.cleanHashesSize) : null;
  if (!recordAt || !cleanRecord || sha(cleanRecord.text) !== rec.cleanHashes) return false;
  if (process.platform !== 'win32' && cleanRecord.stamp !== stampOf(recordAt.st)) return false;
  // Every generated file and preview variant: looked at together in one pass, each a regular file reached with no link
  // on the way, from the project's folder down (the cache's folders included). One whose stat is the one recorded holds
  // the recorded bytes; any other is read.
  type Output = { path: string; table: 'clean' | 'dev'; at: NonNullable<ReturnType<typeof ownFile>>; e: Entry };
  const look = (): Output[] | null => {
    const pass = new FolderPass();
    const found = [
      ...clean.map(([path, e]) => ({ path, table: 'clean' as const, at: ownFile(host.dir, path, pass), e })),
      ...Object.entries(rec.dev).map(([path, e]) => ({
        path,
        table: 'dev' as const,
        at: ownFile(host.dir, `${local}/dev/${path}`, pass),
        e
      }))
    ];
    return found.every((f) => f.at) ? (found as Output[]) : null;
  };
  const outputs = look();
  if (!outputs) return false;
  const proven = (o: Output) => o.e[1] !== null && stampOf(o.at.st) === o.e[1];
  const unproven = outputs.flatMap((o, i) => (proven(o) ? [] : [{ o, i }]));
  const hashes = unproven.length ? await inBatches(unproven, ({ o }) => host.readHash(o.at.abs)) : [];
  if (hashes.some((h, j) => h.hash !== unproven[j].o.e[0] || h.stamp === null)) return false;
  // The manifest is still the file the opening read. Its folder is flushed, as the publication flushes it when it
  // leaves the manifest as it is (writeManifest): the file the last writer put there stays, even if that writer stopped
  // before flushing it.
  const manifestPath = join(host.dir, 'siteorigin', 'generated-manifest.json');
  const now = await fs.lstat(manifestPath, { bigint: true }).catch(() => null);
  if (!now?.isFile() || stampOf(now) !== manifest.stamp) return false;
  await syncDir(dirname(manifestPath));
  // Looked at again with nothing awaited from here until the session is set: nothing moved on meanwhile, the manifest
  // is still the file read, the project's own server hook and route files are as the publication found them (both
  // look for files alone), a kept page's preview variant is gone (the publication removes it), the files of the
  // project's own it gave way to are as found, every file is as first looked at (each one read is the very file read),
  // and no folder on the way became a link.
  if (packsGeneration() !== packs || todayDate() !== day) return false;
  if (stampNow(manifestPath, true) !== manifest.stamp) return false;
  if ((ownServerHook(host.dir, known(SERVER_HOOK_FILE)) ?? null) !== rec.hook) return false;
  const kept = rec.pageModules.filter((path) => ownRouteFiles(host.dir, path, known)).sort();
  if (kept.join('\0') !== [...rec.kept].sort().join('\0')) return false;
  if (!kept.every((path) => goneNow(join(host.local('cache', 'dev'), ...path.split('/'))))) return false;
  if (yieldedSeen.some(({ path, abs, stamp }) => !within(host.dir, path, abs) || stampNow(abs) !== stamp)) return false;
  const final = look();
  if (!final || final.some((o, i) => stampOf(o.at.st) !== stampOf(outputs[i].at.st))) return false;
  if (unproven.some(({ i }, j) => hashes[j].stamp !== stampOf(final[i].at.st))) return false;
  const recordNow = ownFile(host.dir, cleanHashesAt);
  if (!recordNow || stampOf(recordNow.st) !== stampOf(recordAt.st)) return false;
  // Taken: the session is as that publication left it. Each file is known by its stat and hash, never its content,
  // but for the font copies, held as the pack's bytes.
  for (const o of final) if (proven(o)) host.seenOnDisk.set(o.at.abs, { stamp: o.e[1]!, hash: o.e[0] });
  host.contentHashes = new Map(
    final.map((o) => {
      const content = o.table === 'clean' ? fonts.get(o.path) : undefined;
      return [o.at.abs, content === undefined ? { hash: o.e[0] } : { content, hash: o.e[0] }];
    })
  );
  host.cleanRecord = cleanRecord.text;
  host.keptPageModules = kept;
  host.filesDay = day;
  // Made for a moment with the same scheduled entries on the website as `moment` (the key says so).
  host.filesAt = moment;
  host.lateConflict = false;
  host.iconsAsked = input.key;
  host.iconsPublished = { key: input.key, id: null };
  perf.count('files.reopenProven', final.length - unproven.length);
  // The files it knew by their bytes alone were read just now: their stats go in as they stand, so the next opening
  // need read none of them.
  if (unproven.length || yieldedRead.length) {
    const at = Date.now();
    for (const { o } of unproven) rec[o.table][o.path] = [o.e[0], standingStamp(host, o.at.abs, o.e[0], at)];
    for (const { path, abs } of yieldedRead) {
      const [hash] = rec.yielded[path];
      rec.yielded[path] = [hash, standingStamp(host, abs, hash, at, false)];
    }
    await writeRecord(host, rec).catch(() => undefined);
  }
  return true;
}

/**
 * The stat to record for a file the record holds as `hash` (or, `mine` false, a file of the project's own it holds
 * as anything else): the one it was last read under, when that stood for its bytes as they were read (stable-read.ts),
 * nothing has changed it since, and it has been left alone long enough by `now`. Null otherwise: the opening reads it.
 */
function standingStamp(host: ReopenHost, abs: string, hash: string, now: number, mine = true): string | null {
  const seen = host.seenOnDisk.get(abs);
  if (!seen || seen.written || (mine ? seen.hash !== hash : seen.hash === hash)) return null;
  return stampSettled(seen.stamp, now, host.settleMs) ? seen.stamp : null;
}

/**
 * Whether the project's cache folder is a folder of its own, not a link elsewhere: the record is only ever written or
 * removed there.
 */
async function cacheOwn(host: ReopenHost): Promise<boolean> {
  for (const dir of [host.local(), host.local('cache')]) {
    const st = await fs.lstat(dir).catch(() => null);
    if (!st?.isDirectory()) return false;
  }
  return true;
}

/** Remove the record from the project's cache folder, when that folder is its own. */
async function dropRecord(host: ReopenHost): Promise<void> {
  if (await cacheOwn(host)) await fs.rm(host.local('cache', REOPEN_RECORD), { force: true }).catch(() => undefined);
}

/** Write the record, then this app's digest of it; either failing leaves none that any opening takes. */
async function writeRecord(host: ReopenHost, record: ReopenRecord): Promise<void> {
  const memo = host.reopen;
  const digest = digestFile(host.dir);
  const text = JSON.stringify(record) + '\n';
  if (!digest || text === memo.text) return;
  memo.text = null;
  if (!(await cacheOwn(host))) return;
  try {
    // The digest after the record: either missing or changed alone leaves a record no opening takes.
    await atomicWrite(host.local('cache', REOPEN_RECORD), text, { durable: false });
    await fs.mkdir(dirname(digest), { recursive: true });
    await atomicWrite(digest, `${sha(text)} ${Buffer.byteLength(text)}`, { durable: false });
    memo.text = text;
  } catch {
    await dropRecord(host);
  }
}

/** What a full publication published, for its record (recordReopen). */
export interface Published {
  day: string;
  /** The moment the files publish scheduled entries as of (#5504). */
  at: number;
  /** packsGeneration() as the files were generated. */
  packs: number;
  /** The generated files the manifest now claims, and their preview variants, each with its path and hash. */
  clean: Array<{ path: string; abs: string; hash: string }>;
  dev: Array<{ path: string; abs: string; hash: string }>;
  /** The record of the app's own files it wrote for the preview (CLEAN_HASHES). */
  cleanHashes: string;
  pageModules: string[];
  kept: string[];
  hook: string | null;
  yielded: Array<{ path: string; abs: string; hash: string }>;
  icons: { key: string; made: boolean; standIn: boolean };
  /** Something the publication could not do now and left as it was (a font its pack could not supply). */
  heldBack: boolean;
}

/**
 * Note what a full publication published, for the next opening (reopenPublished): only once it published everything
 * the project asks for, with nothing in conflict and nothing owed to a later publication. A stat goes in only when it
 * stood for the file's bytes as they were read (stable-read.ts) and has been left alone long enough since; any other
 * file is read by the opening that takes the record. A cache: never durable, and any failure only costs the shortcut.
 */
export async function recordReopen(host: ReopenHost, p: Published): Promise<void> {
  const memo = host.reopen;
  // A build that keeps none never takes one either.
  if (!keeping) return;
  const key =
    !p.heldBack &&
    p.icons.made &&
    !p.icons.standIn &&
    !host.conflicts.length &&
    !host.pending.size &&
    !host.untouched.size &&
    !host.lateConflict &&
    !host.unsettled &&
    !host.generated.pending &&
    packsGeneration() === p.packs &&
    todayDate() === p.day
      ? reopenKey(memo, host.state, host.absentSources, p.day, p.at)
      : null;
  if (key === null) {
    // A record of an earlier publication no longer describes the files: it goes, as one that cannot be taken anyway.
    if (memo.text !== null) await dropRecord(host);
    memo.text = null;
    return;
  }
  const now = Date.now();
  const table = (files: Published['clean'], mine = true) =>
    Object.fromEntries(
      [...files]
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .map((f): [string, Entry] => [f.path, [f.hash, standingStamp(host, f.abs, f.hash, now, mine)]])
    );
  await writeRecord(host, {
    format: FORMAT,
    key,
    day: p.day,
    clean: table(p.clean),
    dev: table(p.dev),
    cleanHashes: sha(p.cleanHashes),
    cleanHashesSize: Buffer.byteLength(p.cleanHashes),
    pageModules: [...p.pageModules].sort(),
    kept: [...p.kept].sort(),
    hook: p.hook,
    yielded: table(p.yielded, false),
    icons: { key: p.icons.key, renderer: siteIconRecord(host.dir)?.renderer ?? null }
  });
}
