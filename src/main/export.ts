/**
 * Export helpers: copying a clean snapshot of a project, checking it, and making the exported source ready
 * to hand over. Nothing here depends on Electron, so it is unit tested directly.
 */
import { todayDate } from '@shared/dates';
import { isSvgIconAsset } from '@shared/asset-icons';
import { isShopifyConnection } from '@shared/shopify/connection';
import { markdownMirrorRoute } from '@shared/llms';
import { randomUUID } from 'node:crypto';
import nodeFs, {
  constants as fsConstants,
  existsSync,
  lstatSync,
  promises as fs,
  readdirSync,
  statSync,
  type BigIntStats,
  type Dirent
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import {
  SCHEMA_VERSION,
  type AssetRecord,
  type ComponentDefinition,
  type HandoverPublication,
  type NodeTree,
  type PageDoc,
  type ProjectManifest,
  type ProjectState,
  type SourceDoc
} from '@shared/types';
import { documentFormat } from '@shared/document-files';
import { stockLicenseName, stockSourceName } from '@shared/stock-photos';
import { audioFormat } from '@shared/audio-files';
import { NameMatcher, namesFile, namesIn, namesWholeFile } from '@shared/name-matcher';
import { audioAssetPath } from '@shared/audio';
import { VIDEO_LARGE_BYTES, largeVideoMessage, videoFormat } from '@shared/video-files';
import { declaredDirection, declaredLanguage, pageDirection, pageLanguage, sameLanguage, siteLanguage } from '@shared/languages';
import { HOST_TOOL_VERSIONS, type HostToolsHost } from '@shared/starter-packages';
import { publicUrl } from '@shared/public-url';
import { BUNDLED_SAMPLE_LICENSE } from '@catalogue/content';
import { findSiteTheme, findTheme, installedThemeRequirement, keptReleases, listThemes, type ThemePack, siteTheme } from '@catalogue/index';
import { shippedReleases } from '@engine/shipped-copy';
import { codeNeeds } from '@engine/definitions';
import {
  definitionsRenderedBy,
  formNameClashMessage,
  runtimeFontDiagnostics,
  hiddenSectionLinkDiagnostics,
  validateState,
  pixelLimitMessage,
  largeFileMessage
} from '@pipeline/validate';
import { overPixelLimit } from '@shared/picture-formats';
import { assetUsages } from '@pipeline/apply';
import { withoutShopSamples } from '@shared/shop-samples';
import { displayName, pageShell, shellFor, templateTrees } from '@engine/tree';
import {
  describeDraftLink,
  draftTarget,
  withheldTargets,
  emptySections,
  netlifyFormClashes,
  publicationIds,
  publicationPlan,
  shownArchiveLayouts,
  unlinkedButtons,
  unlinkedMenuLinks,
  blankPages
} from '@generator/checks';
import { archivePages } from '@shared/archives';
import { declaresFormTool } from '@generator/webmcp';
import { webMcpOn } from '@shared/webmcp';
import { runsOnNode } from '@shared/deploy-target';
import { searchProvider } from '@shared/site-search';
import { HANDOVER_HEADING, HANDOVER_INTRO, projectHandover, type HandoverHost } from './handover';
import { HANDOVER_MARKER } from './project/handover-marker';
import {
  BROWSE_DATA_PREFIX,
  FONTS_DIR,
  RUNTIME_DIR,
  SERVER_HOOK_FILE,
  SITE_HANDLE,
  SITE_HANDLE_FILE,
  SITE_HANDLE_USAGE,
  webMcpFormFile,
  draftOnlyComponents,
  generateProject,
  redirectFile
} from '@generator/index';
import { siteEntries, isDraftEntry, scheduleClock, type SiteEntry } from '@shared/collections';
import { projectDrafts, withheldEntries } from '@shared/export-summary';
import { scheduleNow } from '@shared/generation-day';
import { liveRedirects } from '@shared/redirects';
import { creditedAuthorsOnly, publishedState } from '@engine/published-state';
import { publishedGalleryFiles } from '@engine/published-files';
import { authorAvatarIds } from '@shared/authors';
import { GENERATED_DIR, defFile } from '@shared/component-paths';
import { isFileAddress, isFolderAddress } from '@shared/routes';
import { SEARCH_INDEX_FILE } from '@generator/search';
import { FONT_LICENSES_FILE } from '@shared/fonts';
import { browseIndexFile, browsingCollections } from '@generator/collection-browse';
import { isRssPath, xmlText } from '@generator/rss';
import { redirectPages } from '@generator/redirects';
import { sectionId } from '@generator/redirect-sections';
import type { HostingProviderId } from '@shared/hosting';
import {
  generateHostRedirects,
  generateHtaccess,
  generateVercelConfig,
  HOST_REDIRECTS_FILE,
  HTACCESS_FILE,
  IMMUTABLE_CACHE_CONTROL,
  tunesCachingOnly,
  VERCEL_CONFIG_FILE
} from '@generator/host-redirects';
import { atomicWrite, eachAtMost, readIfExists, removeEmptyDirs, safeJoin, sha, toJson } from './project/fsutil';
import { PRECOMPRESSED, precompress, unpackWithin } from './precompressed';
import { isPrivateFileName } from './project/private-files';
import { converterDocPath, MANIFEST_FILE, sourceDocPath, storedSourceDoc } from './project/documents';
import { HANDOVER_FILE, handoverPublicationOf } from '@shared/handover-note';
import { WORDPRESS_MIGRATION_FILE } from '@shared/wordpress-migration';
import { packageNameFor } from '@shared/project-name';
import { BRIEF_FILE } from '@shared/brief';
import { TASKS_FILE } from '@shared/tasks';
import { CONVERTER_FILE, holdsSecretValue, isSourceId } from '@shared/sources';
import { countMediaRead, perf } from './perf';
import { handleStamp, hashFileAt, lookAt, stampOf, statTrusted } from './project/stable-read';

const UNREADABLE = Symbol('unreadable');

/** A file an export reads, counted for the benchmark (export.filesRead and export.bytesRead, scripts/perf/README.md). */
export async function readExportFile(path: string): Promise<Buffer>;
export async function readExportFile(path: string, encoding: BufferEncoding): Promise<string>;
export async function readExportFile(path: string, encoding?: BufferEncoding): Promise<Buffer | string> {
  const bytes = await fs.readFile(path);
  countExportRead(bytes.length);
  return encoding ? bytes.toString(encoding) : bytes;
}

/** Count one read of `bytes` bytes an export made. */
export function countExportRead(bytes: number) {
  perf.count('export.filesRead');
  perf.count('export.bytesRead', bytes);
}

/** readIfExists, counted as an export's read. */
export async function readExportText(path: string): Promise<string | null> {
  const text = await readIfExists(path);
  if (text !== null && perf.on) countExportRead(Buffer.byteLength(text));
  return text;
}

/**
 * A settings file's text, null when there is none, or UNREADABLE for anything but a plain file (a pipe, which would
 * hold the read up forever, a folder, a device) or one that cannot be read. Opened without waiting, so nothing at the
 * path can hold it up.
 */
async function readSettingsFile(path: string): Promise<string | null | typeof UNREADABLE> {
  let fh: Awaited<ReturnType<typeof fs.open>>;
  try {
    fh = await fs.open(path, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? null : UNREADABLE;
  }
  try {
    const st = await fh.stat();
    return st.isFile() ? await fh.readFile('utf8') : UNREADABLE;
  } catch {
    return UNREADABLE;
  } finally {
    await fh.close().catch(() => undefined);
  }
}

/** JSON with every object's keys sorted, so two documents that say the same compare equal. */
function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}
import { withoutCodeMarkers } from './codecheck';
import { isCodeMarker, mentionsCodeMarker } from '@shared/code-markers';
import { errorChain, UNBUNDLED_PACKAGE } from '../runtime/build-diagnostics';
import { conflictCopyOf } from '../runtime/policy';
import {
  layoutForRoute,
  pageTitle,
  readBuildFailure,
  type BuildFailureContext,
  type BuildReport,
  type ExplainedBuild
} from './build-failure';
import { photoMetadata, sniffImageType, type PhotoCredits } from './project/photo-metadata';
import { mediaMetadata, MEDIA_NAME, sniffMediaType } from './project/media-metadata';
import {
  asBuffer,
  creditsAsBuffers,
  exportCleanWork,
  INLINE_HOST,
  mayHoldInline,
  type ExportCleanInput,
  type ExportCleanOutput
} from './export-clean';
import { createAllowance, createMainLane, eachSettled, type Grant } from './file-work';
import { THREAD_BYTE_BUDGET, ThreadTaskError, type ThreadRun } from './thread-pool';
import { dedicatedBytes } from './thread-protocol';
import { fileTrouble, findMissingAssetFiles, IMPORTED_MEDIA_FILE, IMPORTED_WHOLE_FILE, libraryName } from './project/asset-files';
import { DRAFT_ASSETS_DIR } from './project/draft-assets';
import { CODE_MARKERS_FILE } from './project/held-code-markers';
import { SAMPLE_REVIEWS_FILE } from './project/held-sample-reviews';
import { ownServerHook } from './project/server-hook';
import {
  BUILD_FAILED_UNPLACED,
  type EditorDestination,
  type ExportCheckedPage,
  type ExportLayoutTarget,
  type ExportNotesChoice,
  type MissingAssetFiles,
  originalUnusable
} from '@shared/api';
import { headCodeWithoutComments, siteHeadCode } from '@shared/site-code';
import { decodeEntities } from '@shared/html-entities';
import { siteMount } from '@shared/crawler-policy';
import { SHELL_PARTS, showsPart } from '@shared/page-shell';
import { NOT_FOUND_FILE, notFoundPath } from '@shared/not-found';
import type { ReviewPage } from '@shared/review-edition';
import type { PageCheck } from './page-check';

/** Top-level folders never copied with the project's source: its tools, the editor's data, and builds (a host's too). */
const EXCLUDE_TOP = new Set(['node_modules', '.siteorigin', '.svelte-kit', 'build', '.vercel', '.netlify', '.git', '.DS_Store']);

/**
 * Whether a top-level name is one never copied with the source. The editor's own data (history, which holds every
 * version of the brief) by any spelling: on a case-insensitive disk, `.SiteOrigin` is the same folder.
 */
const excludedTop = (name: string | null) => name !== null && (EXCLUDE_TOP.has(name) || name.toLowerCase() === '.siteorigin');

/**
 * Copy the project's source from `src` to `dest`. The project brief (#518) and to-do list (#1927) are private to the
 * project and are left out unless `keepPrivate` says the copy is the project itself (Duplicate project): an editable
 * export carries them only as writeExportedNotes writes them, when its author asked (#2194). The handover note (#2406)
 * is no part of the website: it goes only into a copy that is the project (`keepPrivate`) or one handed to someone to
 * edit (`handover`: an editable project export). External sources' settings (#676) are never copied: a copy that keeps them writes the project's own (writeExportedSources).
 */
export async function copyProjectSource(src: string, dest: string, opts: { keepPrivate?: boolean; handover?: boolean } = {}) {
  // An entry's own type says whether it is a link, which is never copied, so nothing is looked at twice.
  await copyTree(src, dest, (p, e) => {
    if (e.isSymbolicLink() || !sourcePathKept(src, p)) return false;
    // A folder is never the brief or the list, whatever its name.
    if (!opts.keepPrivate && !e.isDirectory() && isPrivateProjectFile(src, p)) return false;
    // An editable export takes the note itself, never a stale copy of it left beside it.
    if (!opts.keepPrivate && !e.isDirectory() && isHandoverNote(src, p) && !(opts.handover && isCanonicalHandoverNote(src, p)))
      return false;
    // So does the WordPress migration record (#5770), which is the project's and never the website's.
    if (!opts.keepPrivate && !e.isDirectory() && isMigrationRecord(src, p) && !(opts.handover && isCanonicalMigrationRecord(src, p)))
      return false;
    // Sources' settings are written from the project's own (writeExportedSources), never copied as the folder has them.
    return !isSourcesFolder(src, p);
  });
}

/**
 * Say in the handover note of the exported project at `dest` where the site is published (#2655): the note copied
 * there kept as it is, or a note of nothing else when the project had none. Nothing changes without `published`.
 */
export async function writeHandoverPublication(dest: string, published: HandoverPublication | null): Promise<void> {
  const file = join(dest, HANDOVER_FILE);
  const text = await readIfExists(file);
  let doc: Record<string, unknown> = { schemaVersion: SCHEMA_VERSION, note: '' };
  if (text !== null) {
    try {
      const parsed = JSON.parse(text) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) doc = parsed as Record<string, unknown>;
    } catch {
      // A note that is not JSON is the project's to repair: nothing is written over it.
      return;
    }
  }
  // What an imported note says is kept only as its own fields, so nothing else it carried is handed on again.
  const inherited = handoverPublicationOf(doc.published);
  const next = published ?? inherited;
  if (text === null && !next) return;
  const { published: _old, ...rest } = doc;
  void _old;
  if (text !== null && JSON.stringify(inherited) === JSON.stringify(next) && JSON.stringify(doc.published) === JSON.stringify(next)) return;
  await fs.mkdir(dirname(file), { recursive: true });
  // A copy keeps its source's mode, which may forbid writing it: replaced, not written over.
  await fs.rm(file, { force: true });
  await fs.writeFile(file, toJson({ ...rest, ...(next ? { published: next } : {}) }));
}

/** Where the handover note of the project at `dir` says the site is published, or null. */
async function readHandoverPublication(dir: string): Promise<HandoverPublication | null> {
  const text = await readIfExists(join(dir, HANDOVER_FILE));
  if (text === null) return null;
  try {
    return handoverPublicationOf((JSON.parse(text) as { published?: unknown } | null)?.published);
  } catch {
    return null;
  }
}

/**
 * Copy the folder `src` to `dest` (made, or merged into when it is there, as fs.cp does), taking the entries `kept`
 * allows (a folder it refuses is left out whole). Files are cloned where the disk can (a copy that shares blocks until
 * either is written) and copied otherwise, a few at a time: a fresh file with the original's mode either way, as fs.cp
 * makes. Folders get their originals' modes once their files are in. Anything else (a link) is copied as fs.cp copies
 * it with verbatimSymlinks, and fails as it does on what it cannot copy (a pipe).
 */
export async function copyTree(src: string, dest: string, kept: (p: string, e: EntryType) => boolean): Promise<void> {
  const dirs: string[] = [];
  const files: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(join(src, rel), { withFileTypes: true })) {
      const r = rel ? join(rel, e.name) : e.name;
      if (!kept(join(src, r), e)) continue;
      if (e.isDirectory()) {
        dirs.push(r);
        await walk(r);
      } else files.push(r);
    }
  };
  await walk('');
  // Into a folder already there (a preview's copy), as fs.cp merges into one: only the folders made here take their
  // originals' modes.
  const made = new Set<string>();
  if ((await fs.mkdir(dest, { recursive: true })) !== undefined) made.add('');
  else await existingFolder(dest);
  for (const r of dirs) {
    const to = join(dest, r);
    if (
      await fs.mkdir(to).then(
        () => true,
        (e: NodeJS.ErrnoException) => (e.code === 'EEXIST' ? false : Promise.reject(e))
      )
    )
      made.add(r);
    else await existingFolder(to);
  }
  await inBatches(files, async (r) => {
    const [from, to] = [join(src, r), join(dest, r)];
    const st = await fs.lstat(from).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    // Gone since it was listed: as fs.cp's filter, which looks again, leaves it out.
    if (!st) return;
    // Each file or link copied is counted for the benchmark (export.filesCopied, scripts/perf/README.md).
    if (st.isFile()) return copyFresh(from, to).then(() => perf.count('export.filesCopied'));
    // Not the file it was listed as (or never one): judged again as it is now, and a folder copied entry by entry.
    if (!kept(from, st)) return;
    if (st.isDirectory()) return copyTree(from, to, kept);
    await fs.cp(from, to, { recursive: true, verbatimSymlinks: true });
    perf.count('export.filesCopied');
  });
  for (const r of [...dirs].reverse()) if (made.has(r)) await fs.chmod(join(dest, r), (await fs.stat(join(src, r))).mode);
  if (made.has('')) await fs.chmod(dest, (await fs.stat(src)).mode);
}

/** What copyTree's `kept` is told of an entry: its type, as listed or as it is when it is copied. */
export type EntryType = Pick<Dirent, 'isFile' | 'isDirectory' | 'isSymbolicLink'>;

/** A folder already at `path` that a copy merges into: a real folder, never a link that would lead the copy elsewhere. */
async function existingFolder(path: string) {
  if (!(await fs.lstat(path)).isDirectory()) throw Object.assign(new Error(`${path} is not a folder.`), { code: 'EEXIST' });
}

/** A copy of a file as a new file at `to` (cloned where the disk can), replacing one there rather than writing through it, as fs.cp does. */
export async function copyFresh(from: string, to: string) {
  await fs.copyFile(from, to, fsConstants.COPYFILE_FICLONE | fsConstants.COPYFILE_EXCL).catch(async (e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') throw e;
    await fs.unlink(to);
    await fs.copyFile(from, to, fsConstants.COPYFILE_FICLONE);
  });
}

/**
 * A file in `siteorigin/` named after the brief: the brief itself, or a copy an editor or a file manager left beside it
 * (`brief.json~`, `.brief.json.swp`, `.#brief.json`, `#brief.json#`, `brief.json.bak`, `brief (1).json`,
 * `Copy of brief.json`, `brief (conflicted copy).json`), which can hold notes the author has since taken out. A file
 * of the project's own (`client-brief.json`, `brief-data.json`) is not one. Without case: on a case-insensitive disk, another spelling
 * is the same file.
 */
const BRIEF_COPY_RE =
  /^siteorigin\/(?:[.#~$_]|copy (?:\(\d+\) )?of )*brief(?=[. (#~_\d]|-(?:\d|copy|backup|old))[^/]*\.json(?![a-z])[^/]*$/i;

/** Is `p` the project brief of the project in `root`, or a copy of it an editor left beside it? */
export function isProjectBrief(root: string, p: string): boolean {
  const rel = relative(root, p).split(sep).join('/');
  // A cloud drive's conflict copy named for a computer (`brief-MOUNTAIN-PC.json`, #6446) is one too, told by a capital.
  return BRIEF_COPY_RE.test(rel) || /[A-Z]/.test(/^siteorigin\/brief-([a-z0-9][a-z0-9-]*)\.json$/i.exec(rel)?.[1] ?? '');
}

/**
 * The project's to-do list (#1927), or a copy an editor or a file manager left beside it, however it named it
 * (`tasks.json~`, `.tasks.json.swp`, `#tasks.json#`, `tasks (1).json`, `tasks - Copy.json`, `Copy of tasks.json`): a
 * JSON file at the top of `siteorigin/` named for tasks, as the starter's .gitignore leaves out. The documents of the
 * site there are named otherwise, and a folder is never one. Without case: on a case-insensitive disk, another
 * spelling is the same file.
 */
const TASKS_COPY_RE = /^siteorigin\/[^/]*tasks[^/]*\.json[^/]*$/i;

/** Is `p` the to-do list of the project in `root`, or a copy of it left beside it? */
export function isProjectTasks(root: string, p: string): boolean {
  return TASKS_COPY_RE.test(relative(root, p).split(sep).join('/'));
}

/** Is `p` one of the files private to the project in `root`, which no export copies: its brief or to-do list, or a copy of either? */
export function isPrivateProjectFile(root: string, p: string): boolean {
  return isProjectBrief(root, p) || isProjectTasks(root, p);
}

/**
 * The brief and to-do list an editable export carries when its author asked for them (#2194), to hand the project on or
 * to back it up: only those asked for, exactly as the project holds them, written into a copy that left both out (copyProjectSource), so no
 * copy an editor left beside them ever goes out. Says what it wrote, for the export to say; null when the project holds
 * neither.
 */
export async function writeExportedNotes(dest: string, state: ProjectState, asked: ExportNotesChoice): Promise<string | null> {
  const notes = [
    { doc: asked.brief ? state.brief : undefined, file: BRIEF_FILE, name: 'project brief' },
    { doc: asked.tasks ? state.tasks : undefined, file: TASKS_FILE, name: 'to-do list' }
  ].filter((n) => !!n.doc);
  // Never through anything the copy already holds at that name.
  for (const n of notes) await fs.writeFile(join(dest, n.file), toJson(n.doc), { flag: 'wx' });
  if (!notes.length) return null;
  return `The ${notes.map((n) => n.name).join(' and ')} ${notes.length === 1 ? 'is' : 'are'} included: anyone with this copy can read ${notes.length === 1 ? 'it' : 'them'}.`;
}

/**
 * Is `p` the handover note (#2406) of the project in `root`, or a copy of it an editor or a file manager left beside it,
 * however it named it (`handover.json~`, `.handover.json.swp`, `Copy of handover.json`)? A JSON file at the top of
 * `siteorigin/` named for the note, as with the to-do list. Without case.
 */
export function isHandoverNote(root: string, p: string): boolean {
  return /^siteorigin\/[^/]*handover[^/]*\.json[^/]*$/i.test(relative(root, p).split(sep).join('/'));
}

/**
 * Is `p` the WordPress migration record (#5770) of the project in `root`, or a copy of it an editor or a file manager
 * left beside it (`wordpress-migration.json~`, `.wordpress-migration.json.swp`, `Copy of wordpress-migration.json`,
 * `wordpress-migration (1).json`)? Without case. A file of the author's own whose name only begins the same
 * (`wordpress-migration-settings.json`) is theirs.
 */
export function isMigrationRecord(root: string, p: string): boolean {
  return /^siteorigin\/[^/]*wordpress-migration(?: \(\d+\))?\.json[^/]*$/i.test(relative(root, p).split(sep).join('/'));
}

/**
 * Is `p` the migration record itself, spelled as the app writes it? Any other spelling is a copy, which no published
 * copy's documents replace, so it goes nowhere.
 */
function isCanonicalMigrationRecord(root: string, p: string): boolean {
  return relative(root, p).split(sep).join('/') === WORDPRESS_MIGRATION_FILE;
}

/** Is `p` the handover note itself, never a copy of it beside it? As the disk compares names. */
function isCanonicalHandoverNote(root: string, p: string): boolean {
  const rel = relative(root, p).split(sep).join('/');
  return process.platform === 'linux' ? rel === HANDOVER_FILE : rel.toLowerCase() === HANDOVER_FILE;
}

/** Is `p` the external sources' folder of the project in `root`, or inside it? Without case, as the disk may be. */
export function isSourcesFolder(root: string, p: string): boolean {
  return /^siteorigin\/sources(\/|$)/i.test(relative(root, p).split(sep).join('/'));
}

/**
 * The external sources' settings a copy of the project carries: exactly the ones the project holds, as it holds them.
 * A website build carries none: the site shows its entries, and never reads where they came from.
 */
export async function writeExportedSources(dest: string, state: ProjectState, opts: { keep: boolean }) {
  await fs.rm(join(dest, 'siteorigin', 'sources'), { recursive: true, force: true });
  if (!opts.keep) return;
  for (const id of Object.keys(state.sources ?? {}).sort()) {
    const doc = state.sources![id];
    const file = join(dest, sourceDocPath(id));
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, toJson(storedSourceDoc(doc)));
    if (typeof doc.converter?.code === 'string') await fs.writeFile(join(dest, converterDocPath(id)), doc.converter.code);
  }
}

/**
 * Why the external sources' settings in the project folder `dir` cannot go out as the project holds them, or null: one
 * on disk that the project does not hold as it is (an edit the app refused, or has not loaded yet), or the project's
 * own holding one of the user's secret `values` (a token pasted into a source's name). Copies an editor left beside
 * them never go out, so they are no reason.
 */
export async function exportedSourcesProblem(dir: string, state: ProjectState, values: readonly string[]): Promise<string | null> {
  const held = state.sources ?? {};
  const folders = await fs.readdir(join(dir, 'siteorigin', 'sources')).catch(() => [] as string[]);
  // The same document however it is laid out: an edit that only spaces it differently is the same settings.
  const same = (disk: string | null, mine: SourceDoc | undefined): boolean => {
    if (disk === null || mine === undefined) return disk === null && mine === undefined;
    try {
      return canonicalJson(JSON.parse(disk)) === canonicalJson(mine);
    } catch {
      return false;
    }
  };
  for (const d of new Set([...folders, ...Object.keys(held)])) {
    const mine = Object.hasOwn(held, d) ? held[d] : undefined;
    const disk = await readSettingsFile(join(dir, 'siteorigin', 'sources', d, 'source.json'));
    // Its converter too, exactly as the project holds it. A module beside settings that name none is no part of it,
    // and never goes out (the copy is written from the project's own).
    const code = mine?.converter ? await readSettingsFile(join(dir, 'siteorigin', 'sources', d, CONVERTER_FILE)) : null;
    const sameCode = code !== UNREADABLE && code === (mine?.converter?.code ?? null);
    if (disk !== UNREADABLE && same(disk, mine && storedSourceDoc(mine)) && !sameCode && isSourceId(d))
      return `${converterDocPath(d)} was changed outside SiteOrigin Studio. Open the project again to load it, or put it back, then export again.`;
    if (disk !== UNREADABLE && same(disk, mine && storedSourceDoc(mine)) && sameCode) continue;
    // Named only when it is a source's own name: a folder may be called anything, a credential included.
    return `${isSourceId(d) ? sourceDocPath(d) : 'An external source’s settings'} ${isSourceId(d) ? 'was' : 'were'} changed outside SiteOrigin Studio. Open the project again to load ${isSourceId(d) ? 'it' : 'them'}, or put ${isSourceId(d) ? 'it' : 'them'} back, then export again.`;
  }
  if (holdsSecretValue(JSON.stringify(held), values))
    return 'An external source’s settings hold one of your secrets. Take it out of the source’s settings, then export again.';
  return null;
}

/** Is `p` part of the project source in `root`: not tools, caches, builds, private files or links? */
export function inProjectSource(root: string, p: string): boolean {
  if (!relative(root, p)) return true;
  if (!sourcePathKept(root, p)) return false;
  try {
    return !lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Whether a path's parts are SvelteKit's generated environment modules with values in them (`…/generated/dev/env/config.js`). */
function inGeneratedEnv(parts: string[]): boolean {
  // Only what holds values: env/config.js, env/service-worker.js (the public ones, #3041) and env/private/, never anything
  // else a project keeps in such a folder.
  return parts.some(
    (part, i) =>
      part.toLowerCase() === 'generated' &&
      /^(dev|build)$/i.test(parts[i + 1] ?? '') &&
      parts[i + 2]?.toLowerCase() === 'env' &&
      ((/^(config|service-worker)\.js$/i.test(parts[i + 3] ?? '') && parts.length === i + 4) ||
        (parts[i + 3]?.toLowerCase() === 'private' && parts.length > i + 4))
  );
}

/**
 * The folder a cloud drive's bracketed copy of a folder copies (`.siteorigin` for `.siteorigin (1)` or `.siteorigin
 * (Someone's conflicted copy)`), or null when the name is no such copy.
 */
const bracketedCopyOf = (name: string): string | null => /^(.+) \([^()]+\)$/.exec(name)?.[1] ?? null;

/** Whether a path in `root` is part of its source by its name alone (inProjectSource, without looking at what it is). */
export function sourcePathKept(root: string, p: string): boolean {
  const rel = relative(root, p);
  if (!rel) return true;
  const top = rel.split(sep)[0];
  // Nor a cloud drive's conflict copy of one (`node_modules 2`, `.siteorigin 3`, #3438, `.siteorigin (1)`), which nothing
  // uses: a copy of `.siteorigin` holds contributors' unapproved submissions (#4329) among the editor's own data.
  if (excludedTop(top) || excludedTop(conflictCopyOf(top)) || excludedTop(bracketedCopyOf(top)) || /\.tmp$/.test(p)) return false;
  // The mark of a project handed over (#2405) is for the folder it is in: each editable export writes its own.
  if (rel.toLowerCase() === HANDOVER_MARKER) return false;
  // So is the sample content its author reviewed (#6374), until an opening takes it in.
  if (rel.split(sep).join('/').toLowerCase() === SAMPLE_REVIEWS_FILE) return false;
  // Wrangler's local state (#1126), beside any Worker or Pages Function in the project: its local databases and
  // bundles hold what `.dev.vars` gave them.
  if (rel.split(sep).some((part) => [part, conflictCopyOf(part)].some((name) => name?.toLowerCase() === '.wrangler'))) return false;
  // The modules SvelteKit writes the endpoints' environment into as it reads .env (#1481), in its output folder however
  // a project names it: `<outDir>/generated/<dev|build>/env/`, which it writes again whenever it runs.
  if (inGeneratedEnv(rel.split(sep))) return false;
  return !isPrivateFileName(basename(p));
}

export { publishedGalleryFiles };

/** Project files (static/assets/…) of every asset record in the library and its responsive variants, used or not. */
export function libraryAssetFiles(state: ProjectState): Set<string> {
  const out = new Set<string>();
  for (const a of Object.values(state.assets.assets)) {
    out.add(a.file);
    for (const v of a.variants ?? []) out.add(v.file);
  }
  return out;
}

/**
 * The staged files that are `kept` (publishedGalleryFiles): each by its very path, or, where the copy has no file of
 * that spelling, the ones a disk that ignores case reads as it (`Photo-…` for the record's `photo-…`) that no other
 * record of `library` (libraryAssetFiles) spells so.
 */
function keptFiles(kept: ReadonlySet<string>, files: readonly string[], library: ReadonlySet<string>): Set<string> {
  const exact = new Set(files);
  const out = new Set<string>();
  const wanted = new Set<string>();
  for (const f of kept) {
    if (exact.has(f)) out.add(f);
    else wanted.add(f.toLowerCase());
  }
  // Never a file that is another library record's own by its very spelling.
  for (const rel of files) if (wanted.has(rel.toLowerCase()) && !library.has(rel)) out.add(rel);
  return out;
}

/** The name the asset importer gives a file: a slug, eight hash characters and an optional width. */
const IMPORTED_ASSET = /^[^/]+-[0-9a-f]{8}(-\d+w)?\.[a-z0-9]+$/i;

/** The eight hash characters the importer names a file by, which an original shares with all its responsive copies. */
const importedToken = (name: string) => name.match(/-([a-f0-9]{8})(?:-\d+w)?\.[a-z0-9]+$/)?.[1] ?? name;

/**
 * Remove from a staged copy of the project (Duplicate project, #1378) the files the importer made that are there only
 * for the original's undo and saved versions, which the copy does not take: a document replaced with a new edition, a
 * deleted image. Built as a plain SvelteKit project, the copy would otherwise publish them at addresses the project has
 * retired. Every file an asset record lists stays, used or not (a cropped picture's source too): as the copied asset document lists it, and as the
 * project holds it. Any other file the importer made stays when something in the copy names it, hand-written or
 * generated, public or an authoring document, drafts included; the brief (the author's notes) and the asset document
 * (whose original names are files on the author's computer) never keep one. A picture or font is named by its eight
 * hash characters, as the session finds it (an address built from its parts holds them), and stays too while a library
 * file shares them; a document by its whole name. A document counts as the importer's only while its bytes still have
 * the hash its name gives, so an owner's dated file (`rates-20240131.pdf`) is never taken for one. Anything that can't
 * be read for what it names leaves every file in place. Read from the copy, so it decides by exactly what was copied.
 * Returns the files it removed; one that can't be removed fails the copy, which would otherwise publish it.
 *
 * An export (#1391) passes `authoring: false`, once its drafts are left out of the generated files: there only what the
 * published site is built from names a file (the source, public files, project files and the sources' settings), never
 * the authoring documents, which carry the drafts, so a file only a draft names stays behind as it did before.
 *
 * There a file whose address a redirect takes (#6466) never stays, whatever names it: the redirect answers in its
 * place, and its own rules name it. `live` is the website the copy is built as, the published site by default.
 */
export async function leaveOutRetiredAssets(
  copy: string,
  state: ProjectState,
  opts: { authoring?: boolean; live?: ProjectState } = {}
): Promise<string[]> {
  const library = libraryAssetFiles(state);
  // A cropped or turned picture's source (#1932) is the project's to go back to, wherever it is copied; the copies made
  // of it before it was edited are no one's, so it keeps none of them (its eight hash characters keep nothing).
  const sources = new Set<string>();
  for (const a of Object.values(state.assets.assets)) if (typeof a.edit?.source?.file === 'string') sources.add(a.edit.source.file);
  try {
    const text = await fs
      .readFile(join(copy, 'siteorigin', 'assets.json'), 'utf8')
      .catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : Promise.reject(e)));
    const doc =
      text === null
        ? null
        : (JSON.parse(text) as {
            assets?: Record<
              string,
              { file?: unknown; variants?: Array<{ file?: unknown }>; edit?: { source?: { file?: unknown } } } | null
            >;
          } | null);
    for (const a of Object.values(doc?.assets ?? {})) {
      for (const f of [a?.file, ...(Array.isArray(a?.variants) ? a.variants.map((v) => v?.file) : [])])
        if (typeof f === 'string') library.add(f);
      if (typeof a?.edit?.source?.file === 'string') sources.add(a.edit.source.file);
    }
  } catch {
    return [];
  }
  // Without case, as the disk may read paths: a record of `static/Assets/…` keeps its file wherever the folder is.
  const listed = new Set([...library, ...sources].map((f) => f.toLowerCase()));
  const shared = new Set(
    [...library]
      .map((f) => f.toLowerCase())
      .filter((f) => /^static\/assets\/[^/]+$/.test(f) && IMPORTED_MEDIA_FILE.test(basename(f)))
      .map((f) => importedToken(basename(f)))
  );
  const dir = join(copy, 'static', 'assets');
  const st = await fs.stat(dir).catch(() => null);
  if (!st?.isDirectory()) return [];
  // The copy's folders have their originals' modes: one this app, the copy's owner, could not read, write in or look
  // into is opened while it is weighed, and closed again. Windows reports no such bits for a folder, nor needs them.
  const mode = st.mode & 0o7777;
  const closed = process.platform !== 'win32' && (mode & 0o700) !== 0o700;
  if (
    closed &&
    !(await fs.chmod(dir, mode | 0o700).then(
      () => true,
      () => false
    ))
  )
    return [];
  try {
    const authoring = opts.authoring ?? true;
    // Found as the export's check for a file at an old address finds one, then without case, as the folder may be spelled.
    const redirected = new Set<string>();
    for (const { from } of authoring ? [] : liveRedirects(opts.live ?? publishedState(state)))
      if (fileAtAddress([join(copy, 'static')], from)) redirected.add(`static${from}`.toLowerCase());
    return await leaveOutRetired(copy, dir, listed, shared, redirected, authoring);
  } finally {
    // Left open only to its owner, if at all: what the pass found, or why it failed, is what matters.
    if (closed) await fs.chmod(dir, mode).catch(() => undefined);
  }
}

/**
 * The project file as the retired-asset scan reads it (#6461): without the marks of what its starter made (its pages,
 * parts and whole site, and the hash of each sample picture it gave), which are hashes, never files, and would keep
 * a removed sample photo for the eight characters its name shares with its own hash. The rest of the file still counts;
 * one that can't be read as a project file is read as it is, so it keeps whatever it names.
 */
function withoutStarterMarks(text: string): string {
  try {
    const doc = JSON.parse(text) as unknown;
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return text;
    const { starterPages: _pages, starterParts: _parts, starterSite: _site, ...rest } = doc as Record<string, unknown>;
    return JSON.stringify(rest);
  } catch {
    return text;
  }
}

/**
 * leaveOutRetiredAssets, once the copy's static/assets/ can be read: `listed` and `shared` are its library's files and
 * their hash characters, `redirected` the files (lowercased) whose addresses the website sends on, and `authoring` whether the authoring
 * documents count.
 */
async function leaveOutRetired(
  copy: string,
  dir: string,
  listed: Set<string>,
  shared: Set<string>,
  redirected: ReadonlySet<string>,
  authoring: boolean
): Promise<string[]> {
  const media = new Map<string, string>();
  const documents = new Set<string>();
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const rel = `static/assets/${e.name}`;
    if (!e.isFile() || listed.has(rel.toLowerCase())) continue;
    if (IMPORTED_MEDIA_FILE.test(e.name)) {
      if (!shared.has(importedToken(e.name))) media.set(rel, importedToken(e.name));
    } else if (IMPORTED_WHOLE_FILE.test(e.name)) {
      const read = await hashFileAt(join(copy, rel), () => undefined);
      if (typeof read === 'object' && read.hash.startsWith(importedToken(e.name))) documents.add(rel);
    }
  }
  if (!media.size && !documents.size) return [];
  const tokens = new Set(media.values());
  const found = new Set<string>();
  const named = new NameMatcher([...documents].map((rel) => basename(rel)));
  const candidates = [...media.keys(), ...documents];
  const kept = (rel: string) =>
    !redirected.has(rel.toLowerCase()) && (media.has(rel) ? found.has(media.get(rel)!) : named.whole(basename(rel)));
  // What the copy carries, read as text: the files the website build reads, stylesheets and transforms it may be built
  // from, and files with no extension (`_redirects`).
  const searched = (name: string) => TEXT_FILE.test(name) || /\.(s[ac]ss|less|styl|xslt?)$/i.test(name) || !/.\.[^.]+$/.test(name);
  let unreadable = false;
  let done = false;
  const look = async (rel: string) => {
    const raw = await fs.readFile(join(copy, rel), 'utf8').catch(() => null);
    if (raw === null) return void (unreadable = true);
    const text = rel === 'siteorigin.project.json' ? withoutStarterMarks(raw) : raw;
    for (const t of tokens) if (!found.has(t) && text.includes(t)) found.add(t);
    named.scan(text);
    done = candidates.every(kept);
  };
  const walk = async (rel: string): Promise<void> => {
    for (const e of await fs.readdir(join(copy, rel), { withFileTypes: true })) {
      if (unreadable || done) return;
      const child = rel ? `${rel}/${e.name}` : e.name;
      // Without the authoring documents, by any spelling of their folder, the sources' settings still count: the
      // website's build runs their converters.
      if (!authoring && rel.toLowerCase() === 'siteorigin' && e.name.toLowerCase() !== 'sources') continue;
      if (e.isDirectory()) await walk(child);
      else if (
        e.isFile() &&
        searched(e.name) &&
        !media.has(child) &&
        !documents.has(child) &&
        child !== 'siteorigin/assets.json' &&
        !isPrivateProjectFile(copy, join(copy, child))
      )
        await look(child);
    }
  };
  await walk('').catch(() => (unreadable = true));
  // A file that stays is read in turn for the files it names (a catalogue a page fetches, listing downloads), and so
  // on through what those name, until no more stay.
  const read = new Set<string>();
  for (let more = true; more && !unreadable && !done;) {
    more = false;
    for (const rel of candidates)
      if (!read.has(rel) && kept(rel) && searched(basename(rel))) {
        read.add(rel);
        await look(rel);
        more = true;
      }
  }
  if (unreadable) return [];
  const gone = candidates.filter((rel) => !kept(rel));
  for (const rel of gone) {
    // A read-only file can't be removed on Windows, nor one a virus scanner holds for a moment. One that won't go
    // fails the copy, which would otherwise publish it.
    if (process.platform === 'win32') await fs.chmod(join(copy, rel), 0o666).catch(() => undefined);
    await fs.rm(join(copy, rel), { maxRetries: 5, retryDelay: 100 });
  }
  return gone;
}

export { NameMatcher, namesFile, namesIn, namesWholeFile };

/** Files the website build reads as text, searched for the asset file names they use. */
const TEXT_FILE = /\.(svelte|svx|[cm]?[jt]sx?|css|s[ac]ss|less|styl|html?|json|webmanifest|xml|txt|svg|mdx?|csv|tsv|ya?ml|toml)$/i;

/**
 * Remove the library files the public website does not use from a staged copy of the project, before it is
 * built. A file in static/assets/ that belongs to an asset record, or is named like an imported file, ships
 * only when something the build reads (src/ and static/) names it: generated pages (images and their srcset
 * variants, the favicon, social images), the @font-face rules, code components, hand-written source and other
 * public files. The authoring documents list the whole library, and the README is not part of the site, so
 * neither counts. Returns the asset records none of whose files ship, so the export can say what it left out.
 */
/**
 * A staged project's files, which of them are library files (those the website ships only when it names them), and
 * the files of components only drafts place: the published pages never import those, so a picture only they name
 * stays out of the website with the drafts.
 */
async function websiteFiles(
  project: string,
  state: ProjectState
): Promise<{
  files: string[];
  candidate: (rel: string) => boolean;
  draftOnly: Set<string>;
  browse: ReadonlySet<string>;
  code: ReadonlySet<string>;
  icons: ReadonlyMap<string, string>;
}> {
  const library = libraryAssetFiles(state);
  const files = (await listFiles(project)).map((f) => f.split(sep).join('/'));
  return {
    files,
    browse: browseIndexes(state),
    code: codeFiles(state),
    icons: svgIconFiles(state),
    draftOnly: new Set(draftOnlyComponents(state).map(defFile)),
    candidate: (rel: string) =>
      rel.startsWith('static/assets/') && (library.has(rel) || IMPORTED_ASSET.test(rel.slice('static/assets/'.length)))
  };
}

/** The generated index of the pages Site search finds: the words pages show, which never load a file. */
const SEARCH_INDEX = `${RUNTIME_DIR}/${SEARCH_INDEX_FILE}`;

/** The browse index of each collection whose index the website browses (generator/collection-browse.ts). */
const browseIndexes = (state: ProjectState): ReadonlySet<string> =>
  new Set(browsingCollections(state).map((id) => `${RUNTIME_DIR}/${browseIndexFile(id)}`));

/**
 * A generated file without the declarations of what its browsed listings' controls read (generator/index.ts
 * browsedRows): the words and values of entries, which name no file and import nothing. The rows the listings show
 * stay, as the rest of the file does, and so does a declaration of that name whose value is anything else (code of
 * the author's).
 */
const BROWSE_DATA_LINE = new RegExp(`^\\t${BROWSE_DATA_PREFIX}\\d+ = (.*);$`, 'gm');
/** Whether a declaration's value reads as the generator writes what a listing's controls read: rows of words and values. */
const isBrowseData = (json: string): boolean => {
  try {
    const rows: unknown = JSON.parse(json);
    const fits = (r: unknown) => {
      const row = r as { id?: unknown; i?: unknown; text?: unknown; values?: unknown } | null;
      return (
        !!row &&
        typeof row === 'object' &&
        typeof row.id === 'string' &&
        typeof row.i === 'number' &&
        (row.text === undefined || typeof row.text === 'string') &&
        !!row.values &&
        typeof row.values === 'object' &&
        !Array.isArray(row.values) &&
        Object.keys(row).every((k) => k === 'id' || k === 'i' || k === 'text' || k === 'values')
      );
    };
    return Array.isArray(rows) && rows.every(fits);
  } catch {
    return false;
  }
};
/**
 * Only in a file the generator writes (a page, the layout, an entry's or archive page with its note; a design's file
 * in the generated folder), never in a code component's: code of the author's keeps every line.
 */
const GENERATED_NOTE = '<!-- Generated by SiteOrigin Studio';
const withoutBrowseData = (rel: string, text: string, code: ReadonlySet<string>): string =>
  !code.has(rel) && (text.startsWith(GENERATED_NOTE) || rel.startsWith(`${GENERATED_DIR}/`)) && text.includes(BROWSE_DATA_PREFIX)
    ? text.replace(BROWSE_DATA_LINE, (line, json: string) => (isBrowseData(json) ? '' : line))
    : text;

/** The files of the project's code components, read whole whatever they hold (a design's file converted to code keeps its note). */
const codeFiles = (state: ProjectState): ReadonlySet<string> =>
  new Set(Object.values(state.components).flatMap((d) => (d.kind === 'code' ? [defFile(d)] : [])));

/** The icon module the generator writes, whose list of library SVGs (#2112) is every one anything may show as an icon. */
const ICONS_MODULE = `${RUNTIME_DIR}/icons.js`;
/** A library SVG named as an icon: `asset:<id>` as a whole string, in any quotes (prose that mentions one names nothing). */
const SVG_ICON = /(["'`])asset:([A-Za-z0-9][A-Za-z0-9_-]{0,60})\1/g;

/**
 * A file's text as it names library SVGs shown as icons (#2112): the icon module's list of them names none of their
 * files (it lists every SVG any component may show, a draft's too), and a file that shows one as `asset:<id>` names
 * its file, so the SVG ships with whatever page or component the website reaches that shows it.
 */
function withSvgIconNames(text: string, rel: string, icons: ReadonlyMap<string, string>): string {
  const own = rel === ICONS_MODULE ? text.replace(/export const ASSET_ICONS = [\s\S]*$/, '') : text;
  if (!icons.size || !own.includes('asset:')) return own;
  const files = new Set<string>();
  for (const m of own.matchAll(SVG_ICON)) {
    const file = icons.get(m[2]);
    if (file) files.add(file);
  }
  return files.size ? `${own}\n${[...files].join('\n')}` : own;
}

/** The file name of each library SVG fit to be an icon, by its ID (see withSvgIconNames). */
const svgIconFiles = (state: ProjectState): ReadonlyMap<string, string> =>
  new Map(Object.values(state.assets.assets).flatMap((a) => (isSvgIconAsset(a) ? [[a.id, basename(a.file)] as const] : [])));

/**
 * What of a generated file names the files it loads, for finding the library files the website uses: all of it
 * (but what its browsed listings' controls read), nothing of the search index, and of a collection's browse index
 * only what its entries show (the pictures of its cards, or every row of an index's own design), never the words and
 * values of its entries (a sorted text field may hold any file's name). A browse index that does not read as the
 * generator writes it (edited by hand) counts whole, so nothing it may name is left out.
 */
function namingText(
  rel: string,
  text: string,
  browse: ReadonlySet<string>,
  code: ReadonlySet<string>,
  icons: ReadonlyMap<string, string> = new Map()
): string {
  if (rel === SEARCH_INDEX) return '';
  if (!browse.has(rel)) return withSvgIconNames(withoutBrowseData(rel, text, code), rel, icons);
  try {
    const rows: unknown = JSON.parse(text.slice(text.indexOf('['), text.lastIndexOf(']') + 1));
    if (!Array.isArray(rows)) return withSvgIconNames(text, rel, icons);
    const out: string[] = [];
    const take = (v: unknown) => typeof v === 'string' && out.push(v);
    for (const row of rows) {
      // An index's own design lists each entry as its loops' rows, which name what the page would.
      const loops = (row as { loops?: unknown } | null)?.loops;
      if (loops !== undefined) out.push(JSON.stringify(loops));
      const image = (row as { image?: { src?: unknown; srcset?: unknown; sources?: unknown } } | null)?.image;
      if (!image || typeof image !== 'object') continue;
      take(image.src);
      take(image.srcset);
      if (Array.isArray(image.sources)) for (const s of image.sources) take((s as { srcset?: unknown } | null)?.srcset);
    }
    return withSvgIconNames(out.join('\n'), rel, icons);
  } catch {
    return withSvgIconNames(text, rel, icons);
  }
}

/**
 * Which of `names` everything the website build reads as text names, apart from library files: `file` as namesFile
 * finds a name, `whole` as namesWholeFile does. A draft-only component counts once anything else the website reads
 * names its file (a code component importing it), and so on through what that one names. The search index is left
 * out: a page that mentions a file's name in its text does not use that file. Each file is read and searched on its
 * own, as it comes, so only one file's text is held at a time beside those of the draft-only components (#1044). A
 * name is found within one file: one with a line break in it is no longer found from the end of one file and the
 * start of the next, as a search of them all joined by line breaks would; any other is found exactly as that would.
 * With `unreached`, the texts of the draft-only components' files nothing the website reads names are put there.
 */
async function websiteNames(
  project: string,
  {
    files,
    candidate,
    draftOnly,
    browse,
    code,
    icons
  }: {
    files: string[];
    candidate: (rel: string) => boolean;
    draftOnly: Set<string>;
    browse: ReadonlySet<string>;
    code: ReadonlySet<string>;
    icons: ReadonlyMap<string, string>;
  },
  names: Iterable<string>,
  unreached?: string[]
): Promise<NameMatcher> {
  const matcher = new NameMatcher([...names, ...[...draftOnly].map((rel) => basename(rel))]);
  const held = new Map<string, string>();
  for (const rel of files) {
    if (!/^(src|static)\//.test(rel) || candidate(rel) || !TEXT_FILE.test(rel) || rel === SEARCH_INDEX) continue;
    const text = namingText(rel, await readExportFile(join(project, rel), 'utf8'), browse, code, icons);
    if (draftOnly.has(rel)) held.set(rel, text);
    else matcher.scan(text);
  }
  for (let found = true; found && held.size;) {
    found = false;
    for (const [rel, text] of held)
      if (matcher.file(basename(rel))) {
        matcher.scan(text);
        held.delete(rel);
        found = true;
      }
  }
  unreached?.push(...held.values());
  return matcher;
}

/** An import of a module, static or dynamic, and the path it names: `from './x.svelte'`, `import('./x.svelte')`, `import './x.css'`. */
const IMPORT_SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(?\s*)(['"])([^'"\n]+)\1/g;
/** What a module's source says without running: an HTML comment, a block comment, a line that is a comment. */
const COMMENT = /<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^[ \t]*\/\/.*$/gm;

/**
 * The paths a module's source imports, static or dynamic, each without the query or hash Vite reads (`./x.svelte?raw`
 * is `./x.svelte`; the `#` that starts `#lib/x.svelte` is part of its name). An import in a comment is none.
 */
export function importSpecifiers(text: string, opts: { runtime?: boolean } = {}): string[] {
  const code = text.replace(COMMENT, '');
  // With `runtime`, a type-only import (erased once compiled) loads nothing.
  const loaded = opts.runtime ? code.replace(/\b(?:import|export)\s+type\b[^;'"]*?\bfrom\s*(['"])[^'"\n]+\1/g, '') : code;
  return [...loaded.matchAll(IMPORT_SPECIFIER)].map((m) => m[2].replace(/(?!^)[?#].*$/, ''));
}

/**
 * The components (by ID) the published website never imports (#1154): installed but placed on no published page,
 * layout or component in use, nor imported by code, such as one made from a draft since deleted. Followed through the
 * imports the website's source makes: from every file under src/ that is no component's file (the pages, the layout,
 * the hooks, hand-written source), each component file one of them imports is taken in, with its declared dependencies
 * and the design converted code was made from, and what it imports in turn, until nothing new is imported. Only an
 * import counts, so a comment or a word that mentions a component's file keeps nothing. A component with no file in
 * the copy is imported by nothing. `placed` are taken in too, with what they import: the components a publication keeps
 * for its scheduled entries (#5510), which no page imports yet.
 */
export async function unusedComponents(project: string, state: ProjectState, placed: Iterable<string> = []): Promise<string[]> {
  const forms = webMcpOn(state.site);
  const owner = new Map<string, string>();
  for (const def of Object.values(state.components)) {
    owner.set(defFile(def), def.id);
    if (forms && def.kind === 'code' && declaresFormTool(def)) owner.set(webMcpFormFile(def), def.id);
  }
  const byName = new Map<string, string[]>();
  for (const rel of owner.keys()) byName.set(basename(rel), [...(byName.get(basename(rel)) ?? []), rel]);
  const used = new Set<string>();
  const texts = new Map<string, string>();
  const pending: string[] = [];
  const take = (id: string) => {
    if (used.has(id) || !Object.hasOwn(state.components, id)) return;
    used.add(id);
    const def = state.components[id];
    for (const [rel, who] of owner) if (who === id && texts.has(rel)) pending.push(texts.get(rel)!);
    for (const dep of def.kind === 'code' ? [...(def.dependencies ?? []), ...(def.generatedFrom ? [def.generatedFrom] : [])] : [])
      take(dep);
  };
  const seeds: string[] = [];
  // The search and browse indexes import nothing: their entries' words may read like an import, and are none.
  const browse = browseIndexes(state);
  const code = codeFiles(state);
  for (const rel of (await listFiles(join(project, 'src'))).map((f) => `src/${f.split(sep).join('/')}`)) {
    if (!TEXT_FILE.test(rel) || rel === SEARCH_INDEX || browse.has(rel)) continue;
    const text = withoutBrowseData(rel, await readExportFile(join(project, rel), 'utf8'), code);
    if (owner.has(rel)) texts.set(rel, text);
    else seeds.push(text);
  }
  pending.push(...seeds);
  for (const id of placed) take(id);
  while (pending.length) {
    const text = pending.pop()!;
    for (const spec of importSpecifiers(text)) for (const rel of byName.get(basename(spec)) ?? []) take(owner.get(rel)!);
  }
  return Object.keys(state.components)
    .filter((id) => !used.has(id))
    .sort();
}

/**
 * Whether `named` found the project file `rel`: a document, a video or a recording by its whole name, so
 * `offer-1a2b3c4d.doc` is not named by `offer-1a2b3c4d.docx`.
 */
const namesAsset = (named: NameMatcher, rel: string) =>
  (documentFormat(rel) || videoFormat(rel) || audioFormat(rel) ? named.whole : named.file)(basename(rel));

/**
 * Remove the library files in static/assets/ of a staged copy that the website does not name, and say which records
 * lost every file. `keep` names files that stay all the same (a published-only editable project's records its
 * documents still name, #2140).
 */
export async function pruneWebsiteAssets(project: string, state: ProjectState, keep?: ReadonlySet<string>): Promise<AssetRecord[]> {
  const { candidates, used } = await websiteUse(project, state);
  if (!candidates.length) return [];
  const shipped = new Set<string>();
  const removed = new Set<string>();
  for (const rel of candidates) {
    if (used.has(rel) || keep?.has(rel)) shipped.add(rel);
    else {
      await fs.rm(join(project, rel));
      removed.add(rel);
    }
  }
  return Object.values(state.assets.assets).filter((a) => {
    const own = [a.file, ...(a.variants ?? []).map((v) => v.file)];
    return own.some((f) => removed.has(f)) && !own.some((f) => shipped.has(f));
  });
}

/**
 * The files in static/ of the staged copy `project` that pruneWebsiteAssets could take away (`candidates`), and those
 * of them the website of `state` uses (`used`): named by its files, or a published gallery's.
 */
export async function websiteUse(project: string, state: ProjectState): Promise<{ candidates: string[]; used: Set<string> }> {
  const site = await websiteFiles(project, state);
  const candidates = site.files.filter(site.candidate);
  if (!candidates.length) return { candidates, used: new Set() };
  const named = await websiteNames(
    project,
    site,
    candidates.map((rel) => basename(rel))
  );
  const photos = keptFiles(publishedGalleryFiles(state), candidates, libraryAssetFiles(state));
  return { candidates, used: new Set(candidates.filter((rel) => namesAsset(named, rel) || photos.has(rel))) };
}

/** The files of the library images the author directory shows as portraits (#4325): each one's original and its copies. */
export function portraitFiles(state: ProjectState): Set<string> {
  const out = new Set<string>();
  for (const id of authorAvatarIds(state)) {
    const a = Object.hasOwn(state.assets.assets, id) ? state.assets.assets[id] : undefined;
    // Whatever its kind: a record the directory names ships (libraryAsShipped), so its file does too. One that is no
    // picture (a hand edit) is Project health's to report.
    if (a) for (const f of [a.file, ...(a.variants ?? []).map((v) => v.file)]) out.add(f);
  }
  return out;
}

/**
 * The files in static/assets/ of a staged editable project that only its drafts use (#1450), for holdDraftAssets to
 * keep out of the handoff's own build, which serves static/ as it is. The copy's generated files are the published
 * site's (leaveOutDrafts), and `drafts` is the text the drafts add to them, as leaveOutDrafts gave it. A file the
 * website names (as pruneWebsiteAssets finds one) is never held. Of the rest, an asset record any of whose files the
 * drafts name, in that text or in a file of a component only drafts place that the website never reaches, is held
 * whole: its original and every copy, so a draft's photo goes with whichever copies its page shows; so is one the
 * drafts use by its ID where the published pages and entries do not, whether or not they show it. A cropped or turned
 * picture's source (#1932) goes with it, unless the website names it. Only records' own files are held, as only those
 * does an opening put back (restoreDraftAssets). Files nothing names stay, as the editable project keeps its whole
 * library.
 */
export async function draftOnlyAssetFiles(project: string, state: ProjectState, drafts: ReadonlyMap<string, string>): Promise<string[]> {
  // The portrait of an author no published entry credits is no more the website's than a draft's picture (#4327).
  const live = creditedAuthorsOnly(publishedState(state));
  if (live === state) return [];
  const site = await websiteFiles(project, state);
  const candidates = site.files.filter(site.candidate);
  if (!candidates.length) return [];
  const unreached: string[] = [];
  const shipped = await websiteNames(
    project,
    site,
    candidates.map((rel) => basename(rel)),
    unreached
  );
  // A published entry's gallery photo is the website's whether or not a page shows it (pruneWebsiteAssets), and so is
  // the portrait of an author a published entry credits, though a draft names its file or a record no published entry
  // needs shares it (#4327).
  const photos = keptFiles(new Set([...publishedGalleryFiles(state), ...portraitFiles(live)]), candidates, libraryAssetFiles(state));
  const unshipped = new Set(candidates.filter((rel) => !namesAsset(shipped, rel) && !photos.has(rel)));
  if (!unshipped.size) return [];
  const used = new NameMatcher([...unshipped].map((rel) => basename(rel)));
  for (const [path, text] of drafts)
    if (/^(src|static)\//.test(path) && TEXT_FILE.test(path) && path !== SEARCH_INDEX)
      used.scan(namingText(path, text, site.browse, site.code, site.icons));
  for (const text of unreached) used.scan(text);
  const held = new Set([...unshipped].filter((rel) => namesAsset(used, rel)));
  // And a record the drafts use by its ID where the published site does not, whether or not they show it (a document
  // in an entry's field its layout leaves out).
  // The site's sample shop (#5045) is the editor's, never the website's: a picture only it and a draft show is a draft's.
  const published = assetUsages(withoutShopSamples(live));
  const drafted = new Set(Object.entries(assetUsages(state)).flatMap(([id, n]) => (n > 0 && !(published[id] > 0) ? [id] : [])));
  // A record's files as the copy has them: by their very paths, or else as a disk that ignores case reads them
  // (`Photo-…` for the record's `photo-…`). Only these are held, since only these does an opening put back.
  const spelled = new Map<string, string[]>();
  for (const rel of unshipped) spelled.set(rel.toLowerCase(), [...(spelled.get(rel.toLowerCase()) ?? []), rel]);
  const exact = new Set(candidates);
  const library = new Set<string>();
  for (const a of Object.values(state.assets.assets)) {
    const own = [a.file, ...(a.variants ?? []).map((v) => v.file), a.edit?.source?.file].flatMap((f) =>
      typeof f !== 'string' ? [] : exact.has(f) ? (unshipped.has(f) ? [f] : []) : (spelled.get(f.toLowerCase()) ?? [])
    );
    for (const f of own) library.add(f);
    if (drafted.has(a.id) || own.some((f) => held.has(f))) for (const f of own) held.add(f);
  }
  return candidates.filter((rel) => held.has(rel) && library.has(rel));
}

/**
 * The sources of cropped or turned pictures (#1932) in a staged editable project, for holdDraftAssets to keep out of
 * the handoff's own build, which serves static/ as it is: the picture as it was before its crop is the project's to go
 * back to, never the website's. One the website names (as pruneWebsiteAssets finds it), or another record shows, stays.
 */
export async function editSourceFiles(project: string, state: ProjectState): Promise<string[]> {
  // Without case, as the disk may read paths: a source renamed only in case is still the source.
  const sources = new Set(
    Object.values(state.assets.assets).flatMap((a) => (typeof a.edit?.source?.file === 'string' ? [a.edit.source.file.toLowerCase()] : []))
  );
  if (!sources.size) return [];
  const shown = new Set([...libraryAssetFiles(state)].map((f) => f.toLowerCase()));
  const site = await websiteFiles(project, state);
  const candidates = site.files.filter((rel) => sources.has(rel.toLowerCase()) && !shown.has(rel.toLowerCase()));
  if (!candidates.length) return [];
  const named = await websiteNames(
    project,
    site,
    candidates.map((rel) => basename(rel))
  );
  return candidates.filter((rel) => !namesAsset(named, rel));
}

/** The export's note for an editable project whose cropped pictures' sources it kept out of its build (editSourceFiles), or null. */
export function heldEditSourcesNote(state: ProjectState, files: readonly string[]): string | null {
  if (!files.length) return null;
  const held = new Set(files.map((f) => f.toLowerCase()));
  const names = [
    ...new Set(
      Object.values(state.assets.assets).flatMap((a) =>
        a.edit && held.has(a.edit.source.file.toLowerCase()) ? [a.name.trim() || basename(a.file)] : []
      )
    )
  ].sort((a, b) => a.localeCompare(b));
  return `The originals of cropped or rotated images are kept in ${DRAFT_ASSETS_DIR}/ rather than static/assets/, so a build of the exported project leaves them out: ${listNames(names)}. Opening the project in SiteOrigin Studio puts them back.`;
}

/** The export's notes on cropped or turned pictures (#1932) whose sources are not in the staged editable project: they can't be cropped again or restored there. */
export async function missingEditSourceWarnings(project: string, state: ProjectState): Promise<string[]> {
  const out: string[] = [];
  for (const a of Object.values(state.assets.assets)) {
    const source = a.edit?.source;
    if (a.kind !== 'image' || typeof source?.file !== 'string' || !/^static\/assets\/[^/]+$/.test(source.file)) continue;
    const there = await fs.lstat(join(project, source.file)).then(
      (st) => st.isFile(),
      () => false
    );
    if (!there)
      out.push(
        `${a.name.trim() || basename(a.file)} is missing the original it was cropped or rotated from in the project folder, so the exported project can't crop it again or restore it. Locate the original in Crop and rotate, then export again.`
      );
  }
  return out;
}

/** The export's note for an editable project whose drafts' own files it kept out of its build (draftOnlyAssetFiles), or null. */
export function heldDraftAssetsNote(state: ProjectState, files: readonly string[]): string | null {
  if (!files.length) return null;
  const byFile = assetsByFile(state);
  const names = [...new Set(files.map((f) => byFile.get(f)?.name ?? basename(f)))].sort((a, b) => a.localeCompare(b));
  const { pages, entries } = projectDrafts(state);
  const { drafts, scheduled } = withheldEntries(entries);
  const users = !scheduled.length ? 'drafts' : pages || drafts.length ? 'drafts and scheduled entries' : 'scheduled entries';
  return `Files only ${users} use are kept in ${DRAFT_ASSETS_DIR}/ rather than static/assets/, so a build of the exported project leaves them out: ${listNames(names)}. Opening the project in SiteOrigin Studio puts them back.`;
}

export interface MissingInExport {
  asset: AssetRecord;
  missing: MissingAssetFiles;
  /** Something the build reads names a missing file, so the build would fail on it. */
  used: boolean;
}

/**
 * Library images, documents and fonts with files missing from a staged copy of the project, and whether the website
 * uses those files: generated pages, styles (a font's @font-face rule), code components or other public files name
 * one. The build would fail on a used one without saying which file it was, or (a font) pass and leave visitors a
 * fallback typeface, so the export stops first and names it.
 */
export async function missingWebsiteAssets(project: string, state: ProjectState): Promise<MissingInExport[]> {
  const missing = (await findMissingAssetFiles(project, state.assets.assets)).filter((m) => state.assets.assets[m.assetId]);
  if (!missing.length) return [];
  // A missing file the site names would fail the build. A missing original matters too when the site names only a
  // JPEG or PNG copy of it, since that copy's credits come from the original (a WebP or AVIF copy carries its own); a
  // missing copy the site does not name does not. An original that is there but damaged or changed (#6386) matters
  // when the site names any of the image's files: the author settles which picture it is before the site goes out.
  const credited = (f: unknown): f is string => typeof f === 'string' && /\.(jpg|png)$/.test(f);
  const asked = (m: MissingAssetFiles) => {
    const asset = state.assets.assets[m.assetId];
    return {
      direct: [...(originalUnusable(m) ? [asset.file] : []), ...m.variants],
      copies: (asset.variants ?? [])
        .map((v) => v.file as unknown)
        .filter((f): f is string => (m.originalProblem ? typeof f === 'string' : m.original && credited(f)))
    };
  };
  // Searched for exactly the names the answers below ask about, so a damaged record elsewhere in the library is no name.
  const found = await websiteNames(
    project,
    await websiteFiles(project, state),
    missing.flatMap((m) =>
      Object.values(asked(m))
        .flat()
        .map((f) => basename(f))
    )
  );
  // A published entry's gallery photo ships whether or not a page shows it, so its original being gone matters too; a
  // copy no page names does not.
  const photos = publishedGalleryFiles(state);
  return missing.map((m) => {
    const { direct, copies } = asked(m);
    // What is there but wrong is looked for as pruneWebsiteAssets looks for what ships.
    const named = (f: string) => (m.originalProblem ? found.file(basename(f)) : found.whole(basename(f)));
    return {
      asset: state.assets.assets[m.assetId],
      missing: m,
      used: direct.some(named) || copies.some(named) || (originalUnusable(m) && photos.has(state.assets.assets[m.assetId].file))
    };
  });
}

/** The export notes for library files with missing files that nothing on the site names, so the export went ahead. */
export function missingUnusedWarnings(missing: MissingInExport[]): string[] {
  return missing
    .filter((m) => !m.used)
    .map(
      ({ asset, missing: m }) =>
        `${libraryName(asset)} ${fileTrouble(asset, m)} in the project folder. No page or code names ${them(m)}, so the website was exported without ${them(m)}.`
    );
}

/** "it" for one missing file, "them" for more. */
const them = (m: MissingAssetFiles) => ((originalUnusable(m) ? 1 : 0) + m.variants.length > 1 ? 'them' : 'it');

/** What several library files are, together: "images", "fonts", "images and documents", "images, documents and fonts". */
function kindsOf(assets: AssetRecord[]): string {
  const plural = { image: 'images', document: 'documents', video: 'videos', audio: 'recordings', font: 'fonts' } as const;
  const kinds = (['image', 'document', 'video', 'audio', 'font'] as const)
    .filter((k) =>
      assets.some((a) => (a.kind === 'document' || a.kind === 'video' || a.kind === 'audio' || a.kind === 'font' ? a.kind : 'image') === k)
    )
    .map((k) => plural[k]);
  return kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}` : kinds[0];
}

/** Why a website export stopped for library files that are missing or damaged, and the files themselves for the details. */
export function missingAssetsStop(used: MissingInExport[]): { message: string; warnings: string[] } {
  const nameOf = libraryName;
  const warnings = used.map(({ asset, missing }) => {
    const absent = [...(missing.original ? [asset.file] : []), ...missing.variants.filter((v) => !missing.damaged.includes(v))];
    const damaged = [...(missing.originalProblem === 'damaged' ? [asset.file] : []), ...missing.damaged];
    const said = [
      ...(absent.length ? [`${absent.join(', ')} not found`] : []),
      ...(damaged.length ? [`${damaged.join(', ')} damaged`] : []),
      ...(missing.originalProblem === 'changed' ? [`${asset.file} not the picture it was added as`] : [])
    ];
    return `${nameOf(asset)}: ${said.join('; ')}.`;
  });
  if (used.length === 1) {
    const { asset, missing } = used[0];
    const fix = missing.original
      ? 'Locate the file in Assets'
      : missing.originalProblem
        ? 'Locate the original or choose another picture in Assets'
        : 'Make the copies again in Assets';
    return {
      message: `${nameOf(asset)} ${fileTrouble(asset, missing)} in the project folder, and the website uses ${them(missing)}. ${fix}, then export again.`,
      warnings
    };
  }
  const names = used.map((u) => nameOf(u.asset));
  const what = kindsOf(used.map((u) => u.asset));
  const damaged = used.some((u) => u.missing.damaged.length || u.missing.originalProblem === 'damaged');
  const changed = used.some((u) => u.missing.originalProblem === 'changed');
  const wrong = damaged && changed ? 'or have damaged or changed ' : damaged ? 'or have damaged ' : changed ? 'or have changed ' : '';
  return {
    message: `${used.length} ${what} the website uses are missing ${wrong}files in the project folder: ${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}. Fix them in Assets, then export again.`,
    warnings
  };
}

/**
 * The export notes for an editable project that leaves out library files missing from the project folder, or carries
 * a damaged copy, or a damaged or changed original, as it is (a build of the project would publish it).
 */
export function missingSourceWarnings(state: ProjectState, missing: MissingAssetFiles[]): string[] {
  return missing.map((m) => {
    const a = state.assets.assets[m.assetId];
    if (!m.damaged.length && !m.originalProblem)
      return `${libraryName(a)} ${fileTrouble(a, m)} in the project folder, so the exported project does not have ${them(m)} either. Fix it in Assets and export again.`;
    const one = m.damaged.length === 1;
    const absent = m.original || m.variants.length > m.damaged.length;
    const carried = m.originalProblem
      ? m.damaged.length
        ? 'those files as they are'
        : 'that file as it is'
      : `the damaged ${one ? 'copy as it is' : 'copies as they are'}`;
    return `${libraryName(a)} ${fileTrouble(a, m)} in the project folder, so the exported project ${absent ? 'is missing the same files and ' : ''}has ${carried}. ${originalUnusable(m) ? 'Fix it' : 'Make the copies again'} in Assets and export again.`;
  });
}

/**
 * The notes on library images the website ships that are heavy for its pages: one too large to make copies of (which
 * goes out whole, however small its file, #1444), or else a large file. `omitted` were left out of the website and
 * `absent` (asset ids) have no original in the project, so neither ships.
 */
export function assetSizeWarnings(state: ProjectState, omitted: readonly AssetRecord[], absent: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const a of Object.values(state.assets.assets)) {
    if (omitted.includes(a) || absent.has(a.id)) continue;
    if (a.kind === 'image' && overPixelLimit(a.mime, a.width, a.height)) out.push(pixelLimitMessage(a));
    else if (a.kind === 'video') {
      if (a.bytes > VIDEO_LARGE_BYTES) out.push(largeVideoMessage(a));
    }
    // A recording loads only as far as a visitor plays it, and a download is the size it is.
    else if (a.kind !== 'audio' && a.kind !== 'document' && a.bytes > 1_500_000) out.push(largeFileMessage(a));
  }
  return out;
}

/**
 * The export note listing every library asset a website export left out, if any. It says what was checked
 * rather than claiming the asset is unused: code that builds an address at runtime cannot be followed.
 */
export function omittedAssetsWarning(omitted: AssetRecord[]): string | undefined {
  const names = omitted.map((a) => a.name).sort();
  if (!names.length) return undefined;
  return names.length === 1
    ? `Left out of the website because no page or code refers to it: ${names[0]}. It stays in the project's assets.`
    : `Left out of the website because no page or code refers to them: ${names.join(', ')}. They stay in the project's assets.`;
}

// ---------------------------------------------------------------------------
// Private photo metadata
// ---------------------------------------------------------------------------

/** File names that promise a raster image, whatever their bytes turn out to be. */
const RASTER_NAME = /\.(jpe?g|jfif|png|apng|webp|gif|avif|heic|heif|tiff?)$/i;

/** Raster images under `dirs` of `root`, found by name or by their first bytes, as root-relative paths. */
const rasterFiles = (root: string, dirs: string[]) => probedFiles(root, dirs, RASTER_NAME, (head) => !!sniffImageType(head));

/** Videos and recordings under `dirs` of `root`, found by name or by their first bytes, as root-relative paths. */
const mediaFiles = (root: string, dirs: string[]) =>
  probedFiles(root, dirs, MEDIA_NAME, (head) => !sniffImageType(head) && !!sniffMediaType(head));

/** Files under `dirs` of `root` whose name matches `name` or whose first bytes `sniff` takes, as root-relative paths. */
async function probedFiles(
  root: string,
  dirs: string[],
  name: RegExp,
  sniff: (head: Buffer) => boolean
): Promise<Array<{ rel: string; named: boolean }>> {
  const out: Array<{ rel: string; named: boolean }> = [];
  for (const dir of dirs) {
    for (const f of await listFiles(join(root, dir))) {
      const rel = (dir ? `${dir}/` : '') + f.split(sep).join('/');
      if (name.test(rel)) {
        out.push({ rel, named: true });
        continue;
      }
      // A file that cannot even be opened is listed, so that reading it fails by name rather than here.
      const handle = await fs.open(join(root, rel), 'r').catch(() => null);
      if (!handle) {
        out.push({ rel, named: false });
        continue;
      }
      try {
        const head = Buffer.alloc(64);
        const { bytesRead } = await handle.read(head, 0, 64, 0);
        countExportRead(bytesRead);
        if (sniff(head.subarray(0, bytesRead))) out.push({ rel, named: false });
      } catch {
        out.push({ rel, named: false });
      } finally {
        await handle.close();
      }
    }
  }
  return out;
}

/** Library assets by every project file they own: the original and each responsive copy. */
function assetsByFile(state: ProjectState): Map<string, AssetRecord> {
  const out = new Map<string, AssetRecord>();
  for (const a of Object.values(state.assets.assets)) {
    out.set(a.file, a);
    for (const v of a.variants ?? []) out.set(v.file, a);
  }
  return out;
}

/** The largest library file read for its metadata: well past the importer's 25 MB limit. */
const MAX_LIBRARY_FILE = 64 * 1024 * 1024;
const LIBRARY_FILE = /^static\/assets\/[^/\\]+$/;

/**
 * A library image's bytes, or null. The path comes from the project's documents, which can be edited by hand, so
 * only a regular file directly in static/assets/ is read: no other folder, no link, nothing implausibly large.
 */
export async function readLibraryImage(root: string, a: AssetRecord): Promise<Buffer | null> {
  return a.kind === 'image' ? readLibraryFile(root, a) : null;
}

/** A library video's or recording's bytes, or null, read as readLibraryImage reads a picture. */
export async function readLibraryMedia(root: string, a: AssetRecord): Promise<Buffer | null> {
  return a.kind === 'video' || a.kind === 'audio' ? readLibraryFile(root, a) : null;
}

async function readLibraryFile(root: string, a: AssetRecord): Promise<Buffer | null> {
  const at = await libraryFileAt(root, a);
  return at && readLibraryBytes(at.path);
}

/** Where a library file is, and its size, when it may be read (readLibraryImage); null when it may not. */
async function libraryFileAt(root: string, a: AssetRecord): Promise<{ path: string; size: number } | null> {
  if (!LIBRARY_FILE.test(a.file) || a.file.includes('..')) return null;
  const path = join(root, a.file);
  const st = await fs.lstat(path).catch(() => null);
  return st?.isFile() && st.size <= MAX_LIBRARY_FILE ? { path, size: st.size } : null;
}

/** A library file's bytes, counted as a read of the library's media; null when it cannot be read. */
async function readLibraryBytes(path: string): Promise<Buffer | null> {
  try {
    const buf = await readExportFile(path);
    countMediaRead(buf.length);
    return buf;
  } catch {
    return null;
  }
}

/**
 * Runs one file's cleaning (export-clean.ts exportCleanWork): in the app, on the main process's task threads
 * (thread-client.ts, set by index.ts); otherwise here.
 */
export type ExportCleanRunner = (run: ThreadRun<ExportCleanInput>) => Promise<ExportCleanOutput>;

/** The lane a website's files are cleaned in on the main process, one at a time (file-work.ts createMainLane). */
const cleanLane = createMainLane();

/**
 * A file's cleaning done on the main process: where there are no task threads (a test), or when they would not take it
 * (too much for their memory, or a thread that failed). One file at a time, as every file was cleaned before (#4284).
 */
export const cleanOnMainProcess: ExportCleanRunner = (run) =>
  cleanLane(run.signal, async (signal) => {
    const { value } = await run.prepare(signal);
    if (signal.aborted) throw signal.reason;
    return exportCleanWork(value).value;
  });

let cleanRunner: ExportCleanRunner = cleanOnMainProcess;

/** Where each file's cleaning runs from now on: the task threads (index.ts), or null for the main process. */
export function setExportCleanRunner(runner: ExportCleanRunner | null): void {
  cleanRunner = runner ?? cleanOnMainProcess;
}

/** How many files are cleaned at once: enough to keep every task thread busy, far fewer than may wait for one. */
const CLEAN_WINDOW = 8;
/** What cleaning a file holds beside its bytes: its request, its answer, the parser's own records. */
const CLEAN_OVERHEAD = 64 * 1024;
/**
 * What a picture's cleaning may unpack beside its bytes: a PNG's colour profile or XMP, inflated to at most 16 MB
 * (photo-metadata.ts MAX_INFLATE), and the profile packed again.
 */
const UNPACK_ROOM = 2 * 16 * 1024 * 1024;

/** How many bytes `credits` hold. */
const creditBytes = (credits: PhotoCredits | null): number =>
  credits ? [credits.tiff, credits.xmp, credits.iptc, ...(credits.text ?? [])].reduce((n, v) => n + (v?.byteLength ?? 0), 0) : 0;

/**
 * The most memory a file's cleaning holds on its thread (ThreadRun.bytes), by what it is: its bytes and their cleaned
 * copy, a picture's credits (sent with it, rebuilt, and added to another copy) and what it unpacks, a recording's
 * rebuilt credits and body beside both (a WAV's), and for a file holding pictures inline, its text, the cleaned text, each payload decoded and
 * cleaned, and the bytes written back.
 */
function cleanTaskBytes(input: ExportCleanInput): number {
  const n = input.bytes.byteLength;
  if (input.kind === 'media') return 4 * n + CLEAN_OVERHEAD;
  if (input.kind === 'built' && input.host) return 8 * n + UNPACK_ROOM + CLEAN_OVERHEAD;
  const credits = input.kind === 'photo' ? 3 * creditBytes(input.credits) : 0;
  return 3 * n + credits + UNPACK_ROOM + CLEAN_OVERHEAD;
}

/**
 * The memory files being cleaned may hold on the main process at once, across every export and publication: each its
 * bytes as read, until they move to a thread, and what comes back until it is written (#1044). What they hold on the
 * threads is counted again by the threads' own budget.
 */
const cleaning = createAllowance(THREAD_BYTE_BUDGET);

/**
 * `work` given the bytes of the file at `path` (null when it cannot be read), read once `factor` times its size, and
 * `extra` bytes, fit in the cleaning allowance; its grant is held until `work` has ended. Undefined, without reading it,
 * once `signal` has called it off.
 */
async function withRead<R>(
  path: string,
  factor: number,
  work: (bytes: Buffer | null, grant: Grant, size: number) => Promise<R>,
  opts: { extra?: number; signal?: AbortSignal } = {}
): Promise<R | undefined> {
  const size = await fs.stat(path).then(
    (st) => st.size,
    () => 0
  );
  const grant = await cleaning.take(factor * size + (opts.extra ?? 0) + CLEAN_OVERHEAD, opts.signal);
  if (!grant) return undefined;
  try {
    if (opts.signal?.aborted) return undefined;
    return await work(await readExportFile(path).catch(() => null), grant, size);
  } finally {
    grant.release();
  }
}

/**
 * `data`, cleaned bytes come back from a file of `size` bytes, as a Buffer, charged to the file's grant for what they
 * and their precompressed copies hold past it: a picture given credits, or one whose kept credits unpack.
 */
function outgrown(grant: Grant, size: number, data: Uint8Array): Buffer {
  grant.grow(2 * Math.max(0, data.byteLength - size));
  return asBuffer(data);
}

/**
 * One file's cleaning, of `input`'s bytes as read: on a task thread, or here when the threads would not take it or
 * failed it. Bytes already moved to a thread that then failed are read again with `again`; anything else that fails
 * (the caller's abort, a file gone) stands.
 */
async function cleanFile(input: ExportCleanInput, again: () => Promise<Buffer | null>, signal?: AbortSignal): Promise<ExportCleanOutput> {
  const length = input.bytes.byteLength;
  let bytes = dedicatedBytes(input.bytes);
  const run: ThreadRun<ExportCleanInput> = {
    bytes: cleanTaskBytes(input),
    signal,
    prepare: async () => {
      // Moved to a thread that then failed, which leaves nothing here (an empty file included).
      if ((bytes.buffer as ArrayBuffer & { detached?: boolean }).detached || bytes.byteLength !== length) {
        const read = await again();
        if (!read || read.length !== length) throw new Error('A file of the website changed while it was being cleaned.');
        bytes = dedicatedBytes(read);
      }
      return { value: { ...input, bytes }, transfer: [bytes] };
    }
  };
  try {
    return await cleanRunner(run);
  } catch (e) {
    // Only the threads' refusal or failure is worked around, the same work done here instead.
    if (signal?.aborted || !(e instanceof ThreadTaskError)) throw e;
    return cleanOnMainProcess(run);
  }
}

/**
 * `rels` in turns, as indexes into it: each `.br` or `.gz` copy of another of them after that one, at any depth (`a`,
 * then `a.br`, then `a.br.gz`), matched whatever their case and however their letters are composed, since a disk may
 * ignore both. Cleaning a file makes its precompressed copies again (rewriteBuilt), so a copy is only looked at, and written, once that file is done with: as
 * it was when each file had its turn one at a time.
 */
function siblingTurns(rels: readonly string[]): number[][] {
  // As a disk that ignores case, or how an accented letter is written, finds one.
  const key = (rel: string) => rel.normalize('NFC').toLowerCase();
  const listed = new Set(rels.map(key));
  const depth = (rel: string): number => {
    const ext = /\.(br|gz)$/i.exec(rel);
    const base = ext ? rel.slice(0, -ext[0].length) : null;
    return base !== null && listed.has(key(base)) ? depth(base) + 1 : 0;
  };
  const turns: number[][] = [];
  rels.forEach((rel, i) => (turns[depth(rel)] ??= []).push(i));
  return turns.filter(Boolean);
}

/** The bytes of the precompressed copies beside `path`, followed through a link as staleCompressed reads them. */
async function compressedSize(path: string): Promise<number> {
  let n = 0;
  for (const ext of PRECOMPRESSED)
    n += await fs.stat(path + ext).then(
      (st) => st.size,
      () => 0
    );
  return n;
}

/**
 * The credits of each library photo, keyed by the project path of each of its responsive copies. Read from the
 * staged originals before pruneWebsiteAssets runs, because a page can use a copy without its original.
 */
export async function variantCredits(project: string, state: ProjectState): Promise<Map<string, PhotoCredits>> {
  const photos = Object.values(state.assets.assets).filter((a) => a.kind === 'image' && a.variants?.length);
  const credits = await eachSettled(photos, CLEAN_WINDOW, async (a) => {
    const at = await libraryFileAt(project, a);
    if (!at) return null;
    const grant = (await cleaning.take(2 * at.size + CLEAN_OVERHEAD))!;
    try {
      const bytes = await readLibraryBytes(at.path);
      const r = bytes && (await cleanFile({ kind: 'credits', bytes }, () => readLibraryBytes(at.path)));
      if (r?.kind !== 'credits' || !r.credits) return null;
      // Kept after the photo has gone, for each of its copies.
      grant.grow(creditBytes(r.credits));
      return creditsAsBuffers(r.credits);
    } finally {
      grant.release();
    }
  });
  const out = new Map<string, PhotoCredits>();
  photos.forEach((a, i) => {
    const c = credits[i];
    if (c) for (const v of a.variants!) out.set(v.file, c);
  });
  return out;
}

export interface PhotoCleanup {
  /** Names of the photos whose recorded location was left out, one per asset. */
  located: string[];
  /** Files that could not be cleaned: asset names, or project paths for files outside the library. */
  failed: string[];
}

/** A file of an export read again, for the main process to clean when the thread it was moved to failed. */
const readAgain = (path: string) => () => readExportFile(path).catch(() => null);

/**
 * Rewrite every raster image a visitor could download from a staged website copy without its location, device
 * and other private metadata: static/ files are published as they are, and images under src/ are emitted or
 * inlined by the build. Responsive copies get their original's credits. The project's own files are never
 * touched; this runs on the staging copy only. A few are cleaned at once, on the task threads.
 */
export async function cleanWebsitePhotos(
  project: string,
  state: ProjectState,
  credits: Map<string, PhotoCredits>,
  dirs: string[] = ['static', 'src']
): Promise<PhotoCleanup> {
  const owners = assetsByFile(state);
  const located = new Set<string>();
  const failed = new Set<string>();
  await eachSettled(await rasterFiles(project, dirs), CLEAN_WINDOW, ({ rel }) => {
    const path = join(project, rel);
    const name = owners.get(rel)?.name ?? rel;
    const inherited = credits.get(rel) ?? null;
    // Its bytes, then the cleaned ones, with its original's credits sent along.
    return withRead(
      path,
      2,
      async (bytes, grant, size) => {
        const r = bytes && (await cleanFile({ kind: 'photo', bytes, credits: inherited }, readAgain(path)));
        if (r?.kind !== 'photo' || !r.ok) {
          failed.add(name);
          return;
        }
        if (r.location) located.add(name);
        // A new file renamed into place: a hard link back into the project is replaced, never written through.
        if (r.data) await atomicWrite(path, outgrown(grant, size, r.data), { replaceEntry: true });
      },
      { extra: creditBytes(inherited) }
    );
  });
  return { located: [...located].sort(), failed: [...failed].sort() };
}

/**
 * Rewrite every video and recording a visitor could download from a staged website copy without where it was
 * recorded and the device, software and account that made it (#2197), as cleanWebsitePhotos does for photos: in
 * static/ and src/, on the staging copy only. Located names those that recorded a place; failed, those that could
 * not be read or cleaned, which must stop the export.
 */
export async function cleanWebsiteMedia(project: string, state: ProjectState, dirs: string[] = ['static', 'src']): Promise<PhotoCleanup> {
  const owners = assetsByFile(state);
  const located = new Set<string>();
  const failed = new Set<string>();
  const rels = (await mediaFiles(project, dirs)).map((f) => f.rel);
  // A recording's precompressed copy that reads as a recording itself is looked at once the recording has made it again:
  // made again as gzip or Brotli, it is no recording, and the export stops on it rather than guess why it was one.
  for (const turn of siblingTurns(rels))
    await eachSettled(turn, CLEAN_WINDOW, async (i) => {
      const rel = rels[i];
      const path = join(project, rel);
      const name = owners.get(rel)?.name ?? rel;
      // Its bytes, then the cleaned ones, then each precompressed copy read and unpacked beside them.
      await withRead(
        path,
        3,
        async (bytes, grant, size) => {
          // A picture under a video's name is the photo pass's.
          if (bytes && sniffImageType(bytes.subarray(0, 64))) return;
          const r = bytes && (await cleanFile({ kind: 'media', bytes }, readAgain(path)));
          if (r?.kind !== 'media' || !r.ok) {
            failed.add(name);
            return;
          }
          if (r.location) located.add(name);
          // A new file renamed into place, with any precompressed copy beside it: a hard link back into the project is
          // replaced, never written through. A precompressed copy that holds anything else is made again too.
          const data = outgrown(grant, size, r.data);
          if (r.changed || (await staleCompressed(path, data))) await rewriteBuilt(path, data);
        },
        { extra: await compressedSize(path) }
      );
    });
  return { located: [...located].sort(), failed: [...failed].sort() };
}

/**
 * The staged RSS feeds' enclosures (#2207), the site's and each collection's, with each library recording's size as the website ships it, after
 * cleanWebsiteMedia: a recording cleaned of what recorded it is smaller than the library says, and a podcast app reads
 * the size the feed gives. Only a feed SiteOrigin Studio wrote, as it wrote it (its generated-manifest.json hash), is
 * changed, and the manifest then lists it as the copy has it, so the copy reopens without conflicts.
 */
export async function shipFeedSizes(dir: string, state: ProjectState): Promise<void> {
  const base = publicUrl(state.site);
  if (!base) return;
  let manifest: { files?: Record<string, string> };
  try {
    manifest = JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '');
  } catch {
    return;
  }
  const files = manifest.files ?? {};
  const feeds = Object.keys(files).filter(isRssPath).sort();
  if (!feeds.length) return;
  // Each library recording's enclosure address, as the feed writes it, and the size of its staged file.
  const sizes = new Map<string, number>();
  for (const a of Object.values(state.assets.assets)) {
    const at = audioAssetPath(a);
    const st = at ? await fs.lstat(join(dir, a.file)).catch(() => null) : null;
    if (at && st?.isFile()) sizes.set(xmlText(base + encodeURI(at)), st.size);
  }
  let changed = false;
  for (const feed of feeds) {
    const path = join(dir, feed);
    const staged = await readExportFile(path).catch(() => null);
    if (!staged || sha(staged) !== files[feed]) continue;
    const before = staged.toString('utf8');
    const after = before.replace(
      /(<enclosure url=")([^"]*)(" length=")(\d+)(")/g,
      (whole, open: string, url: string, mid: string, _length: string, close: string) =>
        sizes.has(url) ? `${open}${url}${mid}${sizes.get(url)}${close}` : whole
    );
    if (after === before) continue;
    await rewriteBuilt(path, Buffer.from(after));
    files[feed] = sha(after);
    changed = true;
  }
  if (!changed) return;
  await fs.writeFile(join(dir, MANIFEST_PATH), toJson({ ...manifest, files: Object.fromEntries(Object.entries(files).sort()) }));
}

/** Whether a precompressed copy beside `path` (.br or .gz) holds anything other than `bytes`. */
async function staleCompressed(path: string, bytes: Buffer): Promise<boolean> {
  for (const ext of PRECOMPRESSED) {
    const zipped = await readExportFile(path + ext).catch(() => null);
    if (!zipped) continue;
    // Unpacked no further than the file itself: a copy that would hold more holds something else (#4278).
    const unzipped = await unpackWithin(ext, zipped, bytes.length).catch(() => null);
    if (!unzipped?.equals(bytes)) return true;
  }
  return false;
}

/**
 * Rewrite a built file, and any precompressed copy beside it, so no copy keeps the old bytes: each a new file renamed
 * into the staged copy's place, so a link or a file linked from elsewhere is replaced, never written through.
 */
async function rewriteBuilt(path: string, bytes: Buffer) {
  await atomicWrite(path, bytes, { replaceEntry: true });
  for (const ext of PRECOMPRESSED) {
    // Followed through a link on every system, as existsSync was: a link to nothing is no copy.
    const there = await fs.stat(path + ext).then(
      () => true,
      () => false
    );
    if (there) await atomicWrite(path + ext, await precompress(ext, bytes), { replaceEntry: true });
  }
}

/** What the last pass found of one built file: what it could not clean, and how many times it was rewritten. */
interface BuiltCleanup {
  failed: boolean;
  inlineFailed: boolean;
  rewrites: number;
}

const UNTOUCHED: BuiltCleanup = { failed: false, inlineFailed: false, rewrites: 0 };

/**
 * The last pass over a finished build, before anything is published. Every raster file, video and recording is
 * cleaned again in place: those that came from the cleaned sources are left exactly as they are, and any the build
 * brought in from elsewhere (a package, generated code) is cleaned now. Images, videos and recordings inlined as
 * data: URLs in HTML, CSS and scripts are cleaned the same way and written back as base64. Returns the paths holding
 * one that could not be read or cleaned (those that could not be read at all first); the export must stop if there
 * are any.
 *
 * Each file is read once, a few at once, and cleaned on the task threads (#4284). `inspect` is given every file read
 * whole (every HTML file and script among them), as the build wrote it, before it is cleaned: the bytes are its only
 * for the call, as they may move to a thread after it. A page or script holding nothing inline is never sent to a
 * thread. With `unrewritten`, nothing is written: the files that would have been cleaned are listed there instead, in
 * the order they were found. Once `signal` calls it off, no more files are looked at, and nothing more is written once
 * those being cleaned have ended: what it returns then is not to be used.
 */
export async function cleanBuiltSite(
  dir: string,
  inspect?: (rel: string, bytes: Buffer) => void,
  opts: { unrewritten?: string[]; signal?: AbortSignal } = {}
): Promise<string[]> {
  const rels = (await listFiles(dir)).map((f) => f.split(sep).join('/'));
  const found: Array<BuiltCleanup | undefined> = Array.from({ length: rels.length }, () => undefined);
  // A precompressed copy of a file listed beside it is looked at once that file is done with (siblingTurns).
  for (const turn of siblingTurns(rels)) {
    // Called off (#1891): the rest is left as it is, and nothing of it is used.
    if (opts.signal?.aborted) break;
    await eachSettled(
      turn,
      CLEAN_WINDOW,
      async (i) => {
        found[i] = await cleanBuiltFile(dir, rels[i], inspect, opts);
      },
      opts.signal
    );
  }
  const failed: string[] = [];
  const inlineFailed: string[] = [];
  rels.forEach((rel, i) => {
    const f = found[i];
    if (!f) return;
    if (f.failed) failed.push(rel);
    if (f.inlineFailed) inlineFailed.push(rel);
    // A Node.js server's build records each file's size and hash as it is built (adapter-node), so nothing is
    // rewritten in it: a file that would be is listed instead, and the export stops on it.
    for (let n = 0; n < f.rewrites && opts.unrewritten; n++) opts.unrewritten.push(rel);
  });
  return [...failed, ...inlineFailed];
}

/** cleanBuiltSite's look at one built file; undefined when it was called off before it was done. */
async function cleanBuiltFile(
  dir: string,
  rel: string,
  inspect: ((rel: string, bytes: Buffer) => void) | undefined,
  opts: { unrewritten?: string[]; signal?: AbortSignal }
): Promise<BuiltCleanup | undefined> {
  const { signal } = opts;
  const path = join(dir, rel);
  const host = INLINE_HOST.test(rel);
  // A file read whole anyway shows its first bytes; any other is looked at by them alone (rasterFiles).
  let raster = RASTER_NAME.test(rel);
  let media = !raster && !host && MEDIA_NAME.test(rel);
  if (!host && !raster && !media) {
    const kind = await sniffedKind(path);
    raster = kind === 'raster';
    media = kind === 'media';
    if (!raster && !media) return UNTOUCHED;
  }
  if (signal?.aborted) return undefined;
  // Its bytes, then the cleaned ones and their precompressed copies; a page's text too, and what `inspect` makes of it.
  return withRead(
    path,
    host ? 4 : 3,
    async (bytes, grant, size) => {
      // Called off while it was read.
      if (signal?.aborted) return undefined;
      // One that cannot be read fails by name, as an image and, if it can hold one, as a file that can hold one.
      if (!bytes) return { failed: true, inlineFailed: host, rewrites: 0 };
      inspect?.(rel, bytes);
      if (signal?.aborted) return undefined;
      // A page or script that is no picture and holds none inline is done with.
      if (host && !sniffImageType(bytes.subarray(0, 64)) && !mayHoldInline(bytes)) return UNTOUCHED;
      let r: ExportCleanOutput;
      try {
        r = await cleanFile({ kind: 'built', bytes, raster, media, host, report: !!opts.unrewritten }, readAgain(path), signal);
      } catch (e) {
        if (signal?.aborted) return undefined;
        throw e;
      }
      if (r.kind !== 'built' || signal?.aborted) return undefined;
      // Renamed into place, so a file the build linked from elsewhere is replaced rather than written through.
      if (r.data && !opts.unrewritten) await rewriteBuilt(path, outgrown(grant, size, r.data));
      return { failed: r.failed, inlineFailed: r.inlineFailed, rewrites: r.rewrites };
    },
    { signal }
  );
}

/**
 * Whether a file's first bytes are a raster image's or a video's or recording's; a raster image when it cannot be
 * opened or read, so reading it fails by name.
 */
async function sniffedKind(path: string): Promise<'raster' | 'media' | null> {
  const handle = await fs.open(path, 'r').catch(() => null);
  if (!handle) return 'raster';
  try {
    const head = Buffer.alloc(64);
    const { bytesRead } = await handle.read(head, 0, 64, 0);
    countExportRead(bytesRead);
    const h = head.subarray(0, bytesRead);
    return sniffImageType(h) ? 'raster' : sniffMediaType(h) ? 'media' : null;
  } catch {
    return 'raster';
  } finally {
    await handle.close();
  }
}

/** Names of the library photos in a project copy that record where they were taken. */
export async function locatedPhotos(project: string, state: ProjectState): Promise<string[]> {
  const out: string[] = [];
  for (const a of Object.values(state.assets.assets)) {
    if (a.kind !== 'image') continue;
    // A cropped picture keeps no location of its own; the source it was cropped from (#1932), which the project keeps, may.
    for (const shown of a.edit ? [a, { ...a, ...a.edit.source }] : [a]) {
      const buf = await readLibraryImage(project, shown);
      if (buf && photoMetadata(buf)?.location) {
        out.push(a.name);
        break;
      }
    }
  }
  return out.sort();
}

export const listNames = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];

/** Why a website export stopped: built photos, videos or recordings whose metadata could not be taken out. */
export function builtPhotosMessage(failed: string[]): string {
  return `${listNames(failed)} in the built website couldn’t be checked for location and device details, so the website was not exported.`;
}

/** Why a website export stopped: images whose metadata could not be taken out. */
export function uncleanablePhotosMessage(failed: string[], what = 'the website'): string {
  return `Photo location and camera details couldn’t be removed from ${listNames(failed)}, so ${what} was not exported. Replace ${failed.length === 1 ? 'it' : 'them'} with a JPEG, PNG or WebP copy and export again.`;
}

/** Why a website export stopped: videos or recordings whose metadata could not be taken out (#2197). */
export function uncleanableMediaMessage(failed: string[], what = 'the website'): string {
  const them = failed.length === 1 ? 'it' : 'them';
  return `Location and device details couldn’t be removed from ${listNames(failed)}, so ${what} was not exported. Replace ${them} with a new copy exported from the app that made ${them}, and export again.`;
}

/** Why a website export stopped over the photos and media its cleanup could not clean, or undefined when it may go on. */
export function uncleanableMessage(photos: PhotoCleanup, media: PhotoCleanup, what?: string): string | undefined {
  if (photos.failed.length) return uncleanablePhotosMessage(photos.failed, what);
  if (media.failed.length) return uncleanableMediaMessage(media.failed, what);
  return undefined;
}

/** The export note naming videos and recordings whose location was left out of the website, if any. */
export function mediaLocationRemovedNote(located: string[], who = 'The website'): string | undefined {
  if (!located.length) return undefined;
  return located.length === 1
    ? `${who} leaves out where ${located[0]} was recorded. The original in your project keeps its location.`
    : `${who} leaves out where these were recorded: ${listNames(located)}. The originals in your project keep their locations.`;
}

/** Names of the library videos and recordings in a project copy that record where they were made. */
export async function locatedMedia(project: string, state: ProjectState): Promise<string[]> {
  const out: string[] = [];
  for (const a of Object.values(state.assets.assets)) {
    const buf = await readLibraryMedia(project, a);
    if (buf && mediaMetadata(buf)?.location) out.push(a.name);
  }
  return out.sort();
}

/** The source-export note naming videos and recordings that still record a location, if any. */
export function mediaLocationKeptNote(located: string[]): string | undefined {
  if (!located.length) return undefined;
  return `${listNames(located)} still ${located.length === 1 ? 'records' : 'record'} where ${located.length === 1 ? 'it was' : 'they were'} made. The editable project keeps videos and recordings exactly as imported; export Website files to leave locations out.`;
}

/** The export note naming photos whose location was left out of the website, if any. */
export function locationRemovedNote(located: string[], who = 'The website'): string | undefined {
  if (!located.length) return undefined;
  return located.length === 1
    ? `${who} leaves out where ${located[0]} was taken. The original in your project keeps its location.`
    : `${who} leaves out where these photos were taken: ${listNames(located)}. The originals in your project keep their locations.`;
}

/** The source-export note naming photos that still record a location, if any. */
export function locationKeptNote(located: string[]): string | undefined {
  if (!located.length) return undefined;
  return `${listNames(located)} still ${located.length === 1 ? 'records' : 'record'} where ${located.length === 1 ? 'it was' : 'they were'} taken. The editable project keeps photos exactly as imported; export Website files to leave locations out.`;
}

/**
 * Copy a finished export to `dest`, which must not exist yet. The name is claimed first, so the export never merges
 * into a folder that appears meanwhile; the files go to a private folder beside it, which replaces the empty claimed
 * folder only once `beforeCommit` allows. Anything someone else puts in `dest` is never removed. With `move`, `from`
 * is the caller's to give up (a staging folder): it is moved there when it is on the same disk, and copied otherwise.
 * Once `stopped` says so, a copy under way copies nothing more (#1891); `beforeMove` runs at the very last moment, just
 * before the move into `dest` (replaceEmptyFolder), and may still call it off.
 */
export async function publishFolder(
  from: string,
  dest: string,
  beforeCommit?: () => Promise<void>,
  opts: { move?: boolean; stopped?: () => boolean; beforeMove?: () => void } = {}
) {
  await fs.mkdir(dest);
  const tmp = `${dest}.${randomUUID()}.tmp`;
  try {
    // Only a folder that holds nothing but folders and files no other name shares is moved: then the result is the copy's.
    const moved =
      !!opts.move &&
      (await plainTree(from).catch(() => false)) &&
      (await fs.rename(from, tmp).then(
        () => true,
        () => false
      ));
    if (!moved) await fs.cp(from, tmp, { recursive: true, ...(opts.stopped ? { filter: () => !opts.stopped!() } : {}) });
    // The last chance to call the export off.
    await beforeCommit?.();
    await replaceEmptyFolder(tmp, dest, opts.beforeMove);
  } catch (e) {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    // Removed only while it is still the empty folder claimed above.
    if (!(e as { claimReleased?: boolean }).claimReleased) await fs.rmdir(dest).catch(() => undefined);
    throw e;
  }
}

/**
 * Whether `dir` holds only folders and regular files with one name each: no link, pipe or file shared with another
 * name (a build can link a file from elsewhere), which a copy would treat differently from a move.
 */
async function plainTree(dir: string): Promise<boolean> {
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!(await plainTree(p))) return false;
    } else if (!e.isFile() || (await fs.lstat(p)).nlink !== 1) return false;
  }
  return true;
}

/**
 * Put `tmp` where the empty folder `dest` is. Something else there now is reported as an existing location.
 * `beforeMove` runs just before the move, after Windows has let go of the empty folder, and may still call it off.
 */
export async function replaceEmptyFolder(tmp: string, dest: string, beforeMove?: () => void) {
  const taken = () => Object.assign(new Error(`${dest} already exists.`), { code: 'EEXIST' });
  const occupied = (e: unknown, codes: string[]) => {
    if (codes.includes((e as NodeJS.ErrnoException).code ?? '')) throw taken();
    throw e;
  };
  if (process.platform !== 'win32') {
    beforeMove?.();
    // An empty folder is replaced in one step; a folder with files in it, or a file, is not.
    await fs.rename(tmp, dest).catch((e) => occupied(e, ['ENOTEMPTY', 'EEXIST', 'ENOTDIR', 'EISDIR']));
    return;
  }
  // Windows cannot rename over a folder: remove the empty one first (it may already be gone).
  await fs.rmdir(dest).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') occupied(e, ['ENOTEMPTY', 'ENOTDIR', 'EEXIST']);
  });
  try {
    beforeMove?.();
  } catch (e) {
    // Called off with the claimed folder already gone: the name is no longer this export's to remove.
    throw Object.assign(e as Error, { claimReleased: true });
  }
  await fs.rename(tmp, dest).catch((e) => occupied(e, ['EEXIST', 'EPERM', 'ENOTEMPTY']));
}

export const MANIFEST_PATH = 'siteorigin/generated-manifest.json';

/**
 * The first generated file whose content no longer matches generated-manifest.json, or null. `known` holds hashes
 * already taken of the project's files (projectInventory), by project path: a file it names is not read again.
 */
export async function editedGeneratedFile(dir: string, known?: ReadonlyMap<string, string>): Promise<string | null> {
  let manifest: { files?: Record<string, string> };
  try {
    manifest = JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '');
  } catch {
    return MANIFEST_PATH;
  }
  for (const [path, hash] of Object.entries(manifest.files ?? {}).sort()) {
    const seen = known?.get(path);
    if (seen !== undefined) {
      if (seen !== hash) return path;
      continue;
    }
    // Read as bytes: a theme's font files are generated output too.
    const disk = await readExportFile(join(dir, path)).catch(() => null);
    // The generated server hook deleted for one of the project's own, as README.md says to: the staged copy is settled
    // (settleServerHook) as the next regeneration would.
    if (disk === null && path === SERVER_HOOK_FILE && replacedServerHook(dir)) continue;
    if (disk === null || sha(disk) !== hash) return path;
  }
  return null;
}

/**
 * Whether the generated server hook is gone and a hook of the project's own is in its place: a file of its own, not a
 * link, which a copy of the project leaves out.
 */
function replacedServerHook(dir: string): boolean {
  const lstat = (rel: string) => {
    try {
      return lstatSync(join(dir, ...rel.split('/')));
    } catch {
      return null;
    }
  };
  const own = ownServerHook(dir, true);
  return !lstat(SERVER_HOOK_FILE) && !!own && !!lstat(own)?.isFile();
}

/**
 * Leave the drafts out of a staged copy of the project. The generated files become the published site's: a draft has
 * no page file and no old address leading to it, links to drafts are left unlinked, and the layout, styles and sitemap
 * carry no trace of them. generated-manifest.json then lists what the copy has, so it reopens without conflicts and
 * SiteOrigin Studio writes the drafts' files back. The canonical documents keep every page, so the drafts are still
 * there to edit. Only files the manifest says SiteOrigin Studio generated are touched. With `live`, the generated files
 * of `state` become those of `live` instead (a publication's state, which leaves out more, #1154). With `drafts`, each
 * generated file the drafts make or add to is put there with the text it has with them (by path), for
 * draftOnlyAssetFiles.
 *
 * `days` are the dates the copy's generated files list dated entries on (#4227): `made`, the day they were made on, and
 * `built`, the day the website is built for (both today when absent). Made on another day, they are first made as they
 * are on the build's, so an index listing entries by date goes out as it is that day. So too with `madeAt`, the moment
 * they were made (#5504): made before a scheduled entry's time came, they are made as they are now (scheduleNow, the
 * export's moment), its page and every list showing it.
 */
export async function leaveOutDrafts(
  dir: string,
  state: ProjectState,
  live: ProjectState = publishedState(state),
  drafts?: Map<string, string>,
  days: { made?: string; built?: string; madeAt?: number } = {}
): Promise<void> {
  const built = days.built ?? todayDate();
  const made = days.made ?? built;
  const at = scheduleNow();
  const madeAt = days.madeAt !== undefined && scheduleClock(state, days.madeAt) !== scheduleClock(state, at) ? days.madeAt : at;
  if (live === state && made === built && madeAt === at) return;
  const full = generateProject(state, { instrument: false, today: built, at });
  if (made !== built || madeAt !== at)
    await regenerateStaged(dir, generateProject(state, { instrument: false, today: made, at: madeAt }), full);
  if (live === state) return;
  await regenerateStaged(dir, full, generateProject(live, { instrument: false, today: built, at }), drafts);
}

/**
 * Make the staged copy's generated file at `path` (project-relative) `content` instead, listed in its manifest as it is
 * written: a static website's built-in form action for Cloudflare Pages (#5509). A file the manifest doesn't list as
 * generated, the author's own at that path, is left as it is.
 */
export async function restageGenerated(dir: string, path: string, content: string): Promise<void> {
  const manifest = JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '{}') as {
    files?: Record<string, string>;
    pending?: Record<string, string>;
  };
  const files = manifest.files ?? {};
  if (!Object.hasOwn(files, path) && !Object.hasOwn(manifest.pending ?? {}, path)) return;
  // Replaced, not written into: a copy keeps the project's file modes, and a read-only one is still replaced.
  await atomicWrite(safeJoin(dir, path), content, { durable: false });
  files[path] = sha(content);
  if (manifest.pending) delete manifest.pending[path];
  await atomicWrite(join(dir, MANIFEST_PATH), toJson({ ...manifest, files: Object.fromEntries(Object.entries(files).sort()) }), {
    durable: false
  });
}

/**
 * Make a staged copy's generated files, made as `full`, those of `published` instead: only files its manifest says
 * SiteOrigin Studio generated, listed there again as they are written (leaveOutDrafts).
 */
async function regenerateStaged(dir: string, full: Map<string, string>, published: Map<string, string>, drafts?: Map<string, string>) {
  const manifest = JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '{}') as {
    files?: Record<string, string>;
    pending?: Record<string, string>;
  };
  const files = manifest.files ?? {};
  // A file only the result has (a form's tool once markers no longer hide it) is written, unless one of the author's own is there.
  for (const [path, content] of published) {
    if (full.has(path) || (!Object.hasOwn(files, path) && existsSync(safeJoin(dir, path)))) continue;
    const abs = safeJoin(dir, path);
    await fs.mkdir(dirname(abs), { recursive: true });
    await fs.writeFile(abs, content);
    files[path] = sha(content);
    if (manifest.pending) delete manifest.pending[path];
  }
  for (const [path, content] of full) {
    if (drafts && published.get(path) !== content) drafts.set(path, content);
    if (!Object.hasOwn(files, path) && !Object.hasOwn(manifest.pending ?? {}, path)) continue;
    const next = published.get(path);
    if (next === content) continue;
    const abs = safeJoin(dir, path);
    if (next === undefined) {
      await fs.rm(abs, { force: true });
      await removeEmptyDirs(dirname(abs), join(dir, 'src'));
      delete files[path];
      if (manifest.pending) delete manifest.pending[path];
    } else {
      await fs.writeFile(abs, next);
      files[path] = sha(next);
      if (manifest.pending) delete manifest.pending[path];
    }
  }
  await fs.writeFile(join(dir, MANIFEST_PATH), toJson({ ...manifest, files: Object.fromEntries(Object.entries(files).sort()) }));
}

/**
 * In Coming soon or Maintenance (#2616) the website answers only with its holding page, so the project's own pages are
 * left out of the staged copy too: the route files of the author's under src/routes (a `+page`, `+server` or `+layout`
 * file the generator never writes; a helper module beside them stays, as code that survives may import it), and the
 * HTML and Markdown pages of the author's in static/ (the library's own files in static/assets/ are pruned with the
 * rest of the library). No address but the holding page's may answer. `website` is the holding website
 * (generator/holding.ts holdingState) the copy's generated files were made from. The paths left out, project-relative.
 */
export async function leaveOutOwnPages(dir: string, website: ProjectState): Promise<string[]> {
  const generated = generateProject(website, { instrument: false });
  const removed: string[] = [];
  const leaveOut = async (folder: string, own: (path: string) => boolean) => {
    const root = join(dir, folder);
    for (const rel of await listFiles(root)) {
      const path = `${folder}/${rel.split(sep).join('/')}`;
      if (generated.has(path) || !own(path)) continue;
      const abs = join(root, rel);
      await fs.rm(abs, { force: true });
      await removeEmptyDirs(dirname(abs), root);
      removed.push(path);
    }
  };
  await leaveOut('src/routes', (path) => basename(path).startsWith('+'));
  await leaveOut('static', (path) => !path.startsWith('static/assets/') && /\.(html?|md)$/i.test(path));
  return removed.sort();
}

/**
 * Take the editor's markers (see shared/code-markers.ts), and the text hook they were written through (see
 * withoutCodeMarkers), out of a staged copy's code components, for both exports:
 * the preview finds what it edits in a code component by its markers, and the published site carries none, whoever
 * owns the component. That is every file a code component's code reaches the website through: a project component's
 * own source, the generated file a theme's code is written to, and the copy of a contact form's code that declares
 * its WebMCP tool. Each is cleaned as the copy holds it, after leaveOutDrafts, so what the generator added (link
 * relationships, the form's tool) stays. A generated file is then listed in generated-manifest.json as it is cleaned,
 * so the copy reopens without conflicts and SiteOrigin Studio writes the markers back from the canonical documents;
 * a project component's own source is its canonical code, so an editable export holds it with its markers beside the
 * documents (holdCodeMarkers), for the copy's first opening to put back. The editable project keeps all of them.
 */
export async function stripCodeMarkers(dir: string, state: ProjectState): Promise<void> {
  let manifest: { files?: Record<string, string>; pending?: Record<string, string> } | null = null;
  // One an earlier export left in the project is of that export's code; a website build carries none.
  await fs.rm(join(dir, CODE_MARKERS_FILE), { recursive: true, force: true });
  const forms = webMcpOn(state.site);
  for (const def of Object.values(state.components)) {
    if (def.kind !== 'code') continue;
    for (const path of new Set([defFile(def), ...(forms && declaresFormTool(def) ? [webMcpFormFile(def)] : [])])) {
      const abs = safeJoin(dir, path);
      const source = await readExportText(abs);
      if (source === null) continue;
      const clean = await withoutCodeMarkers(source);
      if (clean === source) continue;
      await fs.writeFile(abs, clean);
      manifest ??= JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '{}') as {
        files?: Record<string, string>;
        pending?: Record<string, string>;
      };
      if (Object.hasOwn(manifest.files ?? {}, path) || Object.hasOwn(manifest.pending ?? {}, path)) {
        manifest.files = { ...manifest.files, [path]: sha(clean) };
        if (manifest.pending) delete manifest.pending[path];
      }
    }
  }
  if (manifest)
    await fs.writeFile(
      join(dir, MANIFEST_PATH),
      toJson({ ...manifest, files: Object.fromEntries(Object.entries(manifest.files ?? {}).sort()) })
    );
}

/** Why a website export stopped: published pages link to drafts, which the website leaves out. Null when none do. */
export function draftLinksStop(state: ProjectState): { message: string; warnings: string[] } | null {
  const { draftLinks } = publicationPlan(state);
  if (!draftLinks.length) return null;
  const warnings = draftLinks.map((l) => describeDraftLink(state, l));
  const drafts = [...new Set(draftLinks.map((l) => draftTarget(state, l)?.title ?? 'a draft page'))];
  // A draft collection entry is named as one; pages as they always were.
  const entries = draftLinks.some((l) => l.entryId !== undefined);
  const one = entries && draftLinks.every((l) => l.entryId !== undefined) ? 'the entry' : 'the page';
  const from =
    draftLinks[0].owner.kind === 'entry'
      ? 'A published entry'
      : draftLinks[0].owner.kind === 'template' || draftLinks[0].owner.kind === 'archive'
        ? 'A collection layout'
        : 'A published page';
  // Scheduled entries (#6021) are waited for, not published.
  const waiting = withheldTargets(state, draftLinks);
  const onlyScheduled = waiting.scheduled > 0 && !waiting.drafts;
  const to = draftLinks.length === 1 ? `${from} links to` : `${draftLinks.length} links on published pages go to`;
  const links = draftLinks.length === 1 ? 'the link' : 'the links';
  const message = onlyScheduled
    ? waiting.scheduled === 1
      ? `${to} ${drafts[0]}, which is scheduled: the website leaves it out until ${waiting.until}. Change ${links}, or wait until then and export again.`
      : `${to} scheduled entries, which the website leaves out until ${waiting.until}, when the last is due. Change ${links}, or wait until then and export again.`
    : waiting.scheduled
      ? `${to} drafts and scheduled entries, which the website leaves out. Change ${links}, or publish the drafts and wait until ${waiting.until}, when the last scheduled entry is due, then export again.`
      : draftLinks.length === 1
        ? `${from} links to ${drafts[0]}, which is a draft and is left out of the website. Change the link or publish ${one}, then export again.`
        : `${draftLinks.length} links on published pages go to ${drafts.length === 1 ? `${drafts[0]}, a draft` : 'drafts'} the website leaves out. Change the links or publish ${drafts.length === 1 ? one : entries ? 'those drafts' : 'those pages'}, then export again.`;
  return { message, warnings };
}

/**
 * Why a website export stopped: the pages and collection entries it would publish are not the ones the author was
 * shown (a draft was published, or a page or entry kept as a draft, while the export started). Null when they are, or
 * when nothing was shown.
 */
export function publishedChanged(state: ProjectState, shown: string[] | undefined): { message: string; warnings: string[] } | null {
  if (!shown) return null;
  const now = publicationIds(publicationPlan(state));
  const was = new Set(shown);
  if (now.length === was.size && now.every((id) => was.has(id))) return null;
  return {
    message:
      'The pages and entries the website publishes changed while the export was starting. Check the list of pages and drafts, then export again.',
    warnings: []
  };
}

/**
 * Files of the project's own in static/ that a static host serves at a draft's address, or at an old address that
 * leads to one: a build of an exported project would publish them there. Each with the address and the draft.
 */
/** Whether a file (not a folder) is at a path. */
export function isPlainFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** Whether every part of `file` below `root` is there under exactly that name, as a disk that ignores case would not say. */
export function spelledExactly(root: string, file: string): boolean {
  let at = root;
  for (const part of file.slice(root.length + 1).split(sep)) {
    try {
      if (!readdirSync(at).includes(part)) return false;
    } catch {
      return false;
    }
    at = join(at, part);
  }
  return true;
}

/**
 * The files a website has at an old address with no page of its own (a file's, or one with capitals: see redirectPages),
 * under the folder `root` it is served from: the address itself, with or without its final slash, an index.html in a
 * folder of that name, or a page's as `route.html`. Spelled exactly, as hosts and adapter-node match it.
 */
function filesAtAddress(root: string, address: string): string[] {
  const bare = address.replace(/\/$/, '');
  return [bare, ...(isFileAddress(address) ? [] : [`${bare}.html`]), `${bare}/index.html`]
    .map((file) => join(root, file))
    .filter((file) => isPlainFile(file) && spelledExactly(root, file));
}

/** The first of those files under one of the folders `roots`, or null. It would answer in place of the redirect. */
export function fileAtAddress(roots: readonly string[], address: string): string | null {
  return roots.flatMap((root) => filesAtAddress(root, address))[0] ?? null;
}

export function withheldStaticFiles(
  dir: string,
  state: ProjectState
): Array<{ file: string; route: string; draft: string; scheduled?: true; markdown?: true }> {
  const live = publishedState(state);
  if (live === state) return [];
  const out: Array<{ file: string; route: string; draft: string; scheduled?: true; markdown?: true }> = [];
  for (const { route, draft, scheduled } of withheldRoutes(state, live)) {
    const named = scheduled ? { draft, scheduled } : { draft };
    // An old address with no page of its own is matched as it is spelled: a page's at another spelling is not its file.
    const files = isFolderAddress(route)
      ? [`static${route}index.html`, `static${route.replace(/\/$/, '')}.html`].filter((file) => isPlainFile(join(dir, file)))
      : filesAtAddress(join(dir, 'static'), route).map((file) => relative(dir, file).split(sep).join('/'));
    for (const file of files) out.push({ file, route, ...named });
    // A Markdown copy of the page there (left from before it was a draft, say) publishes its words for AI agents.
    const copy = `static${markdownMirrorRoute(route)}`;
    if (isPlainFile(join(dir, copy)) && (isFolderAddress(route) || spelledExactly(dir, join(dir, copy))))
      out.push({ file: copy, route: markdownMirrorRoute(route), ...named, markdown: true });
  }
  return out;
}

/**
 * The addresses the website keeps back, each with the draft it would show: every draft page's and draft entry's own,
 * and each old address that leads to one. `live` is the published state of `state`. `scheduled` marks one that shows an
 * entry scheduled for later rather than a draft. `answered` marks one the website's
 * own page answers at instead (route/index.html): a collection's archive page, or an old address kept working there.
 */
export function withheldRoutes(
  state: ProjectState,
  live: ProjectState
): Array<{ route: string; draft: string; scheduled?: true; answered?: true }> {
  if (live === state) return [];
  const kept = new Set(liveRedirects(live).map((r) => r.from.toLowerCase()));
  const keptPages = redirectPages(live).map((r) => r.from.toLowerCase());
  const shown = new Set(siteEntries(live).map((e) => e.route.toLowerCase()));
  // A collection's archive page shows at a draft's address made before archive pages: its own page there is the
  // archive's, so only another file at that address (a copy of the draft as route.html) would publish the draft.
  // So does the page of an old address kept at a draft page's address, sending visitors on until it is published (#1363).
  const answered = new Set([...archivePages(live).map((p) => p.route.toLowerCase()), ...keptPages]);
  // An entry left out though it is out of drafts is waiting for its time.
  const waiting = (e: SiteEntry | undefined) => (e?.entry.draft === false ? { scheduled: true as const } : {});
  const routes: Array<{ route: string; draft: string; scheduled?: true }> = [
    ...Object.values(state.pages)
      .filter((p) => !Object.hasOwn(live.pages, p.id))
      .map((p) => ({ route: p.route, draft: p.title })),
    ...siteEntries(state)
      .filter((e) => !shown.has(e.route.toLowerCase()))
      .map((e) => ({ route: e.route, draft: e.entry.title, ...waiting(e) })),
    ...liveRedirects(state)
      .filter((r) => !kept.has(r.from.toLowerCase()))
      .map((r) => ({ route: r.from, draft: r.title, ...waiting(r.entry) }))
  ];
  return routes.map((r) => (answered.has(r.route.toLowerCase()) ? { ...r, answered: true as const } : r));
}

/** A route module SvelteKit builds a page with: a page, a layout or a load, or an endpoint (never a backup's name). */
const ROUTE_MODULE = /^\+(?:page|layout|server)(?:@[^.]*)?(?:\.server)?\.(?:svelte|[cm]?[jt]s)$/;

/**
 * A file of the author's own at an address the website keeps back from a draft but answers at with a page of its own
 * (withheldRoutes' `answered`: an old address kept working there, say), in the staged copy `dir`: a copy of the page in
 * static/, or a route module beside or around the generated page there (a layout, a load, an endpoint) that
 * generated-manifest.json does not list as SiteOrigin Studio's. Built with the website's page, it would publish what
 * the author kept back. Null when there is none.
 */
export async function answeredAddressFile(
  dir: string,
  state: ProjectState,
  live: ProjectState
): Promise<{ file: string; route: string; draft: string } | null> {
  const answered = withheldRoutes(state, live).filter((r) => r.answered);
  if (!answered.length) return null;
  const owned = new Set(
    Object.keys((JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '{}') as { files?: Record<string, string> }).files ?? {})
  );
  for (const { route, draft } of answered) {
    const copy = `static${route}index.html`;
    if (isPlainFile(join(dir, copy))) return { file: copy, route, draft };
    const folder = dirname(redirectFile(route));
    const names = await fs.readdir(join(dir, folder)).catch(() => [] as string[]);
    // An error page there shows only for a page that fails, never in place of the old address's.
    const file = names.map((n) => `${folder}/${n}`).find((f) => ROUTE_MODULE.test(basename(f)) && !owned.has(f));
    if (file) return { file, route, draft };
  }
  return null;
}

/**
 * Notes for an editable project with drafts or scheduled entries: they are kept to edit, and its own build leaves them
 * out. Each is named as what it is (#6504).
 */
export function draftSourceNotes(state: ProjectState): string[] {
  const { drafts, draftEntries, draftLinks } = publicationPlan(state);
  const entries = withheldEntries(draftEntries);
  const named = (one: string, many: string, titles: string[]) =>
    titles.length ? [`${titles.length === 1 ? one : many} ${listNames(titles)}`] : [];
  // Draft collection entries are kept as draft pages are.
  const draftNames = [...drafts.map((p) => p.title), ...entries.drafts.map((e) => e.entry.title)];
  const groups = [
    ...named('the draft', 'the drafts', draftNames),
    ...named(
      'the scheduled entry',
      'the scheduled entries',
      entries.scheduled.map((e) => e.entry.title)
    )
  ];
  if (!groups.length) return [];
  const kept = groups.join(' and ');
  const notes = [
    `${kept[0].toUpperCase()}${kept.slice(1)} ${draftNames.length + entries.scheduled.length === 1 ? 'is' : 'are'} kept in the project to edit in SiteOrigin Studio, and left out of its website build.`
  ];
  if (draftLinks.length) {
    const waiting = withheldTargets(state, draftLinks);
    notes.push(
      !waiting.scheduled
        ? `These links on published pages go to drafts, which the exported project's own build leaves out. Change them or publish the drafts before building it:`
        : waiting.drafts
          ? `These links on published pages go to drafts or scheduled entries, which the exported project's own build leaves out. Change them, or publish the drafts and export again after the scheduled times, before building it:`
          : `These links on published pages go to scheduled entries, which the exported project's own build leaves out. Change them, or export again after the scheduled times, before building it:`,
      ...draftLinks.map((l) => describeDraftLink(state, l))
    );
  }
  return notes;
}

/** Content hash of everything an export reads: source, public files, the canonical documents and Vercel's rules. */
export async function projectFingerprint(dir: string): Promise<string> {
  return (await projectInventory(dir)).fingerprint;
}

/**
 * `fn` over every item, a few at a time: enough to overlap the disk's waits, never so many open files that one fails
 * to open. Results in the items' order.
 */
export async function inBatches<T, R>(items: T[], fn: (item: T) => Promise<R>, size = 16): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    // Every one of a batch is done before a failure among them is thrown: nothing is still running once it is.
    const settled = await Promise.allSettled(items.slice(i, i + size).map(fn));
    const failed = settled.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    for (const r of settled) out.push((r as PromiseFulfilledResult<R>).value);
  }
  return out;
}

/** Hashes of a project's files an export has taken, by absolute path, each with the stamp it stands for. */
export type ExportHashes = Map<string, { stamp: string; hash: string }>;

// A cached pass mostly consists of these checks, twice per picture. One stat callback
// avoids the extra promises from the async filesystem wrapper for each of thousands
// of files. Any failure means we have to read the file rather than trust an old hash.
function inventoryStat(abs: string): Promise<BigIntStats | null> {
  perf.count('files.stats');
  return new Promise((resolve) => {
    try {
      nodeFs.stat(abs, { bigint: true }, (error, value) => resolve(error ? null : value));
    } catch {
      resolve(null);
    }
  });
}

/**
 * The SHA-256 of the file at `abs`, from `known` when it holds one under the stamp the path has now. A hash is kept (in
 * `kept`) only when its file was read whole without changing, and had been left alone for `settleMs` before it was
 * looked at (statTrusted, the rule the session's own hashes follow): any later write to it changes its stamp, and the
 * file is read again. Anything else is read as it always was.
 */
async function stableHash(
  abs: string,
  known: ExportHashes,
  kept: ExportHashes,
  settleMs: number
): Promise<{ hash: string; stamp: string | null; trusted: boolean }> {
  const started = Date.now();
  const before = await inventoryStat(abs);
  if (before) {
    const stamp = stampOf(before);
    // Trusted now, as when it was kept: a later rule (a longer settleMs) or a clock set back says otherwise.
    const trusted = statTrusted(before, started, settleMs);
    const held = known.get(abs);
    if (held?.stamp === stamp && trusted) {
      kept.set(abs, held);
      return { hash: held.hash, stamp, trusted };
    }
    const read = await hashFileAt(abs, countExportRead);
    if (typeof read !== 'string') {
      // The path still reaches the file read, unchanged; where a path's stat and a handle's are taken the same way
      // (everywhere but Windows), they must name the same file too.
      const after = await lookAt(abs);
      const same =
        typeof after !== 'string' &&
        stampOf(after) === stamp &&
        (await handleStamp(abs)) === read.stamp &&
        (process.platform === 'win32' || read.stamp === stamp);
      if (same && trusted) kept.set(abs, { stamp, hash: read.hash });
      return { hash: read.hash, stamp, trusted: same && trusted };
    }
  }
  return { hash: sha(await readExportFile(abs)), stamp: null, trusted: false };
}

/**
 * What a fingerprint pass saw of each file, by project path: the stamp it was looked at with, and whether that stamp
 * stands for the file's bytes (statTrusted when it was looked at, read without changing).
 */
export type InventoryStamps = Map<string, { stamp: string | null; trusted: boolean }>;

/**
 * Whether the project changed between two fingerprint passes: its fingerprint, or the stamp of any file the first
 * pass could trust. A write to such a file always changes its stamp (its change time moves on), so this also sees a
 * file changed and put back as it was while the project was being copied, which the fingerprint alone cannot.
 */
export function inventoryChanged(
  before: { fingerprint: string; stamps: InventoryStamps },
  after: { fingerprint: string; stamps: InventoryStamps }
): boolean {
  if (before.fingerprint !== after.fingerprint) return true;
  for (const [rel, seen] of before.stamps) if (seen.trusted && after.stamps.get(rel)?.stamp !== seen.stamp) return true;
  return false;
}

/**
 * The project's fingerprint (projectFingerprint), with the SHA-256 of each file it read by project path (forward
 * slashes, as the disk spells it): the regular files under src/, static/ and siteorigin/, and vercel.json. With
 * `cache`, a file whose stamp shows it unchanged since an earlier pass is not read again (stableHash), and the cache
 * then holds this pass's files only.
 */
export async function projectInventory(
  dir: string,
  opts: { cache?: ExportHashes; settleMs?: number; roots?: readonly string[] } = {}
): Promise<{ fingerprint: string; hashes: Map<string, string>; stamps: InventoryStamps }> {
  const parts: string[] = [];
  const hashes = new Map<string, string>();
  const stamps: InventoryStamps = new Map();
  const known = opts.cache ?? new Map();
  const kept: ExportHashes = new Map();
  // Most passes can reuse a settled file's hash. Use the check's own promise and one portable
  // path per file. The fingerprint still uses the file's original path on this platform.
  const hashOf = opts.cache
    ? (abs: string) => stableHash(abs, known, kept, opts.settleMs ?? 3000)
    : async (abs: string) => ({ hash: sha(await readExportFile(abs)), stamp: null, trusted: false });
  const files: Array<{ path: string; rel: string }> = [];
  for (const top of ['src', 'static', 'siteorigin'])
    for (const f of (await listFiles(join(dir, top))).filter((n) => !n.endsWith('.tmp')).sort()) {
      const path = `${top}/${f}`;
      const rel = sep === '/' ? path : path.split(sep).join('/');
      if (rel !== SAMPLE_REVIEWS_FILE) files.push({ path, rel });
    }
  const found = await inBatches(files, ({ path }) => hashOf(join(dir, path)), opts.cache ? 16 : 1);
  files.forEach(({ path, rel }, i) => {
    hashes.set(rel, found[i].hash);
    stamps.set(rel, { stamp: found[i].stamp, trusted: found[i].trusted });
    parts.push(`${path}:${found[i].hash}`);
  });
  // Read only as a plain file: anything else there (a pipe, say) is no file of the website's.
  const vercel = isPlainFile(join(dir, VERCEL_CONFIG_FILE)) ? await readExportFile(join(dir, VERCEL_CONFIG_FILE)).catch(() => null) : null;
  if (vercel) {
    const hash = sha(vercel);
    hashes.set(VERCEL_CONFIG_FILE, hash);
    parts.push(`${VERCEL_CONFIG_FILE}:${hash}`);
  }
  // With `roots`, those files at the project's top too (a publication's package.json and lockfile, #1154), so two of
  // them changed one after the other while the copy was made are never published as a pair that never was.
  for (const rel of [...(opts.roots ?? [])].filter((r) => r !== VERCEL_CONFIG_FILE).sort()) {
    // Read only as a plain file, and known by its stamp as the files above are, so one written and put back between
    // two passes is seen too.
    const found = isPlainFile(join(dir, rel)) ? await hashOf(join(dir, rel)).catch(() => null) : null;
    hashes.set(rel, found?.hash ?? '-');
    if (found) stamps.set(rel, { stamp: found.stamp, trusted: found.trusted });
    parts.push(`${rel}:${found?.hash ?? '-'}`);
  }
  if (opts.cache) {
    opts.cache.clear();
    for (const [abs, held] of kept) opts.cache.set(abs, held);
  }
  return { fingerprint: sha(parts.join('\n')), hashes, stamps };
}

/**
 * Puts the staged project's vercel.json (its redirect and caching rules for Vercel, the redirects already without the
 * drafts) at the root of the built website, where Vercel reads it when that folder is deployed: in every website export
 * (#3101), and in a publish straight to Vercel (`provider`), never to another host. Only the one SiteOrigin Studio
 * generated goes (a vercel.json of the author's own beside package.json configures their project, not the website). A
 * file of the author's own already in the website (from static/) is never replaced: the reason the export stops is
 * returned.
 */
export async function deliverVercelConfig(
  project: string,
  out: string,
  live: ProjectState,
  provider: HostingProviderId | null = null
): Promise<string | null> {
  if (provider !== null && provider !== 'vercel') return null;
  // A publish straight to Vercel (#2642) uploads only the built website: its rules go there as the site makes them,
  // whatever lies beside package.json (an author's own vercel.json configures their project, and is never uploaded).
  if (provider === 'vercel') {
    const made = generateVercelConfig(live);
    if (made === null) return null;
    const there = join(out, VERCEL_CONFIG_FILE);
    if (existsSync(there) && tunesCachingOnly(made)) return null;
    if (existsSync(there))
      return `static/${VERCEL_CONFIG_FILE} takes the place of the redirect and caching rules SiteOrigin Studio writes for Vercel. Delete or rename it, then publish again.`;
    await fs.writeFile(there, made);
    return null;
  }
  // leaveOutDrafts lists in the manifest exactly the generated files the staged copy has.
  let manifest: { files?: Record<string, string> } = {};
  try {
    manifest = JSON.parse((await readExportText(join(project, MANIFEST_PATH))) ?? '{}');
  } catch {
    return null;
  }
  // A vercel.json of the author's own beside package.json configures their Vercel project (yieldsToOwnFile): the
  // exported website still carries the rules the site makes (#3101).
  const listed = Object.hasOwn(manifest.files ?? {}, VERCEL_CONFIG_FILE) && isPlainFile(join(project, VERCEL_CONFIG_FILE));
  const config = listed ? await readExportFile(join(project, VERCEL_CONFIG_FILE)) : generateVercelConfig(live);
  if (config === null) return null;
  const there = join(out, VERCEL_CONFIG_FILE);
  // One of the author's own (from static/) takes the place of a vercel.json that only tunes caching.
  if (existsSync(there) && tunesCachingOnly(config.toString('utf8'))) return null;
  if (existsSync(there))
    return `static/${VERCEL_CONFIG_FILE} takes the place of the redirect and caching rules SiteOrigin Studio writes for Vercel. Delete or rename it, then export again.`;
  await fs.writeFile(there, config);
  return null;
}

/**
 * Why the redirect rules a publish straight to a host (`provider`) needs (#2642) are not in the staged project at
 * `project`, or null when they are: `_redirects` for Cloudflare Pages and Netlify, `.htaccess` for the author's own web
 * server (#3101). A file of the author's own there is never written over (leaveOutDrafts), and the host would then serve
 * the old addresses as pages that are there, or not at all: the publish stops instead of going out without them.
 * Vercel's go with the website (deliverVercelConfig).
 */
export async function hostRulesStop(project: string, live: ProjectState, provider: HostingProviderId): Promise<string | null> {
  if (provider === 'vercel' || generateHostRedirects(live) === null) return null;
  // Apache's file holds a rule only for an old address it can write (unwrittenApacheRules).
  if (provider === 'web-server' && !/^[ \t]*RedirectMatch[ \t]/m.test(generateHtaccess(live) ?? '')) return null;
  const file = provider === 'web-server' ? HTACCESS_FILE : HOST_REDIRECTS_FILE;
  const host = provider === 'web-server' ? 'Apache and LiteSpeed' : provider === 'netlify' ? 'Netlify' : 'Cloudflare Pages';
  let manifest: { files?: Record<string, string>; pending?: Record<string, string> } = {};
  try {
    manifest = JSON.parse((await readExportText(join(project, MANIFEST_PATH))) ?? '{}');
  } catch {
    // Read as listing nothing: the rules are then the author's.
  }
  const staged = isPlainFile(join(project, file)) ? await readExportText(join(project, file)) : null;
  // The app's own: listed as generated, or written and waiting to be listed (a restore whose list was not saved).
  const ours =
    staged !== null &&
    (Object.hasOwn(manifest.files ?? {}, file) || (Object.hasOwn(manifest.pending ?? {}, file) && manifest.pending![file] === sha(staged)));
  if (ours) return null;
  return `The website has its own ${file}, which would take the place of the redirect rules SiteOrigin Studio writes for ${host}, so nothing was published. ${provider === 'web-server' ? 'Delete or rename it (moving the lines you need into the host’s own settings)' : 'Delete or rename it'}, then publish again.`;
}

/** Where an exported project's sync script is (#680), and the package script that runs it. */
export const SYNC_SCRIPT = 'scripts/sync-sources.mjs';
export const SYNC_COMMAND = 'node scripts/sync-sources.mjs';
/** How the sync script's first line says it is this app's (see scripts/sync-cli.ts). */
const OWNED_SYNC_SCRIPT = /^\/\/ Generated by SiteOrigin Studio\./;
/**
 * The theme the sync script makes the website's pages with (#2125), beside it: the script carries no theme of its own
 * (#5059). What the generator reads of the theme, none of its files (the project has copies of those).
 */
export const SYNC_THEME = 'scripts/sync-theme.json';
/** What the theme file says first, so it is known as this app's. */
export const SYNC_THEME_NOTE = 'Generated by SiteOrigin Studio. Do not edit: exporting the project again writes it again.';

/**
 * Give the sync the project's theme, and every other theme the project's sections come from (#5059), with the releases
 * kept beside newer ones that the project uses (#5350, #5352), or take away the theme file this app wrote when it needs
 * none. Whether the project's theme is there for the sync.
 */
async function writeSyncTheme(dest: string, state: ProjectState | null): Promise<boolean> {
  const file = join(dest, SYNC_THEME);
  const there = await readIfExists(file);
  let note: unknown;
  try {
    note = there === null ? undefined : (JSON.parse(there) as { note?: unknown })?.note;
  } catch {
    note = undefined;
  }
  // A file of the author's own at that name stays theirs: the sync then has no theme, and says so.
  if (there !== null && note !== SYNC_THEME_NOTE) return false;
  // The release the project adopted (#5351), so the sync makes its pages as the app does, and the file stays the same
  // when a newer release of its theme installs.
  const pack = state?.site ? findSiteTheme(state) : undefined;
  if (pack) {
    // How the theme was installed on this computer is no part of it: the file stays the same whichever way it came.
    const data = ({ previews: _previews, installOrigin: _origin, ...theme }: ThemePack) => (void [_previews, _origin], theme);
    const used = Object.values(state!.components ?? {});
    // Of another theme, only the sections the project uses (what the sync reads of them), never its whole catalogue.
    const others = [...new Set(used.flatMap((d) => d.provenance?.pack ?? []))]
      .filter((id) => id !== pack.id)
      .sort()
      .flatMap((id) => findTheme(id) ?? [])
      .map((t) => ({ ...data(t), components: t.components.filter((c) => used.some((d) => d.id === c.id)) }));
    // Every other release that a section of the project is exactly from (#5352), of only the sections the project uses,
    // so the sync reads them against their own release as the app does: their outlines and plain-HTML pages. One kept
    // beside a newer release, one whose theme's newer release didn't load this time, and a newer release of the site's
    // own theme a section was updated to while the site stays on the release it adopted.
    const sectionReleases = [...new Set(used.flatMap((d) => shippedReleases(d)))]
      .filter((t) => !!t.digest && t !== (t.id === pack.id ? pack : findTheme(t.id)))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.digest! < b.digest! ? -1 : 1))
      .map((t) => ({ ...data(t), components: t.components.filter((c) => used.some((d) => d.id === c.id)) }));
    const kept = sectionReleases.length ? { kept: sectionReleases } : {};
    await fs.writeFile(file, toJson({ note: SYNC_THEME_NOTE, theme: data(pack), ...(others.length ? { others } : {}), ...kept }));
    return true;
  }
  if (there !== null) await fs.rm(file, { force: true });
  return false;
}

/**
 * Give an exported project with external sources the script that syncs them without the app (#680), `cli` its text,
 * and `npm run sync` to run it; take away the ones this app wrote from a project that has none any more. A script or
 * a `sync` command of the author's own is left as it is. Whether the project can be synced with npm run sync.
 */
export async function writeSyncScript(dest: string, state: ProjectState, cli: string | null): Promise<boolean> {
  const sources = Object.keys(state.sources ?? {}).length > 0;
  const file = join(dest, SYNC_SCRIPT);
  const there = await readIfExists(file);
  const owned = there !== null && OWNED_SYNC_SCRIPT.test(there);
  const pkgPath = join(dest, 'package.json');
  const text = await readIfExists(pkgPath);
  let pkg: { scripts?: Record<string, string> } | null = null;
  try {
    const parsed = text === null ? null : (JSON.parse(text) as unknown);
    pkg = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as { scripts?: Record<string, string> }) : null;
  } catch {
    pkg = null;
  }
  const scripts = pkg?.scripts && typeof pkg.scripts === 'object' && !Array.isArray(pkg.scripts) ? pkg.scripts : null;
  const command = scripts && Object.hasOwn(scripts, 'sync') ? scripts.sync : undefined;
  const write = (next: { scripts?: Record<string, string> }) => fs.writeFile(pkgPath, jsonAsWritten(text, next));
  // A source export whose script this build cannot give (it was built without one) leaves what the copy has as it is.
  if (sources && cli === null) return owned && command === SYNC_COMMAND;
  if (sources) {
    if (!pkg || (there !== null && !owned)) {
      // The author's own sync, or none: no theme of this app's for a script that is not.
      await writeSyncTheme(dest, null);
      return false;
    }
    await fs.mkdir(dirname(file), { recursive: true });
    await fs.writeFile(file, cli!);
    // Without its theme beside it (a file of the author's own has the name), the script syncs nothing.
    const themed = await writeSyncTheme(dest, state);
    if (command === undefined) await write({ ...pkg, scripts: { ...(scripts ?? {}), sync: SYNC_COMMAND } });
    return themed && (command ?? SYNC_COMMAND) === SYNC_COMMAND;
  }
  // No sources: the script this app wrote goes, and the command that ran it with it, and its theme. The author's own stay.
  await writeSyncTheme(dest, null);
  if (!owned) return false;
  await fs.rm(file, { force: true });
  await fs.rmdir(dirname(file)).catch(() => undefined);
  if (pkg && scripts && command === SYNC_COMMAND) {
    const { sync: _sync, ...rest } = scripts;
    void _sync;
    await write({ ...pkg, scripts: rest });
  }
  return false;
}

/**
 * Give a Git publication that publishes its scheduled entries itself (#5510) the sync script, `cli` its text, and the
 * theme it makes the website's pages with, as a sourced export has them, for its workflow to run with DUE_FLAG. No
 * `npm run sync`: the publication has no sources to sync.
 */
export async function writeScheduledScript(dest: string, state: ProjectState, cli: string): Promise<void> {
  const file = join(dest, SYNC_SCRIPT);
  await fs.mkdir(dirname(file), { recursive: true });
  await fs.writeFile(file, cli);
  await writeSyncTheme(dest, state);
}

/** `value` as JSON written the way `text` was: its own indentation (the template's tabs), its line ends, and a line end after. */
const jsonAsWritten = (text: string | null, value: unknown): string =>
  `${JSON.stringify(value, null, text?.match(/^\{\r?\n([ \t]+)"/)?.[1] ?? '\t')}\n`.replace(/\n/g, text?.includes('\r\n') ? '\r\n' : '\n');

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The JSON object `text` holds, or null for none, or for text that is not one. */
const jsonObject = (text: string | null): Record<string, unknown> | null => {
  try {
    const parsed: unknown = text === null ? null : JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
};

/** Whether a string anywhere in `value` holds `name` as a whole name, not as part of a longer word. */
function namesAnywhere(value: unknown, name: string): boolean {
  const word = new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{M}\\p{N}])`, 'u');
  const walk = (v: unknown): boolean =>
    typeof v === 'string' ? word.test(v) : Array.isArray(v) ? v.some(walk) : isRecord(v) ? Object.values(v).some(walk) : false;
  return walk(value);
}

/**
 * Name an editable project handed over after its site as it is called now (#2755), so a project reused for another
 * client and renamed carries nothing of the first one's name in its own files: siteorigin.project.json's name, and
 * package.json's with its lockfile's while they still have the name SiteOrigin Studio gave them. A package name of
 * the developer's own stays, the lockfile following it, and the record of the app's goes. The author's own name for
 * the working copy is theirs alone, as a publication leaves it out. The name the Business starter wrote its sample
 * text with is kept only while the project handed on still names it (in anything but the private brief and to-do
 * list), for Project health to know that text by; otherwise the site's own stands in for it.
 */
export async function nameExportedProject(dest: string, state: ProjectState): Promise<void> {
  // Written in place of the staged copy's file, with its permissions, only when it changes: a copied file may be read-only.
  const rewrite = async (path: string, text: string | null, next: string) => {
    if (next !== text) await atomicWrite(path, next, { durable: false, mode: (await fs.stat(path)).mode & 0o777, replaceEntry: true });
  };
  const manifestPath = join(dest, MANIFEST_FILE);
  const manifestText = await fs.readFile(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText) as ProjectManifest;
  const name = state.site.name;
  manifest.name = name;
  delete manifest.workingCopyName;
  const generated = typeof manifest.generatedPackageName === 'string' ? manifest.generatedPackageName : null;
  const pkgPath = join(dest, 'package.json');
  const pkgText = await readIfExists(pkgPath);
  const pkg = jsonObject(pkgText);
  const own = generated && pkg?.name !== generated;
  // The package's name from here on: the site's while it is the app's, otherwise the developer's.
  const next = !generated || !pkg ? null : own ? (typeof pkg.name === 'string' ? pkg.name : null) : packageNameFor(name);
  if (generated && pkg && next !== null && next !== generated) {
    if (!own) await rewrite(pkgPath, pkgText, jsonAsWritten(pkgText, { ...pkg, name: next }));
    // The lockfile names the package as package.json does, at its top and for the project's own entry.
    const lockPath = join(dest, 'package-lock.json');
    const lockText = await readIfExists(lockPath);
    const lock = jsonObject(lockText);
    const root = lock && isRecord(lock.packages) && isRecord(lock.packages['']) ? lock.packages[''] : null;
    // Rewritten only for a name it changes: one it has of its own is left exactly as it is.
    if (lock && (lock.name === generated || root?.name === generated)) {
      if (lock.name === generated) lock.name = next;
      if (root?.name === generated) root.name = next;
      await rewrite(lockPath, lockText, jsonAsWritten(lockText, lock));
    }
  }
  if (generated && !own && next !== null) manifest.generatedPackageName = next;
  else delete manifest.generatedPackageName;
  const starter = manifest.starterSiteName;
  if (typeof starter === 'string' && starter !== name) {
    const { manifest: _manifest, brief: _brief, tasks: _tasks, ...handed } = state;
    if (!namesAnywhere(handed, starter)) manifest.starterSiteName = name;
  }
  await rewrite(manifestPath, manifestText, jsonAsWritten(manifestText, manifest));
}

/**
 * Make an exported source project ready to hand over: the current README and notices, and the sync script its sources
 * need. `bound` is the host the project publishes to, which the README's handover section names (#2642).
 */
export async function finishExportedSource(
  dest: string,
  state: ProjectState,
  syncCli: string | null = null,
  bound: HandoverHost | null = null
) {
  const syncs = await writeSyncScript(dest, state, syncCli);
  await writeSamplePicturesNotice(dest, state);
  await writeStockPhotoCredits(dest, state);
  const readmePath = join(dest, 'README.md');
  const readme = await readIfExists(readmePath);
  // An image cropped or rotated keeps its original (#1932), which an editable export holds out of the build.
  const originals = Object.values(state.assets.assets).some((a) => !!a.edit);
  const published = await readHandoverPublication(dest);
  if (readme === null || isGeneratedReadme(readme))
    await fs.writeFile(
      readmePath,
      projectReadme(
        state.site.name,
        publicationPlan(state).drafts.length > 0,
        themeNotice(siteTheme(state), noticeFilesIn(dest), componentThemesNotice(state)),
        siteEntries(state).some((e) => isDraftEntry(e.entry)),
        syncs,
        installedThemeRequirement(state),
        runsOnNode(state.site),
        originals,
        projectHandover(
          state,
          [...siteTrees(state), ...templateTrees(state).map(({ tree, label }) => ({ tree, label }))],
          bound,
          published
        ),
        isShopifyConnection(state.site.shopify)
      )
    );
  // A site that searches through SearchSocket gets a starting point for indexing it, never in place of the owner's own.
  if (searchProvider(state.site) === 'searchsocket' && !existsSync(join(dest, SEARCHSOCKET_CONFIG_FILE)))
    await fs.writeFile(join(dest, SEARCHSOCKET_CONFIG_FILE), SEARCHSOCKET_CONFIG);
}

/**
 * The notice a source export carries, beside package.json, for the sample pictures of SiteOrigin's own themes (#3803,
 * #5061). The name is the app's: an export writes it while the project has such a picture and removes it otherwise,
 * leaving the owner's own NOTICE.md alone.
 */
export const SAMPLE_PICTURES_NOTICE_FILE = 'SAMPLE-PICTURES-NOTICE.md';

/** What it says: true of every first-party theme's pictures, because the loader takes no other licence for them. */
export const SAMPLE_PICTURES_NOTICE = `# Sample pictures

The sample pictures in this project that came with SiteOrigin Studio's themes are original, fictional, AI-generated images. They do not depict real people or real places.

They are dedicated to the public domain under CC0 1.0 Universal (${BUNDLED_SAMPLE_LICENSE}): https://creativecommons.org/publicdomain/zero/1.0/. Anyone may copy, change, publish and use them for any purpose, without asking permission or giving credit.
`;

/** Is `rel` a plain file inside `dir`: never a folder or a link, nor a path that climbs out of it? */
const fileIn = (dir: string, rel: unknown): boolean => {
  if (typeof rel !== 'string' || !rel || isAbsolute(rel) || rel.split(/[\\/]/).includes('..')) return false;
  try {
    return lstatSync(join(dir, rel)).isFile();
  } catch {
    return false;
  }
};

/**
 * Whether the copy of a project in `dir` ships a first-party theme's sample picture (#5061): one its library records
 * under that theme's sample licence (AssetRecord.sampleLicense) whose file, one of its responsive copies, or (for a
 * cropped picture) the original it was made from, is there. The record says so, not the themes loaded now: the picture
 * is the same after the site moves to another theme, or the theme that gave it is updated or removed. An unsigned
 * theme's pictures are under their own licences, which the notice says nothing about.
 */
export function shipsSamplePictures(dir: string, state: ProjectState): boolean {
  return Object.values(state.assets.assets).some(
    (record) =>
      !!record &&
      record.sampleLicense === BUNDLED_SAMPLE_LICENSE &&
      [record.file, ...(record.variants ?? []).map((v) => v.file), record.edit?.source.file].some((f) => fileIn(dir, f))
  );
}

/**
 * Write the sample pictures' notice into a copy of a project that ships one, and take it out of one that ships none
 * (#3803): an earlier pass over the same copy (a published-only one drops pictures) may have written it. A file there
 * already is replaced, not written through (it may be read-only); a folder or link of that name is left alone.
 */
export async function writeSamplePicturesNotice(dir: string, state: ProjectState): Promise<void> {
  const file = join(dir, SAMPLE_PICTURES_NOTICE_FILE);
  const there = await fs.lstat(file).catch(() => null);
  if (there && !there.isFile()) return;
  if (there) await fs.rm(file, { force: true });
  if (shipsSamplePictures(dir, state)) await fs.writeFile(file, SAMPLE_PICTURES_NOTICE);
}

/**
 * The credits a source export carries, beside package.json, for the photos the stock photo search added (#5205). The
 * name is the app's: an export writes it while the project ships such a photo and removes it otherwise.
 */
export const STOCK_PHOTO_CREDITS_FILE = 'STOCK-PHOTO-CREDITS.md';

/** Text from a photo's credit as Markdown shows it, never as Markdown or HTML of its own. */
/** An https address as a Markdown autolink holds it, percent-encoded by the URL parser (no space, < or >), or ''. */
const linkText = (s: string): string => {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !/[\s<>]/.test(u.href) ? u.href : '';
  } catch {
    return '';
  }
};

const creditText = (s: string) => s.replace(/[\\`*_{}[\]()#+!|<>~&]/g, (c) => `\\${c}`).replace(/\s+/g, ' ');

/**
 * The stock photos the copy of a project in `dir` ships, each once, in the library's order: those whose record keeps a
 * stock photo's credit (AssetRecord.stockSource) and whose file, a responsive copy, or (cropped) the original is there.
 */
export function shippedStockPhotos(dir: string, state: ProjectState): AssetRecord[] {
  return Object.values(state.assets.assets).filter(
    (record) =>
      !!record?.stockSource &&
      record.kind === 'image' &&
      [record.file, ...(record.variants ?? []).map((v) => v.file), record.edit?.source.file].some((f) => fileIn(dir, f))
  );
}

/** What the credits say: why they are kept, then each photo, by its file, with its credit, page and licence. */
export function stockPhotoCredits(photos: readonly AssetRecord[]): string {
  const lines = photos.flatMap((record) => {
    const s = record.stockSource;
    if (!s) return [];
    const title = s.title?.trim() ? `"${creditText(s.title.trim())}", ` : '';
    const by = s.creator?.trim() ? `photo by ${creditText(s.creator.trim())} on ` : 'photo from ';
    const link = linkText(s.landingUrl);
    const license = linkText(s.licenseUrl);
    return [
      `- \`${record.file}\`: ${title}${by}${creditText(stockSourceName(s.source))} (${creditText(stockLicenseName(s.license, s.licenseVersion))}).` +
        (link ? ` Source: <${link}>.` : '') +
        (license ? ` License: <${license}>.` : '')
    ];
  });
  return `# Stock photo credits

These photos were added with SiteOrigin Studio's stock photo search, from Openverse (https://openverse.org). Each was offered free to use: dedicated to the public domain under CC0 1.0, or marked with the Public Domain Mark 1.0 as free of known copyright restrictions. Neither asks for credit. The credits are kept here as a record, and as a courtesy to the people who made them.

${lines.join('\n')}
`;
}

/**
 * Write the stock photos' credits into a copy of a project that ships one, and take them out of one that ships none:
 * an earlier pass over the same copy (a published-only one drops pictures) may have written them. A file there
 * already is replaced, not written through (it may be read-only); a folder or link of that name is left alone.
 */
export async function writeStockPhotoCredits(dir: string, state: ProjectState): Promise<void> {
  const file = join(dir, STOCK_PHOTO_CREDITS_FILE);
  const there = await fs.lstat(file).catch(() => null);
  if (there && !there.isFile()) return;
  if (there) await fs.rm(file, { force: true });
  const photos = shippedStockPhotos(dir, state);
  if (photos.length) await fs.writeFile(file, stockPhotoCredits(photos));
}

/** SearchSocket's configuration file, at the root of the project beside package.json. */
export const SEARCHSOCKET_CONFIG_FILE = 'searchsocket.config.ts';

/**
 * The SearchSocket configuration a Source export starts with while Site search uses Upstash search: index the built
 * website's pages, as `npm run build` writes them. It holds no secret: the keys indexing needs come from the
 * environment it runs in, and the website only ever asks the service's public search address.
 */
export const SEARCHSOCKET_CONFIG = `// Written by SiteOrigin Studio because Site settings choose Upstash search (SearchSocket) for Site search. It is
// yours to change: an export never writes it again while it is here.
//
// Upstash search is SearchSocket (https://github.com/gregpriday/searchsocket) with its index in Upstash Vector, not the
// separate Upstash Search product. It takes three things:
//
// 1. An Upstash Vector index: Hybrid, embedding with openai/text-embedding-3-small (dense) and BM25 (sparse), so it
//    embeds the text itself. Upstash no longer offers the bge-large-en-v1.5 model SearchSocket's Quickstart names.
//    Create it at https://console.upstash.com/vector and copy its UPSTASH_VECTOR_REST_URL and
//    UPSTASH_VECTOR_REST_TOKEN.
// 2. A deployment running SearchSocket's search endpoint (/api/search), with both variables set on its server, as
//    https://github.com/gregpriday/searchsocket#quickstart sets it up. It must let this website's address ask it
//    (api.cors.allowOrigins in its own configuration).
// 3. Its public search address, pasted into Site settings › Site search.
//
// This file indexes this website once it is built, reading the same two variables from the environment it runs in:
//
//   npm run build
//   npx searchsocket index
//
// (or add SearchSocket's Vite plugin and set SEARCHSOCKET_AUTO_INDEX=1 to index on every build). Keep the keys out of this file and out of
// the website: visitors' browsers only ever ask the public search address. Index into the same project and scope the
// deployment searches: give project.id (and scope) here as that deployment has them.
//
// Pages left out of site search in SiteOrigin Studio say so themselves (searchsocket:noindex). Whether search engines
// may list a page is a separate setting, so robots noindex is not read as one.
export default {
\tsource: {
\t\tmode: 'static-output',
\t\tstaticOutputDir: 'build'
\t},
\textract: {
\t\trespectRobotsNoindex: false
\t}
};
`;

/** A page per route can mean hundreds of siblings. Two reads at a time overlap the waits
 * without making many readers contend for the same folder. Reserve each folder's place before
 * its read starts so the order is still depth first even when a later read finishes first.
 */
export async function listFiles(dir: string, base = ''): Promise<string[]> {
  type Listing = (string | Listing)[];
  const root: Listing = [];
  let level = [{ base, entries: root }];
  while (level.length) {
    const next: typeof level = [];
    await eachAtMost(2, level, async ({ base, entries }) => {
      for (const e of await fs.readdir(join(dir, base), { withFileTypes: true }).catch(() => [])) {
        const rel = base ? join(base, e.name) : e.name;
        if (e.isDirectory()) {
          const children: Listing = [];
          entries.push(children);
          next.push({ base: rel, entries: children });
        } else if (e.isFile()) entries.push(rel);
      }
    });
    level = next;
  }
  const files: string[] = [];
  const append = (entries: Listing) => {
    for (const e of entries)
      if (typeof e === 'string') files.push(e);
      else append(e);
  };
  append(root);
  return files;
}

const README_INTRO = 'This website was created with [SiteOrigin Studio](https://siteorigin.com).';

/** The command that adds `host`'s build tools at the versions SiteOrigin Studio adds them at (#3823). */
const hostToolsInstall = (host: HostToolsHost) =>
  `npm install --save-dev --save-exact ${Object.entries(HOST_TOOL_VERSIONS[host] as Record<string, string>)
    .map(([name, version]) => `${name}@${version}`)
    .join(' ')}`;

/**
 * What a site with a server needs for each host's build (#3820): that host's adapter in package.json, which SiteOrigin
 * Studio adds before its first build for that host, and which a build elsewhere adds the same way. A new project has
 * none of them (#3823).
 */
const HOST_TOOLS_NOTE = `Each host's build needs that host's SvelteKit adapter in \`package.json\`, which a new project doesn't have. SiteOrigin Studio adds it the first time the site is published to that host; to build for a host whose adapter is not listed there yet, add it first and commit \`package.json\` and \`package-lock.json\`: \`${hostToolsInstall('vercel')}\` for Vercel, \`${hostToolsInstall('netlify')}\` for Netlify, or \`${hostToolsInstall('cloudflare')}\` for Cloudflare.`;

/** The import steps of each host that builds a website from its Git repository, which the starter's vite.config.js tells apart. */
const hostedBuilds = (node: boolean) => `### When a host builds from the repository

Vercel, Netlify and Cloudflare can build this website from its Git repository. Import the repository there, choosing the branch the website is on: the build detects the host, so there are no environment variables to set for it.${node ? ` Set the variables the site’s code reads (declared in \`src/env.js\`) in the host’s settings. ${HOST_TOOLS_NOTE}` : ''}

- **Vercel**: Add New > Project, then Import. Keep what Vercel detects for SvelteKit and leave Output Directory unset. If asked for a build command, it is \`npm run build\`.
- **Netlify**: Add new project > Import an existing project. Build command \`npm run build\`, publish directory \`build\`.
- **Cloudflare Workers**: Workers & Pages > Create > Import a repository. Enter the build command \`npm run build\` (Cloudflare calls it optional, but this website needs it). ${node ? 'Change the deploy command to `npx wrangler deploy --keep-vars`, which keeps the variables set in Cloudflare’s dashboard.' : 'Keep the deploy command, `npx wrangler deploy`.'} There is no output folder to set.
${node ? '- **Cloudflare Pages** cannot run this website’s server code: import it into Cloudflare Workers.' : '- **Cloudflare Pages**: Workers & Pages > Create > Pages > Connect to Git. Choose the SvelteKit framework preset: build command `npm run build`, build output directory `.svelte-kit/cloudflare`.'}
${node ? '' : '\nRules for old addresses are written for each of those hosts (see Redirects below), so there is nothing to choose before importing.\n'}`;

/** How a README says the static website is published. */
const STATIC_DEPLOYING = `The static website is written to \`build/\`. Upload the contents of that folder to any static host. If the site lives in a sub-folder (for example on GitHub Pages), publish them there: the build takes that path from \`src/lib/siteorigin/paths.json\`. On GitHub Pages, keep the hidden \`.nojekyll\` file (\`static/.nojekyll\`, \`build/.nojekyll\` after a build) at the top of the folder it publishes (the branch's root or its \`docs/\` folder), above any sub-folder the site lives in: without it, GitHub Pages leaves out \`_app/\`, the folder of the site's scripts, styles and fonts.

${hostedBuilds(false)}
`;

/** How it says a website built as a Node.js server is (shared/deploy-target.ts). */
const NODE_DEPLOYING = `The website is built as a Node.js server with SvelteKit's [adapter-node](https://svelte.dev/docs/kit/adapter-node), chosen under Deployment in SiteOrigin Studio's Site settings and read from \`src/lib/siteorigin/paths.json\`. Its content pages are prerendered. The server answers live pages, the site's own API endpoints (\`src/routes/**/+server.js\` or \`.ts\`), and each old address the site keeps (of a page that has moved, say) with a permanent redirect (HTTP 301), or a temporary one (302), to where it leads now, keeping the query of a move within the site unless the redirect names its own, so the host needs no redirect rules. Start it on any host with Node.js 22.17 or newer:

\`\`\`sh
node build/index.js
\`\`\`

It listens on port 3000 unless \`PORT\` names another. Set \`ORIGIN\` to the address it is published at, and set the environment variables its endpoints read (declared in \`src/env.js\`) on the host. The \`.env\` file SiteOrigin Studio keeps their local values in is never exported.

### Building for Vercel, Netlify or Cloudflare

The same project also builds for a host that runs server code, with that host's own SvelteKit adapter in place of adapter-node: set \`SITEORIGIN_ADAPTER\` to \`vercel\`, \`netlify\` or \`cloudflare\` for the build. ${HOST_TOOLS_NOTE} Vercel serves prebuilt pages from its static output, Netlify from its publish directory and Cloudflare Workers from its static assets. Live routes run in a function or Worker. A build on your own computer without the variable produces a Node.js server.

\`\`\`sh
SITEORIGIN_ADAPTER=vercel npm run build      # .vercel/output/, for Vercel
SITEORIGIN_ADAPTER=netlify npm run build     # build/ and .netlify/, for Netlify
SITEORIGIN_ADAPTER=cloudflare npm run build  # .svelte-kit/cloudflare/, a Cloudflare Worker with static assets
\`\`\`

In Windows PowerShell, set it first (\`$env:SITEORIGIN_ADAPTER = "vercel"\`) and run \`npm run build\` after, then \`Remove-Item Env:SITEORIGIN_ADAPTER\` to build the Node.js server again; in Command Prompt, \`set SITEORIGIN_ADAPTER=vercel\` and \`set "SITEORIGIN_ADAPTER="\`. Building for Vercel on Windows needs permission to create symbolic links (Developer Mode, or an administrator's command prompt). A build made here is published with the host's own tools: \`vercel deploy --prebuilt\` for Vercel, and \`npx wrangler deploy --keep-vars\` for the Cloudflare Worker (the build tells Wrangler where it is, and \`--keep-vars\` keeps the variables set in Cloudflare's dashboard). The Worker is named after \`name\` in \`package.json\`: give \`--name\` to deploy it as another. Set the variables the endpoints read in the host's settings as well. See SvelteKit's adapters for [Vercel](https://svelte.dev/docs/kit/adapter-vercel), [Netlify](https://svelte.dev/docs/kit/adapter-netlify) and [Cloudflare](https://svelte.dev/docs/kit/adapter-cloudflare) for the rest.

### Serving prebuilt and live pages

The same routes are prebuilt on every host. Cloudflare Workers serves matching [static assets](https://developers.cloudflare.com/workers/static-assets/) first. Vercel uses [Build Output routes](https://vercel.com/docs/build-output-api/configuration) to reach prebuilt files. SiteOrigin Studio supplies the site's baseline headers for both. Keep custom headers needed on prebuilt files in the host configuration too. A server load's \`setHeaders\` only applies when the server runs.

Only share a cached server response when it is identical for every visitor. Keep personal data, responses that set cookies, live searches and errors out of shared caches. SiteOrigin Studio leaves that decision to the route author.

- [Vercel](https://vercel.com/docs/caching/cache-control-headers) supports \`Vercel-CDN-Cache-Control\` on function responses.
- [Cloudflare](https://developers.cloudflare.com/workers/runtime-apis/cache/) lets a Worker use the Cache API. Include a deploy version in custom cache keys or purge them when publishing.
- [Netlify](https://docs.netlify.com/build/caching/caching-overview/) supports \`Netlify-CDN-Cache-Control\`, including \`durable\` for shared storage.
- For a Node.js server behind a CDN, set \`s-maxage\` only on shared responses and make sure the cache distinguishes every query parameter that changes the response.

${hostedBuilds(true)}
`;

/** A README without its handover section (#2134), which is written from the project and so is never the same twice. */
const withoutHandover = (text: string): string => {
  const at = text.indexOf(`\n${HANDOVER_HEADING}\n\n${HANDOVER_INTRO}`);
  if (at < 0) return text;
  const end = text.indexOf('\n## ', at + 1);
  return end < 0 ? text : text.slice(0, at) + text.slice(end);
};

/** Whether a README is one this app wrote rather than the owner's own. */
export function isGeneratedReadme(text: string): boolean {
  // A checkout may have converted the line endings of an otherwise untouched file.
  const normalized = withoutHandover(text.replace(/\r\n/g, '\n')).replace(
    new RegExp(`\\n\\n${COMPONENT_THEMES_LEAD}[^\\n]*${COMPONENT_THEMES_TAIL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=\\n$)`),
    ''
  );
  const title = normalized.match(/^# (.*)\n/)?.[1];
  if (title === undefined) return false;
  // The notices name the site's theme: one written for any installed theme, word for word, is still the app's. An
  // owner's change to them (another licence, say) makes the README theirs.
  // A release kept beside a newer one is the one a project on it is exported with (#5351), so its notices are too.
  const notices = [
    ...new Set([NOTICE, ...[...listThemes(), ...keptReleases()].flatMap((t) => NOTICE_FILE_VARIANTS.map((f) => themeNotice(t, f)))])
  ];
  // The installed theme it names is whatever the project used when it was written, installed here or not: read back
  // from the section, which is the app's only when it says exactly what the app would for that theme.
  const named = normalized.match(
    /\n## Editing in SiteOrigin Studio\n\nThis project uses the installed theme (.+) \(`([^`\n]+)`\) ([^\s,]+), /
  );
  const theme = named ? { name: named[1], id: named[2], version: named[3] } : null;
  return notices
    .flatMap((n) =>
      [false, true].flatMap((drafts) =>
        [false, true].flatMap((entries) =>
          [false, true].flatMap((sources) =>
            [false, true].flatMap((node) =>
              [false, true].flatMap((originals) =>
                [false, true].map((shop) => projectReadme(title, drafts, n, entries, sources, theme, node, originals, '', shop))
              )
            )
          )
        )
      )
    )
    .includes(normalized);
}

/** What a README says about the installed theme its project needs to be edited in SiteOrigin Studio (#1477). */
function installedThemeSection(theme: { id: string; name: string; version: string }): string {
  return `## Editing in SiteOrigin Studio

This project uses the installed theme ${theme.name} (\`${theme.id}\`) ${theme.version}, which SiteOrigin Studio needs to edit the project. Install that theme first: the same copy of ${theme.version} the project was made with, then open the project. Ask whoever sent you the project for the theme pack. Without it, SiteOrigin Studio opens the project read-only, and offers to download ${theme.version} or to update the project to a newer release that is installed. Running and building the project with the commands above does not need the theme.

`;
}

/** Why a README's build leaves pages out, and what opening the project in SiteOrigin Studio changes about that. */
const DRAFTS_SECTION = `## Draft pages

This project has draft pages. Their documents are in \`siteorigin/pages/\`, but this export has no page files for them, so \`npm run build\` leaves them out. Pictures and documents from the asset library that only drafts use are kept in \`siteorigin/draft-assets/\` rather than \`static/assets/\`, so the build leaves those out too. Opening the project in SiteOrigin Studio writes their files back for editing and previewing, with those pictures and documents back in \`static/assets/\`, and from then on a build of that folder includes them: export the website from SiteOrigin Studio to publish without drafts.

`;

/** Where an export keeps the pictures cropped or rotated images were made from (#1932), and what opening the project changes about that. */
const ORIGINALS_SECTION = `## Originals of cropped images

Some images in the asset library were cropped or rotated in SiteOrigin Studio, which keeps each one's original so the crop can be changed or undone. This export keeps those originals in \`siteorigin/draft-assets/\` rather than \`static/assets/\`, so \`npm run build\` leaves them out. Opening the project in SiteOrigin Studio puts them back in \`static/assets/\`, and from then on a build of that folder includes them: export the website from SiteOrigin Studio to publish only the pictures the site shows.

`;

/** The same for draft collection entries, and those scheduled for later (#5839), whose documents live with their collections. */
const DRAFT_ENTRIES_SECTION = `## Draft and scheduled entries

This project has collection entries the website leaves out for now: drafts, or entries scheduled for a later time. Their documents are in \`siteorigin/collections/\`, but this export has no page files for them, so \`npm run build\` leaves them out, a scheduled entry even once its time has come. Pictures and documents from the asset library that only these entries use are kept in \`siteorigin/draft-assets/\` rather than \`static/assets/\`, so the build leaves those out too. Opening the project in SiteOrigin Studio writes their files back for editing and previewing, with those pictures and documents back in \`static/assets/\`, and from then on a build of that folder includes them: export the website from SiteOrigin Studio to publish without drafts, and with each scheduled entry once its time has come.

`;

/** What an exported project with external sources says about syncing them without the app (#680). */
const SOURCES_SECTION = `## External sources

This project's collections are synced from external sources (their settings are in \`siteorigin/sources/\`). \`npm run sync\` syncs them without SiteOrigin Studio, as Sync now does in it, into the entries in \`siteorigin/collections/\` and the images in \`static/assets/\`: run it in CI, or when a source tells you it has changed. It reads each secret a source's settings name from an environment variable of the same name in capitals, with hyphens as underscores (\`\${secret:contentful-token}\` is \`CONTENTFUL_TOKEN\`), and writes no secret anywhere. A sync writes every file or none. Run one sync at a time in a folder.

A source that sends no records, when the sync would make its entries drafts or delete them, stops it with nothing written and an exit code of 1: a changed filter or a fault at the source looks the same as records taken down on purpose, so the entries stay as the last good sync left them. When it is meant, name the source's folder in \`siteorigin/sources/\`: \`npm run sync -- --allow-empty=posts\`.

A sync also writes again the website's files those entries change, as SiteOrigin Studio would: their pages, the collections' index and archive pages, and, where the site has them, \`static/sitemap.xml\`, \`static/rss.xml\`, \`static/llms.txt\`, \`static/llms-full.txt\` and the Markdown copies of pages, so \`npm run sync && npm run build\` builds the synced site. A file SiteOrigin Studio generated that was changed outside it stops the sync with nothing written, when the sync would replace or remove it; a file of your own where a generated file goes is kept, and the sync says so. New pictures go into pages at their full size until the project is next opened in SiteOrigin Studio, which makes smaller copies of those it can.

`;

/**
 * Which of the generated notice files a project has: the theme fonts' NOTICE.txt beside their files and the website's
 * font-licenses.txt (#2258), and the bundled themes' sample pictures' notice (#3803).
 */
export interface NoticeFiles {
  theme: boolean;
  served: boolean;
  samples: boolean;
}

/** The notice files a project folder holds, for its README to name only those that are there. */
export function noticeFilesIn(dir: string): NoticeFiles {
  return {
    theme: existsSync(join(dir, FONTS_DIR, 'NOTICE.txt')),
    served: existsSync(join(dir, FONT_LICENSES_FILE)),
    samples: fileIn(dir, SAMPLE_PICTURES_NOTICE_FILE)
  };
}

/** Every combination of notice files a README can name. */
const NOTICE_FILE_VARIANTS: NoticeFiles[] = [false, true].flatMap((theme) =>
  [false, true].flatMap((served) => [false, true].map((samples) => ({ theme, served, samples })))
);

/**
 * The notices of a site with this theme: its name and licence, the icons', where the licences of the fonts it ships
 * are, and the sample pictures' notice, naming only the files the project has.
 */
export function themeNotice(theme: { name: string; license: string }, files: NoticeFiles, componentThemes = ''): string {
  const notice = [
    `The ${theme.name} theme is licensed under ${theme.license}. Icons come from Lucide (ISC license).`,
    files.theme && 'The fonts that come with the theme are in `src/lib/siteorigin/fonts/`, whose NOTICE.txt gives their licenses.',
    files.served &&
      '`static/font-licenses.txt` gives the license of every font the website serves, and the build publishes it with the site.',
    files.samples &&
      `The sample pictures that came with SiteOrigin Studio's themes are in the public domain (${BUNDLED_SAMPLE_LICENSE}), as ${SAMPLE_PICTURES_NOTICE_FILE} says.`
  ]
    .filter(Boolean)
    .join(' ');
  return componentThemes ? `${notice}\n\n${componentThemes}` : notice;
}

/** The start of the sentence naming the themes a project's components come from, which `isGeneratedReadme` reads past. */
const COMPONENT_THEMES_LEAD = 'The components in this project come from these themes, each with its license:';
const COMPONENT_THEMES_TAIL = " A component's own license is in its `license` field in `siteorigin/components/`.";

/**
 * The themes whose components a project carries, and the licence each is under (#3804). A component kept after its
 * theme was removed still names that theme. Empty when every component comes from the site's own theme, which the
 * notice already names.
 */
export function componentThemesNotice(state: ProjectState): string {
  const site = siteTheme(state);
  const found = new Map<string, string>();
  for (const def of Object.values(state.components)) {
    const pack = def.provenance?.pack;
    if (!pack) continue;
    // The site's own theme as the release the project adopted names it (#5351).
    const installed = pack === site.id ? site : findTheme(pack);
    const license = def.license ?? installed?.license ?? 'unknown license';
    found.set(`${pack}\0${license}`, `${(installed?.name ?? pack).replace(/\s+/g, ' ')} (\`${pack}\`, ${license})`);
  }
  // Nothing to say when every component is the site theme's own, under the licence the notice already names.
  if (![...found.keys()].some((k) => k.split('\0')[0] !== site.id || k.split('\0')[1] !== site.license)) return '';
  if (![...found.keys()].some((k) => k.split('\0')[0] === site.id))
    found.set(`${site.id}\0${site.license}`, `${site.name} (\`${site.id}\`, ${site.license}), the site's theme`);
  return `${COMPONENT_THEMES_LEAD} ${[...found.values()].sort().join('; ')}.${COMPONENT_THEMES_TAIL}`;
}
/** The notices of a site on Foundation, the theme every new project starts with, which ships the theme's fonts. */
const NOTICE = themeNotice({ name: 'Foundation', license: 'MIT-0' }, { theme: true, served: true, samples: false });
/**
 * What the README says about the rules a static website carries for each host (#3101): `_redirects` for Cloudflare
 * Pages and Netlify, `vercel.json` for Vercel, `.htaccess` for Apache and LiteSpeed (see generator/host-redirects.ts).
 */
const README_REDIRECTS = `The rules are written for Cloudflare Pages, Netlify, Vercel and Apache, so they hold on whichever of those hosts the website goes to:

- \`static/_redirects\`, for Cloudflare Pages and Netlify. Each old address has a forced rule (\`301!\`) first, which Netlify applies ahead of the old address’s own page, then plain rules, which Cloudflare Pages reads (it skips the forced ones). The build copies the file to \`build/_redirects\`. Both hosts read it only at the root of the folder you publish: if the contents of \`build/\` go into a sub-folder of that, move the file up to the root (its addresses already include the sub-folder).
- \`vercel.json\`, beside \`package.json\`, for Vercel. Vercel reads that file from the root of what you deploy. When Vercel builds this project, it is already there: leave the Vercel project’s Output Directory unset. When you deploy \`build/\` by itself, copy \`vercel.json\` into \`build/\` after each build: \`npm run build\` does not. If the contents of \`build/\` go into a sub-folder of what you deploy, put \`vercel.json\` at the root instead (its addresses already include the sub-folder).
- \`static/.htaccess\`, for Apache and LiteSpeed (the usual cPanel hosting), with the not-found page as its 404 error document. The build copies the file to \`build/.htaccess\`: upload it with the rest of \`build/\` into the folder the website is served from (usually \`public_html\`, or the sub-folder the site is in, since its addresses already include the sub-folder). Its name starts with a dot, so FTP programs and cPanel’s File Manager hide it unless you turn on hidden files. If the folder already has an \`.htaccess\`, keep the lines cPanel added to it (Directory Privacy, the PHP version) and replace the rest, such as an old WordPress site’s rewrite rules, with this one’s. Remove an old \`index.php\` there (left by a WordPress site, say): Apache serves it ahead of \`index.html\`. A rule \`.htaccess\` can’t hold (an escaped slash or a quote in its address) is left out, and the export names it.

Each host reads only its own file. On another host, set up the redirects in its own settings.`;

/** What the README says about the caching rules each host reads (see generator/host-redirects.ts). */
const README_CACHING = `Cloudflare Pages and Netlify read \`_headers\` only at the root of the folder you publish: if the contents of \`build/\` go into a sub-folder of that, move the file up to the root (its paths already include the sub-folder). For Vercel, the same rule is in the \`headers\` of \`vercel.json\`, beside \`package.json\` (see Redirects above for where Vercel reads it). For Apache and LiteSpeed, \`.htaccess\` sets that header on \`_app/immutable/\` (with the sub-folder in front when the site is in one) with mod_headers, and the baseline security headers on every response. Other hosts read none of these files: give \`_app/immutable/\` that header in the host's own settings.`;

/** The README an exported project gets. One exported with drafts says how its build treats them. */
export function projectReadme(
  name: string,
  drafts = false,
  notice = NOTICE,
  draftEntries = false,
  sources = false,
  theme: { id: string; name: string; version: string } | null = null,
  node = false,
  originals = false,
  handover = '',
  shop = false
): string {
  return `# ${name}

${README_INTRO} It is a normal [SvelteKit](https://svelte.dev/docs/kit) project and does not need SiteOrigin Studio to run or build.

## Requirements

- Node.js 22.17 or newer (24 LTS recommended)

## Commands

\`\`\`sh
npm ci          # install the locked dependencies
npm run dev     # start a local development server
npm run build   # build the ${node ? 'Node.js server' : 'static website'} into build/
npm run preview # preview the production build
\`\`\`

## How pages load

SvelteKit builds the site's pages, posts and archives ahead of time. A page can still run JavaScript for a form, gallery or search. SiteOrigin Studio skips SvelteKit's browser runtime for content it can verify works without it. In the editor, Page settings > Performance lets you change that choice. Your own route files and client hooks take precedence.

After a production build, inspect \`.svelte-kit/site-performance.json\`. It lists prebuilt pages with their uncompressed HTML size and module preload count, static files to warm, and the route patterns left on the server. A route that prebuilds some paths and renders the rest can appear in both lists. The report stays outside the public website.

Collection filters and searches run in the browser. A shared filter link uses the same prebuilt page and loads the collection index. Tracking parameters alone need no index.

If a page and an endpoint share an address, keep both live so SvelteKit can use the request's \`Accept\` header. Put \`export const prerender = false\` in the page's \`+page.server.js\` and leave prerendering off in \`+server.js\`. Giving the endpoint its own address under \`/api/\` lets the page stay prebuilt.

If a custom page needs the request's query, cookies or headers, export \`const prerender = false\` from its \`+page.server.js\` or \`+page.js\` and publish with a server. For a finite set of paths such as \`[slug]\`, export \`entries()\` to list the values to prebuild. A read-only \`+server.js\` endpoint with the same answer for everyone until the next build can opt in with \`export const prerender = true\`. See [SvelteKit page options](https://svelte.dev/docs/kit/page-options).

## Deploying

${node ? NODE_DEPLOYING : STATIC_DEPLOYING}${
    node
      ? ''
      : `### Not-found page

Addresses the site does not have should show its not-found page, \`build/404.html\`. Cloudflare Pages, Netlify and Vercel use it automatically, and Apache and LiteSpeed (the usual cPanel hosting) show it through \`.htaccess\`, which sets it as the 404 error document, when the contents of \`build/\` are the root of what you publish. Otherwise, if the host has a 404 error document setting, set it to \`/404.html\`, with the sub-folder in front when the site is in one (\`/my-site/404.html\`). On Apache, that is \`ErrorDocument 404 /404.html\`.

On a site with Home in more than one language, the page reads in the language of the translated Home that a missing address is under (\`/fr/old-page\` under \`/fr/\`), and its link leads to that Home; anywhere else it reads in the site's language. It changes language once it has started in the visitor's browser, so the host has to show \`404.html\` at the missing address itself, with HTTP 404, as the hosts above and an error document setting do. A host that redirects to \`404.html\` instead shows it in the site's language, as does a browser with JavaScript turned off.

### Redirects

When the site keeps old addresses (of pages that have moved, say), each gets a page of its own that sends visitors on. Those pages work on any static host, but answer as pages that are there (HTTP 200). Rules for the host give a permanent redirect (HTTP 301), or a temporary one (302), instead. Where a redirect names a query of its own, it takes the place of the old link's on Cloudflare Pages and Netlify; check what another host does with the old link's query once the website is there. An old address of a file (such as \`/about.html\` or \`/brochure.pdf\`), or one with capitals in it (\`/About-Us/\`), has no page: only the host's rules send visitors on from it. A site with no old addresses has no redirect rules, so there is nothing more to set up.

${README_REDIRECTS}

### Caching

The build names each file in \`build/_app/immutable/\` (the site's scripts, styles and fonts) by its contents, so a file that changes gets a new address. \`static/_headers\` (\`build/_headers\` after a build) tells Cloudflare Pages and Netlify that browsers may use those files for a year without asking for them again (\`Cache-Control: ${IMMUTABLE_CACHE_CONTROL}\`). ${README_CACHING} Every other file keeps the host's own caching, since its address stays the same when it changes.

${
  shop
    ? `### Shopify storefront

A site connected to a Shopify store asks the store's Storefront API for its products, with the public token alone: no private token belongs in a static website. \`npm run build\` makes a page of each product and collection the store has then (the first 500 of each), so build and publish again after adding products for search engines to find them. Until then a new product's address works all the same: \`build/404.html\` sends the visitor on to \`build/_shop/\`, which asks the store and shows the product at its own address. So the host must show \`404.html\` at missing addresses (see Not-found page above). A shop whose prices and stock change often is better built as a site with a server.

`
    : ''
}`
  }## Project layout

- \`src/\`: the website's source. \`src/routes/\` and \`src/lib/siteorigin/\` hold the generated SvelteKit pages, components and styles.
- \`src/lib/siteorigin/custom/\`: code components you wrote. These are yours to edit.
- \`static/\`: files the build copies into the website as they are, such as images (in \`static/assets/\`), icons, the web app manifest and \`robots.txt\`. Depending on the site and its settings, it also holds \`sitemap.xml\`, \`rss.xml\`, \`llms.txt\`, \`llms-full.txt\`, Markdown copies of pages${node ? '' : ' and `_redirects`'}.${node ? '' : ' It always holds `_headers`, the caching rules Cloudflare Pages and Netlify read (see Caching above), and `.htaccess`, the not-found page, redirect, caching and security header rules Apache and LiteSpeed read (see Redirects and Caching above).'}
${
  node
    ? `- \`_headers\`: the baseline security headers (and \`X-Robots-Tag: noindex\` while the site is hidden from search engines) for the files the host serves as they are. SvelteKit's Cloudflare and Netlify adapters copy it into the build; the server hook sends the same headers with every page and answer the server makes.
`
    : ''
}- \`siteorigin/\` and \`siteorigin.project.json\`: SiteOrigin Studio's editable documents. Keep them if you want to keep editing visually.

Files generated by SiteOrigin Studio start with a comment. If you edit them by hand, SiteOrigin Studio keeps your version and asks before regenerating them.

## Server hook

\`${SERVER_HOOK_FILE}\` is generated. It runs the site's own server hook, \`${SITE_HANDLE}\` in \`${RUNTIME_DIR}/${SITE_HANDLE_FILE}\`, which makes the not-found page work at any address, gives each page written in another language its own \`<html lang>\`, and on a live server adds the site's baseline security headers to each answer that does not set them itself. To run a server hook of your own as well (sign-in, other headers, search), create \`src/hooks.server.ts\` in its place and run the site's first, with SvelteKit's \`sequence()\`. SiteOrigin Studio then stops writing \`${SERVER_HOOK_FILE}\`; delete it if it is still there, since SvelteKit runs only one server hook.

\`\`\`ts
${SITE_HANDLE_USAGE}
\`\`\`

${drafts ? DRAFTS_SECTION : ''}${draftEntries ? DRAFT_ENTRIES_SECTION : ''}${originals ? ORIGINALS_SECTION : ''}${sources ? SOURCES_SECTION : ''}${theme ? installedThemeSection(theme) : ''}${handover}## Notices

${notice}
`;
}

/** A path inside `parent` that does not exist yet: `base`, then `base-2`, `base-3`, … */
export function uniqueChild(parent: string, base: string): string {
  let p = join(parent, base);
  for (let i = 2; existsSync(p); i++) p = join(parent, `${base}-${i}`);
  return p;
}

/** Project health's messages for links to sections their pages do not have. */
export function brokenSectionLinks(state: ProjectState): string[] {
  return validateState(state)
    .filter((d) => d.code === 'LINK_SECTION_MISSING')
    .map((d) => d.message);
}

/** Project health's messages for redirects whose pages the build stops on: each sends visitors to a missing section (#5729). */
function brokenRedirectSections(state: ProjectState): string[] {
  return validateState(state)
    .filter((d) => d.code === 'REDIRECT_SECTION_MISSING' && d.severity === 'error')
    .map((d) => d.message);
}

/**
 * A built page that does not declare the language it is written in: the project's own server hook or page template
 * took over from the generated ones. Null when it declares its own.
 */
/** Why a built page can say another language or direction than its own: the project's src/app.html or server hook. */
const LANGUAGE_CAUSE = `the project’s own src/app.html or server hook may be setting it. A server hook of the project’s own needs to run ${SITE_HANDLE} (see README.md).`;

export function pageLanguageWarning(state: ProjectState, page: PageDoc, html: string): string | null {
  const expected = pageLanguage(state.site, page);
  const found = declaredLanguage(html);
  if (!found || !sameLanguage(found, expected))
    return `“${page.title}” (${page.route}) was built ${found ? `as “${found}”` : 'without a language'}, not “${expected}”: ${LANGUAGE_CAUSE}`;
  // The way its text runs, which browsers otherwise take as left to right.
  const dir = pageDirection(state.site, page);
  const foundDir = declaredDirection(html)?.toLowerCase() ?? null;
  if (foundDir === dir) return null;
  const as = (d: string | null) => (d === 'rtl' ? 'right to left' : d === 'ltr' ? 'left to right' : d ? `“${d}”` : 'without a direction');
  return `“${page.title}” (${page.route}) was built ${foundDir ? `to run ${as(foundDir)}` : 'without a direction'}, not ${as(dir)}: ${LANGUAGE_CAUSE}`;
}

/** Warnings for a source export whose links would stop the exported project from building. */
export function sectionLinkWarnings(state: ProjectState): string[] {
  const broken = [...brokenSectionLinks(state), ...brokenRedirectSections(state)];
  if (!broken.length) return [];
  const lead =
    broken.length === 1
      ? 'Project health found a link to a section its page does not have. Fix it before building the exported project:'
      : `Project health found ${broken.length} links to sections their pages do not have. Fix them before building the exported project:`;
  return [lead, ...broken];
}

/** Warnings for contact forms that send to Netlify under one form name, one per name. */
/**
 * Whether a built page has a form sent through Netlify Forms: Netlify finds a site's forms by this attribute in the
 * HTML it is deployed with, and only receives their messages there, never from the export's own preview (#1875).
 */
export function netlifyFormMarkup(html: string): boolean {
  // Attribute by attribute, so a quoted value with a ">" in it (a form named "Sales > Enterprise") stays in the tag.
  return /<form(?:\s+(?!data-netlify\b)[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*\s+data-netlify\s*=\s*(?:"true"|'true'|true(?=[\s/>]))/i.test(
    html
  );
}

export function formNameWarnings(state: ProjectState): string[] {
  return netlifyFormClashes(state).map((clash) => formNameClashMessage(state, clash));
}

/** Warnings for code components that may show a theme font the site leaves out. */
export function runtimeFontWarnings(state: ProjectState): string[] {
  return runtimeFontDiagnostics(state).map((d) => d.message);
}

/** How many unlinked buttons an export warning names before it sums up the rest. */
const UNLINKED_LISTED = 6;

/**
 * The trees the site renders, named for a warning: the pages in site order, then the shared header and footer when a
 * page shows them, or any published collection entry (an entry shows both).
 */
function siteTrees(state: ProjectState): Array<{ tree: NodeTree; label: string }> {
  const pages = state.site.pageOrder.map((id) => state.pages[id]).filter(Boolean);
  // A collection's index (an archive page) shows both too.
  const entryShown = siteEntries(state).some((e) => !isDraftEntry(e.entry)) || archivePages(state).length > 0;
  const shell = SHELL_PARTS.filter((part) => entryShown || pages.some((p) => showsPart(p, part))).map((part) => ({
    tree: state.site.shell[part],
    label: part === 'header' ? 'Header' : 'Footer'
  }));
  return [...pages.map((p) => ({ tree: p, label: p.title })), ...shell];
}

/**
 * Warnings for buttons the site leaves out because they have no destination: the pages (and the shared header or
 * footer, when a page shows it) in site order, each button named by where it is and its label.
 */
export function unlinkedButtonWarnings(state: ProjectState): string[] {
  const found: string[] = [];
  for (const { tree, label } of siteTrees(state)) {
    for (const b of unlinkedButtons(state, tree)) {
      const node = tree.nodes[b.nodeId];
      const where = node && node.kind === 'instance' ? `${displayName(state, node)} on ${label}` : label;
      found.push(`${where}: “${b.label}”`);
    }
  }
  if (!found.length) return [];
  const lead =
    found.length === 1
      ? 'A button has no link, so it was left out of the site. Choose where it goes in the editor, or hide it:'
      : `${found.length} buttons have no link, so they were left out of the site. Choose where each one goes in the editor, or hide it:`;
  const more = found.length - UNLINKED_LISTED;
  return [lead, ...(more > 1 ? [...found.slice(0, UNLINKED_LISTED), `…and ${more} more.`] : found)];
}

/** Warnings for links to sections hidden at a size the link shows at (hiddenSectionLinkDiagnostics), each as Project health says it. */
export function hiddenSectionLinkWarnings(state: ProjectState): string[] {
  const found = hiddenSectionLinkDiagnostics(state).map((d) => d.message);
  if (found.length < 2) return found;
  const more = found.length - UNLINKED_LISTED;
  return [
    `${found.length} links go to sections hidden at some screen sizes. Project health leads to each one:`,
    ...(more > 1 ? [...found.slice(0, UNLINKED_LISTED), `…and ${more} more.`] : found)
  ];
}

/** Warnings for header menu links with nowhere to go, which the site shows as words that lead nowhere: where each is, and its label. */
export function unlinkedMenuLinkWarnings(state: ProjectState): string[] {
  const found = siteTrees(state).flatMap(({ tree, label }) => unlinkedMenuLinks(state, tree).map((m) => `${label}: “${m.label}”`));
  if (!found.length) return [];
  const lead =
    found.length === 1
      ? 'A menu link has no destination, so it goes nowhere. Choose where it goes in the editor, or remove it from the menu:'
      : `${found.length} menu links have no destination, so they go nowhere. Choose where each one goes in the editor, or remove it from the menu:`;
  const more = found.length - UNLINKED_LISTED;
  return [lead, ...(more > 1 ? [...found.slice(0, UNLINKED_LISTED), `…and ${more} more.`] : found)];
}

/**
 * Warnings for sections the site shows with nothing under their heading (see emptySections): where each is, its heading
 * and what it has none of. Project health lists each one and leads to it.
 */
export function emptySectionWarnings(state: ProjectState): string[] {
  const found = siteTrees(state).flatMap(({ tree, label }) =>
    emptySections(state, tree).map((e) => `${e.name} on ${label}${e.heading ? `: “${e.heading}”` : ''} has no ${e.what}`)
  );
  if (!found.length) return [];
  const lead =
    found.length === 1
      ? 'A section has nothing to show visitors. Give it content, or remove it (Project health leads to it):'
      : `${found.length} sections have nothing to show visitors. Give each one content, or remove it (Project health leads to each):`;
  const more = found.length - UNLINKED_LISTED;
  return [lead, ...(more > 1 ? [...found.slice(0, UNLINKED_LISTED), `…and ${more} more.`] : found)];
}

/** Warnings for published pages with nothing on them (see blankPages): each by its title and address. */
export function blankPageWarnings(state: ProjectState): string[] {
  const found = blankPages(state).map((p) => `${p.title} (${p.route})`);
  if (!found.length) return [];
  const lead =
    found.length === 1
      ? 'A page has nothing on it, so visitors find it blank. Add content to it, or keep it off the website:'
      : `${found.length} pages have nothing on them, so visitors find them blank. Add content to each one, or keep it off the website:`;
  const more = found.length - UNLINKED_LISTED;
  return [lead, ...(more > 1 ? [...found.slice(0, UNLINKED_LISTED), `…and ${more} more.`] : found)];
}

/**
 * Why a production build failed, in words a person can act on: the page or file it was building, what went wrong,
 * and a report to copy into a support request. When the build refused a link to a missing section (SvelteKit's
 * prerender checks every #fragment), the links Project health found lead the details.
 */
const MISSING_ID = /no element with `?id|handleMissingId|prerender_missing_id/i;
/** The ID and page a build line names as missing, however SvelteKit quotes them: `id="team"` on `/about/`. */
const MISSING_ID_ON = /no element with `?id="([^"]*)"`? exists on (?:`([^`]+)`|(\S+))/;

export function explainBuildFailure(
  state: ProjectState,
  build: BuildReport,
  ctx: BuildFailureContext = {}
): { message: string; warnings: string[]; details: string; pageId?: string; fixes?: EditorDestination[]; layout?: ExportLayoutTarget } {
  const read = readBuildFailure(state, build, ctx);
  const all = read.entries;
  // A package that can't be bundled for a web server (#3338) is already said whole, as the author reads it.
  const unbundled = errorChain(build.failure).find((e) => e.code === UNBUNDLED_PACKAGE);
  if (unbundled) return { message: unbundled.message, warnings: [], details: read.report(unbundled.message) };
  const dynamic = dynamicRoutesFailure(state, read);
  if (dynamic) return dynamic;
  const outside = outsideMountFailure(state, read);
  if (outside) return outside;
  if (!MISSING_ID.test(all.join('\n'))) return generalFailure(read);
  const done = (message: string, warnings: string[]) => ({ message, warnings, details: read.report(message) });
  // A redirect's page the build named as the link's (#5729): said with the redirect, and its row to change it in.
  const redirected = redirectSectionFailure(state, all);
  if (redirected) {
    const message = redirected.message;
    return { message, warnings: redirected.warnings, details: read.report(message), fixes: redirected.fixes };
  }
  // The build's lines that name the page and the missing ID.
  const named = all
    .flatMap((d) => d.split('\n'))
    .filter((l) => MISSING_ID.test(l))
    .map((l) => l.trim());
  // What the build named, said in the editor's words (#6260): SvelteKit's own lines, with their advice to write a
  // handleMissingId hook, stay in the details.
  const said = [
    ...new Set(
      named.flatMap((l) => {
        const found = MISSING_ID_ON.exec(l);
        return found ? [`A link goes to #${found[1]} on ${found[2] ?? found[3]}, but that page has no section with that ID.`] : [];
      })
    )
  ];
  const broken = brokenSectionLinks(state);
  // Project health cannot see IDs a code component computes or hides, so the build may know of a link it does not.
  if (!broken.length)
    return done(
      'The production build failed because a link goes to a section its page does not have. The page and the missing ID are named below.',
      said.slice(0, 8)
    );
  // What the build named keeps a place however many links Project health lists: it may name one Project health missed.
  const kept = said.slice(0, 3);
  return done(
    `The production build failed because ${broken.length === 1 ? 'a link goes to a section its page does not have' : 'links go to sections their pages do not have'}. Choose a section for ${broken.length === 1 ? 'the link' : 'each link'} in Project health, then export again.`,
    [...new Set([...broken.slice(0, 8 - kept.length), ...kept, ...said])].slice(0, 8)
  );
}

/**
 * SvelteKit's refusal of links to a missing section: the address and ID, with or without backticks around them (it
 * has said both), then the pages holding such links, one per line ("  - /studio/summer/").
 */
const MISSING_SECTION = [
  // SvelteKit 3: every part in backticks, so the ID can hold what a decoded section can (a space, for %20).
  /links to `([^`]*)#([^`]*)`, but no element with `id="([^"]*)"` exists on `([^`]*)`/,
  // Earlier wording: nothing quoted but the ID.
  /links to (\S*?)#\S*?, but no element with id="([^"]*)" exists on (\S+?)(?:\s|$)/
];

/** The ID and page a line says the build found no section for, or null. */
function missingSectionLine(line: string): { id: string; path: string } | null {
  const quoted = MISSING_SECTION[0].exec(line);
  if (quoted) return { id: quoted[3], path: quoted[4] };
  const plain = MISSING_SECTION[1].exec(line);
  return plain ? { id: plain[2], path: plain[3] } : null;
}
// A page's address there can hold a space (an old address "/a b/").
const REFERRER_LINE = /^\s*-\s+(\S(?:.*\S)?)\s*$/;

/**
 * A build stopped by redirects that send visitors to a section their page does not have (#5729): the redirects whose
 * pages the build named as holding the link, each matched to the old address it is kept for (the site's sub-path
 * taken off) and to the section it names. Null when the build named no redirect's page, which leaves the explanation
 * to the links Project health finds.
 */
export function redirectSectionFailure(
  state: ProjectState,
  entries: readonly string[]
): { message: string; warnings: string[]; fixes: EditorDestination[] } | null {
  const pages = redirectPages(state);
  if (!pages.length) return null;
  const mount = siteMount(state.site);
  const decoded = (path: string) => {
    try {
      return decodeURI(path);
    } catch {
      return path;
    }
  };
  // An address as the website has it, its sub-path taken off and its escapes read, as the documents keep it.
  const unmounted = (printed: string) => {
    const path = decoded(printed);
    return (mount && (path === mount || path.startsWith(`${mount}/`)) ? path.slice(mount.length) || '/' : path).toLowerCase();
  };
  const byFrom = new Map(pages.map((r) => [r.from.toLowerCase(), r]));
  const found: { from: string; id: string; title: string; to: string }[] = [];
  const lines = entries.flatMap((e) => e.split('\n'));
  for (let i = 0; i < lines.length; i++) {
    const m = missingSectionLine(lines[i]);
    if (!m) continue;
    const { id } = m;
    const at = unmounted(m.path);
    for (let j = i + 1; j < lines.length; j++) {
      const ref = REFERRER_LINE.exec(lines[j]);
      if (!ref) break;
      const r = byFrom.get(unmounted(ref[1]));
      // The redirect's own link: to the page the build refused, with its section. A redirect's page also shows the
      // header and footer, whose own links the build names it for too.
      if (!r || r.to.toLowerCase() !== at || sectionId(r.hash) !== id || found.some((f) => f.from === r.from)) continue;
      found.push({ from: r.from, id, title: r.page?.title ?? r.entry?.entry.title ?? r.title, to: r.to });
    }
  }
  if (!found.length) return null;
  const one = found[0];
  const message =
    found.length === 1
      ? `The production build failed because the redirect from ${one.from} sends visitors to #${one.id} on ${one.title} (${one.to}), which has no section with that ID. Choose a section the page has, or remove #${one.id}, in Site settings under Redirects, then export again.`
      : `The production build failed because ${found.length} redirects send visitors to sections their pages do not have. Choose a section each page has, or remove the section, in Site settings under Redirects, then export again.`;
  // Named in the editor's words: SvelteKit's own lines, with their handleMissingId advice, stay in the details (#6260).
  const warnings =
    found.length > 1 ? found.slice(0, 8).map((f) => `The redirect from ${f.from} goes to #${f.id} on ${f.title} (${f.to}).`) : [];
  return { message, warnings, fixes: found.map((f) => ({ kind: 'site', field: 'redirects', from: f.from })) };
}

/** adapter-static's refusal of a route it cannot prerender, and the routes it listed beneath it. */
const DYNAMIC_ROUTES = /Encountered dynamic routes/;
const DYNAMIC_ROUTE_LINE = /^\s*-\s+(src\/routes(?:\/[^\s]*)?)\s*$/;

/**
 * A static website's build that stopped at a route needing a server (adapter-static's "Encountered dynamic routes"),
 * most often an API endpoint of the project's own (`+server.js` or `.ts`): said with the routes it named and the two
 * ways on, a Node.js server (SiteDoc.deployTarget) or an endpoint that prerenders, each with its section in Site settings
 * to fix it in (#2141). Null for any other failure, and for a Node.js server's, which builds such routes.
 */
function dynamicRoutesFailure(
  state: ProjectState,
  read: ExplainedBuild
): { message: string; warnings: string[]; details: string; fixes: EditorDestination[] } | null {
  if (runsOnNode(state.site) || !DYNAMIC_ROUTES.test(read.entries.join('\n'))) return null;
  const routes = [...new Set(read.lines.map((l) => DYNAMIC_ROUTE_LINE.exec(l)?.[1]).filter((r): r is string => !!r))];
  const shown = routes.slice(0, 5);
  const named = !routes.length
    ? ''
    : routes.length > shown.length
      ? `${shown.join(', ')} and ${routes.length - shown.length} more`
      : listNames(shown);
  const message = `The website is set to Static site, which cannot answer ${routes.length === 1 ? 'a page or API endpoint' : 'pages or API endpoints'} that need${routes.length === 1 ? 's' : ''} a server${named ? `: ${named}` : ''}. Choose Site with server under Deployment in Site settings (with Developer mode on) to publish ${routes.length === 1 ? 'it' : 'them'} to a host or export ${routes.length === 1 ? 'it' : 'them'} as a Node.js server, then publish or export again.`;
  const warnings = [
    'An endpoint whose answer never changes can stay on a static website: add `export const prerender = true` to its +server.js or +server.ts file.',
    'A page whose own +page.js or +page.server.js reads the request (its query, cookies or headers) needs a server too.'
  ];
  // A route of the author's own for an address its data decides (#3219): the connected store's own pages never stop here.
  if (routes.some((r) => /\[[^\]]+\]/.test(r)))
    warnings.push(
      'A page with a part of its address in square brackets is built for the addresses its `entries` function lists: export one from its +page.server.js, or choose Site with server.'
    );
  // Deployment first: choosing a full site exports every endpoint as it is; API endpoints is where one is made to prerender.
  const fixes: EditorDestination[] = [
    { kind: 'siteSection', section: 'site-deployment' },
    { kind: 'siteSection', section: 'site-endpoints' }
  ];
  return { message, warnings, details: read.report(message), fixes };
}

/** The sentence SvelteKit's refusal of an address outside the site's sub-path (prerender_path_outside_base) is read by. */
const OUTSIDE_BASE = " does not begin with `base`. You can fix this by using `resolve('";
const OUTSIDE_BASE_END = "')` from `$app/paths`";
/** What follows the address when SvelteKit says how it was reached and from which page: ` (linked from `/walk/`)`. */
const REFERENCE = /^ \((\w+) from `(.*)`\)$/;

/**
 * SvelteKit's refusal of an address its prerender followed outside the site's sub-path: the address, as SvelteKit
 * decoded it, how it was reached (linked or fetched) and from which page, when it says. Read by plain search, a line at
 * a time, as the whole sentence, which names the address twice: no other mention of `base` is taken for it, and a
 * backtick in the address cannot end it early.
 */
export function outsideBaseRefusal(entries: readonly string[]): { path: string; how?: string; referrer?: string } | null {
  for (const entry of entries) {
    for (const raw of entry.split('\n')) {
      const line = raw.trim();
      const at = line.indexOf(OUTSIDE_BASE);
      if (at < 1 || !line.startsWith('`')) continue;
      const close = line.indexOf(OUTSIDE_BASE_END, at + OUTSIDE_BASE.length);
      if (close < 0) continue;
      const path = line.slice(at + OUTSIDE_BASE.length, close);
      const head = line.slice(0, at);
      if (!path || !head.startsWith(`\`${path}\``)) continue;
      const rest = head.slice(path.length + 2);
      if (!rest) return { path };
      const ref = REFERENCE.exec(rest);
      if (ref) return { path, how: ref[1], referrer: ref[2] };
    }
  }
  return null;
}

/** The <meta> names and properties whose content SvelteKit's crawler follows. */
const CRAWLED_META = new Set([
  'og:url',
  'og:image',
  'og:image:url',
  'og:image:secure_url',
  'og:video',
  'og:video:url',
  'og:video:secure_url',
  'og:audio',
  'og:audio:url',
  'og:audio:secure_url',
  'twitter:image'
]);
const CRAWL_SPACE = /\s/;
const TAG_CHAR = /[a-zA-Z0-9]/;
const ATTRIBUTE_NAME = /[^\t\n\f />"'=]/;

/** A srcset's addresses, split into candidates as SvelteKit's crawler splits them: at a comma after a candidate's descriptor, or one followed by white space. */
function srcsetAddresses(srcset: string): string[] {
  const candidates: string[] = [];
  let value = srcset.trim();
  let insideUrl = true;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === ',' && (!insideUrl || CRAWL_SPACE.test(value[i + 1] ?? ''))) {
      candidates.push(value.slice(0, i));
      value = value.slice(i + 1).trim();
      i = 0;
      insideUrl = true;
    } else if (CRAWL_SPACE.test(value[i])) insideUrl = false;
  }
  candidates.push(value);
  return candidates.map((c) => c.split(CRAWL_SPACE)[0]).filter(Boolean);
}

/**
 * The addresses SvelteKit 3's prerender crawler (crawl.js) follows in markup, read in one pass as it reads them:
 * comments, CDATA and the contents of scripts and styles skipped; attribute names in lower case and values with their
 * character references decoded, the last of a name kept; a tag's href (not a <base>'s, nor an external link's), src,
 * srcset and a social image's <meta> content.
 */
export function crawledAddresses(html: string): string[] {
  const out: string[] = [];
  let i = 0;
  main: while (i < html.length) {
    if (html[i] !== '<') {
      i++;
      continue;
    }
    if (html[i + 1] === '!') {
      i += 2;
      const close = html.startsWith('--', i)
        ? '-->'
        : html.startsWith('[CDATA[', i)
          ? ']]>'
          : html.slice(i, i + 7).toUpperCase() === 'DOCTYPE'
            ? '>'
            : null;
      if (close) {
        const end = html.indexOf(close, i);
        i = end < 0 ? html.length : end + close.length;
        continue;
      }
    }
    const start = ++i;
    if (!/[a-zA-Z]/.test(html[start] ?? '')) continue;
    while (i < html.length && TAG_CHAR.test(html[i])) i++;
    const tag = html.slice(start, i).toLowerCase();
    if (tag === 'script' || tag === 'style') {
      // To the next "</script" or "</style", whatever follows it, as the crawler skips them.
      for (; i < html.length; i++)
        if (html[i] === '<' && html[i + 1] === '/' && html.slice(i + 2, i + 2 + tag.length).toLowerCase() === tag) continue main;
      break;
    }
    const attrs = new Map<string, string>();
    for (; i < html.length; i++) {
      const char = html[i];
      if (char === '>') break;
      if (!ATTRIBUTE_NAME.test(char)) continue;
      const nameStart = i;
      while (i + 1 < html.length && ATTRIBUTE_NAME.test(html[i + 1])) i++;
      const name = html.slice(nameStart, i + 1).toLowerCase();
      let j = i + 1;
      while (CRAWL_SPACE.test(html[j] ?? '')) j++;
      if (html[j] !== '=') continue;
      j++;
      while (CRAWL_SPACE.test(html[j] ?? '')) j++;
      let value: string;
      if (html[j] === '"' || html[j] === "'") {
        const end = html.indexOf(html[j], j + 1);
        const stop = end < 0 ? html.length : end;
        value = html.slice(j + 1, stop);
        i = stop;
      } else {
        let k = j;
        while (k < html.length && html[k] !== '>' && !CRAWL_SPACE.test(html[k])) k++;
        value = html.slice(j, k);
        i = k - 1;
      }
      attrs.set(name, decodeEntities(value));
    }
    const href = attrs.get('href');
    if (href && tag !== 'base' && !/\bexternal\b/i.test(attrs.get('rel') ?? '')) out.push(href);
    const src = attrs.get('src');
    if (src) out.push(src);
    const srcset = attrs.get('srcset');
    if (srcset) out.push(...srcsetAddresses(srcset));
    const content = attrs.get('content');
    const name = attrs.get('name') ?? attrs.get('property');
    if (tag === 'meta' && content && name && CRAWLED_META.has(name)) out.push(content);
    i++;
  }
  return out;
}

const decodeAddress = (s: string) => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

/**
 * Whether the site's Head code links to `path` as SvelteKit's prerender reads it (from the site's root, resolved, its
 * query and fragment aside, decoded) at an address the crawler follows.
 */
export function headCodeLinksTo(site: ProjectState['site'], path: string): boolean {
  for (const found of crawledAddresses(headCodeWithoutComments(siteHeadCode(site)))) {
    const address = found.trim();
    if (!address.startsWith('/') || address.startsWith('//')) continue;
    let resolved: string;
    try {
      resolved = new URL(address, 'http://site.invalid').pathname;
    } catch {
      continue;
    }
    if (decodeAddress(resolved) === path) return true;
  }
  return false;
}

/**
 * An address SvelteKit named (decoded with decodeURI) as the path to say, without a query or fragment and never decoded
 * again, and the path under the site's sub-path that works: spelled as an address again and resolved as a browser
 * resolves it, so no dot segment leads back out.
 */
function mountedAddress(path: string, mount: string): { shown: string; inside: string } {
  const shown = path.replace(/[?#][\s\S]*$/, '');
  // decodeURI keeps the escapes of the characters an address reserves (%23, %2F and the like): they stay escapes.
  const spelled = encodeURI(shown).replace(/%25(2[346BCF]|3[ABDF]|40)/gi, '%$1');
  let resolved: string;
  try {
    // After the origin, not against it, so a path that starts with // stays a path rather than naming a host.
    resolved = new URL(`http://site.invalid${spelled.startsWith('/') ? '' : '/'}${spelled}`).pathname;
  } catch {
    resolved = spelled;
  }
  return { shown, inside: `${mount}${resolved}` };
}

/**
 * A build that stopped at an address outside the site's sub-path (the Public URL's path), most often one typed from the
 * site's root in Head code, which is kept as typed where Custom CSS is moved under the sub-path (#1867): said with the
 * address, the sub-path and the address that works, and the way to Head code (when it holds it) and to Public URL.
 * Addresses are said as SvelteKit resolved them, without a query or fragment, never as typed. Null for any
 * other failure, and for a site at the root of its domain.
 */
function outsideMountFailure(
  state: ProjectState,
  read: ExplainedBuild
): { message: string; warnings: string[]; details: string; fixes: EditorDestination[] } | null {
  const mount = siteMount(state.site);
  if (!mount) return null;
  const hit = outsideBaseRefusal(read.entries);
  if (!hit) return null;
  const { path, how, referrer } = hit;
  const found = headCodeLinksTo(state.site, path);
  // Said as SvelteKit resolved it, never as typed: what the author typed can carry a credential (a user and password, a
  // token in a segment that .. then leaves), and a query or fragment is not what needs to change.
  const { shown, inside } = mountedAddress(path, mount);
  const from = how === 'fetched' ? `A request from ${referrer}` : referrer ? `A link on ${referrer}` : 'A link';
  const message = found
    ? `Head code links to ${shown}, which is outside the website’s address ${mount}/, so the website cannot be built. Change it to ${inside} in Head code, or change the Public URL, then export again.`
    : `${from} goes to ${shown}, which is outside the website’s address ${mount}/, so the website cannot be built. Change it to ${inside}, or change the Public URL, then export again.`;
  const warnings = found
    ? ['Addresses in Head code are kept as you typed them. Custom CSS is the only custom code moved under the Public URL’s path.']
    : [];
  const fixes: EditorDestination[] = [...(found ? [{ kind: 'site', field: 'headCode' } as const] : []), { kind: 'site', field: 'baseUrl' }];
  return { message, warnings, details: read.report(message), fixes };
}

/**
 * Any other failure: the headline names where the build was, and the first details say what went wrong. The page it
 * was building goes with it by id, since the headline names it at its address on the website, which under the site's
 * public address path is not the page's own route (#1851).
 */
function generalFailure(read: ExplainedBuild): {
  message: string;
  warnings: string[];
  details: string;
  pageId?: string;
  layout?: ExportLayoutTarget;
} {
  const { page, route, file, line, component, layout } = read.where;
  const place = file ? `${file}${line ? `, line ${line}` : ''}` : '';
  // A project component is named as the author knows it; its file is how a developer finds it.
  const at = component ? `the “${component}” component (${place})` : place;
  const message = page
    ? `The production build failed while building the ${pageTitle(page)} page (${route}).`
    : route
      ? `The production build failed while building ${route}.`
      : at
        ? `The production build failed in ${at}.`
        : BUILD_FAILED_UNPLACED;
  const warnings = [...read.causes];
  if (read.entries.some((e) => /route_prerender_page_and_endpoint|Cannot prerender a route .* with both a `\+page\.svelte`/.test(e))) {
    warnings.unshift(
      'A page and an API endpoint share an address. Move the endpoint to its own address to keep the page prebuilt. To share the address, add `export const prerender = false` to +page.server.js, leave prerendering off in the endpoint and publish with a server.'
    );
  }
  if (
    read.entries.some((e) =>
      /url_search_unavailable_prerender|Cannot access `url\.search(?:Params)?` on a page with prerendering enabled/.test(e)
    )
  ) {
    warnings.unshift(
      'A prebuilt page cannot read the visitor’s query. Handle it in the browser, or add `export const prerender = false` to the page’s load module and publish with a server.'
    );
  }
  // A component is named as the author knows it, its file and line left to the technical details for a developer; a
  // file with no component is the only name there is.
  if (at && (page || route)) warnings.push(component ? `It stopped in the “${component}” component.` : `The build was working in ${at}.`);
  if (!warnings.length) warnings.push('The build did not say what went wrong. The technical details list everything it printed.');
  return {
    message,
    warnings: warnings.slice(0, 8),
    details: read.report(message),
    ...(page ? { pageId: page.id } : layout ? { layout } : {})
  };
}

/**
 * The trees the website shows at `route`, of a published state (publishedState): a page and the shared header and
 * footer it shows, or an entry or archive page with its collection's layout, when it has one, and both of them.
 */
export function routeTrees(live: ProjectState, route: string): NodeTree[] {
  const page = live.site.pageOrder
    .map((id) => (Object.hasOwn(live.pages, id) ? live.pages[id] : undefined))
    .find((p) => p?.route === route);
  // The header and footer in the page's language; an entry's and an archive's in the site's (src/shared/shell-languages.ts).
  if (page) return [page, ...SHELL_PARTS.filter((part) => showsPart(page, part)).map((part) => pageShell(live, page, part))];
  const shell = SHELL_PARTS.map((part) => shellFor(live.site.shell[part], siteLanguage(live.site), siteLanguage(live.site)));
  const entry = siteEntries(live).find((e) => e.route === route);
  if (entry)
    return [
      ...templateTrees(live)
        .filter((t) => t.owner.kind === 'template' && t.owner.id === entry.collection.settings.id)
        .map((t) => t.tree),
      ...shell
    ];
  const archive = archivePages(live).find((a) => a.route === route);
  if (archive) return [...shownArchiveLayouts(live, [archive]).map((a) => a.tree), ...shell];
  return [];
}

/** The project's code components the website shows at `route`, by name, each as the author knows it and with its file. */
export function routeCodeComponents(live: ProjectState, route: string): Array<{ name: string; file: string }> {
  return [...definitionsRenderedBy(live, routeTrees(live, route))]
    .map((id) => live.components[id])
    .filter((d) => d?.kind === 'code' && d.owner === 'project')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => ({ name: d.name, file: defFile(d) }));
}

/** A value as an attribute can spell it, characters HTML escapes included. */
const spellings = (value: string) => [...new Set([value, value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')])];
/** Whether `source` writes `value` whole as a string, in any of JavaScript's quotes (an attribute's value is one too). */
const quotesWhole = (source: string, value: string) =>
  spellings(value).some((v) => ['"', "'", '`'].some((q) => source.includes(`${q}${v}${q}`)));
/** An attribute's text as the page has it, with the characters HTML escapes read back. */
const unescaped = (text: string) =>
  text.replace(/&(gt|lt|quot|#39|amp);/g, (_, e: string) => ({ gt: '>', lt: '<', quot: '"', '#39': "'", amp: '&' })[e]!);

/** Past the JavaScript string that starts at `i` (its quote), escapes and all. */
function pastString(src: string, i: number): number {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') j++;
    else if (src[j] === src[i]) return j + 1;
  }
  return src.length;
}

/** Past the braced expression that starts at `i`, the strings and braces inside it included. */
function pastBraces(src: string, i: number): number {
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') j = pastString(src, j) - 1;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return j + 1;
  }
  return src.length;
}

/** What a tag's sizes is: none, a text as written, an expression, or unknown (a spread may pass one). */
type TagSizes = { kind: 'none' } | { kind: 'text'; value: string } | { kind: 'expr'; expr: string } | { kind: 'unknown' };
/** A tag as these checks read it: its sizes, and whether it has a srcset. */
interface ReadTag {
  sizes: TagSizes;
  srcset: boolean;
}

/**
 * The tags of `source` whose name `name` (a pattern) matches, read attribute by attribute: a `>` or a name inside a
 * quoted value or a braced expression (a picture's alternative text, a comparison) is part of that value.
 */
function readTags(source: string, name: string, flags = 'g'): ReadTag[] {
  const out: ReadTag[] = [];
  const attrName = /[^\s=/>{"']+/y;
  for (const m of source.matchAll(new RegExp(`<(?:${name})(?=[\\s/>])`, flags))) {
    let i = m.index + m[0].length;
    let sizes: TagSizes = { kind: 'none' };
    let srcset = false;
    let spread = false;
    const ws = () => {
      while (i < source.length && /\s/.test(source[i])) i++;
    };
    for (;;) {
      ws();
      if (i >= source.length || source[i] === '>' || (source[i] === '/' && source[i + 1] === '>')) break;
      if (source[i] === '{') {
        const end = pastBraces(source, i);
        const inner = source.slice(i + 1, end - 1).trim();
        if (inner.startsWith('...')) spread = true;
        else if (inner === 'sizes') sizes = { kind: 'expr', expr: inner };
        else if (inner === 'srcset') srcset = true;
        i = end;
        continue;
      }
      attrName.lastIndex = i;
      const n = attrName.exec(source);
      if (!n) {
        i++;
        continue;
      }
      i += n[0].length;
      ws();
      let value: TagSizes | null = null;
      if (source[i] === '=') {
        i++;
        ws();
        const c = source[i];
        if (c === '"' || c === "'") {
          const end = source.indexOf(c, i + 1) < 0 ? source.length : source.indexOf(c, i + 1);
          const text = source.slice(i + 1, end);
          value = text.includes('{') ? { kind: 'expr', expr: text } : { kind: 'text', value: unescaped(text) };
          i = end + 1;
        } else if (c === '{') {
          const end = pastBraces(source, i);
          const expr = source.slice(i + 1, end - 1).trim();
          const literal = /^(["'`])([^"'`$\\]*)\1$/.exec(expr);
          value = literal ? { kind: 'text', value: literal[2] } : { kind: 'expr', expr };
          i = end;
        } else {
          const bare = /^(?:[^\s>/]|\/(?!>))*/.exec(source.slice(i, i + 400))![0];
          value = { kind: 'text', value: unescaped(bare) };
          i += Math.max(1, bare.length);
        }
      }
      const attr = n[0].toLowerCase();
      if (attr === 'sizes') sizes = value ?? { kind: 'text', value: '' };
      else if (attr === 'srcset') srcset = true;
    }
    out.push({ sizes: spread && sizes.kind === 'none' ? { kind: 'unknown' } : sizes, srcset });
  }
  return out;
}

/** The names a source imports the website's picture helper (the runtime's Image.svelte) by, ready for a pattern. */
const helperNames = (source: string) =>
  [...source.matchAll(/\bimport\s+([A-Za-z_$][\w$]*)\s+from\s+['"][^'"]*\/Image\.svelte['"]/g)].map((m) => m[1].replace(/\$/g, '\\$'));

/** What a source writes as pictures' sizes (see sizesWriters). */
interface SizesWriting {
  /** Each sizes it writes as a string. */
  texts: Set<string>;
  /** The expressions it writes one with. */
  exprs: string[];
  /** It shows a picture through the helper without one, which the helper writes as 100vw. */
  helperDefault: boolean;
  /** It writes an <img> or <source> with a srcset and no sizes, which browsers take as 100vw. */
  bare: boolean;
  /** The text read, without its comments. */
  source: string;
}

/** What `text` writes as pictures' sizes, read past its HTML comments, which show nothing. */
function sizesWriting(text: string, helpers: readonly string[] = helperNames(text)): SizesWriting {
  const source = text.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  const out: SizesWriting = { texts: new Set(), exprs: [], helperDefault: false, bare: false, source };
  const take = (tag: ReadTag, viaHelper: boolean) => {
    if (tag.sizes.kind === 'text') out.texts.add(tag.sizes.value);
    else if (tag.sizes.kind === 'expr') out.exprs.push(tag.sizes.expr);
    else if (tag.sizes.kind === 'none') {
      if (viaHelper) out.helperDefault = true;
      else if (tag.srcset) out.bare = true;
    }
  };
  for (const name of new Set(helpers)) for (const tag of readTags(source, name)) take(tag, true);
  for (const tag of readTags(source, 'img|source', 'gi')) take(tag, false);
  return out;
}

/** Every string in a value, however deep (a list's items, a link's parts). */
function stringsIn(value: unknown, out: Set<string>, depth = 0): void {
  if (typeof value === 'string') out.add(value);
  else if (value && typeof value === 'object' && depth < 8) for (const v of Object.values(value)) stringsIn(v, out, depth + 1);
}

/**
 * Who wrote the `sizes` a picture the website shows carries (#2341), page by page: the names of the project's own code
 * components shown at a route whose code writes it, for the author to change. That is a sizes their markup writes as a
 * string (or a string in an expression it writes one with, or, when it writes one with a variable, any string its source
 * writes whole), or what a placement of theirs on the page gives a property that expression reads; no sizes at all from
 * one whose own <img> or <source> leaves it out; and the 100vw the picture helper writes for one that shows a picture
 * through it without one.
 *
 * Anything else (a theme's section, an element, an archive, an article) is SiteOrigin Studio's markup, and names
 * nobody. So does a value the website's own markup (its generated files, made from `live` only when a value needs
 * checking) or a theme's code could have written too, wherever it is: the picture can't be told apart from one of those,
 * and is never said to be the author's when it may not be. A sizes a component builds from parts it does not write whole
 * is not known as its own either. A theme's code that works a sizes out as it runs (the header's logo, a single width
 * from the picture's shape) writes values no file shows: where one is shown, a single width names nobody either.
 */
export function sizesWriters(
  live: ProjectState,
  generate: () => ReadonlyMap<string, string> = () => generateProject(live, { instrument: false })
): (route: string) => (sizes: string | null, assetId?: string, external?: boolean) => string[] {
  const own = new Set(
    Object.values(live.components).flatMap((d) => (d?.kind === 'code' && d.owner === 'project' ? [defFile(d), webMcpFormFile(d)] : []))
  );
  let site: SizesWriting | null | undefined;
  /** What the website's own markup writes; null when it could not be made, when every value may be its. */
  const siteWriting = (): SizesWriting | null => {
    if (site !== undefined) return site;
    try {
      site = { texts: new Set(), exprs: [], helperDefault: false, bare: false, source: '' };
      for (const [path, text] of generate()) {
        if (!path.endsWith('.svelte') || own.has(path)) continue;
        const w = sizesWriting(text, ['SoImage', ...helperNames(text)]);
        for (const t of w.texts) site.texts.add(t);
        site.helperDefault ||= w.helperDefault;
        site.bare ||= w.bare;
      }
    } catch {
      site = null;
    }
    return site;
  };
  const themes = Object.values(live.components).flatMap((d) =>
    d?.kind === 'code' && d.owner === 'theme' && typeof d.source === 'string' ? [d.source] : []
  );
  // Each code component's sizes, read once for every page that shows it.
  const writings = new Map<string, SizesWriting>();
  const writingOf = (d: ComponentDefinition) => writings.get(d.id) ?? writings.set(d.id, sizesWriting(d.source ?? '')).get(d.id)!;
  const generated = (sizes: string | null) => {
    const w = siteWriting();
    if (!w) return true;
    if (sizes === null) return w.bare;
    return w.texts.has(sizes) || (sizes.trim() === '100vw' && w.helperDefault) || themes.some((source) => quotesWhole(source, sizes));
  };
  return (route) => {
    // Read only when a picture of the page needs its sizes' writer.
    let by: ((sizes: string | null) => string[]) | undefined;
    let computed: ReturnType<typeof computedPictures> | undefined;
    return (sizes, assetId, external = false) => {
      by ??= routeSizesWriters(live, route, writingOf);
      const names = by(sizes);
      if (!names.length || generated(sizes)) return [];
      if (sizes === null || !SINGLE_WIDTH.test(sizes)) return names;
      // A theme's section on the page that works its sizes out as it runs (the header's logo) may have written any single
      // width for a picture it is given: such a picture's names nobody.
      computed ??= computedPictures(live, route, writingOf);
      // A file the library does not know is a library picture's only when another host serves it.
      const theirs =
        computed.unknown || (computed.pictured && (assetId === undefined ? computed.addressed || external : computed.strings.has(assetId)));
      return theirs ? [] : names;
    };
  };
}

/**
 * What the placements on `route` of a theme's code that works a sizes out as it runs are given: every string (a library
 * picture's ID among them), whether any picture is, and whether one is by its address rather than as a library picture
 * (so a file the library does not know may be it). `unknown` when code on the page shows one of them itself, with
 * whatever it passes: any single width may then be its.
 */
function computedPictures(
  live: ProjectState,
  route: string,
  writingOf: (d: ComponentDefinition) => SizesWriting
): { pictured: boolean; addressed: boolean; unknown: boolean; strings: Set<string> } {
  const trees = routeTrees(live, route);
  const rendered = definitionsRenderedBy(live, trees);
  const computing = [...rendered].filter(
    (id) =>
      live.components[id]?.kind === 'code' &&
      live.components[id].owner === 'theme' &&
      writingOf(live.components[id]).exprs.some((e) => COMPUTED.test(e))
  );
  const unknown = [...rendered].some((id) => computing.some((c) => codeNeeds(live, live.components[id], c)));
  const strings = new Set<string>();
  let pictured = false;
  let addressed = false;
  for (const tree of [...trees, ...[...rendered].flatMap((id) => (live.components[id]?.tree ? [live.components[id].tree!] : []))])
    for (const n of Object.values(tree.nodes))
      if (n.kind === 'instance' && computing.includes(n.definitionId)) {
        stringsIn(n.props, strings);
        // A picture is an image value with a library picture or an address: an empty one shows none.
        const props = JSON.stringify(n.props ?? {});
        pictured ||= /"(?:assetId|src)":"[^"]/.test(props);
        addressed ||= /"src":"[^"]/.test(props);
      }
  return { pictured, addressed, unknown, strings };
}

/** A sizes expression whose value is worked out as the page runs: a variable, a call, or a string built from parts. */
const COMPUTED = /^[A-Za-z_$][\w$.]*$|\$\{|\(/;

/** A sizes that is one width at every window, as a theme's code can work one out. */
const SINGLE_WIDTH = /^\s*\d+(?:\.\d+)?(?:px|r?em|vw)\s*$/i;

/** The project's own code components shown at `route` whose code writes `sizes` (see sizesWriters). */
function routeSizesWriters(
  live: ProjectState,
  route: string,
  writingOf: (d: ComponentDefinition) => SizesWriting
): (sizes: string | null) => string[] {
  const trees = routeTrees(live, route);
  const rendered = definitionsRenderedBy(live, trees);
  const writers = [...rendered]
    .map((id) => live.components[id])
    .filter((d) => d?.kind === 'code' && d.owner === 'project' && typeof d.source === 'string')
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((d) => {
      const writing = writingOf(d);
      // The properties its sizes expressions read, and what each placement on the page gives them.
      const reads = new Set(writing.exprs.flatMap((e) => e.match(/[A-Za-z_$][\w$]*/g) ?? []));
      const given = new Set<string>();
      for (const tree of [...trees, ...[...rendered].flatMap((id) => (live.components[id]?.tree ? [live.components[id].tree!] : []))])
        for (const n of Object.values(tree.nodes))
          if (n.kind === 'instance' && n.definitionId === d.id)
            for (const [k, v] of Object.entries(n.props ?? {})) if (reads.has(k)) stringsIn(v, given);
      const inExprs = (sizes: string) => writing.exprs.some((e) => quotesWhole(e, sizes));
      const writes = (sizes: string | null) =>
        sizes === null
          ? writing.bare
          : writing.texts.has(sizes) ||
            inExprs(sizes) ||
            (writing.exprs.length > 0 && quotesWhole(writing.source, sizes)) ||
            given.has(sizes) ||
            (sizes.trim() === '100vw' && writing.helperDefault);
      return { name: d.name, writes };
    });
  if (!writers.length) return () => [];
  return (sizes) => writers.filter((w) => w.writes(sizes)).map((w) => w.name);
}

/** A page of the website as a message names it: its title and address, or its address alone. */
const namedPage = (p: ReviewPage) => {
  const title = p.title.replace(/\s+/g, ' ').trim();
  return title ? `“${title.length > 80 ? `${title.slice(0, 80)}…` : title}” (${p.route})` : p.route;
};

/** How many code components a stop names before it sums up the rest. */
const COMPONENTS_LISTED = 6;

/**
 * Why a website export stopped for pages that show the site's error page once they start in a browser (#1534), in
 * route order: the first page, what the browser said went wrong there, the code components it shows (where to look:
 * the browser cannot say which one failed), and the other pages found doing the same.
 */
export function brokenPagesStop(
  live: ProjectState,
  broken: Array<{ page: ReviewPage; check: Extract<PageCheck, { status: 'error-page' }> }>
): { message: string; warnings: string[]; details: string; layout?: ExportLayoutTarget } {
  const [{ page, check }] = broken;
  const message = `${namedPage(page)} shows “${check.heading}” in place of its content once it opens in a browser, so visitors would see an error page. Fix it, then export again.`;
  const cause = browserCause(check);
  const warnings = [cause ? `The browser reported: ${cause}` : 'The browser was not told what went wrong.'];
  const code = routeCodeComponents(live, page.route);
  const named = code.slice(0, COMPONENTS_LISTED).map((c) => `the “${c.name}” component (${c.file})`);
  const more = code.length - named.length;
  if (code.length === 1)
    warnings.push(
      `It shows one code component, ${named[0]}. Look there first: code that runs only in the browser, such as an $effect, does not run while the site is built.`
    );
  else if (code.length)
    warnings.push(
      `It shows ${code.length} code components. Look at these first, since code that runs only in the browser does not run while the site is built: ${named.join(', ')}${more ? `, and ${more} more` : ''}.`
    );
  else warnings.push('It shows no code component of the project’s, so a file of the project’s own may be the cause.');
  const others = broken.slice(1).map((b) => namedPage(b.page));
  if (others.length === 1) warnings.push(`${others[0]} shows it too.`);
  else if (others.length)
    warnings.push(
      `${others.length} other pages show it too: ${others.slice(0, COMPONENTS_LISTED).join(', ')}${others.length > COMPONENTS_LISTED ? ', and more' : ''}.`
    );
  // The report names every candidate of every page, however many the warnings sum up.
  const report = (b: (typeof broken)[number]) => {
    const shown = routeCodeComponents(live, b.page.route);
    return [
      `Page: ${namedPage(b.page)}`,
      `Shown: ${b.check.heading}`,
      shown.length ? `Code components: ${shown.map((c) => `${c.name} (${c.file})`).join(', ')}` : 'Code components: none',
      ...(b.check.logged.length ? ['Browser errors:', ...b.check.logged] : ['Browser errors: none']),
      ''
    ];
  };
  const details = [message, '', ...broken.flatMap(report)].join('\n').trimEnd();
  // A review page's route is the project's own: an entry's or an index page leads to its collection's layout (#1852).
  const layout = layoutForRoute(live, page.route);
  return { message, warnings, details, ...(layout ? { layout } : {}) };
}

/**
 * A page the browser check left to do, for the export's result (#1890): its reason in lower case with no closing full
 * stop, as the result lists it after the page ("The page did not finish starting in time." → "the page did not finish
 * starting in time").
 */
export function checkedPage(page: ReviewPage, detail: string): ExportCheckedPage {
  const why = detail.trim().replace(/\.$/, '');
  return { route: page.route, title: page.title, detail: why.charAt(0).toLowerCase() + why.slice(1) };
}

/** What a page that shows the site's error page in a browser is listed with: what it shows, and what the browser said. */
export function errorPageDetail(check: Extract<PageCheck, { status: 'error-page' }>): string {
  const cause = browserCause(check);
  return `it shows “${check.heading}” in place of its content${cause ? `. The browser reported: ${cause}` : ''}`;
}

/** The first line of what the browser said went wrong on a page, at most 300 characters of it: never a whole stack. */
function browserCause(check: Extract<PageCheck, { status: 'error-page' }>): string | undefined {
  const cause = check.cause
    ?.split('\n')
    .find((l) => l.trim())
    ?.trim();
  return cause && cause.length > 300 ? `${cause.slice(0, 300)}…` : cause;
}

/** Markup and code only the editor's preview may carry. */
const EDITOR_MARKUP = /data-so-(ctx|node)|siteorigin-bridge/;

/** A start tag as Svelte writes one, in a page or in a script's template, with its attributes. */
const START_TAG = /<[a-zA-Z][^\s/>]*((?:\s+[^\s"'=<>/]+(?:=(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
const TAG_ATTRIBUTE = /\s([^\s"'=<>/]+)(?:=(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?/g;

/**
 * Whether built HTML, or a built script's templates, give an element one of a code component's editor markers (see
 * shared/code-markers.ts), which both exports take out of the code (see stripCodeMarkers). Read as attributes of start
 * tags, so words that only mention a marker (a title, a page's text) are the site's own.
 */
export function carriesCodeMarker(text: string): boolean {
  if (!mentionsCodeMarker(text)) return false;
  for (const tag of text.matchAll(START_TAG)) for (const a of tag[1].matchAll(TAG_ATTRIBUTE)) if (isCodeMarker(a[1])) return true;
  return false;
}

/** Start tags as Svelte writes them, and whole scripts and styles; see NOT_FOUND_JS, which makes these addresses absolute. */
const BUILT_PARTS =
  /<script(?=[\s/>])[^>]*>[\s\S]*?<\/script\s*>|<style(?=[\s/>])[^>]*>[\s\S]*?<\/style\s*>|<[a-zA-Z][^\s/>]*(?:\s+[^\s"'=<>/]+(?:="[^"]*")?)*\s*\/?>/gi;
const BUILT_ATTRIBUTE = /\s([^\s"'=<>/]+)="([^"]*)"/g;
/**
 * Relative to the page: no scheme ("https:", "mailto:"), not from the root or another host, not a query or a fragment,
 * read as browsers read it, without the spaces around it.
 */
const PAGE_RELATIVE = (url: string) => {
  const u = url.replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '');
  return u !== '' && !/^(?:[a-z][a-z\d+.-]*:|[/\\#?])/i.test(u);
};
/** url() in a style attribute, whose quotes Svelte writes as &quot;: quoted, it may hold anything. */
const STYLE_URL = /url\(\s*(?:(&quot;|&#39;|')(.*?)\1|([^\s)'"&][^\s)'"]*))\s*\)/gi;
/** HTML's whitespace, which separates srcset candidates (a no-break space does not). */
const SPACE = /[\t\n\f\r ]/;

/**
 * The address of each srcset candidate, read as browsers read it: it runs to the next space, commas at its end
 * separate it from the next candidate, and otherwise its descriptors run to the next comma outside brackets.
 */
export function srcsetUrls(value: string): string[] {
  const urls: string[] = [];
  let i = 0;
  while (i < value.length) {
    while (i < value.length && (SPACE.test(value[i]) || value[i] === ',')) i++;
    if (i >= value.length) break;
    let j = i;
    while (j < value.length && !SPACE.test(value[j])) j++;
    const word = value.slice(i, j);
    const url = word.replace(/,+$/, '');
    urls.push(url);
    i = j;
    if (word.length > url.length) continue;
    for (let depth = 0; i < value.length; i++) {
      if (value[i] === '(') depth++;
      else if (value[i] === ')') depth = Math.max(0, depth - 1);
      else if (value[i] === ',' && !depth) break;
    }
  }
  return urls;
}

/**
 * Addresses in a built page that are relative to wherever it is shown ("./_app/…", "about/", or SvelteKit working
 * out the site's root from the address), listed as found. The not-found page must have none: hosts show it at any
 * address.
 */
export function pageRelativeAddresses(html: string): string[] {
  const found: string[] = [];
  for (const [part] of html.matchAll(BUILT_PARTS)) {
    if (/^<style(?=[\s/>])/i.test(part)) continue;
    const script = /^<script(?=[\s/>])/i.test(part);
    const tag = script ? (/^<script[^>]*>/i.exec(part)?.[0] ?? '') : part;
    for (const [, name, value] of tag.matchAll(BUILT_ATTRIBUTE)) {
      const key = name.toLowerCase();
      if (['href', 'xlink:href', 'src', 'action', 'formaction', 'poster'].includes(key) && PAGE_RELATIVE(value)) found.push(value);
      if (key === 'srcset' || key === 'imagesrcset') found.push(...srcsetUrls(value).filter(PAGE_RELATIVE));
      if (key === 'style')
        for (const [, quote, quoted, bare] of value.matchAll(STYLE_URL))
          if (PAGE_RELATIVE(quote ? quoted : bare)) found.push(quote ? quoted : bare);
    }
    if (script && part.includes('__sveltekit_')) {
      for (const [expr] of part.matchAll(/new URL\([^)]*,\s*location\)/g)) found.push(expr);
      for (const [, , url] of part.matchAll(/import\((["'`])([^"'`\s]*)\1\)/g)) if (PAGE_RELATIVE(url)) found.push(url);
    }
  }
  return found;
}

/** Why the built not-found page cannot be exported, or null. `html` is null when the build did not write it as a file. */
export function notFoundPageProblem(html: string | null): string | null {
  if (html === null) return `The build is missing ${NOT_FOUND_FILE}, the page shown at addresses the site does not have.`;
  if (EDITOR_MARKUP.test(html) || carriesCodeMarker(html)) return `Editor-only markup was found in ${NOT_FOUND_FILE}. Export aborted.`;
  return null;
}

/** The built not-found page in `out`, or null when the build did not write it as a plain file. */
export async function readNotFoundPage(out: string): Promise<string | null> {
  const file = join(out, NOT_FOUND_FILE);
  const stat = await fs.lstat(file).catch(() => null);
  return stat?.isFile() ? readExportFile(file, 'utf8') : null;
}

/** Is there a 404.html of the project's own in static/ that the website build would copy: a file, a link or a folder with files? */
function ownNotFoundFile(project: string): boolean {
  const path = join(project, 'static', NOT_FOUND_FILE);
  try {
    const stat = lstatSync(path);
    return !stat.isDirectory() || readdirSync(path).length > 0;
  } catch {
    return false;
  }
}

/** Why a project cannot build its website because of a not-found page of its own in static/, or null. */
export function ownNotFoundFileStop(project: string): string | null {
  return ownNotFoundFile(project)
    ? `static/${NOT_FOUND_FILE} takes the place of the not-found page SiteOrigin Studio generates, and the website cannot have both. Delete or rename static/${NOT_FOUND_FILE} (the page's wording is set in Site settings, under Visitor text and not-found page › Not-found page), then export again.`
    : null;
}

/** The note for an editable project whose build would fail on a not-found page of its own in static/, or null. */
export function ownNotFoundFileNote(project: string): string | null {
  return ownNotFoundFile(project)
    ? `static/${NOT_FOUND_FILE} takes the place of the not-found page SiteOrigin Studio generates, so a build of the exported project fails until it is deleted or renamed.`
    : null;
}

/**
 * The note for an editable project whose server hook of its own does not name the site's (SITE_HANDLE), or null. A
 * build of it then runs theirs alone: the not-found page keeps the addresses it was built with, and pages in another
 * language say the site's. A hook that runs it from another file of its own is told to check, never stopped.
 */
export async function ownServerHookNote(dir: string): Promise<string | null> {
  const manifest = JSON.parse((await readExportText(join(dir, MANIFEST_PATH))) ?? '{}') as { files?: Record<string, string> };
  const own = ownServerHook(dir, Object.hasOwn(manifest.files ?? {}, SERVER_HOOK_FILE));
  if (!own || ((await readExportText(join(dir, own))) ?? '').includes(SITE_HANDLE)) return null;
  return `The project's own server hook, ${own}, takes the place of the generated one and does not name ${SITE_HANDLE}. Unless it runs it, a build of the exported project leaves ${NOT_FOUND_FILE} with addresses that break at deeper missing addresses, and pages written in another language without their own language. Run it beside yours with sequence(), as Server hook in README.md shows.`;
}

/** The export note for a not-found page that keeps addresses relative to where it was built, or null. */
export function notFoundAddressWarning(html: string): string | null {
  const left = pageRelativeAddresses(html);
  return left.length
    ? `${NOT_FOUND_FILE}, the not-found page, still uses addresses relative to where it was built (${left[0]}), so at deeper missing addresses it may show without the site's styles and links. This happens when the project has a server hook of its own (src/hooks.server) that does not run ${SITE_HANDLE} from ${RUNTIME_DIR}/${SITE_HANDLE_FILE} (see README.md).`
    : null;
}

/**
 * What an author needs to know to have their host show the not-found page, for a site published under `base`.
 * Information, not a warning: nothing in the project needs fixing. The hosts named are those the website carries rules
 * for (#3101): Cloudflare Pages, Netlify, Vercel, and Apache and LiteSpeed (the usual cPanel hosting).
 */
export function notFoundHostNote(base: string, sections: string[] = [], rootFiles: string[] = []): string {
  const note = notFoundPlacementNote(base);
  // The page finds the language section from the address it is shown at, in the visitor's browser (#1910).
  const under = sections.map((route) => `${base}${route.replace(/\/$/, '')}/…`).join(', ');
  const language = sections.length
    ? ` At a missing address under a translated Home (${under}), the page changes to that Home’s language once it has started in the browser, so the host must show it at the missing address itself, never redirect to it.`
    : '';
  const root = base ? rootPlacementNote(base, rootFiles) : '';
  return `${note}${language}${root ? ` ${root}` : ''} ${cpanelNote(base)}`;
}

/**
 * The short form of notFoundHostNote, for the export's result (#4115): which hosts need nothing and which need the
 * not-found page set up. The full note, with the cPanel steps, stays one click away beside it.
 */
export function notFoundHostSummary(base: string): string {
  const path = notFoundPath(base);
  if (base)
    return `For missing addresses under ${base}/, Cloudflare Pages shows the not-found page on its own, while Netlify and Vercel need ${path} set up for them. Apache, LiteSpeed and cPanel use the .htaccess in the export.`;
  return `Cloudflare Pages, Netlify and Vercel need nothing when they publish the exported website as it is: they show the not-found page on their own. Apache, LiteSpeed and cPanel use the .htaccess in the export; any other host needs ${path} set as its 404 error document.`;
}

/**
 * How a website goes onto cPanel hosting (#2643): its files into the document root (or the site's sub-folder there),
 * .htaccess with them, and nothing left that Apache serves ahead of its home page.
 */
function cpanelNote(base: string): string {
  let folder = base;
  try {
    folder = decodeURI(base);
  } catch {
    // An address that is not valid UTF-8 is shown as it is written.
  }
  const into = base
    ? `the ${folder.slice(1)} folder of the domain’s document root (public_html${folder}/ for the account’s main domain)`
    : 'the domain’s document root, usually public_html';
  return `On cPanel hosting, upload the website’s files (what is inside the exported folder or ZIP file, not the folder itself) into ${into}. Its .htaccess is hidden: in cPanel’s File Manager, turn on Show Hidden Files (under Settings) so it goes too. If that folder already has an .htaccess, keep the lines cPanel added to it (Directory Privacy, the PHP version) and replace the rest, such as an old WordPress site’s rewrite rules, with this one’s. Remove an old index.php there (left by a WordPress site, say), since Apache serves it ahead of index.html. Keep the .well-known and cgi-bin folders, which the host uses.`;
}

/** The files at the top of a built website that are read only at the root of what the host publishes, or of the domain (#2291). */
const ROOT_ONLY_FILES = ['_headers', '_redirects', '_worker.js', '_routes.json', VERCEL_CONFIG_FILE, 'robots.txt'];

/** Which of the files read only at a root (ROOT_ONLY_FILES) the website built in `out` has, for notFoundHostNote. */
export function rootOnlyFiles(out: string): string[] {
  return ROOT_ONLY_FILES.filter((name) => isPlainFile(join(out, name)));
}

/**
 * Where the files read only at a root go when the website is served under `base` (#2291): the host reads its rules
 * only at the root of what it publishes, and crawlers read robots.txt only at the root of the domain. Their lines
 * already name the sub-path, so they work once moved or merged there.
 */
function rootPlacementNote(base: string, files: string[]): string {
  // Apache reads .htaccess in the folder the website is in, so it needs no moving.
  const rules = files.filter((name) => name === '_headers' || name === '_redirects');
  const parts: string[] = [];
  const named = `the rules SiteOrigin Studio writes there already name ${base}/`;
  if (rules.length) {
    const one = rules.length === 1;
    parts.push(
      `Cloudflare Pages and Netlify read ${rules.join(' and ')} only at the root of what they publish: when the website goes into ${base}/ there, move ${one ? 'it' : 'them'} up to that root, or add ${one ? 'its' : 'their'} lines to the ${one ? 'file' : 'files'} already there, ahead of any catch-all rule (${named}).`
    );
  }
  if (files.includes(VERCEL_CONFIG_FILE))
    parts.push(
      `Vercel reads vercel.json only at the root of what you deploy: when the website goes into ${base}/ there, put the file at that root, or add its headers and redirects to the vercel.json already there (${named}).`
    );
  // A password-protected website's check (#2619), or its built-in forms' handler with its routes (#5509), runs only
  // from the root of what Cloudflare Pages publishes, and a project runs one: it can't be merged with another.
  if (files.includes('_worker.js')) {
    const routes = files.includes('_routes.json');
    parts.push(
      routes
        ? `Cloudflare Pages runs _worker.js, the site’s form handler, by _routes.json, and reads both only from the root of what it publishes, and only one of each: when the website goes into ${base}/ there, move them up to that root, where no other _worker.js or _routes.json may be.`
        : `Cloudflare Pages runs _worker.js, the password check, only from the root of what it publishes, and only one: when the website goes into ${base}/ there, move it up to that root, where no other _worker.js may be, nor a _routes.json, which would have Pages run the check at its addresses alone.`
    );
  }
  if (files.includes('robots.txt'))
    parts.push(
      `Crawlers read robots.txt only at the root of the domain (/robots.txt): put it there, or merge its lines into the domain’s own robots.txt and give each crawler group the domain’s own rules for that crawler too.`
    );
  return parts.join(' ');
}

/** Where a host must be pointed to show the not-found page (notFoundHostNote). */
function notFoundPlacementNote(base: string): string {
  const path = notFoundPath(base);
  const page = `Addresses your site does not have show its not-found page, ${NOT_FOUND_FILE}.`;
  const apache = `The .htaccess beside it, which Apache and LiteSpeed read, sets it as the 404 error document (ErrorDocument 404 ${path}).`;
  // Netlify and Vercel find 404.html on their own only at the root they publish: under a sub-path, the author has to
  // point them at it. Cloudflare Pages looks for the nearest one up the address.
  if (base)
    return `${page} The website is built to be served under ${base}/, where Cloudflare Pages finds it on its own (it shows the nearest 404.html), but Netlify and Vercel don’t: have those hosts show ${path} for missing addresses under ${base}/. ${apache}`;
  return `${page} Cloudflare Pages, Netlify and Vercel use it automatically when they publish the exported website as it is. ${apache} On another host, set the 404 error document to ${path}.`;
}

export {
  nodeServerReadme,
  NODE_ENV_EXAMPLE_FILE,
  nodeServerEnvExample,
  nodeServerEnvNames,
  writeNodeServerFiles,
  nodeUncleanedMessage,
  nodeServerHostNote,
  settlePageModules,
  settleServerHook
} from './export-node-server';
