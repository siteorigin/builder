/**
 * `npm run sync` in an exported project (#680): sync every external source the project's settings name into its
 * collection's entry files and the library's images, with nothing of SiteOrigin Studio installed, so a CI job or a
 * webhook can keep the canonical documents current. It is this app's own sync, built into one file
 * (`scripts/sync-sources.mjs`, see scripts/sync-cli.mjs): each source is read in a child process of its own, ended when
 * it answers or takes too long, signed in with the secrets its settings name, from environment variables
 * (`${secret:contentful-token}` is CONTENTFUL_TOKEN); the records are reconciled and checked as the app checks a sync.
 * The website's generated files the synced documents change (their pages, archives, sitemap, feed and agent files) are
 * written again as the export writes them (#2125), so `npm run build` builds the synced site. Every file lands, or
 * none does.
 */
import { fork } from 'node:child_process';
import { constants as fsConstants, promises as fs, realpathSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AssetRecord, ProjectState, SourceDoc } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import { applyOperations } from '@pipeline/apply';
import { findTheme, registerPacks, themePinProblem, type ThemePack } from '@catalogue/index';
import { generateProject } from '@generator/index';
import { publishedState } from '@engine/published-state';
import { scheduledSiteAt } from '@engine/publication-state';
import { libraryFilesUsed } from '@generator/library-use';
import { atScheduleMoment, inGenerationDay, scheduleClock } from '@shared/generation-day';
import { instantMs, todayDate } from '@shared/dates';
import { DUE_FLAG, SCHEDULED_KEY, scheduledMoment, type ScheduledRecord } from '@shared/scheduled-publish';
import { STATIC_PAGE_MODULES } from '@generator/static-pages';
import { GenerationCache } from '@generator/cache';
import { SERVER_HEADERS_FILE, VERCEL_CONFIG_FILE, yieldsToOwnFile } from '@generator/host-redirects';
import {
  cutTextText,
  struckTextText,
  droppedLinksText,
  editsDrafts,
  missingPicturesText,
  MIN_SECRET_LENGTH,
  secretEnvName,
  sourceReadSecretNames,
  withdrawalMessage,
  writeSecretName
} from '@shared/sources';
import { newId } from '@shared/ids';
import { slugify } from '@shared/routes';
import { foreignDocument, foreignFormat, readState, stateToDocs } from '../project/documents';
import { DRAFT_ASSETS_DIR } from '../project/draft-assets';
import { imageProblem, imageInfo, isAnimatedImage } from '../project/media';
import { ownRouteFiles } from '../project/page-module';
import { isCopyMime, overPixelLimit } from '@shared/picture-formats';
import { removeEmptyDirs, sha, toJson } from '../project/fsutil';
import { createSyncRunner, SyncError, type SyncHandle, type SyncRunner } from './client';
import {
  cutTextOf,
  struckTextOf,
  droppedLinksOf,
  holdsSecret,
  missingPicturesOf,
  pictureHoldsSecret,
  pictureName,
  SECRET_IN_RECORDS,
  sourceRequest,
  syncPreflight
} from './sync';
import { emptyWithdrawal, knownHashes, planIsEmpty, planSourceSync, SyncPlanError, syncOperations } from './reconcile';
import { redactSecrets } from './redact';
import { formatRefusal } from '@shared/format';
import type { SyncImage, SyncReply, SyncRequest } from './protocol';
import { runSync } from './run';
import { ADAPTERS } from './adapters';
import { safeFetch } from '../safe-fetch';
import { checkHost, fetchSyncImage } from './fetch-image';
import { withoutShopSamples } from '@shared/shop-samples';

/** The flag the script starts its own child with, to read one source. */
export const WORKER_FLAG = '--sync-worker';
/** Where a sync keeps the files it is writing until all are in place: a sync cut short is finished by the next. */
export const PENDING_DIR = '.siteorigin/sync-pending';

/** The environment variable a secret's name is read from: `contentful-token` is CONTENTFUL_TOKEN. */
export { secretEnvName };

export class SyncCliError extends Error {}

/** A file a sync writes (its text or bytes), or takes away (null), by its path in the project. */
export interface PlannedWrite {
  rel: string;
  data: string | Uint8Array | null;
  /** For a generated file: its hash as the sync found it when it decided to replace it (null: nothing there). */
  was?: string | null;
}

/** The canonical documents and the library's own files a sync writes. */
const DOCUMENT =
  /^(?:siteorigin\/(?:assets|site)\.json|siteorigin\/collections\/[a-z0-9][a-z0-9-]*\/(?:collection\.json|entries\/en_[A-Za-z0-9_-]+\.json)|static\/assets\/[a-z0-9][a-z0-9-]*\.(?:jpg|png|webp|gif|avif))$/;

/** Only an entry's document is ever taken away, of the documents. */
const REMOVABLE = /^siteorigin\/collections\/[a-z0-9][a-z0-9-]*\/entries\/en_[A-Za-z0-9_-]+\.json$/;

/** The list of the website's files SiteOrigin Studio generated, by the hash of each (see leaveOutDrafts in export.ts). */
export const MANIFEST_PATH = 'siteorigin/generated-manifest.json';

/** Every part of `rel` a plain name, with nothing that climbs out or means something else on another system. */
const plainPath = (rel: string) => rel.split('/').every((p) => p !== '' && p !== '.' && p !== '..' && !/[\\:\0]/.test(p));

/**
 * A path the generator writes a website file at: in src/ or static/ (never the library's own folder), or the host's
 * vercel.json or a site with a server's _headers beside package.json, by plain names.
 */
export function isGeneratedPath(rel: string): boolean {
  if (rel === VERCEL_CONFIG_FILE || rel === SERVER_HEADERS_FILE) return true;
  const parts = rel.split('/');
  if ((parts[0] !== 'src' && parts[0] !== 'static') || parts.length < 2 || (parts[0] === 'static' && parts[1] === 'assets')) return false;
  return plainPath(rel);
}

/** A library file an export held out of static/assets/ for drafts alone, which a synced entry now published shows again. */
const isLibraryPath = (rel: string) => rel.startsWith(`${ASSETS_DIR}/`) && rel.split('/').length >= 3 && plainPath(rel);

/** Only the canonical documents, the library's own files and the website's generated files (with their list) are ever written. */
const writable = (rel: string) => DOCUMENT.test(rel) || rel === MANIFEST_PATH || isGeneratedPath(rel) || isLibraryPath(rel);

/** Only an entry's document, or a generated file the synced site no longer has, is ever taken away. */
const removable = (rel: string) => REMOVABLE.test(rel) || isGeneratedPath(rel);

/** `real` is `root` or inside it. */
const within = (root: string, real: string) => real === root || real.startsWith(root + sep);

/**
 * What is at `abs` (below `root`) as lstat says, null for nothing there, or the error reaching it, with a file where one
 * of its folders goes said as ENOTDIR on every system: Windows answers ENOENT for a path through a file, so a sync there
 * read the place as free and only failed at the write (EEXIST), after its checks had passed.
 */
async function lstatAt(root: string, abs: string): Promise<import('node:fs').Stats | null | NodeJS.ErrnoException> {
  const st = await fs.lstat(abs).catch((e: NodeJS.ErrnoException) => e);
  if (!(st instanceof Error)) return st;
  if (st.code !== 'ENOENT') return st;
  for (let up = dirname(abs); up !== root && within(root, up); up = dirname(up)) {
    const there = await fs.stat(up).catch(() => null);
    if (there)
      return there.isDirectory() ? null : Object.assign(new Error(`ENOTDIR: not a directory, lstat '${abs}'`), { code: 'ENOTDIR' });
  }
  return null;
}

/** `rel` inside `dir`, through no link that leads elsewhere, and never a link itself. */
async function inside(dir: string, rel: string): Promise<string> {
  if (!writable(rel)) throw new SyncCliError(`A sync never writes ${rel}.`);
  const root = realpathSync(dir);
  const abs = resolve(root, rel);
  let probe = dirname(abs);
  for (;;) {
    try {
      if (!within(root, realpathSync(probe))) throw new SyncCliError(`${rel} is reached through a link that leads out of the project.`);
      break;
    } catch (e) {
      if (e instanceof SyncCliError) throw e;
      probe = dirname(probe);
    }
  }
  if ((await fs.lstat(abs).catch(() => null))?.isSymbolicLink())
    throw new SyncCliError(`${rel} is a link, which a sync never writes through.`);
  return abs;
}

/** The library's own folder. */
const ASSETS_DIR = 'static/assets';

/** The folder a sync stages its files in, inside the project and no link elsewhere. */
async function pendingDir(dir: string): Promise<string> {
  const root = realpathSync(dir);
  for (const part of ['.siteorigin', PENDING_DIR]) {
    const st = await fs.lstat(join(root, part)).catch(() => null);
    if (st && !st.isDirectory()) throw new SyncCliError(`${part} is not a folder of the project's own, so a sync cannot use it.`);
  }
  return join(root, PENDING_DIR);
}

/** One step of a sync's plan: the file put in place from its staged copy (with its content's hash), or taken away. */
interface PlanStep {
  rel: string;
  staged: string | null;
  sha?: string;
  /** A generated file's hash when the plan was made (null: nothing there), so finishing it never undoes an edit made since. */
  was?: string | null;
}

/** A plan as written by commitWrites, or why it is not one; nothing is done until all of it reads as one. */
function checkedPlan(raw: unknown): PlanStep[] {
  const bad = () =>
    new SyncCliError(
      `The files of a sync that was cut short (${PENDING_DIR}) are damaged, so nothing was changed. Check them, then delete that folder and sync again.`
    );
  if (!Array.isArray(raw)) throw bad();
  const seen = new Set<string>();
  for (const [i, step] of raw.entries()) {
    const st = step as Partial<PlanStep> | null;
    if (!st || typeof st.rel !== 'string' || seen.has(st.rel) || !writable(st.rel)) throw bad();
    seen.add(st.rel);
    // A generated file's step says what it replaces, and only a generated file's does.
    if (
      isGeneratedPath(st.rel) ? !(st.was === null || (typeof st.was === 'string' && /^[0-9a-f]{64}$/.test(st.was))) : st.was !== undefined
    )
      throw bad();
    if (st.staged === null) {
      if (!removable(st.rel)) throw bad();
    } else if (st.staged !== String(i) || typeof st.sha !== 'string' || !/^[0-9a-f]{64}$/.test(st.sha)) throw bad();
  }
  return raw as PlanStep[];
}

/** Move a staged file into place, by a copy beside it when the two are on different disks. */
async function moveInto(from: string, target: string) {
  await fs.mkdir(dirname(target), { recursive: true });
  try {
    await fs.rename(from, target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    const beside = `${target}.${randomBytes(6).toString('hex')}.sync`;
    // Never through a file already there (a link left at that name).
    await fs.copyFile(from, beside, fsConstants.COPYFILE_EXCL);
    await fs.rename(beside, target);
    await fs.rm(from, { force: true });
  }
}

/**
 * Finish a sync that was cut short: every file its plan names is put in place, in order, and the plan let go. A sync
 * whose plan was never written wrote nothing, and its staged files are let go. A plan that cannot be read, or a file it
 * names that is neither staged nor already in place, stops the sync with nothing changed. A generated file changed
 * since the plan was made is kept as it is, as the app keeps one edited outside it, and named to `kept`:
 * generated-manifest.json still lists SiteOrigin Studio's own, so the app and the next sync say it was changed.
 */
export async function finishPending(dir: string, kept?: (rel: string) => void): Promise<boolean> {
  const pending = await pendingDir(dir);
  const unreadable = () =>
    new SyncCliError(`The files of a sync that was cut short (${PENDING_DIR}) cannot be read, so nothing was changed.`);
  const planned = await fs
    .lstat(join(pending, 'plan.json'))
    .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(unreadable())));
  if (!planned) {
    await fs.rm(pending, { recursive: true, force: true });
    return false;
  }
  if (!planned.isFile()) throw unreadable();
  let text: string;
  try {
    text = await fs.readFile(join(pending, 'plan.json'), 'utf8');
  } catch {
    throw unreadable();
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  const plan = checkedPlan(raw);
  const targets = await Promise.all(plan.map((step) => inside(dir, step.rel)));
  // Every file checked before any is moved: each staged copy as the plan says it, or (moved already by the sync that
  // was cut short) in place as the plan says it.
  const moves: boolean[] = [];
  const keep = new Set<number>();
  /** What each generated file was when checked here (null: nothing there), to be checked again just before it is acted on. */
  const seen = new Map<number, string | null>();
  // Something there that cannot be read is no file of the plan's either.
  const hashAt = (abs: string) => fs.readFile(abs).then(sha, (e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : 'unreadable'));
  for (const [i, step] of plan.entries()) {
    // Only a file, or nothing yet, is replaced or taken away: never a folder or a pipe, which a read could wait on.
    const at = await lstatAt(realpathSync(dir), targets[i]);
    if (at instanceof Error)
      throw new SyncCliError(
        `${step.rel} cannot be reached (${at.code === 'ENOTDIR' ? 'a file is where one of its folders goes' : at.code}), so the sync was not finished.`
      );
    if (at && !at.isFile()) throw new SyncCliError(`${step.rel} is not a file, so the sync was not finished.`);
    // A generated file is only ever replaced or taken away while it is what the plan found, or already what it made.
    if (step.was !== undefined) {
      const now = at ? await hashAt(targets[i]) : null;
      seen.set(i, now);
      if (now !== null && now !== step.was && now !== step.sha) {
        keep.add(i);
        moves.push(false);
        continue;
      }
    }
    if (step.staged === null) {
      moves.push(false);
      continue;
    }
    const from = join(pending, step.staged);
    const staged = await fs.lstat(from).catch(() => null);
    const copy = staged?.isFile() ? await fs.readFile(from) : null;
    const there = copy ? null : await fs.readFile(targets[i]).catch(() => null);
    const bytes = copy ?? there;
    // A generated file that landed and was then taken away by someone else: left for the app to write again.
    if (!staged && !bytes && step.was !== undefined) {
      keep.add(i);
      moves.push(false);
      continue;
    }
    if (!bytes || sha(bytes) !== step.sha)
      throw new SyncCliError(
        `${step.rel} of a sync that was cut short is ${bytes ? 'damaged' : 'missing'}, so the sync was not finished. Delete ${PENDING_DIR} and sync again.`
      );
    const version = foreignFormat(step.rel, bytes.toString('utf8'));
    if (version !== null)
      throw new SyncCliError(
        `${formatRefusal(`${step.rel} of a sync that was cut short`, version)} Nothing was changed. Delete ${PENDING_DIR} and sync again.`
      );
    moves.push(!!copy);
  }
  for (const [i, step] of plan.entries()) {
    // Looked at again just before it is acted on: an edit made while the others moved is kept too.
    if (!keep.has(i) && seen.has(i) && (moves[i] || step.staged === null) && (await hashAt(targets[i])) !== seen.get(i)) keep.add(i);
    if (keep.has(i)) kept?.(step.rel);
    else if (step.staged === null) {
      await fs.rm(targets[i], { force: true });
      // A page taken away takes its route's folder with it, unless something else is in it.
      if (isGeneratedPath(step.rel)) await removeEmptyDirs(dirname(targets[i]), join(realpathSync(dir), step.rel.split('/')[0]));
    } else if (moves[i]) await moveInto(join(pending, step.staged), targets[i]);
  }
  await fs.rm(pending, { recursive: true, force: true });
  return true;
}

/** Write every file of `writes`, or (cut short) leave a plan the next sync finishes. */
export async function commitWrites(dir: string, writes: readonly PlannedWrite[], kept?: (rel: string) => void): Promise<void> {
  for (const w of writes) {
    await inside(dir, w.rel);
    if (w.data === null && !removable(w.rel)) throw new SyncCliError(`A sync never takes away ${w.rel}.`);
  }
  const pending = await pendingDir(dir);
  await fs.rm(pending, { recursive: true, force: true });
  await fs.mkdir(pending, { recursive: true });
  const plan: PlanStep[] = [];
  for (const [i, w] of writes.entries()) {
    // What the sync decided on, never what is there by now: an edit made since is then never taken for its own.
    const was = isGeneratedPath(w.rel)
      ? { was: w.was !== undefined ? w.was : await fs.readFile(await inside(dir, w.rel)).then(sha, () => null) }
      : {};
    if (w.data === null) {
      plan.push({ rel: w.rel, staged: null, ...was });
      continue;
    }
    await fs.writeFile(join(pending, String(i)), w.data);
    plan.push({ rel: w.rel, staged: String(i), sha: sha(Buffer.from(w.data)), ...was });
  }
  // The plan last, by rename: until it is there, nothing has been written.
  await fs.writeFile(join(pending, 'plan.tmp'), JSON.stringify(plan));
  await fs.rename(join(pending, 'plan.tmp'), join(pending, 'plan.json'));
  await finishPending(dir, kept);
}

/** What a sync says of a generated file it kept because it was changed while the sync was writing. */
const keptNote = (rel: string) =>
  `${rel} was changed or removed while the sync was writing it, so it was left as it is. Open the project in SiteOrigin Studio and restore it in Project health.`;

/**
 * The secrets every source reads with, from the environment, or why they cannot be read. The secret a Sanity source
 * edits its drafts with (#4651) is never one: a sync only reads, and no read sends it.
 */
export function secretsFromEnv(sources: readonly SourceDoc[], env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const names = [...new Set(sources.flatMap((s) => sourceReadSecretNames(s)))].sort();
  // By the variable each is read from: `cms-write` and `CMS_WRITE` are the same one.
  const writes = new Set(sources.flatMap((s) => (editsDrafts(s) && writeSecretName(s) ? [secretEnvName(writeSecretName(s)!)] : [])));
  const sent = names.find((n) => writes.has(secretEnvName(n)));
  if (sent !== undefined)
    throw new SyncCliError(`A source reads with ${sent}, the secret a Sanity source edits its drafts with, which a sync never sends.`);
  const byVar = new Map<string, string>();
  const out: Record<string, string> = {};
  const missing: string[] = [];
  for (const name of names) {
    const v = secretEnvName(name);
    if (byVar.has(v) && byVar.get(v) !== name)
      throw new SyncCliError(`The secrets ${byVar.get(v)} and ${name} are both read from ${v}. Rename one of them in SiteOrigin Studio.`);
    byVar.set(v, name);
    const value = env[v];
    if (typeof value !== 'string' || !value) missing.push(v);
    else if (value.length < MIN_SECRET_LENGTH) throw new SyncCliError(`${v} is shorter than any secret can be.`);
    else out[name] = value;
  }
  if (missing.length)
    throw new SyncCliError(
      `Set ${missing.join(', ')} to the secret${missing.length === 1 ? '' : 's'} the project's sources sign in with, then sync again.`
    );
  // Nor the same token under another variable: an editing variable set here holds the value no read sends.
  const editing = new Set([...writes].map((v) => env[v]).filter((x): x is string => typeof x === 'string' && x.length > 0));
  const same = Object.keys(out).find((n) => editing.has(out[n]));
  if (same !== undefined)
    throw new SyncCliError(
      `${secretEnvName(same)} holds the token a Sanity source edits its drafts with, which a sync never sends. Give the source a token of its own to read with.`
    );
  return out;
}

/** A fetched picture's bytes, as the reply carries them (this script's syncs name no spool): a view, never a copy. */
function bytesOf(img: SyncImage): Buffer {
  if (!img.bytes) throw new SyncCliError('A picture came back without its bytes.');
  return Buffer.from(img.bytes.buffer, img.bytes.byteOffset, img.bytes.byteLength);
}

/**
 * A fetched picture as a library image: the one the library has with the same bytes (on disk, or brought in by this
 * sync), or a new record and its file.
 */
async function libraryImage(
  dir: string,
  img: SyncImage,
  name: string,
  known: readonly AssetRecord[],
  staged: Map<string, { record: AssetRecord; hash: string }>,
  createdAt: string
): Promise<{ record: AssetRecord; file?: PlannedWrite }> {
  const buf = bytesOf(img);
  const problem = imageProblem(buf, img.mime);
  if (problem) throw new SyncCliError(`${name}${img.ext} cannot be a library image (${problem}).`);
  const hash = sha(buf);
  const same = [...staged.values()].find((x) => x.hash === hash && x.record.mime === img.mime);
  if (same) return { record: same.record };
  for (const dup of known.filter((a) => a.hash === hash && a.mime === img.mime)) {
    // In static/assets/, or held out of it by the export for drafts alone (heldLibraryFiles puts it back where a page shows it).
    const at = await inside(dir, dup.file);
    const there =
      (await fs.readFile(at).catch(() => null)) ??
      (isLibraryPath(dup.file) && !(await fs.lstat(at).catch(() => null)) ? await readHeld(dir, dup.file) : null);
    if (there && sha(there) === hash) return { record: dup };
  }
  const file = `static/assets/${slugify(name) || 'image'}-${hash.slice(0, 8)}${img.ext}`;
  const there = await fs.readFile(await inside(dir, file)).catch(() => null);
  if ((there && !there.equals(buf)) || (staged.has(file) && staged.get(file)!.hash !== hash))
    throw new SyncCliError(`A different file already has the name ${file.split('/').pop()} in static/assets/.`);
  const info = imageInfo(buf, img.mime);
  // Its smaller copies are made by SiteOrigin Studio the next time it opens the project, as for a picture a sync brings in there.
  const copies = info && isCopyMime(img.mime) && !overPixelLimit(img.mime, info.width, info.height) ? { copiesPending: true as const } : {};
  const record: AssetRecord = {
    id: newId('a'),
    name: name.trim().slice(0, 200) || 'Image',
    file,
    mime: img.mime,
    bytes: buf.length,
    hash,
    kind: 'image',
    createdAt,
    ...(info ? { width: info.width, height: info.height } : {}),
    ...(isAnimatedImage(buf, img.mime) ? { animated: true as const } : {}),
    ...copies
  };
  staged.set(file, { record, hash });
  return { record, ...(there ? {} : { file: { rel: file, data: buf } }) };
}

/** How a run of `npm run sync` is told a source may be empty (#6231): `--allow-empty=<source ID>`, once for each. */
const ALLOW_EMPTY_FLAG = '--allow-empty=';

export interface SyncCliOptions {
  env: Readonly<Record<string, string | undefined>>;
  runner: SyncRunner;
  /** The sources that may send no records and have every entry they brought withdrawn (#6231), by ID. */
  allowEmpty?: ReadonlySet<string>;
  now?: () => Date;
  log?: (line: string) => void;
}

/**
 * Sync every source of the project in `dir`: read, reconciled and checked in memory, then every file written at once.
 * Resolves with what changed, by source; rejects with a SyncCliError (nothing written) when any source cannot be synced.
 */
export async function syncProject(
  dir: string,
  opts: SyncCliOptions
): Promise<Array<{ sourceId: string; created: number; updated: number; removed: number; unpublished: number; images: number }>> {
  // Said once every file is in place: a later source that fails leaves nothing written, and nothing said of it.
  const lines: string[] = [];
  const kept: string[] = [];
  // Before a sync that was cut short is finished: its files never go into a project of another format.
  const other = await foreignDocument(dir);
  if (other) throw new SyncCliError(formatRefusal(other.path, other.version));
  if (await finishPending(dir, (rel) => kept.push(rel))) opts.log?.('Finished the files of a sync that was cut short.');
  for (const rel of kept) opts.log?.(keptNote(rel));
  const start = await readState(dir);
  const sources = Object.keys(start.sources ?? {})
    .sort()
    .map((id) => start.sources![id]);
  if (!sources.length) {
    opts.log?.('This project has no external sources.');
    return [];
  }
  themeProblem(start, 'synced', 'Export the project from SiteOrigin Studio again');
  const secrets = secretsFromEnv(sources, opts.env);
  const values = [...new Set(Object.values(secrets))];
  // Whatever stops it is said without the secrets it signs in with: a file's name, a source's, a server's reply.
  try {
    return await syncSources(dir, start, sources, secrets, values, lines, opts);
  } catch (e) {
    throw new SyncCliError(redactSecrets(e instanceof Error ? e.message : String(e), values));
  }
}

/**
 * Stop with `nothing` said (`synced`, `published`) unless the theme the export put beside the script is the project's,
 * in the release its theme lock takes: checked against it and made into pages with it, without it nothing is read. The
 * release the theme lock pins, or a newer one, as the app holds it (themePinProblem): the script has no way to offer the
 * update, and makes pages with the release the export used, as the app does (#5350). `again` says how to write it again, `needs` what it is needed for.
 */
function themeProblem(start: ProjectState, nothing: string, again: string, needs = 'the sync needs to check the entries and make'): void {
  if (!findTheme(start.site.themeId))
    throw new SyncCliError(
      `Nothing was ${nothing}: scripts/${SYNC_THEME_FILE} does not hold the project's theme (${start.site.themeId}), which ${needs} the website's pages. ${again}, which writes it there (first moving a file of your own at that name out of the way).`
    );
  if (themePinProblem(start, { newer: true }))
    throw new SyncCliError(
      `Nothing was ${nothing}: scripts/${SYNC_THEME_FILE} holds a release of the project's theme (${start.site.themeId}) that its theme lock does not take. ${again}, which writes the one it uses there.`
    );
}

/** syncProject's work once the secrets are known. */
async function syncSources(
  dir: string,
  start: ProjectState,
  sources: readonly SourceDoc[],
  secrets: Record<string, string>,
  values: string[],
  lines: string[],
  opts: SyncCliOptions
) {
  let state: ProjectState = start;
  const now = (opts.now ?? (() => new Date()))().toISOString();
  const log = (line: string) => lines.push(redactSecrets(line, values));
  const images: PlannedWrite[] = [];
  const staged = new Map<string, { record: AssetRecord; hash: string }>();
  const out = [];
  for (const source of sources) {
    const say = (why: string) => new SyncCliError(redactSecrets(`“${source.name}” was not synced: ${why}`, values));
    if (source.converter && typeof source.converter.code !== 'string') throw say(`its ${source.converter.file} is missing.`);
    try {
      planSourceSync(state, source, [], new Date(0).toISOString());
    } catch (e) {
      if (e instanceof SyncPlanError) throw say(e.message);
      throw e;
    }
    const own = Object.fromEntries(sourceReadSecretNames(source).map((n) => [n, secrets[n]]));
    let result;
    try {
      result = await opts.runner.run(source.name, { ...sourceRequest(state, source), secrets: own, known: knownHashes(state, source) });
    } catch (e) {
      throw new SyncCliError(
        redactSecrets(e instanceof SyncError ? e.message : `“${source.name}” was not synced: it could not be read.`, values)
      );
    }
    // The pictures left out for a reason of their own (#5636): their records are written without them.
    const missing = new Set(result.missingImages ?? []);
    const refused = syncPreflight(state, source, result.records, now, values, missing);
    if (refused) throw say(refused === SECRET_IN_RECORDS ? `${SECRET_IN_RECORDS}.` : refused);
    const plan = planSourceSync(state, source, result.records, now, missing);
    // Nobody is there to ask (#6231), so the last good sync's entries stay, and the run fails rather than let a build
    // go out without them.
    const withdrawal = opts.allowEmpty?.has(source.id) ? null : emptyWithdrawal(plan, state, source, result.records);
    if (withdrawal)
      throw new SyncCliError(
        `${withdrawalMessage(source.name, withdrawal, state.collections[plan.collectionId].settings.name)} If its records are gone on purpose, run it again with ${ALLOW_EMPTY_FLAG}${source.id} (npm run sync -- ${ALLOW_EMPTY_FLAG}${source.id}).`
      );
    // Said on every sync until the source's text is put right, whether or not it changed anything.
    const { droppedLinks } = droppedLinksOf(result, values);
    if (droppedLinks) log(`${source.name}: ${droppedLinksText(droppedLinks)}`);
    const { cutText } = cutTextOf(result, values);
    if (cutText) log(`${source.name}: ${cutTextText(cutText)}`);
    const { struckText } = struckTextOf(result, values);
    if (struckText) log(`${source.name}: ${struckTextText(struckText)}`);
    // Said on every sync until the pictures come: each sync tries them again.
    const { missingPictures } = missingPicturesOf(plan, result.records, values);
    if (missingPictures) log(`${source.name}: ${missingPicturesText(missingPictures)}`);
    if (planIsEmpty(plan)) {
      log(`${source.name}: up to date (${plan.unchanged} unchanged).`);
      out.push({ sourceId: source.id, created: 0, updated: 0, removed: 0, unpublished: 0, images: 0 });
      continue;
    }
    const fetched = new Map(result.images.map((img) => [img.key, img]));
    const known = Object.values(state.assets.assets);
    const added: AssetRecord[] = [];
    const assetIds = new Map<string, string>();
    for (const [key, wanted] of plan.images) {
      const img = fetched.get(key);
      if (!img) throw say('a picture could not be fetched.');
      const name = pictureName(wanted.name, wanted.url);
      // Nor in its bytes, a text chunk's included, in any form a secret can be written.
      if (holdsSecret(name, values) || pictureHoldsSecret(bytesOf(img), values)) throw say(`${SECRET_IN_RECORDS}.`);
      const got = await libraryImage(dir, img, name, [...known, ...added], staged, now);
      if (holdsSecret(got.record.file, values)) throw say(`${SECRET_IN_RECORDS}.`);
      // Already in the library (or brought in for an earlier source of this sync, and so in it now): never added twice.
      if (!known.some((a) => a.id === got.record.id) && !added.some((a) => a.id === got.record.id)) added.push(got.record);
      if (got.file && !images.some((f) => f.rel === got.file!.rel)) images.push(got.file);
      assetIds.set(key, got.record.id);
    }
    const ops: EditOperation[] = [
      ...added.map((asset) => ({ type: 'asset.add', asset }) as EditOperation),
      ...syncOperations(plan, state, assetIds)
    ];
    try {
      state = applyOperations(state, ops, {
        sourceSync: { sourceId: source.id, collectionId: plan.collectionId, provenance: plan.provenance }
      }).state;
    } catch (e) {
      throw say((e as Error).message.replace(/^Operation \d+ \([\w.]+\): /, ''));
    }
    const counts = {
      created: plan.creates.length,
      updated: plan.updates.length + plan.republish.length,
      removed: plan.remove.length,
      unpublished: plan.unpublish.length,
      images: added.length
    };
    log(
      `${source.name}: ${counts.created} added, ${counts.updated} updated, ${counts.unpublished} made drafts, ${counts.removed} removed, ${plan.unchanged} unchanged, ${counts.images} new pictures.`
    );
    out.push({ sourceId: source.id, ...counts });
  }
  // Only the documents a sync changed, as the app writes them: an entry it left alone keeps its file as it is.
  const before = stateToDocs(start);
  const after = stateToDocs(state);
  const docs: PlannedWrite[] = [];
  const removed: PlannedWrite[] = [];
  for (const [rel, text] of after) if (before.get(rel) !== text) docs.push({ rel, data: text });
  for (const rel of before.keys()) if (!after.has(rel)) removed.push({ rel, data: null });
  // Pictures first, then the library that names them, then what shows them; what was removed goes last.
  const assets = docs.filter((d) => d.rel === 'siteorigin/assets.json');
  // Then the website's files those documents make, and their list; the pages taken away go with the documents.
  const fetchedFiles = new Set(images.map((w) => w.rel));
  const site = (await generatedWrites(dir, start, state, log)).filter((w) => !fetchedFiles.has(w.rel));
  // A picture put back is checked as a fetched one is.
  if (values.length)
    for (const w of site)
      if (w.data instanceof Uint8Array && (holdsSecret(w.rel, values) || pictureHoldsSecret(Buffer.from(w.data), values)))
        throw new SyncCliError(`Nothing was synced: ${SECRET_IN_RECORDS}.`);
  // The list of generated files last, once every file it lists is in place or gone: a sync cut short and never
  // finished leaves files the manifest does not name, which the app then says, rather than a page nobody claims.
  const manifest = site.filter((w) => w.rel === MANIFEST_PATH);
  const generated = site.filter((w) => w.rel !== MANIFEST_PATH);
  const writes = [
    ...images,
    ...generated.filter((w) => w.data instanceof Uint8Array),
    ...assets,
    ...docs.filter((d) => d.rel !== 'siteorigin/assets.json'),
    ...generated.filter((w) => typeof w.data === 'string'),
    ...removed,
    ...generated.filter((w) => w.data === null),
    ...manifest
  ];
  if (holdsSecret(writes.map((w) => (typeof w.data === 'string' ? w.data : '')).join('\n'), values))
    throw new SyncCliError(`Nothing was synced: ${SECRET_IN_RECORDS}.`);
  if (writes.length) await commitWrites(dir, writes, (rel) => log(keptNote(rel)));
  for (const line of lines) opts.log?.(line);
  return out;
}

const isStrings = (v: unknown): v is Record<string, string> =>
  !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((h) => typeof h === 'string');

/** What a manifest records of the scheduled entries (SCHEDULED_KEY), its list sorted, or null when it records nothing. */
function recordOf(manifest: Record<string, unknown>): ScheduledRecord | null {
  const r = manifest[SCHEDULED_KEY] as Partial<ScheduledRecord> | undefined;
  if (!r || typeof r !== 'object' || !Array.isArray(r.live) || !r.live.every((id) => typeof id === 'string')) return null;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || typeof r.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(r.day)) return null;
  if (r.externalIds !== undefined && !isStrings(r.externalIds)) return null;
  return { live: [...r.live].sort(), at: r.at, day: r.day, ...(r.externalIds ? { externalIds: r.externalIds } : {}) };
}

/**
 * The library files held back in siteorigin/draft-assets/ for scheduled entries (#5510) that the website `live` now
 * uses (libraryFilesUsed, of what the generator made of it: `site`), put back in static/assets/. One a page loads that
 * is neither there nor held stops the run before it writes anything: the entry would go out without it.
 */
async function dueHeldFiles(dir: string, live: ProjectState, site: ReadonlyMap<string, string>): Promise<PlannedWrite[]> {
  // Read at once, while the moment the run publishes for is the schedule's.
  const { named, kept } = libraryFilesUsed(live, site);
  const out: PlannedWrite[] = [];
  const missing = (file: string) =>
    new SyncCliError(
      `${file}, which the website uses once the scheduled entries due now are on it, is missing, so nothing was published. Put it back in the project's Assets in SiteOrigin Studio and publish the website again.`
    );
  for (const file of [...named, ...kept].sort()) {
    if (!isLibraryPath(file)) continue;
    // A place outside the project (through a link): only a file the website needs stops the run.
    const at = await inside(dir, file).catch((e: unknown) => {
      if (named.has(file)) throw e;
      return null;
    });
    if (at === null) continue;
    // Something else in its place, or on the way to it: the website can't load it, and only a file it needs stops the run.
    const there = await placeOf(dir, file);
    if (there === 'other' && named.has(file)) throw missing(file);
    if (there !== 'none') continue;
    const bytes = await readHeld(dir, file);
    if (bytes) out.push({ rel: file, data: bytes });
    else if (named.has(file)) throw missing(file);
  }
  return out;
}

/** What publishDue did: the scheduled entries it put on the website, and how many are still waiting, the next at `next`. */
export interface DueResult {
  published: Array<{ id: string; title: string }>;
  waiting: number;
  next?: number;
}

/**
 * Publish the scheduled entries of the publication in `dir` whose time has come (#5510, DUE_FLAG), as the app's
 * publication would show them at `now`: every generated file their pages, lists, sitemap, feeds, agent files and
 * search index change, made again from the publication's own documents (which hold no draft), the pictures held back
 * for them put in place, and the manifest recording them as on the website, all landing at once. Nothing is written
 * when no entry has come since the files were made (none waiting, or the time not yet come), so a run then changes
 * nothing to deploy. A file SiteOrigin Studio wrote that was changed since stops it, nothing written.
 */
export async function publishDue(
  dir: string,
  opts: { now?: number; today?: string; log?: (line: string) => void } = {}
): Promise<DueResult> {
  const log = opts.log ?? (() => undefined);
  const now = opts.now ?? Date.now();
  const today = opts.today ?? todayDate(new Date(now));
  const other = await foreignDocument(dir);
  if (other) throw new SyncCliError(formatRefusal(other.path, other.version));
  if (await finishPending(dir, (rel) => log(keptNote(rel)))) log('Finished the files of a run that was cut short.');
  const docs = await readState(dir);
  const manifest = await readManifest(dir);
  const record = recordOf(manifest);
  const recorded = record?.live ?? null;
  const waitingAt = (at: number) => {
    const times = Object.values(docs.collections ?? {}).flatMap((c) =>
      Object.values(c?.entries ?? {}).flatMap((e) => {
        const t = e && typeof e === 'object' && e.draft === false && e.publishAt !== undefined ? instantMs(e.publishAt) : undefined;
        return t !== undefined && t > at ? [t] : [];
      })
    );
    return { waiting: times.length, ...(times.length ? { next: Math.min(...times) } : {}) };
  };
  if (!record || !recorded) {
    log('This website does not publish its scheduled entries on its own, so nothing was published.');
    return { published: [], waiting: 0 };
  }
  const clock = scheduleClock(docs, now);
  const due = clock ? clock.split(',') : [];
  const came = due.filter((id) => !recorded.includes(id));
  const left = waitingAt(now);
  const said = () =>
    log(
      left.next === undefined
        ? 'No scheduled entry is waiting for its time.'
        : `${left.waiting} scheduled ${left.waiting === 1 ? 'entry is' : 'entries are'} waiting, the next at ${new Date(left.next).toISOString()}.`
    );
  // Only ever forward: a clock behind the one that made the files takes nothing off the website.
  if (!came.length || recorded.some((id) => !due.includes(id))) {
    log('No scheduled entry has come since the website was made, so nothing was published.');
    said();
    return { published: [], ...left };
  }
  themeProblem(docs, 'published', 'Publish the website from SiteOrigin Studio again', 'the script needs to make');
  // The website as it was made (the moment and day the record names) and as it is now, both of the same documents with
  // the same theme: every file that differs is written, the archives a day changes among them, and nothing else.
  const externalIds = record.externalIds ?? {};
  const cache = new GenerationCache();
  // Each made on its own day throughout, the documents' projection too (an archive of what's coming reads the day).
  const before = inGenerationDay(
    record.day,
    () => generateProject(scheduledSiteAt(docs, record.at, externalIds), { instrument: false, today: record.day, at: record.at }, cache),
    record.at
  );
  const live = inGenerationDay(today, () => scheduledSiteAt(docs, now, externalIds), now);
  const after = inGenerationDay(today, () => generateProject(live, { instrument: false, today, at: now }, cache), now);
  const changed = [...after].filter(([rel, text]) => before.get(rel) !== text);
  const gone = [...before.keys()].filter((rel) => !after.has(rel));
  const next: ScheduledRecord = {
    live: due,
    at: scheduledMoment(docs, now),
    day: today,
    ...(record.externalIds ? { externalIds } : {})
  };
  const writes = await siteWrites(dir, changed, gone, live, log, () => atScheduleMoment(now, () => dueHeldFiles(dir, live, after)), next);
  // Pictures first, then the pages that show them, the taken-away pages after, and the list of generated files last.
  const ordered = [
    ...writes.filter((w) => w.data instanceof Uint8Array),
    ...writes.filter((w) => typeof w.data === 'string' && w.rel !== MANIFEST_PATH),
    ...writes.filter((w) => w.data === null),
    ...writes.filter((w) => w.rel === MANIFEST_PATH)
  ];
  if (ordered.length) await commitWrites(dir, ordered, (rel) => log(keptNote(rel)));
  const titles = new Map(
    Object.values(docs.collections ?? {}).flatMap((c) => Object.values(c?.entries ?? {}).map((e) => [e.id, e.title] as const))
  );
  const published = came.map((id) => ({ id, title: titles.get(id) ?? id }));
  for (const p of published) log(`Published “${p.title}”.`);
  said();
  return { published, ...left };
}

/** The generated-manifest.json of the project, or why it cannot be read. */
async function readManifest(
  dir: string
): Promise<{ files: Record<string, string>; pending?: Record<string, string>; [k: string]: unknown }> {
  const missing = () =>
    new SyncCliError(
      `${MANIFEST_PATH} is missing or damaged, so the website's pages cannot be written again with the synced entries. Open the project in SiteOrigin Studio and export it again.`
    );
  const text = await fs.readFile(await inside(dir, MANIFEST_PATH), 'utf8').catch(() => null);
  let raw: unknown = null;
  try {
    raw = text === null ? null : JSON.parse(text);
  } catch {
    // Said below.
  }
  const hashes = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.values(v).every((h) => typeof h === 'string');
  const m = raw as { files?: unknown; pending?: unknown } | null;
  if (!m || typeof m !== 'object' || Array.isArray(m) || !hashes(m.files) || (m.pending !== undefined && !hashes(m.pending)))
    throw missing();
  return m as { files: Record<string, string>; pending?: Record<string, string> };
}

/**
 * The website's generated files a sync from `start` to `state` changes, as the export writes them: those of the
 * published site (leaveOutDrafts in export.ts), each made again only where the synced documents make it differently,
 * so a file the export settled (a code component's markers taken out, say) is left as it is, and generated-manifest.json
 * listing them as they will be. A file SiteOrigin Studio wrote that was changed since stops the sync, nothing written,
 * so a build never publishes pages the documents no longer make; one of the author's own where a new file would go is
 * kept, and said.
 */
async function generatedWrites(
  dir: string,
  start: ProjectState,
  state: ProjectState,
  log: (line: string) => void
): Promise<PlannedWrite[]> {
  if (state === start) return [];
  const cache = new GenerationCache();
  const before = generateProject(publishedState(start), { instrument: false }, cache);
  const live = publishedState(state);
  const after = generateProject(live, { instrument: false }, cache);
  const changed = [...after].filter(([rel, text]) => before.get(rel) !== text);
  const gone = [...before.keys()].filter((rel) => !after.has(rel));
  return siteWrites(dir, changed, gone, live, log, (writes) => heldLibraryFiles(dir, live, writes));
}

/**
 * The writes of the website's generated files `changed` (each with the text it now has) and `gone`, as generatedWrites
 * says, `live` being the published site they are made from, and `held` the library files held back that they put back.
 * With `scheduled`, what a publication publishing its scheduled entries records of them (#5510): the list is written
 * whatever else changes, recording it.
 */
async function siteWrites(
  dir: string,
  changed: ReadonlyArray<readonly [string, string]>,
  gone: readonly string[],
  live: ProjectState,
  log: (line: string) => void,
  held: (writes: readonly PlannedWrite[]) => Promise<PlannedWrite[]>,
  scheduled?: ScheduledRecord
): Promise<PlannedWrite[]> {
  if (!changed.length && !gone.length && !scheduled) return [];
  const manifest = await readManifest(dir);
  const files = { ...manifest.files };
  const pending = { ...(manifest.pending ?? {}) };
  let claims = false;
  const listed = (rel: string) => Object.hasOwn(files, rel) || Object.hasOwn(pending, rel);
  const hasOwnRoute = ownRouteFiles(dir, listed);
  const ours = (rel: string, hash: string) => hash === files[rel] || hash === pending[rel];
  const edited = (rel: string) =>
    new SyncCliError(
      `${rel} was changed outside SiteOrigin Studio, so nothing was synced: the website's pages would not match the synced entries. Open the project in SiteOrigin Studio and restore it in Project health, or delete it, then sync again.`
    );
  const writes: PlannedWrite[] = [];
  for (const [rel, text] of changed) {
    const hash = await hashOnDisk(dir, rel);
    if (listed(rel)) {
      if (hash !== null && !ours(rel, hash)) throw edited(rel);
    } else if (hash !== null) {
      // A file SiteOrigin Studio never wrote is the author's own, as it is in the app. One that only tunes caching gives way unsaid.
      if (!yieldsToOwnFile(rel))
        log(`${rel} is a file of your own, so it was kept as it is in place of the one SiteOrigin Studio writes there.`);
      continue;
    }
    // A page with route files of the project's own runs as they say, as the export leaves it (settlePageModules): no module of the app's beside them.
    if (STATIC_PAGE_MODULES.includes(text) && hasOwnRoute(rel)) continue;
    // Nor a route module beside the author's own of the same kind in TypeScript, which SvelteKit would refuse as a second.
    const own = /^(src\/routes\/.*\+(?:page|layout)(?:\.server)?)\.js$/.exec(rel)?.[1];
    if (own && !listed(`${own}.ts`) && (await fs.lstat(join(realpathSync(dir), ...`${own}.ts`.split('/'))).catch(() => null))) {
      log(`${own}.ts is a file of your own, so SiteOrigin Studio's ${rel.split('/').pop()} was not written beside it.`);
      continue;
    }
    writes.push({ rel, data: text, was: hash });
    files[rel] = sha(text);
    delete pending[rel];
    claims = true;
  }
  for (const rel of gone) {
    // Only a file the manifest says SiteOrigin Studio wrote is taken away, and only while it is still as written.
    if (!listed(rel)) continue;
    const hash = await hashOnDisk(dir, rel);
    if (hash !== null && !ours(rel, hash)) throw edited(rel);
    if (hash !== null) writes.push({ rel, data: null, was: hash });
    delete files[rel];
    delete pending[rel];
    claims = true;
  }
  if (!claims && !scheduled) return [];
  if (claims || scheduled) writes.push(...(await held(writes)));
  const sorted = (r: Record<string, string>) => Object.fromEntries(Object.entries(r).sort());
  const { pending: _pending, ...rest } = manifest;
  void _pending;
  writes.push({
    rel: MANIFEST_PATH,
    data: toJson({
      ...rest,
      ...(scheduled ? { [SCHEDULED_KEY]: scheduled } : {}),
      files: sorted(files),
      ...(Object.keys(pending).length ? { pending: sorted(pending) } : {})
    })
  });
  return writes;
}

/**
 * What is at a generated file's path now: its bytes' hash, or null when nothing is there. Only a file can be, reached
 * through folders: anything else on the way (a file where a folder goes) stops the sync before anything is written.
 */
async function hashOnDisk(dir: string, rel: string): Promise<string | null> {
  if (!isGeneratedPath(rel)) throw new SyncCliError(`A sync never writes ${rel}.`);
  const abs = await inside(dir, rel);
  const st = await lstatAt(realpathSync(dir), abs);
  if (st instanceof Error)
    throw new SyncCliError(
      `${rel} cannot be written (${st.code === 'ENOTDIR' ? 'a file is where one of its folders goes' : st.code}), so nothing was synced.`
    );
  if (!st) return null;
  if (!st.isFile()) throw new SyncCliError(`${rel} is not a file, so nothing was synced.`);
  return sha(await fs.readFile(abs));
}

/**
 * What is at a library file's place in `dir`: a plain file (`file`), nothing, with only folders on the way to it
 * (`none`, where a file can go), or anything else (`other`: a folder, a link, or a file or link where a folder is).
 */
async function placeOf(dir: string, file: string): Promise<'file' | 'none' | 'other'> {
  const parts = file.split('/');
  for (let i = 1; i <= parts.length; i++) {
    const st = await fs.lstat(join(dir, ...parts.slice(0, i))).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : 'other'));
    if (st === 'other') return 'other';
    if (!st) return 'none';
    if (i === parts.length) return st.isFile() ? 'file' : 'other';
    if (!st.isDirectory()) return 'other';
  }
  return 'other';
}

/**
 * The bytes of a library file an export holds for drafts alone (#1450), at the same path below siteorigin/draft-assets/:
 * only a plain file of the project's own (no link, no pipe a read would wait on), else null.
 */
async function readHeld(dir: string, file: string): Promise<Buffer | null> {
  const root = realpathSync(dir);
  const held = join(root, DRAFT_ASSETS_DIR, ...file.slice(ASSETS_DIR.length + 1).split('/'));
  const st = await fs.lstat(held).catch(() => null);
  if (!st?.isFile()) return null;
  try {
    if (!within(root, realpathSync(dirname(held)))) return null;
  } catch {
    return null;
  }
  return fs.readFile(held).catch(() => null);
}

/**
 * The library files the written pages show that an export held out of static/assets/ for drafts alone (#1450), put
 * back from siteorigin/draft-assets/: an entry a sync publishes again can show a picture only a draft used when the
 * project was exported, and a scheduled entry whose time has come one a publication held for it (#5510). The held copy
 * stays, as the app's opening finds it.
 */
async function heldLibraryFiles(dir: string, live: ProjectState, writes: readonly PlannedWrite[]): Promise<PlannedWrite[]> {
  const shown = writes.flatMap((w) => (typeof w.data === 'string' ? [w.data] : [])).join('\n');
  // Only a library item the published site's documents name by its ID: words that merely spell out its address never
  // bring a draft's picture into the website.
  // Never the sample shop (#5045), which only the editor shows.
  const { assets: _assets, ...documents } = withoutShopSamples(live);
  void _assets;
  const named = JSON.stringify(documents);
  const out: PlannedWrite[] = [];
  const seen = new Set<string>();
  for (const a of Object.values(live.assets.assets)) {
    if (!named.includes(JSON.stringify(a.id))) continue;
    for (const file of [a.file, ...(Array.isArray(a.variants) ? a.variants.map((v) => v?.file) : [])]) {
      if (typeof file !== 'string' || seen.has(file) || !isLibraryPath(file) || !shown.includes(`/${file.slice('static/'.length)}`))
        continue;
      seen.add(file);
      if (await fs.lstat(await inside(dir, file)).catch(() => null)) continue;
      const bytes = await readHeld(dir, file);
      if (bytes) out.push({ rel: file, data: bytes });
    }
  }
  return out;
}

/** Only what a process needs to start and find its temporary folder: the secrets a source needs go in its request. */
function workerEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of ['PATH', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR']) if (env[k]) out[k] = env[k]!;
  return out;
}

/** A runner that reads each source in a child process of this script, as the app reads each in a worker of its own. */
export function childRunner(script: string): SyncRunner {
  return createSyncRunner((): SyncHandle => {
    const child = fork(script, [WORKER_FLAG], {
      serialization: 'advanced',
      env: workerEnv(process.env),
      execArgv: [],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    });
    return {
      postMessage: (m: SyncRequest) => void child.send(m),
      on: (event: string, listener: (...a: never[]) => void) => child.on(event, listener as (...a: unknown[]) => void),
      kill: () => child.kill()
    } as SyncHandle;
  });
}

/** The child's side: read the one source it is asked for, answer, and end. */
function serveWorker() {
  // The script that started it has gone (a CI job ended it): nothing is waiting for an answer.
  process.once('disconnect', () => process.exit(1));
  process.once(
    'message',
    (m: SyncRequest) =>
      void (async () => {
        let reply: SyncReply;
        try {
          reply = await runSync(m, { adapters: ADAPTERS, fetchImage: fetchSyncImage, checkHost, safeFetch });
        } catch {
          reply = { id: m?.id ?? 0, ok: false, code: 'failed' };
        }
        process.send!(reply, () => process.exit(0));
      })()
  );
}

/**
 * The themes the project's pages are made with, as checking a sync against the project and making its pages need them:
 * the ones the export put beside the script (readSyncThemes), and no others. The script carries no theme of its own (#5059).
 */
export function registerSyncPacks(themes: ThemePack[] = [], kept: ThemePack[] = []) {
  registerPacks(themes, kept);
}

/** Where an export puts the theme the project's pages are made with, beside the script (SYNC_THEME in export.ts). */
const SYNC_THEME_FILE = 'sync-theme.json';
const SYNC_THEME_NOTE = 'Generated by SiteOrigin Studio. Do not edit: exporting the project again writes it again.';

/**
 * The themes the export put beside the project's script, its own first and then the others its sections come from;
 * none when it put none (a file of the author's own at that name is theirs, and no theme), or why they cannot be read.
 */
export async function readSyncThemes(dir: string): Promise<ThemePack[]> {
  return (await readSyncFile(dir)).themes;
}

/**
 * What the export put beside the script: the themes the pages are made with (readSyncThemes), its own first as the
 * release the project adopted (#5351), and the other releases the project's sections are exactly from (#5352), which
 * the sync reads them against as the app does.
 */
export async function readSyncFile(dir: string): Promise<{ themes: ThemePack[]; kept: ThemePack[] }> {
  const text = await fs
    .readFile(join(dir, 'scripts', SYNC_THEME_FILE), 'utf8')
    .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : ''));
  if (text === null) return { themes: [], kept: [] };
  let raw: { note?: unknown; theme?: Partial<ThemePack>; others?: unknown; kept?: unknown } | null = null;
  try {
    raw = JSON.parse(text);
  } catch {
    raw = null;
  }
  // Known as this app's by its note, as the export knows it (writeSyncTheme): anything else there is the author's.
  if (raw?.note !== SYNC_THEME_NOTE) return { themes: [], kept: [] };
  const themes = [raw.theme, ...(raw.others === undefined ? [] : Array.isArray(raw.others) ? raw.others : [null])];
  const damaged = (t: unknown) => {
    const p = t as Partial<ThemePack> | null | undefined;
    return (
      !p ||
      typeof p.id !== 'string' ||
      typeof p.name !== 'string' ||
      typeof p.baseCss !== 'string' ||
      !Array.isArray(p.tokens) ||
      !Array.isArray(p.components) ||
      !Array.isArray(p.fonts)
    );
  };
  const sections = raw.kept === undefined ? [] : Array.isArray(raw.kept) ? (raw.kept as unknown[]) : [null];
  const ids = new Set(themes.map((t) => (t as Partial<ThemePack> | null | undefined)?.id));
  // A release kept for the project, by its release version and manifest digest.
  const release = (t: unknown) => {
    const p = t as Partial<ThemePack> | null | undefined;
    return !damaged(p) && typeof p!.version === 'string' && typeof p!.digest === 'string' && /^[0-9a-f]{64}$/.test(p!.digest);
  };
  const kept = sections as Partial<ThemePack>[];
  // Each release once: a kept one is none of the themes the pages are made with, nor another kept one.
  const releases = [...(themes as Array<Partial<ThemePack> | null | undefined>).filter((t) => !!t?.digest), ...kept];
  if (
    themes.some(damaged) ||
    ids.size !== themes.length ||
    !sections.every(release) ||
    new Set(releases.map((t) => `${t!.id}\n${t!.digest}`)).size !== releases.length
  )
    throw new SyncCliError(
      `scripts/${SYNC_THEME_FILE} is damaged, so nothing was synced. Export the project from SiteOrigin Studio again.`
    );
  return { themes: themes as ThemePack[], kept: kept as ThemePack[] };
}

/** The project's own theme of those the export put beside the script (readSyncThemes), if it put any. */
export async function readSyncTheme(dir: string): Promise<ThemePack | undefined> {
  return (await readSyncThemes(dir))[0];
}

/**
 * `node scripts/sync-sources.mjs [project folder] [--allow-empty=<source ID>]`, or `node scripts/sync-sources.mjs --due [publication folder]` to
 * publish the scheduled entries whose time has come (#5510, publishDue).
 */
export async function cli(args: readonly string[], script: string): Promise<number> {
  const argv = args.filter((a) => !a.startsWith(ALLOW_EMPTY_FLAG));
  const allowEmpty = new Set(args.filter((a) => a.startsWith(ALLOW_EMPTY_FLAG)).map((a) => a.slice(ALLOW_EMPTY_FLAG.length)));
  const due = argv[0] === DUE_FLAG;
  const dir = resolve((due ? argv[1] : argv[0]) ?? process.cwd());
  try {
    await fs.access(join(dir, 'siteorigin.project.json'));
  } catch {
    console.error(`${relative(process.cwd(), dir) || '.'} is not a SiteOrigin Studio project: it has no siteorigin.project.json.`);
    return 1;
  }
  try {
    const file = await readSyncFile(dir);
    registerSyncPacks(file.themes, file.kept);
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
  try {
    if (due) await publishDue(dir, { log: (line) => console.log(line) });
    else await syncProject(dir, { env: process.env, runner: childRunner(script), allowEmpty, log: (line) => console.log(line) });
    return 0;
  } catch (e) {
    console.error(
      e instanceof SyncCliError ? e.message : `${due ? 'Publishing the scheduled entries' : 'The sync'} failed: ${(e as Error).message}`
    );
    return 1;
  }
}

/** Run as the script itself: the bundle's entry (standalone-entry.ts) calls it. */
export function runAsScript() {
  const script = fileURLToPath(import.meta.url);
  let invoked = '';
  try {
    invoked = process.argv[1] ? realpathSync(process.argv[1]) : '';
  } catch {
    // Not a file.
  }
  if (invoked !== realpathSync(script)) return;
  if (process.argv[2] === WORKER_FLAG) serveWorker();
  else void cli(process.argv.slice(2), script).then((code) => (process.exitCode = code));
}
