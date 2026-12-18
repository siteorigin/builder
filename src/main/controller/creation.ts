/**
 * Making a new project: checking where it goes, creating and opening it, undoing one that stopped part way, and what
 * is remembered of one just made from a WordPress site until something is imported into it.
 */
import { app, shell } from 'electron';
import { trashName } from '@shared/chrome-platform';
import { firstStepsStart } from '@shared/first-steps';
import { readStartupBrief } from '@shared/startup-brief';
import { sampleFixtures } from '@pipeline/sample-content';
import { constants as fsConstants, existsSync, promises as fs, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PostImportSettingKey, StarterRefusal, CreateProjectOptions, ProgressEvent } from '@shared/api';
import {
  createStarterState,
  markStarterPictures,
  startersFor,
  starterBaseTokens,
  starterProblem,
  starterTakesSamples
} from '@catalogue/starters';
import { findTheme, listThemes, packsGeneration, releasesKey } from '@catalogue/index';
import { lockPins } from '../packs/kept-releases';
import { BUNDLED_SAMPLE_LICENSE } from '@catalogue/content';
import { VERCEL_CONFIG_FILE } from '@generator/host-redirects';
import { projectReadme } from '../export';
import { LOCAL_DIR, ProjectSession } from '../project/session';
import { DOC_DIR, MANIFEST_FILE } from '../project/documents';
import { atomicWrite, safeJoinLooking } from '../project/fsutil';
import { importSamples, type SampleCache } from '../project/starter-samples';
import { seedUnderWay, stageDependencies, type StagedDependencies } from '../runtime/manager';
import { canonicalDir } from '../../runtime/policy';
import { unservableLocation } from '../project-location';
import { addRecent, loadSettings, rememberProjectParent, removeRecent, trust } from '../settings';
import { isProjectFolderName, packageNameFor, projectDisplayName, projectFolder, redesignFolderName } from '@shared/project-name';
import { packFileInfo } from '../packs/files';
import { themeHolds } from '../packs/theme-holds';
import { sampleAssetId } from '@engine/theme-content';
import { carryOver } from '@engine/redesign';
import { madeDarkPalette } from '@engine/apply-site';
import { pageIds } from '@generator/checks';
import { perf, timed } from '../perf';
import { trace, traced } from '../trace';
import type { ControllerContext, Coordinators } from './context';
import { configHash } from './shared';
import type { CreateResult } from './support';
import { templateFiles, friendlyError } from './website-tools';
import { INSTANCE_ID } from './opening-shared';

/**
 * Where this build keeps the sample photos its projects imported, one entry for each photo, for the projects after them
 * (project/starter-samples.ts); none for a build that cannot be told from the next (run unbundled, or from the dev
 * server, whose code changes under one build stamp). No theme's photos come with the app (#5061): the first project
 * given a photo encodes it.
 */
function sampleCache(): SampleCache | null {
  if (typeof __BUILD_DATE__ !== 'string' || (!app.isPackaged && process.env.ELECTRON_RENDERER_URL)) return null;
  const commit = typeof __BUILD_COMMIT__ === 'string' ? __BUILD_COMMIT__ : '';
  return { dir: join(app.getPath('userData'), 'starter-samples'), build: `${app.getVersion()} ${commit} ${__BUILD_DATE__}` };
}

/**
 * What a new project's session writes at the top of its folder: the manifest, the documents, and the generated site,
 * with the vercel.json every static website carries (#3101).
 */
const SESSION_ENTRIES = [MANIFEST_FILE, DOC_DIR, 'src', 'static', VERCEL_CONFIG_FILE];

/**
 * Undo a creation that stopped part way, so the same name and folder can be used again. Only the top-level entries the
 * attempt began to write are removed: anything else that turned up in the folder stays, and so does the folder itself
 * unless the attempt made it. The local folder goes last: it is the attempt's claim on the folder, and while it stands
 * no other creation can start writing there. Says whether everything the attempt wrote is gone.
 */
async function removeCreatedProject(
  dir: string,
  session: ProjectSession | null,
  wrote: Set<string>,
  madeFolder: boolean
): Promise<boolean> {
  let removed = true;
  const remove = (name: string) => fs.rm(join(dir, name), { recursive: true, force: true }).catch(() => void (removed = false));
  for (const name of wrote) if (name !== LOCAL_DIR) await remove(name);
  // Closing the editor's project does not close a session that never reached it: its lock and heartbeat go here.
  // Closing one that was attached (and so already closed) again does nothing.
  await session?.close().catch(() => undefined);
  if (wrote.has(LOCAL_DIR)) await remove(LOCAL_DIR);
  // Never recursive: a folder that still holds something the attempt did not write is left as it is.
  if (madeFolder) await fs.rmdir(dir).catch(() => undefined);
  return removed;
}

/** New project options as the editor window sent them, each of the right kind (without sample images, none are added). */
function createOptions(opts: unknown): opts is CreateProjectOptions {
  if (!opts || typeof opts !== 'object') return false;
  const o = opts as Record<string, unknown>;
  const optionalText = (v: unknown) => v === undefined || typeof v === 'string';
  return (
    typeof o.name === 'string' &&
    typeof o.parentDir === 'string' &&
    typeof o.starter === 'string' &&
    o.starter.length <= 80 &&
    (o.variation === undefined || o.variation === null || (typeof o.variation === 'string' && o.variation.length <= 80)) &&
    (o.sampleImages === undefined || typeof o.sampleImages === 'boolean') &&
    optionalText(o.themeId) &&
    optionalText(o.attempt) &&
    optionalText(o.source) &&
    (o.folder === undefined || (typeof o.folder === 'string' && isProjectFolderName(o.folder))) &&
    (o.redesign === undefined || typeof o.redesign === 'boolean') &&
    optionalText(o.redesignOpening) &&
    (o.wordpressStart === undefined ||
      (typeof o.wordpressStart === 'string' && isAbsolute(o.wordpressStart) && o.wordpressStart.length <= 4096))
  );
}

/** A folder's identity on its disk (device and inode), or null when it isn't a folder or its disk gives none. */
function folderIdentity(dir: string): string | null {
  try {
    const st = statSync(dir, { bigint: true, throwIfNoEntry: false });
    if (!st?.isDirectory() || st.ino === 0n || st.ino === 0xffffffffffffffffn) return null;
    return `${st.dev}:${st.ino}`;
  } catch {
    return null;
  }
}

/** Whether a new project cannot be made at `dir`: a file is there, or a folder that holds anything. */
async function occupied(dir: string): Promise<boolean> {
  const st = await fs.stat(dir).catch(() => null);
  return !!st && (!st.isDirectory() || (await fs.readdir(dir)).length > 0);
}

/**
 * What a new project's folder already taken is told as. A name with nothing a folder can keep ("🌸🌸") always leads to
 * the same folder, so then the name is what to change, and the message says how. A folder given apart from the name
 * (`apart`, a redesigned copy's, #5929) is answered by another folder: the name is one to keep.
 */
function takenMessage(name: string, dir: string, { fallback, apart }: { fallback: boolean; apart: boolean }): string {
  if (apart) return `${dir} already exists and is not empty. Choose another folder.`;
  return fallback
    ? `“${name}” has no letters or numbers to name its folder, so it would go in ${dir}, which already exists and is not empty. Add a letter or number to the name, or choose another folder.`
    : `${dir} already exists and is not empty. Choose another name or folder.`;
}

/**
 * Why a redesigned copy can't go in `parentDir`, a folder that is a project itself, such as an earlier copy chosen to be
 * replaced (#5929), or null: the copy would be made inside that project.
 */
async function insideProject(parentDir: string): Promise<string | null> {
  const project = await fs.lstat(join(parentDir, 'siteorigin.project.json')).catch(() => null);
  return project ? `${parentDir} is a project already, and a copy can’t be made inside it. Choose another folder.` : null;
}

/** How many folders a redesigned copy is looked for in before the first is suggested anyway, and told as taken. */
const REDESIGN_FOLDERS = 200;

/** A path by its real place on disk: the nearest part of it that is there, by its real path, and the rest as written. */
async function realPlace(path: string): Promise<string> {
  let at = path;
  const rest: string[] = [];
  for (;;) {
    const real = await fs.realpath(at).catch(() => null);
    if (real !== null) return join(real, ...rest.reverse());
    const up = dirname(at);
    if (up === at) return path;
    rest.push(basename(at));
    at = up;
  }
}

/**
 * Why a new project can't be made at `dir` because it would be inside `source`, the folder or file it starts from
 * (#4562), or null: that folder is only read, and the project's own files would be read back into it as the website.
 */
async function insideSource(dir: string, source: string): Promise<string | null> {
  const from = await fs.realpath(source).catch(() => null);
  if (from === null) return null;
  const to = await realPlace(dir);
  // macOS and Windows tell no case apart in a folder's name.
  const fold = (p: string) => (process.platform === 'linux' ? p : p.toLowerCase());
  const rel = relative(fold(from), fold(to));
  // Outside: up from it (`..`, never a folder in it named `..foo`), or on another drive.
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return `The project can’t be made inside ${basename(from)}, the folder it starts from: that folder is only read, never changed. Choose another folder.`;
}

/** The new project's folder was found taken: told as written, never mistaken for another failure by its wording. */
class FolderTakenError extends Error {}

/**
 * A new project's theme or starting point that is no longer there once the themes are held (#4991): said as it is.
 * `refusedBy`: the theme that can't make it, under the releases held, when the theme itself is still there (#5142).
 */
class StarterGoneError extends Error {
  constructor(
    message: string,
    readonly refusedBy: StarterRefusal | null
  ) {
    super(message);
  }
}

/**
 * A starting point's refusal by the theme it was checked against (the theme asked for, or the default as
 * `starterProblem` takes it), under the releases installed now. Null when there is no such theme.
 */
function checkedRelease(themeId: string | undefined): StarterRefusal | null {
  const theme = themeId === undefined ? (listThemes().find((t) => !t.devOnly) ?? listThemes()[0]) : findTheme(themeId);
  return theme ? { themeId: theme.id, releases: releasesKey() } : null;
}

export class ProjectCreation {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  private createAbort: AbortController | null = null;

  /** The new projects being made by the attempt each create call named, so a Cancel can name the one it means (#4991). */
  private createAttempts = new Map<string, AbortController>();

  /**
   * The project last made from a WordPress site on Welcome (#4106), in a folder this app made for it, while that opening
   * is the one open: the only project discardWordPressStart may move to the Trash, and only while its folder is still
   * the one made (`folderId`), once reading the site it was made from (`source`) has failed (`failed`).
   */
  private wordpressMade: { opening: string; dir: string; folderId: string; source: string; failed: boolean } | null = null;

  /**
   * The tagline and language the starter gave the project last made from a WordPress site (`source`) on Welcome (#5966),
   * until something is first imported into that opening (wordpressStartImported). Unlike wordpressMade, for one made in the author's own empty folder too.
   */
  private wordpressStarter: { opening: string; source: string; description?: string; language?: string } | null = null;

  /**
   * Which of the open project's settings are still its starter's, when it was just made from the WordPress site at
   * `source` (#5966): the ones that site's export brings without being asked. None for any other export or project,
   * whose settings are its author's.
   */
  starterSettings(source: string): PostImportSettingKey[] {
    const made = this.wordpressStarter;
    const site = this.context.session?.state.site;
    if (!made || !site || !this.isWordPressStart(source)) return [];
    return [
      ...(site.description === made.description ? (['tagline'] as const) : []),
      ...(site.language === made.language ? (['language'] as const) : [])
    ];
  }

  /**
   * Whether the open project was just made from the WordPress site at `source`, with nothing imported into it since: an
   * import of that site may then take the starter's sample content away with it (#6130).
   */
  isWordPressStart(source: string): boolean {
    const made = this.wordpressStarter;
    return !!made && made.opening === this.peers.lifecycle.workspaceKey && made.source === source;
  }

  /** The description the starter gave the open project, while it was just made from the WordPress site at `source`. */
  starterDescription(source: string): string | undefined {
    return this.isWordPressStart(source) ? this.wordpressStarter?.description : undefined;
  }

  /**
   * An import into the open project went through: what it left of its starter's settings is the author's choice (#5966),
   * and what it left of its sample content (#6130).
   */
  wordpressStartImported(): void {
    this.wordpressStarter = null;
  }

  /**
   * The WordPress site at `source` that the project of `opening` was made from was read for its review: when it couldn't
   * be (`failed`), and only then, the project may be deleted again (discardWordPressStart, #4106).
   */
  wordpressStartRead(opening: string, source: string, failed: boolean): void {
    const made = this.wordpressMade;
    if (made && made.opening === opening && made.source === source && this.peers.lifecycle.workspaceKey === opening) made.failed = failed;
  }

  /** New projects being made (or unpacked from a ZIP file), each until it is shown or has gone again. */
  creations = new Map<Promise<unknown>, AbortController>();

  private progress(p: ProgressEvent) {
    this.context.send('create:progress', p);
  }

  async create(opts: unknown): Promise<CreateResult> {
    // Sent by the editor window: a request without a name, a folder and a starter this app offers makes nothing, and
    // changes nothing open.
    if (!createOptions(opts)) return { ok: false, message: 'The project could not be created: no name, folder or starter was given.' };
    // A startup brief (#5341) is kept only as it may be: one that can't be is never cut down to one that can.
    if (opts.startupBrief !== undefined && !readStartupBrief(opts.startupBrief))
      return { ok: false, message: 'The project could not be created: the site brief sent with it could not be read.' };
    // The app ends (or restarts into an update) before a project begun now could be finished: none is begun.
    if (this.context.quitting) return { ok: false, message: 'SiteOrigin Studio is quitting, so the project was not created.' };
    // An attempt names one creation, so its Cancel reaches that one alone: a second under the same name is refused, and
    // changes nothing.
    const attempt = opts.attempt;
    if (attempt !== undefined && this.createAttempts.has(attempt))
      return { ok: false, message: 'That project is already being made, so it was not made again.' };
    // A project pointed at on Welcome is not the one being made: its preview stops.
    void this.peers.earlyStarts.dropWarm();
    // Cancel is offered from the moment Create is pressed, so it works from then on, up to the switch. A later creation
    // (the window was closed and opened again meanwhile) has its own, which this one never clears.
    const abort = new AbortController();
    this.createAbort = abort;
    if (attempt !== undefined) this.createAttempts.set(attempt, abort);
    let looked!: () => void;
    const looking = new Promise<void>((r) => (looked = r));
    abort.signal.addEventListener('abort', () => looked(), { once: true });
    this.peers.tools.mayJoinTools.add(looking);
    void looking.then(() => this.peers.tools.mayJoinTools.delete(looking));
    const run = timed(
      'controller.create',
      () => this.createProject(opts, abort, looked),
      (r) => ({ ok: r?.ok ?? false })
    )();
    this.creations.set(run, abort);
    try {
      return await run;
    } finally {
      looked();
      this.creations.delete(run);
      if (this.createAbort === abort) this.createAbort = null;
      if (attempt !== undefined && this.createAttempts.get(attempt) === abort) this.createAttempts.delete(attempt);
    }
  }

  get isCreating(): boolean {
    return this.creations.size > 0;
  }

  /** Call off every new project being made and wait until each has gone (quitting): nothing half made is left. */
  async stopCreating(): Promise<void> {
    for (const abort of this.creations.values()) abort.abort();
    await Promise.all([...this.creations.keys()].map((run) => run.catch(() => undefined)));
  }

  /**
   * Why a new project named `name` can't be made in `parentDir`, as Create would say it, or null (#4562): checked as the
   * author types, so the form says so before Create is pressed; Create checks it all again. `about` is what to change: the
   * name for a folder of that name already taken, the folder otherwise. `source`, a folder or file the project starts
   * from, is only read, so the project is never made inside it. `folder`: the folder it would be made in when that isn't
   * the one its name gives (#5929), which is then what to change when it is taken. Nothing is written.
   */
  async checkCreateDestination(
    name: string,
    parentDir: string,
    source?: string,
    ownFolder?: string
  ): Promise<{ about: 'name' | 'location'; message: string } | null> {
    if (typeof name !== 'string' || typeof parentDir !== 'string' || (source !== undefined && typeof source !== 'string')) return null;
    if (ownFolder !== undefined && (typeof ownFolder !== 'string' || !isProjectFolderName(ownFolder))) return null;
    const trimmed = name.trim();
    if (!trimmed || !parentDir || !isAbsolute(parentDir)) return null;
    const { folder, fallback } = projectFolder(trimmed);
    const dir = join(parentDir, ownFolder ?? folder);
    const unservable = unservableLocation(dir);
    if (unservable) return { about: 'location', message: unservable };
    const inside = (source ? await insideSource(dir, source) : null) ?? (ownFolder === undefined ? null : await insideProject(parentDir));
    if (inside) return { about: 'location', message: inside };
    // A folder not made yet (the projects folder before the first project) is made by Create in the nearest folder up
    // that is there: that one must be a folder this app may write to.
    // Only one that is not there at all: a link that leads nowhere is there, and no folder.
    let there = parentDir;
    let parent = await fs.stat(there).catch(() => null);
    while (!parent && dirname(there) !== there && !(await fs.lstat(there).catch(() => null))) {
      there = dirname(there);
      parent = await fs.stat(there).catch(() => null);
    }
    if (!parent?.isDirectory()) return { about: 'location', message: `${there} is not a folder. Choose another folder.` };
    // A folder that can't be looked inside can't be shown to be empty, and Create refuses it the same way: an inspection
    // that fails is a problem with the folder, never a sign that it is free.
    const taken = await occupied(dir).catch(() => null);
    if (taken === null) return { about: 'location', message: `SiteOrigin Studio can’t look inside ${dir}. Choose another name or folder.` };
    if (taken)
      return {
        about: ownFolder === undefined ? 'name' : 'location',
        message: takenMessage(trimmed, dir, { fallback, apart: ownFolder !== undefined })
      };
    // Create writes inside an empty folder of the project's name that is already there, so that folder is the one that
    // must take writing; only a folder still to be made needs the nearest folder up to.
    const existing = await fs.stat(dir).then(
      (st) => st.isDirectory(),
      () => false
    );
    const writable = await fs.access(existing ? dir : there, fsConstants.W_OK).then(
      () => true,
      () => false
    );
    if (!writable)
      return {
        about: 'location',
        message: 'SiteOrigin Studio can’t save here. Choose a folder you can write to.'
      };
    return null;
  }

  /**
   * The folder to suggest for a redesigned copy of the site `name` on the theme `themeName` in `parentDir` (#5929): the
   * first of its names with nothing there, an empty folder or a link that leads nowhere included, so a second copy of the
   * same design gets a folder of its own. Only looked for: Create checks it again.
   */
  async suggestRedesignFolder(name: string, themeName: string, parentDir: string): Promise<string> {
    const first = redesignFolderName(name, themeName);
    if (!isAbsolute(parentDir)) return first;
    for (let copy = 1; copy <= REDESIGN_FOLDERS; copy++) {
      const folder = redesignFolderName(name, themeName, copy);
      const there = await fs.lstat(join(parentDir, folder)).then(
        () => true,
        (e: NodeJS.ErrnoException) => e.code !== 'ENOENT' && e.code !== 'ENOTDIR'
      );
      if (!there) return folder;
    }
    return first;
  }

  /** `looked`: called once the creation has asked whether to wait on the website tools the form set going (#4393). */
  private async createProject(opts: CreateProjectOptions, abort: AbortController, looked: () => void): Promise<CreateResult> {
    const signal = abort.signal;
    const progress = (p: ProgressEvent) => this.progress({ ...p, attempt: opts.attempt });
    const name = opts.name.trim();
    if (!name) return { ok: false, message: 'Enter a site name.' };
    // A theme chosen in the dialog must be one this app offers, with every section the starter places, before anything is
    // written: the project would otherwise open on another theme, or stop half made.
    if (opts.themeId !== undefined && findTheme(opts.themeId)?.devOnly)
      return {
        ok: false,
        message: `The theme "${opts.themeId}" is a development fixture, which cannot start a project. Choose another theme.`
      };
    // Asked for the default theme on a fresh install, which has none (#5060): there is nothing to make the project with.
    if (opts.themeId === undefined && !listThemes().some((t) => !t.devOnly))
      return {
        ok: false,
        message:
          'No theme is installed, and a project is made with one. Download a theme in New project, or install a theme file, then try again.'
      };
    const starterOption = startersFor(opts.themeId).find((s) => s.id === opts.starter);
    // A redesign reads the project open now, as it is at this moment: it is closed when the new one opens. Asked for in
    // an opening that has since closed (another project opened while its theme downloaded), it makes nothing.
    if (
      opts.redesign &&
      this.context.session &&
      opts.redesignOpening !== undefined &&
      opts.redesignOpening !== this.peers.lifecycle.workspaceKey
    )
      return { ok: false, message: 'The project to redesign is no longer open. Open it again, then redesign it.' };
    const redesignFrom = opts.redesign
      ? this.context.session
        ? { state: structuredClone(this.context.session.state), dir: this.context.session.dir }
        : null
      : null;
    if (opts.redesign && !redesignFrom) return { ok: false, message: 'Open the project to redesign first.' };
    if (app.isPackaged && starterOption?.devOnly)
      return {
        ok: false,
        message: `The ${starterOption.name} starter is a development fixture, which cannot start a project. Choose another starter.`
      };
    const themeProblem = starterProblem(opts.starter, opts.themeId);
    // A starting point an installed theme can't make is marked with the release that refused it, so New project leaves
    // it out of its gallery while that release is installed (#5142); a theme that isn't installed is not the starting
    // point's doing.
    if (themeProblem) {
      const refusedBy = checkedRelease(opts.themeId);
      return { ok: false, message: themeProblem, ...(refusedBy ? { starterRefused: refusedBy } : {}) };
    }
    // The themes the check above read: changed by the time they are held (below), they are checked again.
    const checkedThemes = packsGeneration();
    const { folder, fallback } = projectFolder(name);
    let dir = join(opts.parentDir, opts.folder ?? folder);
    // A folder whose path the preview cannot run under (#1366) is refused before anything is made there: judged where
    // the project would really be, so an empty folder of its name that links elsewhere is judged by where it leads.
    const unservable = unservableLocation(dir);
    if (unservable) return { ok: false, message: unservable };
    // A redesign starts from the open project, whose own folder is no place for the copy either (#5929).
    const startsFrom = redesignFrom?.dir ?? opts.source;
    const inside =
      (startsFrom ? await insideSource(dir, startsFrom) : null) ?? (opts.folder === undefined ? null : await insideProject(opts.parentDir));
    if (inside) return { ok: false, message: inside };
    // Told the same way whenever the folder turns out to be taken.
    const taken = () => new FolderTakenError(takenMessage(name, dir, { fallback, apart: opts.folder !== undefined }));
    if (await occupied(dir)) return { ok: false, message: taken().message };
    // Asked before the new project is made, so keeping editing costs no setup, and again at the switch, for anything
    // typed meanwhile (on macOS a window reopened during setup shows the open project without this dialog).
    if (!(await this.peers.lifecycle.mayLeave())) return { ok: false };
    // Cancelled before anything happened: the open project stays open.
    if (signal.aborted) return { ok: false, message: 'Canceled.' };
    // Set only once this attempt has created the folder itself: only then may it remove the folder on failure.
    let createdDir = false;
    // That folder's identity as it was made: a folder put in its place before it was claimed is no folder of its making.
    let madeId: string | null = null;
    // The top-level entries this attempt created, each named just before it is written and only if nothing else had put
    // it there: only these are its own to remove if it stops. Nothing is written before the attempt has claimed the
    // empty folder.
    const wrote = new Set<string>();
    const own = (...names: string[]) => {
      for (const n of names) if (!wrote.has(n) && !existsSync(join(dir, n))) wrote.add(n);
    };
    // The new project is built beside the one open now, which closes only once the new one is ready to show: a
    // creation that is cancelled or fails leaves the author in the project they were working on.
    let session: ProjectSession | null = null;
    // Set once this attempt starts writing the project's own documents, and once it holds the new project's lock.
    let sessionStarted = false;
    let locked = false;
    const since = this.peers.lifecycle.closings;
    // Why the switch did not happen, when the new project was ready but the open one stayed (Keep editing, quitting).
    let refused: { message?: string } | null = null;
    // Set when another app took the new project over while it was set up.
    let takenOver = false;
    // Set once the open project closed for this one, and once this one was handed to the editor.
    let committed = false;
    let attached = false;
    // The website tools, when they are installed beside the project while its sample photos are encoded (below). They
    // stop with the attempt until the switch; from then on they are the new project's, and stop with it.
    let tools: StagedDependencies | null = null;
    const toolsAbort = new AbortController();
    const stopTools = () => toolsAbort.abort();
    if (signal.aborted) stopTools();
    else signal.addEventListener('abort', stopTools, { once: true });
    // The themes held from the moment the starter is made with one until the new project is attached (theme-holds.ts):
    // an install or removal waits for it, so the project is generated from the release it pins.
    let releaseThemes: (() => void) | null = null;
    try {
      if (signal.aborted) throw new Error('Canceled');
      progress({ step: 'files', message: 'Preparing project files…' });
      const filing = perf.span('create.files');
      // Where it is going is looked at again just before anything is written: a link may lead elsewhere by now.
      const intoSource = startsFrom ? await insideSource(dir, startsFrom) : null;
      if (intoSource) throw new FolderTakenError(intoSource);
      await fs.mkdir(dirname(dir), { recursive: true });
      try {
        await fs.mkdir(dir);
        createdDir = true;
        madeId = folderIdentity(dir);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        // Another app may have made it meanwhile: never write into a folder that is no longer empty.
        if (await occupied(dir)) throw taken();
      }
      // Claim the folder before writing to it. Only one creation, in this app or another, can make its local folder,
      // so two creating into the same empty folder never write over, or clean up, each other's files.
      try {
        await fs.mkdir(join(dir, LOCAL_DIR));
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'EEXIST') throw taken();
        throw e;
      }
      wrote.add(LOCAL_DIR);
      // Anything that arrived before the claim makes the folder no longer empty after all: give the claim up and leave
      // the rest untouched.
      if ((await fs.readdir(dir)).some((n) => n !== LOCAL_DIR)) throw taken();
      // One name for the folder from here on: the build tools resolve links and must agree with the session.
      dir = canonicalDir(dir);
      own(...(await fs.readdir(templateFiles())));
      await fs.cp(templateFiles(), dir, { recursive: true });
      // The package files are the template's, named for this project, made from the app's own copies and never read back
      // from the folder: what npm installs from (stageDependencies, below) is what the app wrote there.
      const pkgPath = join(dir, 'package.json');
      const pkg = JSON.parse(await fs.readFile(join(templateFiles(), 'package.json'), 'utf8'));
      pkg.name = packageNameFor(name);
      const pkgText = JSON.stringify(pkg, null, '\t') + '\n';
      await fs.writeFile(pkgPath, pkgText);
      const lockPath = join(dir, 'package-lock.json');
      const lock = JSON.parse(await fs.readFile(join(templateFiles(), 'package-lock.json'), 'utf8'));
      lock.name = pkg.name;
      if (lock.packages?.['']) lock.packages[''].name = pkg.name;
      const lockText = JSON.stringify(lock, null, '\t') + '\n';
      await fs.writeFile(lockPath, lockText);
      own('README.md');
      await fs.writeFile(join(dir, 'README.md'), projectReadme(name));
      filing();
      let settingUp: (() => void) | null = null;
      // While the sample photos are encoded, a second or more of the processor's work with the disk mostly idle, npm
      // installs the website tools from these package files outside the project; they are moved in once it is locked
      // and trusted, below. Beside durable writes alone (photos from the cache, or none) npm slows them about as much as
      // it saves, so then it runs in the project after them, as it always has.
      const stage = () => {
        // Cancelled meanwhile, or started already: nothing more is started.
        if (signal.aborted || tools) return;
        settingUp = perf.span('create.dependencies');
        tools = stageDependencies(dir, { 'package.json': pkgText, 'package-lock.json': lockText }, toolsAbort.signal);
      };
      // The New project form is setting these up from the tools shipped with the app (#4393): this creation waits on
      // that copy from now on, so the form closing as the editor opens never stops it, and nothing else is started.
      if (seedUnderWay({ 'package.json': pkgText, 'package-lock.json': lockText })) stage();
      looked();
      releaseThemes = await themeHolds.hold();
      // Held now, the themes are the ones the project is made with. A theme removed or replaced since they were checked
      // above (a removal queued behind the install a project from the catalogue waited for, #4991) is said, never stood
      // in for by the default theme.
      if (packsGeneration() !== checkedThemes) {
        const gone = starterProblem(opts.starter, opts.themeId);
        if (gone) throw new StarterGoneError(gone, checkedRelease(opts.themeId));
      }
      const withImages = starterTakesSamples(opts.starter, opts.themeId) && opts.sampleImages;
      const state = createStarterState(opts.starter, name, withImages, opts.themeId, opts.variation);
      // The theme's sample pictures the new site shows: their records were made with it, for the files to fill in.
      const samplePack = findTheme(state.site.themeId);
      const samples = (samplePack?.media ?? []).flatMap((m) => {
        const id = sampleAssetId(samplePack!.id, m.id);
        const file = packFileInfo(samplePack!.id, m.file);
        return Object.hasOwn(state.assets.assets, id) && file
          ? [{ asset: { id, name: m.name, alt: m.alt }, path: file.abs, sha256: file.sha256 }]
          : [];
      });
      // The package name written above is the app's: an editable export renames it after the site (#2755).
      state.manifest.generatedPackageName = pkg.name;
      // Its website's icons are drawn while the rest of it is made.
      const draft = ProjectSession.starting(dir, state);
      if (withImages) {
        const importing = perf.span('create.images');
        own('static');
        for (const { asset: a, record } of await importSamples(dir, samples, sampleCache(), stage)) {
          record.id = a.id;
          record.name = a.name;
          // A bundled sample is no file of the author's.
          delete record.originalName;
          record.altSuggestion = a.alt;
          record.description = `Sample picture from the ${samplePack?.name ?? 'theme'} theme. Replace it with your own.`;
          // A SiteOrigin theme's picture keeps its licence with it (#5061), for the export's notice to cover it.
          if (samplePack?.firstParty) record.sampleLicense = BUNDLED_SAMPLE_LICENSE;
          state.assets.assets[a.id] = record;
        }
        // A picture that could not be imported leaves no record without a file.
        for (const { asset } of samples) if (!state.assets.assets[asset.id]?.hash) delete state.assets.assets[asset.id];
        // The pictures it was given, as given: one replaced in place later is an edit of the site (#3842).
        markStarterPictures(state);
        importing({ images: Object.keys(state.assets.assets).length });
      }
      // A redesign: the open project's site details, collections and library carried into the new theme's site.
      if (redesignFrom) {
        const carried = carryOver(state, redesignFrom.state, pageIds);
        // The carried records' own files, each a plain file of the old project's library: nothing else in its folder.
        if (carried.files.length) own('static');
        for (const rel of carried.files) {
          let from: string;
          try {
            const looked = safeJoinLooking(redesignFrom.dir, rel);
            if (!looked.st) continue;
            from = looked.abs;
          } catch {
            continue;
          }
          const to = join(dir, rel);
          await fs.mkdir(dirname(to), { recursive: true });
          await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL).catch(() => undefined);
        }
        state.site.name = name;
      }
      if (signal.aborted) throw new Error('Canceled');
      own(...SESSION_ENTRIES);
      sessionStarted = true;
      session = await draft.writeNew();
      const locking = perf.span('create.lock');
      const lockErr = await session.acquireLock(INSTANCE_ID);
      locking();
      if (lockErr) {
        // Another app opened the new project first: it is that app's now, so nothing here may remove it.
        wrote.clear();
        createdDir = false;
        throw lockErr;
      }
      locked = true;
      const staged = session;
      // Taken over by another app while it is set up: the install into its folder stops at once.
      const stop = () => {
        takenOver = true;
        abort.abort();
        // Its tools too, even once the switch has begun: they never go into a project another app has.
        toolsAbort.abort();
      };
      staged.on('lock-lost', stop);
      await timed('create.trust', async () => trust(dir, await configHash(dir)))();
      // Whether the starter shows contact details to replace, for its Get started list (#6855). Worked out before the switch,
      // while a lock lost is still heard; the scan is loaded only here, and one that can't read the site leaves the step out.
      const seed = !!starterOption?.kit || starterOption?.id === 'blank';
      const sampleContacts =
        seed && (await import('@shared/find-content').then((m) => m.sampleContactMatches(staged.state).length > 0).catch(() => false));
      // The editor opens now: the website tools are set up behind it, as the first start of its preview (#3830), which
      // moves in the install staged beside it or runs one in the project, the preview saying so meanwhile.
      if (signal.aborted) throw new Error('Canceled');
      // From the moment the open project starts closing, the new one is replacing it: there is nothing left to cancel,
      // and its tools go on being set up whatever Cancel or Close says to the attempt.
      const way = await timed('create.makeWay', () =>
        this.peers.lifecycle.makeWay(since, signal, () => {
          signal.removeEventListener('abort', stopTools);
          progress({ step: 'preview', message: 'Opening the project…' });
        })
      )();
      if (!way.ok) {
        refused = way;
        throw new Error(way.message ?? 'The open project was kept.');
      }
      // Before the switch and its ownership check, so a New project opened at once already proposes this folder and the
      // write cannot outlast the lock check.
      await Promise.resolve()
        .then(() => rememberProjectParent(opts.parentDir))
        .catch(() => undefined);
      committed = true;
      staged.off('lock-lost', stop);
      // Nothing reads its lock again before the editor has it: read it now, since another app may have taken it while the
      // open project was closing, before the heartbeat noticed.
      if (!takenOver && !(await staged.stillOwner())) takenOver = true;
      // Its lock lost while the open project was closing for it: it is not shown, but rolled back. A Cancel or a quit
      // arriving now is too late to undo the switch, which finishes.
      if (takenOver) throw new Error('Canceled');
      attached = true;
      // A new Business or Blank site opens with its Get started list, measured against the site as the starter made it
      // (a Blank site's first step is adding a heading, #3768). Once the author has hidden the list it starts hidden, and
      // Show Get started (the command menu) brings it back. The development showcase has none.
      const hidden = seed && !!(await loadSettings().catch(() => null))?.getStartedHidden;
      const colorIds = (findTheme(staged.state.site.themeId)?.tokens ?? []).filter((t) => t.group === 'color').map((t) => t.id);
      // The kit may have gone from an updated catalogue meanwhile: the site as made is then the measure.
      const baseTokens = seed
        ? (() => {
            try {
              return starterBaseTokens(staged.state, opts.starter);
            } catch {
              return staged.state.tokens;
            }
          })()
        : staged.state.tokens;
      const firstSteps = seed
        ? {
            firstSteps: {
              start: firstStepsStart(
                staged.state,
                colorIds,
                madeDarkPalette({ ...staged.state, tokens: baseTokens }),
                baseTokens,
                sampleContacts
              ),
              ...(hidden ? { hidden: true } : {})
            }
          }
        : {};
      // The showcase's sections show their designs' defaults and the sample photos on purpose: Project health names
      // only what the author adds to it.
      const fixtures = opts.starter === 'showcase' ? { sampleFixtures: sampleFixtures(staged.state) } : {};
      // What the author told the startup chat (#5341), kept for a site made from a kit as it is: never a redesign, which
      // carries another site, nor a site started from a WordPress site or a website's folder.
      const brief =
        opts.startupBrief !== undefined && starterOption?.kit && !redesignFrom && !opts.redesign && !opts.source && !opts.wordpressStart
          ? readStartupBrief(opts.startupBrief)
          : null;
      const carried = brief ? { startupBrief: brief } : {};
      // The tools are the new project's from here, in the same turn as it becomes the open project (attachShown), so a
      // close or a takeover of it stops them.
      const handed = tools as StagedDependencies | null;
      this.peers.tools.createdTools = {
        session: staged,
        staged: handed,
        abort: toolsAbort,
        settled: handed ? (settingUp as (() => void) | null) : null
      };
      tools = null;
      // A starter's page stands in on the canvas while the tools are set up and the preview starts (#3832); a Blank
      // site's empty page, and a redesign carrying another site's content and pictures, show the outline as before.
      if (opts.starter !== 'blank' && !redesignFrom) this.peers.pictures.beginStarter(staged);
      const attaching = perf.span('controller.attach');
      // The opening this creation made, named in its answer: another may be open by the time the answer is read, or by
      // the time it is attached (the editor's own handling of a new opening is waited for).
      const { description, language } = staged.state.site;
      const workspaceKey = await this.peers.lifecycle.attachShown(staged, { ...firstSteps, ...fixtures, ...carried }, null);
      this.wordpressStarter = opts.wordpressStart ? { opening: workspaceKey, source: opts.wordpressStart, description, language } : null;
      releaseThemes();
      attaching({ revision: staged.revision });
      this.peers.pictures.pictureStarterAhead(staged);
      trace('open', `attached as ${this.peers.lifecycle.workspaceKey}, setting up its website tools and starting the preview`);
      // The preview starts, and the tools are set up, behind the open editor: what they meet is told in the preview,
      // with Try again, and never undoes the project, which the author may have edited by then.
      void this.peers.lifecycle.startAttached(staged).catch((e) => {
        trace('preview', `the new project's preview did not start: ${traced(e)}`);
        // The server that failed to start is put away, in turn with other preview work, and the error told in its place;
        // one a Try again has started since is left be.
        const failed = this.context.dev;
        void this.peers.runtime
          .enqueue(async () => {
            if (this.context.session !== staged || this.context.dev !== failed) return;
            await this.peers.runtime.stopPreview();
            if (this.context.session === staged)
              this.peers.runtime.status({ state: 'error', message: friendlyError((e as Error).message), detail: (e as Error).message });
          })
          .catch(() => undefined);
      });
      // The editor has the project, and the author may be editing it: nothing from here undoes it.
      try {
        if (seed || opts.starter === 'showcase') {
          this.peers.lifecycle.localDirty = true;
          void this.peers.lifecycle.flushLocalState();
        }
        // A recent-projects list that cannot be saved must not undo it. Under the name it has by now: the editor shows it
        // from the moment it is attached, and may have renamed it.
        await addRecent(dir, projectDisplayName(staged.state), staged.state.manifest.projectId, undefined, lockPins(staged.state)).catch(
          () => undefined
        );
        progress({ step: 'done', message: 'Ready' });
      } catch (e) {
        trace('open', `the new project is open, but finishing its creation failed: ${traced(e)}`);
      }
      // Made from a WordPress site in a folder of its own making: the one its start may take back if the site can't be
      // read (#4106). A folder the author had made, empty, is never theirs to lose.
      const folderId = opts.wordpressStart && createdDir ? folderIdentity(dir) : null;
      this.wordpressMade =
        folderId && folderId === madeId ? { opening: workspaceKey, dir, folderId, source: opts.wordpressStart!, failed: false } : null;
      return { ok: true, workspaceKey };
    } catch (e) {
      (releaseThemes as (() => void) | null)?.();
      // An install still running beside the project stops, and its folder goes, whether or not it was handed over.
      await (tools as StagedDependencies | null)?.discard();
      await this.peers.tools.dropCreatedTools(session);
      // Keeping editing (or quitting) at the switch is no failure to explain: the dialog just makes way.
      // A handover that never reached the editor ends here, so later switches are not held up by it.
      if (committed && !attached) this.peers.lifecycle.handingOver = false;
      let msg = refused
        ? (refused.message ?? '')
        : takenOver
          ? 'The new project’s lock was taken or removed while it was being set up, so it was not opened.'
          : e instanceof FolderTakenError || e instanceof StarterGoneError
            ? e.message
            : friendlyError((e as Error).message);
      const note = (more: string) => (msg = msg ? `${msg} ${more}` : more);
      // Once the project's own documents are being written it may be another app's: it opened the project before this
      // attempt had the lock (a lock file this attempt never made), or took it over since (Unlock in another window).
      // Then nothing here may remove it. Otherwise the manifest goes first, so no other app can open what is left as a
      // project: under the lock when this attempt holds it, so no takeover can land between the check and the removal.
      const manifestPath = join(dir, MANIFEST_FILE);
      const dropped: { manifest: Buffer | null } = { manifest: null };
      const dropManifest = async () => {
        if (!wrote.has(MANIFEST_FILE)) return;
        dropped.manifest = await fs.readFile(manifestPath).catch(() => null);
        await fs.rm(manifestPath, { force: true });
      };
      let ours = true;
      if (sessionStarted && locked) ours = await session!.whileOwner(dropManifest).catch(() => false);
      else if (sessionStarted && (ours = !existsSync(join(dir, LOCAL_DIR, 'lock.json')))) await dropManifest().catch(() => undefined);
      // The new project closes, if it was shown; one still open from before stays open, and a new one that was never
      // shown is closed with its files below. A project that could not be closed is still open in the editor: it gets
      // its manifest back, and none of it goes.
      const closed =
        !session || this.context.session !== session
          ? true
          : await this.peers.lifecycle.close().then(
              () => true,
              () => false
            );
      const kept = dropped.manifest;
      // Put back in its own place, where it was removed from: never written through a link that came there since.
      if (!closed && kept) await session!.whileOwner(() => atomicWrite(manifestPath, kept, { replaceEntry: true })).catch(() => false);
      if (!ours || !closed) {
        if (wrote.size) note(`The new project’s files were left in ${dir}.`);
        wrote.clear();
        createdDir = false;
      }
      if (!(await removeCreatedProject(dir, closed ? session : null, wrote, createdDir)))
        note(`Some of the new project’s files could not be removed from ${dir}.`);
      progress({
        step: 'error',
        message: msg === 'Canceled' ? 'Project creation was canceled.' : 'The project could not be created.',
        detail: msg
      });
      // A release that replaced the theme meanwhile and can't make this starting point refuses it as the first check
      // would have, named as it was when held (#5142); a theme removed meanwhile is not the starting point's doing.
      const refusedBy = e instanceof StarterGoneError ? e.refusedBy : null;
      return msg ? { ok: false, message: msg, ...(refusedBy ? { starterRefused: refusedBy } : {}) } : { ok: false };
    }
  }

  /**
   * Cancel the new project being made: the one `attempt` named (#4991), or without one, the latest begun. An attempt
   * that has ended, or was never begun, cancels nothing, so a late Cancel never reaches another dialog's creation.
   */
  cancelCreate(attempt?: string) {
    if (attempt === undefined) this.createAbort?.abort();
    else this.createAttempts.get(attempt)?.abort();
  }

  /**
   * Delete a project just made from a WordPress site whose site couldn't be read (#4106), once the author has said to:
   * it is closed, as Close Project closes it, and its folder moved to the Trash and taken off Recent projects. Only the
   * project of `opening`, while it is the one open, and only when this app made its folder for that start and the
   * folder is still that one; anything else is refused, and nothing is deleted.
   */
  async discardWordPressStart(opening: string): Promise<{ ok: boolean; message?: string }> {
    const refused = { ok: false, message: 'That project can’t be deleted from here, so nothing was deleted.' };
    const made = this.wordpressMade;
    const s = this.context.session;
    const still = () =>
      this.wordpressMade === made &&
      this.peers.lifecycle.workspaceKey === opening &&
      this.context.session === s &&
      !s?.readOnly &&
      !this.peers.lifecycle.closing &&
      !this.peers.lifecycle.handingOver &&
      !this.context.quitting;
    if (typeof opening !== 'string' || !made?.failed || made.opening !== opening || !s || s.dir !== made.dir || !still()) return refused;
    // What is still being typed is settled first; keeping editing keeps the project. Another app taking it over
    // meanwhile makes it read-only, and it is then that app's.
    if (!(await this.peers.lifecycle.mayLeave())) return { ok: false };
    if (!still()) return refused;
    // Still this app's on disk, read from its lock now: one another app has taken over is that app's to keep.
    if (!(await s.stillOwner().catch(() => false)) || !still()) return refused;
    this.wordpressMade = null;
    await this.peers.lifecycle.close();
    // Moved aside in one step first, then checked: whatever is at its path, it is the folder made for the project, and no
    // other app has opened it since it closed (none holds its lock), or it is put back and left as it is.
    const staged = join(dirname(made.dir), `.${basename(made.dir)}.deleting-${randomUUID().slice(0, 8)}`);
    const trash = trashName(process.platform);
    const why = (e: unknown) => (e as Error)?.message || String(e);
    try {
      await fs.rename(made.dir, staged);
    } catch (e) {
      return {
        ok: false,
        message: `The project was closed, but its folder couldn’t be moved to the ${trash}: ${why(e)} It is still in ${made.dir}.`
      };
    }
    // Never over anything at its path since: then it stays where it was moved.
    const putBack = () =>
      existsSync(made.dir)
        ? Promise.resolve(staged)
        : fs.rename(staged, made.dir).then(
            () => made.dir,
            () => staged
          );
    if (folderIdentity(staged) !== made.folderId || existsSync(join(staged, LOCAL_DIR, 'lock.json'))) {
      const at = await putBack();
      return {
        ok: false,
        message: `The project was closed, but the folder in ${at} is not only the one made for it any more, so it was left as it is.`
      };
    }
    try {
      await shell.trashItem(staged);
    } catch (e) {
      const at = await putBack();
      return {
        ok: false,
        message: `The project was closed, but its folder couldn’t be moved to the ${trash}: ${why(e)} It is still in ${at}.`
      };
    }
    // A list that can't be saved doesn't undo the delete: its card then says the folder is missing.
    await removeRecent(made.dir).catch(() => undefined);
    return { ok: true };
  }
}
