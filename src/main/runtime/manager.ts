import { app, utilityProcess, type UtilityProcess } from 'electron';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { constants as fsConstants, existsSync, promises as fs, mkdirSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { Worker } from 'node:worker_threads';
import { PUBLIC_NPM_REGISTRY } from '@shared/starter-packages';
import { fileURLToPath } from 'node:url';
import type { WebsiteTools } from '@shared/api';
import { SERVER_HOST_VARIABLE, type ServerHost } from '@shared/deploy-target';
import { envNameProblem, isPublicEnvName } from '@shared/endpoint-env';
import {
  PREVIEW_RELOAD_WAIT_MS,
  PREVIEW_START_LABELS,
  PREVIEW_START_STEPS,
  PREVIEW_STEP_LIMIT_MS,
  formatStepTime,
  previewStepPhrase,
  type PreviewStartMark,
  type PreviewStartStep
} from '@shared/preview-start';
import { publicationTempPrefix, safeJoin, sha } from '../project/fsutil';
import { trace } from '../trace';
import { maskSecrets, statesFailure, type BuildErrorInfo } from '../../runtime/build-diagnostics';
import { CREATE_PARTS, formatMs, formatParts, type CreatePartTime } from '../../runtime/create-timing';
import { canonicalDir } from '../../runtime/policy';
import { LineTail } from './line-tail';
import { NPM_STALLED, runNpmProcess, type NpmError } from './npm-run';
import {
  NETWORK_CODES,
  ToolsDownloadError,
  cacheCoverage,
  installedForLock,
  lockAsAsked,
  lockedPackages,
  nativeNotInstalled,
  npmLibc,
  samePackage,
  type LockEntry,
  type LockedPackage,
  type ToolsAvailability
} from './availability';
import { perf } from '../perf';
import { mainCodeBuild, mainCodeCacheDir } from '../code-cache';
import { cloudFiles, makeLocalFolder, markMadeFolder } from './cloud-files';
import { nativeStore, shareNatives } from './native-store';
import {
  placeTools,
  privateInstall,
  projectTools,
  toolsIdentity,
  toolsLocation,
  toolsRun,
  toolsUses,
  type ToolsLocation
} from './project-tools';
import { isToolsView, linkTools, toolsViewCurrent } from './tools-view';
import { ToolsStore, type EntryFiles } from './tools-store';
import type { ShopView } from '@shared/shop-view';

const nodeRequire = createRequire(import.meta.url);

export type RuntimeStatus =
  | { state: 'idle' }
  | { state: 'preparing'; message: string }
  /** `attempt` numbers the start (a restart names it); `steps`, the steps it has begun, the last one under way (#3264). */
  | { state: 'starting'; attempt?: number; steps?: PreviewStartMark[] }
  | { state: 'ready'; url: string }
  | { state: 'error'; message: string; detail?: string };

/**
 * How long a save waits for the preview to say it holds its updates (after showing the save before, see
 * src/runtime/worker.ts CATCH_UP_MS) before it goes ahead without.
 */
export const HOLD_ACK_MS = PREVIEW_RELOAD_WAIT_MS + 400;

function workerPath(): string {
  return join(dirname(fileURLToPath(import.meta.url)), 'runtime-worker.js');
}

const PROXY_AND_CA_VARS = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'NODE_EXTRA_CA_CERTS',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR'
] as const;

const LOWERCASE_PROXY_VARS = ['http_proxy', 'https_proxy', 'all_proxy', 'no_proxy'] as const;

/** Minimal environment for project processes. Credentials and unrelated secrets are never passed through. */
export function projectEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {
    PATH: process.platform === 'win32' ? (process.env.PATH ?? '') : '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: process.env.HOME ?? app.getPath('home'),
    TMPDIR: process.env.TMPDIR ?? app.getPath('temp'),
    LANG: process.env.LANG ?? 'en_US.UTF-8',
    NODE_ENV: 'development'
  };
  // An empty value is a choice too (disabling a proxy or CA source), so any defined value is kept.
  // On Windows, process.env lookups are case-insensitive, so reading only the uppercase names avoids duplicate keys.
  const networkVars = process.platform === 'win32' ? PROXY_AND_CA_VARS : [...PROXY_AND_CA_VARS, ...LOWERCASE_PROXY_VARS];
  for (const k of networkVars) if (process.env[k] !== undefined) env[k] = process.env[k]!;
  Object.assign(env, extra);
  if (process.platform === 'win32') {
    for (const k of ['SystemRoot', 'APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'TEMP', 'TMP', 'ComSpec'])
      if (process.env[k]) env[k] = process.env[k]!;
  }
  return env;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function lockHash(dir: string): Promise<string> {
  const lock = await fs.readFile(join(dir, 'package-lock.json'), 'utf8').then(
    (t) => (perf.count('files.read'), t),
    () => ''
  );
  const pkg = await fs.readFile(join(dir, 'package.json'), 'utf8');
  perf.count('files.read');
  perf.count('files.hashed');
  if (perf.on) perf.count('files.hashedBytes', Buffer.byteLength(lock + pkg));
  return sha(lock + pkg);
}

/** The marker that `dir`'s tools are set up, and for which package files (dependenciesReady). */
const toolsMarker = (dir: string) => join(dir, '.siteorigin', 'cache', 'deps.json');

/**
 * Whether `dir`'s website tools are set up for its package files as they are now. The app's marker says so at once; one
 * lost or out of date (a cloud drive renamed or emptied `.siteorigin/cache`, #3434) leaves it to npm's own record of a
 * whole install (installedForLock), as the app noted it in node_modules, so tools that are in place are never installed
 * again for want of the marker.
 */
export async function dependenciesReady(dir: string, opts: { copy?: boolean } = {}): Promise<boolean> {
  // Served from the store, when it serves the project as its package files are now (placeFromStore).
  await placeFromStore(dir);
  const tools = toolsLocation(dir);
  // Kept outside the project: never set up by it, so ready while they serve it and its view of them is whole. With
  // `copy`, the tools run for a private copy of the project, which makes a view of its own (createPreviewStage).
  if (tools.placement === 'external') return (await externalToolsServe(dir, tools)) && (opts.copy || (await toolsViewCurrent(tools)));
  if (!existsSync(join(tools.modules, '@sveltejs', 'kit', 'package.json'))) return false;
  const marker = await fs.readFile(toolsMarker(dir), 'utf8').catch(() => null);
  if (marker !== null) perf.count('files.read');
  // A damaged marker says nothing about the install, as with none.
  let prepared: { lockHash?: unknown; local?: unknown } | null = null;
  try {
    prepared = marker ? JSON.parse(marker) : null;
  } catch {
    prepared = null;
  }
  if (prepared?.lockHash === (await lockHash(dir))) {
    // Tools marked never to be synced by a cloud drive (`local`, the folder that carried the mark) stay on this
    // computer, so need no look, while that folder is still theirs: one made again in its place outside the app has no
    // mark. Tools without the mark are never marked where they are (cloud-files.ts, #3437): the look finds them if a
    // drive lets them go, and they are set up again, marked from the start.
    if (typeof prepared.local === 'string' && prepared.local === (await folderId(tools.modules))) return true;
    return !(await toolsInCloud(dir));
  }
  // Told from npm's record only with a lock: without one, npm writes one, and what it installed is not the project's.
  if (!existsSync(join(dir, 'package-lock.json'))) return false;
  // Looked at for the cloud first: reading a file left in the cloud only would download it.
  if (await toolsInCloud(dir)) return false;
  const looking = perf.span('tools.recordCheck');
  // npm's record counts only as the app noted it once an install it ran had finished (notedRecord): npm also writes it
  // on a run that writes only a lock, and once a repair in place ends, which the app may not have seen through.
  const installed = (await notedRecord(tools.root)) !== null && (await installedForLock(npmDir(), tools.root).catch(() => false));
  looking({ installed });
  trace(
    'preview',
    installed
      ? "website tools found set up by npm's own record, with no marker for their package files"
      : "website tools have no marker for their package files, and npm's record does not show them set up"
  );
  return installed;
}

/** Said when the website tools kept outside a project are not an install of its packages. */
export const EXTERNAL_TOOLS_UNSET = 'The website tools kept for this project outside its folder are not set up for its packages.';

/**
 * Whether the website tools kept outside `dir` (project-tools.ts, placement `external`) serve it: a whole install
 * (installedForLock) the app finished (its note of npm's record) of the very lock the project has, for this computer
 * (toolsIdentity), which the project's package.json asks for as it is now. Never for a project that must keep an install
 * of its own (privateInstall). Reads the install, never writes it.
 */
async function externalToolsServe(dir: string, tools: ToolsLocation): Promise<boolean> {
  const project = await projectTools(dir, {}, thisMachine());
  if (project.private || !project.identity) return false;
  const read = (name: string) =>
    fs.readFile(join(dir, name), 'utf8').then(
      (t) => object(parsed(t)),
      () => null
    );
  const [pkg, shrinkwrap, lock] = await Promise.all([read('package.json'), read('npm-shrinkwrap.json'), read('package-lock.json')]);
  if (!lockAsAsked(pkg, shrinkwrap ?? lock)) return false;
  return installServes(tools.root, project.identity.key);
}

/**
 * Whether the website tools kept outside the project a private copy of it was made from serve the copy (`copy`, placed
 * on them): those of the lock the copy holds, which a change to the project since the copy was made (an edit outside
 * the app) may have moved the project itself off.
 */
export const copyServed = (copy: string): Promise<boolean> => externalToolsServe(copy, toolsLocation(copy));

/** This computer, as npm picks the packages a lock installs on it. */
const thisMachine = () => ({ platform: process.platform, arch: process.arch, libc: npmLibc(npmDir()) });

/** The installs found whole in this app (installServes), by folder, with what they were found whole with. */
const foundWhole = new Map<string, string>();

/**
 * Whether `root` holds a whole install (installedForLock) the app finished (its note of npm's record) of the lock whose
 * identity has `key` (toolsIdentity), for this computer. Nothing installs into an install kept outside a project once
 * it is made, so one found whole is taken as whole again in this app while its lock, its package.json and npm's record
 * there are still the ones it was found with. Reads the install, never writes it.
 */
async function installServes(root: string, key: string): Promise<boolean> {
  if (!existsSync(join(root, 'node_modules', '@sveltejs', 'kit', 'package.json'))) return false;
  const pkg = await fs.readFile(join(root, 'package.json'), 'utf8').catch(() => null);
  if (pkg === null || (await projectTools(root, { 'package.json': pkg }, thisMachine())).identity?.key !== key) return false;
  const record = await notedRecord(root);
  const seen = record === null ? null : `${key}\0${sha(pkg)}\0${sha(record)}`;
  if (seen !== null && foundWhole.get(root) === seen) return true;
  const whole = seen !== null && (await installedForLock(npmDir(), root).catch(() => false));
  if (whole) foundWhole.set(root, seen);
  else foundWhole.delete(root);
  return whole;
}

/** The store of website tools every project shares (tools-store.ts, #3826), once the app keeps one (setToolsStore). */
let store: ToolsStore | null = null;

/** Each project's placement on the store (placeFromStore), by its folder: the entry it is placed on, and what ends that. */
const storePlaced = new Map<string, { root: string; release: () => void }>();
/** The work on each project's placement under way, by its folder: one at a time, each from what the last left. */
const placing = new Map<string, Promise<unknown>>();
const folderKey = (dir: string) => (process.platform === 'win32' ? resolve(dir).toLowerCase() : resolve(dir));

/** Run `fn` once the work on `dir`'s placement before it has ended (placing). */
function serially<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const key = folderKey(dir);
  const next = (placing.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
  placing.set(key, next);
  void next
    .finally(() => {
      if (placing.get(key) === next) placing.delete(key);
    })
    .catch(() => undefined);
  return next;
}

/** The projects open now (setToolsStore's `open`), whose entries are never removed from under them. */
let openProjects: () => readonly string[] = () => [];

/**
 * Whether the store's entry at `root` is in use: a private copy of a project (a build's, a read-only preview's) is
 * placed on it, or a project open now is. A project only looked at (a card pointed at, one closed since) is placed on
 * its entry too, for as long as the app runs, but holds nothing: its next look places it again, on an entry installed
 * again should it have gone.
 */
function storeInUse(root: string): boolean {
  const at = folderKey(root);
  const projects = [...storePlaced.values()].filter((p) => folderKey(p.root) === at).length;
  if (toolsUses(root) > projects) return true;
  return openProjects().some((dir) => {
    const held = storePlaced.get(folderKey(dir));
    return !!held && folderKey(held.root) === at;
  });
}

/**
 * Keep every project's website tools in one store in `root` (the app's data folder's STORE_FOLDER) from now on, each
 * install shared by the projects with its lock; null keeps each project's in the project, as tests do by default.
 * `open` names the projects open now.
 */
export function setToolsStore(root: string | null, open: () => readonly string[] = () => []): void {
  for (const { release } of storePlaced.values()) release();
  storePlaced.clear();
  foundWhole.clear();
  openProjects = open;
  shippedFound = null;
  // The last store's seeds stop, and none of it starts: nothing of theirs is published once this one serves.
  void store?.endSeeds();
  store = root
    ? new ToolsStore(root, {
        // Installed as a project's own install is (installTools), in a folder of the store's, and noted once it ends;
        // the shipped starter's lock from the tools shipped with the app instead, with no npm at all (#3828). A seed
        // (seedShipped) is set up from those alone: one they cannot set up stops there, never to npm or the network.
        install: async (dir, onLine, signal, key, seed) => {
          const shipped = await installShipped(dir, key, onLine, signal);
          if (shipped) return shipped;
          if (seed) throw new Error('The website tools shipped with the app could not be set up ahead of Create.');
          const natives = await installTools(
            dir,
            onLine,
            signal,
            ownership(signal, async () => true)
          );
          await noteRecord(dir, await readRecord(dir));
          return natives;
        },
        serves: installServes,
        inUse: storeInUse,
        // The shipped tools' native modules, the app's own, loaded once as a seed puts them in place: whoever waits on
        // it then (the New project form, a Create that joined it) has none left to load.
        seeded: (dir, natives) => warmInPlace(dir, natives, undefined)
      })
    : null;
}

/** The starter's website tools a packaged app ships installed (build/starter-toolchain.cjs, #3827): its folder. */
const shippedToolsDir = () => (app.isPackaged ? join(process.resourcesPath, 'starter-toolchain') : null);

/** The shipped tools as this app run found them (shippedTools), once looked at. */
let shippedFound: Promise<{ root: string; key: string } | null> | null = null;

/**
 * The starter's website tools shipped with the app, when they are a whole install of their lock for this computer:
 * npm's record of the install is the lock's and this computer's native bindings are listed there (installedForLock;
 * a Linux app's, made for glibc, are not on a musl system), and each of those bindings has its native file, as the
 * build made sure (build/starter-toolchain.cjs, treeProblems). Their folder and the store's key for their lock
 * (toolsIdentity), else null: a universal Mac app's tools, which carry no record, are installed by npm as any other.
 * Found usable, they are taken as usable for the rest of the app run, since the app's own files never change while it
 * runs; not found so, they are looked at again next time, as a look a busy disk failed says nothing.
 */
function shippedTools(): Promise<{ root: string; key: string } | null> {
  const looking = (shippedFound ??= (async () => {
    const root = shippedToolsDir();
    if (!root) return null;
    const lock = await fs.readFile(join(root, 'package-lock.json'), 'utf8').catch(() => null);
    const key = toolsIdentity(lock, thisMachine())?.key;
    if (!key || !(await installedForLock(npmDir(), root).catch(() => false))) return null;
    const installed = lockEntries(parsed(await readRecord(root))) ?? {};
    for (const [at, entry] of Object.entries(installed))
      if (at && entry && (entry.os || entry.cpu || entry.libc) && !(await holdsNative(join(root, ...at.split('/'))))) return null;
    return { root, key };
  })().catch(() => null));
  void looking.then((found) => {
    if (!found && shippedFound === looking) shippedFound = null;
  });
  return looking;
}

/** Whether the package folder at `dir` holds a native module (a `.node` file), its own nested packages left out. */
async function holdsNative(dir: string): Promise<boolean> {
  for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (entry.isFile() && entry.name.endsWith('.node')) return true;
    if (entry.isDirectory() && entry.name !== 'node_modules' && (await holdsNative(join(dir, entry.name)))) return true;
  }
  return false;
}

/** The keys of the store's entries this app run set up from the shipped tools (installShipped), for the benchmark. */
const shippedKeys = new Set<string>();

/**
 * Install the package files written in `dir` (a folder of the store's), whose identity has `key`, from the tools
 * shipped with the app, when that is their lock's (shippedTools): the packages copied in (cloned, where the disk can),
 * their commands linked as npm links them (linkCommands), and their native modules shared as an install's are
 * (shareToolNatives), with no npm run and nothing downloaded. The app's note of npm's record says where they came from.
 * Gives back the native modules to load once; null when the shipped tools are not this lock's, or could not be made a
 * whole install of it here (whatever the copy left is removed first, and npm installs it as any other). Stopped, it
 * throws, and npm never runs.
 */
async function installShipped(dir: string, key: string, onLine: (line: string) => void, signal: AbortSignal): Promise<string[] | null> {
  const shipped = await shippedTools();
  if (shipped?.key !== key) return null;
  const copying = perf.span('tools.shipped');
  const modules = join(dir, 'node_modules');
  const stopped = () => {
    if (signal.aborted) throw new Error('Canceled');
  };
  trace('preview', `website tools for install ${key.slice(0, 12)} from the tools shipped with the app`);
  onLine('Setting up the website tools shipped with the app…');
  try {
    stopped();
    // A stop part way ends the copy at the next file, and the store publishes nothing.
    await fs.cp(join(shipped.root, 'node_modules'), modules, {
      recursive: true,
      errorOnExist: true,
      force: false,
      mode: fsConstants.COPYFILE_FICLONE,
      filter: () => (stopped(), true)
    });
    stopped();
    await linkCommands(dir);
    stopped();
    const natives = await shareToolNatives(dir, async () => !signal.aborted);
    stopped();
    await noteRecord(dir, await readRecord(dir), { shipped: true });
    // npm's record newer than every folder made since it was copied, as npm leaves it: npm trusts it only then.
    const now = new Date();
    await fs.utimes(npmRecord(dir), now, now);
    if (!(await installServes(dir, key))) throw new Error('the copy is not a whole install of its lock');
    copying({ copied: true });
    shippedKeys.add(key);
    onLine('Set up the website tools shipped with the app. Nothing was downloaded.');
    return natives;
  } catch (e) {
    copying({ copied: false });
    shippedKeys.delete(key);
    if (signal.aborted || (e as Error).message === 'Canceled') throw new Error('Canceled');
    trace('preview', `the website tools shipped with the app could not be set up (${(e as Error).message}): npm installs them`);
    await fs.rm(modules, { recursive: true, force: true, maxRetries: 3 });
    return null;
  }
}

/**
 * Link the commands of every package installed in `root` (`root`/node_modules/.bin, and a nested package's beside it)
 * as `npm ci` does, with npm's own module (LINK_COMMANDS) and in npm's order: shallower packages first, then by path,
 * the first to claim a name keeping it. The shipped tools carry none (a link is a file macOS code signing and the
 * update zip have to carry), and a project's own scripts run commands from there (ToolsLocation.bin). One that cannot
 * be linked fails the copy, which npm then installs as any other: a pass tried again could meet the writes of the one
 * that failed still landing (cmd-shim writes a command's three shims at once on Windows).
 */
async function linkCommands(root: string): Promise<void> {
  const installed = lockEntries(parsed(await readRecord(root))) ?? {};
  const depth = (at: string) => at.split('node_modules/').length;
  const order = new Intl.Collator('en').compare;
  const linked = await Promise.all(
    Object.keys(installed)
      .filter((at) => at && installed[at]?.bin)
      .sort((a, b) => depth(a) - depth(b) || order(a, b))
      .map(async (at) => {
        const path = join(root, ...at.split('/'));
        return { path, pkg: JSON.parse(await fs.readFile(join(path, 'package.json'), 'utf8')) as unknown };
      })
  );
  if (!linked.length) return;
  // In a thread of its own, which ends once it has: npm's module never stays loaded in the app's own process, for a
  // copy made ahead of Create (seedShipped) whose New project form was closed unused (#4393).
  await new Promise<void>((resolve, reject) => {
    const worker = new Worker(LINK_COMMANDS, { eval: true, workerData: { npm: join(npmDir(), 'package.json'), linked } });
    let problem: string | null | undefined;
    worker.on('message', (m: string | null) => (problem = m));
    worker.on('error', (e: Error) => (problem ??= e.message || 'error'));
    // Settled once the thread has ended, so no write of a command that failed is still landing.
    worker.on('exit', () =>
      problem === null ? resolve() : reject(new Error(`The commands could not be linked: ${problem ?? 'stopped'}`))
    );
  });
}

/**
 * Links each package's commands (`workerData.linked`: its folder and manifest, in npm's order) with npm's own module
 * (`bin-links`, from the npm at `workerData.npm`), and says how that went: null, or what went wrong. bin-links remembers
 * each command it linked for the whole thread, which ends once this has.
 */
const LINK_COMMANDS = `const { parentPort, workerData } = require('node:worker_threads');
const binLinks = require('node:module').createRequire(workerData.npm)('bin-links');
(async () => {
  for (const { path, pkg } of workerData.linked) await binLinks({ path, pkg, top: false, global: false, force: false });
})().then(
  () => parentPort.postMessage(null),
  (e) => parentPort.postMessage(String((e && e.message) || e))
);`;

/** Remove the store's entries no project has used for a while, and what crashed installs left (ToolsStore.sweep). */
export const sweepToolsStore = (): Promise<string[]> => store?.sweep() ?? Promise.resolve([]);

/** The store's entry for a project's package files, and the files it is installed from. */
interface StoreChoice {
  key: string;
  files: EntryFiles;
}

/**
 * The store's entry for a project's package files (its manifest `pkg` and package lock `lock`, as read), or null when
 * the project keeps an install of its own: one it must (workspaces, packages from its own folders: privateInstall), or
 * one with no lock to name it by, or whose package.json asks for other packages than its lock (npm says why, as it
 * installs in the project), or that patches packages from files of its own (`patchedDependencies`, `patched` in the
 * lock), which npm reads from the project, or that overrides what packages ask for (`overrides`), which npm checks
 * against the project's own manifest at each install: an entry made from another project's would never be checked.
 */
function choiceFor(pkg: string | null, lock: string | null): StoreChoice | null {
  if (!store || pkg === null || lock === null || privateInstall(pkg, lock)) return null;
  const identity = toolsIdentity(lock, thisMachine());
  const manifest = object(parsed(pkg));
  const locked = object(parsed(lock));
  if (!identity || !lockAsAsked(manifest, locked) || manifest?.patchedDependencies !== undefined || manifest?.overrides !== undefined)
    return null;
  if (Object.values(lockEntries(locked) ?? {}).some((entry) => entry?.patched !== undefined)) return null;
  return { key: identity.key, files: { 'package.json': pkg, 'package-lock.json': lock } };
}

/** The store's folder, as written and as it really is (the links of a project's view name its real path). */
const storeRoots = async (): Promise<string[]> => (store ? [store.root, await fs.realpath(store.root).catch(() => store!.root)] : []);

/**
 * Whether `dir`'s node_modules is an install the app made there and nothing else: npm's record of it still the one
 * the app noted, and every package at its top (and in each scope's folder) one that record lists, beside npm's and
 * tools' own files. A package put there since by hand is the author's: such a folder is never the app's to remove.
 */
async function appInstallOnly(dir: string): Promise<boolean> {
  const listed = lockEntries(parsed(await notedRecord(dir)));
  if (!listed) return false;
  const modules = join(dir, 'node_modules');
  const own = (name: string) => name.startsWith('.') || name.startsWith('$');
  for (const entry of await fs.readdir(modules, { withFileTypes: true })) {
    if (own(entry.name)) continue;
    if (!entry.name.startsWith('@')) {
      if (!listed[`node_modules/${entry.name}`]) return false;
      continue;
    }
    if (!entry.isDirectory()) return false;
    for (const child of await fs.readdir(join(modules, entry.name)))
      if (!own(child) && !listed[`node_modules/${entry.name}/${child}`]) return false;
  }
  return true;
}

/**
 * The store's entry for `dir`'s package files as they are now (choiceFor), or null when it keeps an install of its
 * own: also one with npm settings of its own (its `.npmrc`, whose registry and credentials no install other projects
 * use should be made with), or with a shrinkwrap (`npm-shrinkwrap.json`, which npm installs from in place of the
 * package lock, and which is no part of what the author trusts), or with anything in its node_modules the app did not
 * put there (the author's, never replaced). The app's own install there (appInstallOnly) gives way to the shared one;
 * so does a view of the store's entries.
 */
async function storeChoice(dir: string): Promise<StoreChoice | null> {
  if (!store) return null;
  // Only a file that is not there is none: one that cannot be read now says nothing (placeFromStore keeps what it had).
  const missing = (e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
    throw e;
  };
  const read = (name: string) => fs.readFile(join(dir, name), 'utf8').catch(missing);
  const look = (name: string) => fs.lstat(join(dir, name)).catch(missing);
  const [pkg, lock, shrinkwrap, npmrc, modules] = await Promise.all([
    read('package.json'),
    read('package-lock.json'),
    look('npm-shrinkwrap.json'),
    look('.npmrc'),
    look('node_modules')
  ]);
  if (npmrc || shrinkwrap) return null;
  const choice = choiceFor(pkg, lock);
  if (!choice || !modules) return choice;
  if (!modules.isDirectory()) return null;
  return (await isToolsView(join(dir, 'node_modules'), await storeRoots())) || (await appInstallOnly(dir)) ? choice : null;
}

/**
 * Place `dir` on the store's entry for its package files as they are now (storeChoice), whether that entry is there
 * yet or not, or on nothing when the store does not serve it: its tools are then where the contract says
 * (toolsLocation), and set up once that entry is whole and the project's view links to it (dependenciesReady). Only the
 * store's own placement of `dir` is ever replaced or ended. Writes nothing in the project; notes the entry used.
 */
export function placeFromStore(dir: string): Promise<StoreChoice | null> {
  return serially(dir, async () => {
    const key = folderKey(dir);
    let choice: StoreChoice | null;
    try {
      choice = await storeChoice(dir);
    } catch {
      // Its package files could not be read just now: it stays where it was, never moved to an install of its own.
      return null;
    }
    const held = storePlaced.get(key);
    let root = choice && store ? store.entry(choice.key) : null;
    if (!held || held.root !== root) {
      let release: (() => void) | null = null;
      try {
        if (root) release = placeTools(dir, root);
      } catch {
        // The app's data folder is inside the project: its tools stay its own.
        root = null;
      }
      if (release && root) storePlaced.set(key, { root, release });
      else storePlaced.delete(key);
      held?.release();
    }
    if (!root || !choice) return null;
    void store?.touch(choice.key);
    return choice;
  });
}

/**
 * For a reinstall of `dir`'s website tools from nothing (the dependency manager's repair): its placement on the store
 * ends, and its entry is removed unless another project, or a copy of one, is served by it now, so the setup that
 * follows installs it again. Whether the entry went.
 */
export function retireStoreTools(dir: string): Promise<boolean> {
  return serially(dir, async () => {
    const key = folderKey(dir);
    const held = storePlaced.get(key);
    if (!held || !store) return false;
    storePlaced.delete(key);
    held.release();
    foundWhole.delete(held.root);
    return store.retire(basename(held.root));
  });
}

/** Said when a project's package files change while the store's install for them is set up. */
export const PACKAGES_MOVED =
  'The project’s package files changed while its website tools were being set up. Try again to set them up for the files as they are now.';

/**
 * Make ready the store's entry for `dir`'s package files, installed there once when it is not, for a private copy of
 * the project to run from (a read-only project's preview, stagePreview): nothing is written into the project. Whether
 * the store serves it.
 */
export async function prepareSharedTools(dir: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<boolean> {
  const choice = await placeFromStore(dir);
  if (!choice || !store) return false;
  await acquireTimed(store, choice, onLine, signal);
  return true;
}

/**
 * Before a project is linked to a shared install: its marker goes (it was for an install of its own), and so does an
 * install the app made in its node_modules and nothing else (appInstallOnly), which the view takes the place of.
 * Anything else there is left: a view is refreshed, and packages of the author's own stop the view (linkTools says so).
 * `stillMine` is asked before each removal.
 */
async function replaceOwnInstall(dir: string, stillMine: () => Promise<void>): Promise<void> {
  await stillMine();
  await fs.rm(toolsMarker(dir), { force: true });
  const modules = join(dir, 'node_modules');
  if (
    !(await fs.lstat(modules).catch(() => null))?.isDirectory() ||
    (await isToolsView(modules, await storeRoots())) ||
    !(await appInstallOnly(dir))
  )
    return;
  await stillMine();
  trace('preview', 'removing the website tools the app installed in the project: it uses the shared ones now');
  await fs.rm(modules, { recursive: true, force: true });
}

/**
 * Whether tools a cloud drive may have left in the cloud only are: they only stall the preview's start on a download
 * per file, so they are set up again instead.
 */
async function toolsInCloud(dir: string): Promise<boolean> {
  const looking = perf.span('tools.cloudCheck');
  const cloudOnly = await cloudFiles().cloudOnly(toolsLocation(dir).modules);
  looking({ cloudOnly });
  if (cloudOnly) trace('preview', 'website tools have files left in the cloud only: they are set up again');
  return cloudOnly;
}

/**
 * The preview's output folder in `dir` (`.svelte-kit`), made when it is not there and marked never to be synced by a
 * cloud drive while it is still empty (cloud-files.ts, #3437): what a start's caller waits for before its last look,
 * so the fork after it waits on nothing. Never throws: a start meets a folder that cannot be made and says so.
 */
export const previewOutputReady = (dir: string): Promise<void> => makeLocalFolder(dir, '.svelte-kit').catch(() => undefined);

/** The npm that installs the website tools: the complete copy shipped with the app, run on Electron's own Node. */
function npmDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'npm') : dirname(nodeRequire.resolve('npm/package.json'));
}

/** npm's command-line script, from the npm shipped with the app: what runs a project's own `npm test` (#1483). */
export function npmCliPath(): string {
  return join(npmDir(), 'bin', 'npm-cli.js');
}

/**
 * The npm cache installs use, in the app's data folder. A packaged app ships no cache: it ships the starter's tools
 * installed, which set the store's entry for the starter's lock up with no npm at all (installShipped, #3828).
 */
const userCache = () => join(app.getPath('userData'), 'npm-cache');

type ToolsCheck = (
  req: { npmDir: string; dir: string; cache: string; caches: string[] },
  signal?: AbortSignal
) => Promise<ToolsAvailability & { packages: LockedPackage[] }>;

/** The check here, in this process: what tests and tools use, and the app until it sets its own. */
const checkHere: ToolsCheck = async ({ npmDir, dir, cache, caches }) => {
  const packages = await lockedPackages(npmDir, dir, {}, cache);
  return { ...cacheCoverage(packages, caches), packages };
};
let toolsCheck: ToolsCheck = checkHere;

/**
 * Who works out what the website tools need from now on: the app hands the check to a process of its own
 * (tools-client.ts), so its main process never loads npm's resolver. Null puts it back here.
 */
export function setToolsCheck(check: ToolsCheck | null): void {
  toolsCheck = check ?? checkHere;
}

/**
 * Whether installing the website tools into `dir` (a project, or the starter it is made from) downloads anything, and
 * which packages it installs: `null` when that cannot be told, such as without a lock. The caches are the ones npm
 * will read.
 */
async function checkTools(
  dir: string,
  caches: string[],
  signal?: AbortSignal
): Promise<(ToolsAvailability & { packages: LockedPackage[] }) | null> {
  if (!existsSync(join(dir, 'package-lock.json'))) return null;
  const checking = perf.span('tools.check');
  let tools: (ToolsAvailability & { packages: LockedPackage[] }) | null = null;
  try {
    tools = await toolsCheck({ npmDir: npmDir(), dir, cache: userCache(), caches }, signal);
    perf.count('tools.idealTrees');
    return tools;
  } catch {
    return null;
  } finally {
    checking(tools ? { needed: tools.needed, missing: tools.missing } : { needed: null });
  }
}

/**
 * What creating a project from the starter in `dir` will do about its website tools, told before anything is
 * created and with the same check setup makes. With `seed` (the New project form's hold, #4393), an entry the tools
 * shipped with the app would set up is set up from them now, in the background, until it aborts (seedShipped): the
 * answer never waits for it.
 */
export async function starterTools(dir: string, seed?: AbortSignal): Promise<WebsiteTools> {
  // Already in the store: a project made from it is linked to that install, and nothing is downloaded.
  if (store) {
    const choice = await starterChoice(dir);
    if (choice && (await store.lookup(choice.key))) return 'local';
    // Or the tools shipped with the app are its lock's: its entry is set up from them, with nothing downloaded.
    if (choice && (await shippedTools())?.key === choice.key) {
      if (seed) seedShipped(choice, seed);
      return 'local';
    }
  }
  const tools = await checkTools(dir, [userCache()]);
  return !tools ? 'unknown' : tools.offline ? 'local' : 'download';
}

async function starterChoice(dir: string) {
  const read = (name: string) => fs.readFile(join(dir, name), 'utf8').catch(() => null);
  const [pkg, lock] = await Promise.all([read('package.json'), read('package-lock.json')]);
  return choiceFor(pkg, lock);
}

/** Set up the starter's exact lock in the shared store, without creating a project or writing into the template. */
export async function downloadStarterTools(dir: string, signal: AbortSignal): Promise<void> {
  const choice = await starterChoice(dir);
  if (!choice || !store) throw new Error('The website tools for new projects couldn’t be identified. Reinstall SiteOrigin Studio.');
  await acquireTimed(store, choice, () => undefined, signal);
}

/**
 * Set the store's entry for the starter's lock (`choice`) up from the tools shipped with the app while the New project
 * form is open (`hold`), so a Create finds it there or joins the copy under way rather than making it after the editor
 * opens (#4393): the copy, the commands' links, the shared native modules and their first load. Only from the shipped
 * tools: one that cannot be made from them stops quietly, and Create sets it up as it always has, npm and all. Nothing
 * is started while a project's own setup of that entry is under way, nor once one seed failed, nor while the app quits
 * (ToolsStore.seed); the form closing stops the copy unless a Create has joined it.
 */
function seedShipped(choice: StoreChoice, hold: AbortSignal): void {
  if (!store || hold.aborted) return;
  const seeding = perf.span('tools.seed');
  store.seed(choice.key, choice.files, hold).then(
    (got) => {
      seeding(got ? { installed: got.installed } : { skipped: true });
      if (got?.installed) trace('preview', `set up the website tools for install ${choice.key.slice(0, 12)} ahead of Create`);
    },
    (e: Error) => {
      seeding({ failed: true });
      if (e.message !== 'Canceled') trace('preview', `the website tools could not be set up ahead of Create (${e.message})`);
    }
  );
}

/**
 * Whether a seed (seedShipped) is setting up the store's entry for `files` now: a Create waits on it from the start,
 * so the form closing as the editor opens leaves it running.
 */
export function seedUnderWay(files: PackageFiles): boolean {
  const choice = choiceFor(files['package.json'], files['package-lock.json']);
  return !!choice && !!store?.seeding(choice.key);
}

/** Whether any seed is under way, or still removing what it staged. */
export const toolsSeeding = (): boolean => !!store?.seeds;

/**
 * The app is quitting: no seed starts from now on, and every one under way stops, settling once each has removed what
 * it staged, or once `ms` has passed (what is left then is cleared at the next launch's sweep); with no `ms`, at once.
 */
export async function endToolsSeeds(ms: number): Promise<void> {
  const ending = store?.endSeeds();
  if (!ending || !ms) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((r) => (timer = setTimeout(r, ms)));
  try {
    await Promise.race([ending, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A quit that did not go ahead after all (an update that failed to install): seeds may start again. */
export function resumeToolsSeeds(): void {
  store?.resumeSeeds();
}

/** npm failures an install from the cache alone can have that a fresh download may fix. */
const CACHE_PROBLEMS = new Set(['ENOTCACHED', 'EINTEGRITY']);

/**
 * Install the project's locked dependencies with the npm bundled inside the app, running on Electron's own Node.
 * Package lifecycle scripts are disabled; the template's dependencies do not need them.
 *
 * Whether anything is downloaded is decided up front, by the check the New project dialog uses: when every package is
 * already in the cache npm runs offline, so it cannot download; otherwise it says so before it downloads. A download
 * that cannot reach the registry fails with a `ToolsDownloadError`.
 *
 * `mayWrite` is asked before each step that writes into the project (each npm run, the sharing of its native modules,
 * the marker), so a project taken over meanwhile gets nothing more. `mayLoad` is asked once the tools are marked set up
 * for the package files they were installed from: whether those are the ones the user trusted, so the native modules
 * may be loaded once in the background now (startWarmer), which runs their code. By default they are not.
 */
export async function prepareDependencies(
  dir: string,
  onLine: (line: string) => void,
  signal?: AbortSignal,
  mayWrite: () => Promise<boolean> = async () => true,
  mayLoad: () => Promise<boolean> = async () => false
): Promise<void> {
  const stillMine = ownership(signal, mayWrite);
  const choice = await placeFromStore(dir);
  const placed = toolsLocation(dir);
  // Tools kept outside the project are never installed, unmarked or marked from it: only its view of them is made.
  if (placed.placement === 'external') {
    // The store's entry for the project's lock is installed there once when it is not, outside the project, for every
    // project with that lock (#3826).
    const shared = choice && store?.entry(choice.key) === placed.root ? choice : null;
    let natives: string[] = [];
    if (shared && store) {
      trace('preview', `website tools for install ${shared.key.slice(0, 12)} from the shared store`);
      ({ natives } = await acquireTimed(store, shared, onLine, signal));
      await stillMine();
      // Its package files changed while it was installed: nothing is linked, and the start says so. The next sets the
      // tools up for them, once they are trusted (they may not be).
      await placeFromStore(dir);
      if (toolsLocation(dir).root !== placed.root) throw new Error(PACKAGES_MOVED);
    }
    if (!(await externalToolsServe(dir, placed))) throw new Error(EXTERNAL_TOOLS_UNSET);
    await stillMine();
    trace('preview', `linking the project to its website tools at ${placed.root}`);
    if (shared) await replaceOwnInstall(dir, stillMine);
    // Made as the project's own tools' folder is, never to be synced by a cloud drive, which would follow its links.
    await stillMine();
    await makeLocalFolder(dir, 'node_modules');
    await linkTools(placed, stillMine);
    // Installed just now for package files the user trusted: their native modules are loaded once in the background.
    if (natives.length && (await mayLoad())) warmInPlace(placed.root, natives, signal);
    return;
  }
  // npm never writes the package files here: changed while it ran (#1480), or since what is installed was compared with
  // them, they may not be the ones it installed, so the tools are marked set up only when they are as they were before
  // either (otherwise the next start sets them up again, once the changed files are trusted). Without a lock, npm
  // writes one.
  const began = existsSync(join(dir, 'package-lock.json')) ? await lockHash(dir) : null;
  // Where the install that serves the project is, and whether it must stay the project's own (project-tools.ts).
  const tools = await projectTools(dir, {}, { platform: process.platform, arch: process.arch, libc: npmLibc(npmDir()) });
  // Placed outside the project meanwhile: npm never runs in an install the project does not own.
  if (tools.owner !== 'project' || tools.root !== placed.root) throw new Error('Canceled');
  trace(
    'preview',
    `setting up the website tools in the project${tools.private ? ` (kept there: ${tools.private})` : ''}, for install ${tools.identity?.key.slice(0, 12) ?? 'of no lock'}`
  );
  const keep = await keepable(tools.root);
  // Tools npm leaves part done (it failed, the app quit) must never pass for set up, nor be kept by the next setup, so
  // they are unmarked first, and marked again only once they are set up (#1395).
  await unmarkTools(dir, stillMine);
  const natives = await installTools(tools.root, onLine, signal, stillMine, keep);
  // npm's record as the install left it, read before anything else can write it again.
  const record = await readRecord(tools.root);
  if (began !== null && (await lockHash(dir)) !== began) {
    // npm's own record of the install goes too, so nothing says they are set up until they are installed again.
    await unmarkTools(dir, stillMine).catch((e: Error) => {
      if (e.message !== 'Canceled') throw e;
    });
    return;
  }
  await markTools(dir, stillMine, began, record);
  if (natives.length && (await mayLoad())) warmInPlace(tools.root, natives, signal);
}

/**
 * npm's own record of what it installed in `root`, which it writes only once an install has finished. `root` is the
 * folder an install was made in (a project's toolsLocation().root, or a stage's), whose packages npm puts in its
 * node_modules; so are the other install helpers' below.
 */
const npmRecord = (root: string) => join(root, 'node_modules', '.package-lock.json');

/**
 * The app's note of npm's record as an install the app finished left it (its hash): npm rewrites its record alone on a
 * run that writes only a lock (`npm install --package-lock-only` in the project), so the record is trusted only while
 * it is still the one noted (keepable).
 */
const recordNote = (root: string) => join(root, 'node_modules', '.siteorigin-tools.json');

/** npm's record in `root`, as text, or null when there is none. */
const readRecord = (root: string) => fs.readFile(npmRecord(root), 'utf8').catch(() => null);

/** npm's record in `root` while it is still the one the app noted once an install it ran had finished, else null. */
async function notedRecord(root: string): Promise<string | null> {
  const [record, note] = await Promise.all([readRecord(root), fs.readFile(recordNote(root), 'utf8').catch(() => null)]);
  return record !== null && field(parsed(note), 'record') === sha(record) ? record : null;
}

/**
 * The app's note of npm's `record` of an install it ran, read as the install ended: rewritten since, it never matches.
 * `shipped` notes an install copied from the tools shipped with the app (installShipped), npm's record with it.
 */
async function noteRecord(root: string, record: string | null, from: { shipped?: true } = {}): Promise<void> {
  if (record === null || !(await ownModules(root))) return;
  const note = JSON.stringify({ record: sha(record), ...from });
  // Noted already (tools moved in with theirs): never written again, so a stop part way through cannot spoil it.
  if ((await fs.readFile(recordNote(root), 'utf8').catch(() => null)) === note) return;
  await fs.writeFile(recordNote(root), note);
}

/** `root`'s node_modules, there as a folder of its own (npm installs into no other). */
const ownModules = async (root: string) => (await fs.lstat(join(root, 'node_modules')).catch(() => null))?.isDirectory() === true;

/**
 * Mark `dir`'s tools as not set up, before anything changes them: the marker goes (dependenciesReady), and so do npm's
 * own record of a whole install (installedForLock), which `npm ci` removes itself only once the lock has been read, and
 * a run that installs without a lock may never remove (#1395, #3434), and the app's note of it. Tools without both are
 * never kept by a later setup either (keepable), so what a change stopped part way leaves is installed again from
 * nothing: a package npm was writing when the app quit looks whole to npm's comparison. `stillMine` is asked before
 * each removal, so a project taken over meanwhile loses nothing more.
 */
export async function unmarkTools(dir: string, stillMine: () => Promise<void>): Promise<void> {
  await stillMine();
  await fs.rm(toolsMarker(dir), { force: true });
  const tools = toolsLocation(dir);
  // npm's record and the app's note of it belong to the install: one the project does not own is never unmarked here.
  if (tools.owner !== 'project') return;
  // Through a link it would be another folder's: tools behind one are never found set up by npm's record, nor kept.
  const folder = await fs.lstat(tools.modules).then(
    (st) => st.isDirectory(),
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return false;
      throw e;
    }
  );
  if (!folder) return;
  for (const path of [recordNote(tools.root), npmRecord(tools.root)]) {
    await stillMine();
    await fs.rm(path, { recursive: true, force: true });
  }
}

/** The packages a lock (or npm's record of an install) names, by where each goes. */
type LockEntries = Record<string, (LockEntry & { bin?: unknown }) | undefined>;

/** `text` as JSON, or null when it is none. */
const parsed = (text: string | null): unknown => {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};
const object = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const field = (value: unknown, key: string): unknown =>
  value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
const lockEntries = (lock: unknown): LockEntries | null => {
  const packages = field(lock, 'packages');
  return packages && typeof packages === 'object' && !Array.isArray(packages) ? (packages as LockEntries) : null;
};

/**
 * Whether a setup may keep the tools installed in `dir` (#3435), repairing them in place: every package installed as
 * the lock says stays exactly as it is on disk, so macOS never checks its native binaries again, and npm changes only
 * what differs from the lock. Tools found without the app's marker (a cloud drive renamed its folder, #3433), set up
 * for another lock, or missing a package are kept; nothing is kept
 * - without npm's record that an install finished there, still as the app noted it once one it ran had (every change
 *   the app makes removes both first, unmarkTools; tools another tool set up have neither);
 * - when a cloud drive left files of theirs in the cloud only, which npm's comparison would leave there (looked for
 *   once both are there, and before either is read, as reading such a file waits on its download);
 * - when that record shows a package installed at the version the lock names but not the lock's own (samePackage: other
 *   bytes or patches, or for one with no digest another source; a local tarball packed again, another commit of a Git
 *   dependency): npm compares what is installed with the lock by version, and would keep it;
 * - when a package npm removes, replaces or adds has a command of the same name as one it keeps: npm would leave the
 *   command unlinked, or refuse to link it;
 * - when anything in node_modules, or in a scope's folder there, is a link (a scope's folder, `.bin`, a package linked
 *   from elsewhere): npm reads what is in the folder it links to as installed, and would remove what it removes there;
 * - in a project of workspaces, whose own node_modules `npm ci` clears too.
 */
async function keepable(root: string): Promise<boolean> {
  const modules = join(root, 'node_modules');
  const there = async (path: string) => (await fs.lstat(path).catch(() => null))?.isFile() === true;
  if (!(await ownModules(root)) || !(await there(npmRecord(root))) || !(await there(recordNote(root)))) return false;
  if (await cloudFiles().cloudOnly(modules)) return false;
  const read = (path: string) => fs.readFile(path, 'utf8').catch(() => null);
  const [record, pkg, lock] = await Promise.all([
    notedRecord(root),
    read(join(root, 'package.json')),
    read(join(root, 'package-lock.json'))
  ]);
  if (record === null || field(parsed(pkg), 'workspaces') !== undefined) return false;
  const installed = lockEntries(parsed(record));
  if (!installed) return false;
  const wanted = lockEntries(parsed(lock)) ?? {};
  const kept = new Set<string>();
  for (const [at, want] of Object.entries(wanted)) {
    const had = installed[at];
    if (!want || !had || typeof want !== 'object' || typeof had !== 'object' || had.version !== want.version) continue;
    if (!samePackage(had, want)) return false;
    kept.add(at);
  }
  const commands = (entry: unknown) => {
    const bin = field(entry, 'bin');
    return bin && typeof bin === 'object' ? Object.keys(bin) : [];
  };
  // Linked by a package npm removes, replaces or adds: npm unlinks a command it removes and links again only those of
  // the packages it installs, and refuses to link one over another package's.
  const changing = new Set(
    [...Object.entries(installed), ...Object.entries(wanted)].flatMap(([at, entry]) => (kept.has(at) || at === '' ? [] : commands(entry)))
  );
  if ([...kept].some((at) => commands(wanted[at]).some((name) => changing.has(name)))) return false;
  const entries = await fs.readdir(modules, { withFileTypes: true }).catch(() => null);
  if (entries === null || entries.some((e) => e.isSymbolicLink())) return false;
  for (const scope of entries.filter((e) => e.isDirectory() && e.name.startsWith('@'))) {
    const inside = await fs.readdir(join(modules, scope.name), { withFileTypes: true }).catch(() => null);
    if (inside === null || inside.some((e) => e.isSymbolicLink())) return false;
  }
  return true;
}

/**
 * Load the native modules an install in the project left (`natives`, relative to `dir`) once in the background
 * (startWarmer), before its preview needs them: only those of package files the user trusted, since loading one runs
 * its code. Started once the install is done, so however long npm took, none of the process's time has gone.
 */
function warmInPlace(dir: string, natives: string[], signal: AbortSignal | undefined): void {
  const warmer = startWarmer(signal ?? new AbortController().signal);
  warmer?.load(dir, natives);
  warmer?.done();
}

/** Throws `Canceled` when `signal` has been aborted or `mayWrite` says no. */
const ownership = (signal: AbortSignal | undefined, mayWrite: () => Promise<boolean>) => async () => {
  if (signal?.aborted || !(await mayWrite()) || signal?.aborted) throw new Error('Canceled');
};

/**
 * The bundled npm run as `command` with the settings every run in a project uses, whatever the author's own npm
 * settings say; options of its own go after these, and the packages it is given last (after `--`). `dryRun` makes it
 * only work out and check what it would do, writing nothing.
 */
function npmArgs(command: 'ci' | 'install' | 'uninstall', cache: string, dryRun = false): string[] {
  const libc = npmLibc(npmDir());
  return [
    join(npmDir(), 'bin', 'npm-cli.js'),
    command,
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    // Each request answered is a line (runNpmProcess's progress, never shown); otherwise only errors.
    '--loglevel=http',
    // Plain error lines, so the code npm reports can be read whatever the author's own npm settings say.
    '--color=false',
    '--heading=npm',
    // The packages the check worked out, laid out where it expects them, whatever those settings say.
    `--os=${process.platform}`,
    `--cpu=${process.arch}`,
    ...(libc ? [`--libc=${libc}`] : []),
    '--include=dev',
    '--include=optional',
    '--include=peer',
    '--install-strategy=hoisted',
    // A run that only pretends (`dry-run` in the author's settings) would leave the tools as they were, marked set up.
    `--dry-run=${dryRun}`,
    `--cache=${cache}`
  ];
}

/**
 * What the tools need checked and npm run in `dir`, then its native modules shared with every other
 * project's (shareToolNatives); `stillMine` is asked before each npm run and before the sharing. With a lock, `npm ci`
 * removes what is installed and installs it all again; with `keep` (keepable), the tools are repaired in place instead,
 * to the same outcome, once npm's own check says `npm ci` would install this lock. Gives back the native modules to
 * load once (startWarmer), relative to `dir`: on other platforms, none.
 */
async function installTools(
  dir: string,
  onLine: (line: string) => void,
  signal: AbortSignal | undefined,
  stillMine: () => Promise<void>,
  keep = false
): Promise<string[]> {
  const cache = userCache();
  const tools = await checkTools(dir, [cache], signal);
  const locked = existsSync(join(dir, 'package-lock.json'));
  // `npm install` from the lock, told never to save, changes only the packages that differ from it, and leaves the tools
  // as `npm ci` would, as long as `npm ci` would install that lock at all: one out of step with package.json it refuses,
  // where `npm install` would install what package.json asks for. So `npm ci` checks first, offline and writing nothing;
  // anything it finds (or a check that could not finish) leaves the install to `npm ci` itself, as before.
  const inPlace = keep && locked && (await installsLock(dir, cache, signal));
  const base = [
    ...(inPlace ? [...npmArgs('install', cache), '--save=false', '--package-lock=true'] : npmArgs(locked ? 'ci' : 'install', cache)),
    // A real install, whatever the author's own npm settings say: one that only writes the lock leaves npm's record of
    // an install (installedForLock) with nothing installed.
    '--package-lock-only=false'
  ];
  // npm skips an optional native tool it could not fetch without failing: the ones the check counted must be in place.
  const left = () => (tools ? nativeNotInstalled(dir, tools.packages) : []);
  const download = async () => {
    try {
      await runNpm([...base, '--prefer-offline'], dir, onLine, signal);
    } catch (e) {
      const code = (e as NpmError).code;
      // A download that stalled (behind a proxy or a network's sign-in page, say) is one that could not be made.
      if (!signal?.aborted && code && (NETWORK_CODES.includes(code) || code === NPM_STALLED))
        throw new ToolsDownloadError(`Downloading the website tools failed (${code}). ${(e as Error).message}`, code);
      throw e;
    }
    const missing = left();
    if (missing.length)
      throw new ToolsDownloadError(
        `Downloading the website tools failed: ${missing.map((p) => p.location.replace(/^.*node_modules\//, '')).join(', ')} could not be downloaded.`,
        'EMISSING'
      );
  };
  await stillMine();
  await toolsFolder(dir, stillMine, locked && !inPlace);
  // Read again after the folder was made ready, right before npm runs.
  await stillMine();
  if (tools?.offline) {
    onLine('Setting up the website tools from copies on this computer…');
    let unusable = false;
    try {
      // Offline: npm cannot download anything, so the dialog's "nothing needs to be downloaded" holds.
      await runNpm([...base, '--offline'], dir, onLine, signal);
      unusable = left().length > 0;
    } catch (e) {
      if (signal?.aborted || (e as Error).message === 'Canceled' || !CACHE_PROBLEMS.has((e as NpmError).code ?? '')) throw e;
      unusable = true;
    }
    if (unusable) {
      onLine('A saved copy of the website tools could not be used, so it is being downloaded again…');
      // npm's record of the run that left a native tool out goes first, as before every run (unmarkTools), and the
      // project is looked at last, just before npm runs.
      await unmarkTools(dir, stillMine);
      await stillMine();
      await download();
    } else onLine('Installed the website tools from this computer. Nothing was downloaded.');
  } else {
    // Repaired in place, what the cache lacks may be installed already.
    onLine(
      tools && !inPlace
        ? 'Downloading the website tools that are not included for this computer…'
        : 'Setting up the website tools. Some may need to be downloaded…'
    );
    await download();
  }
  await stillMine();
  return shareToolNatives(dir, () =>
    stillMine().then(
      () => true,
      () => false
    )
  );
}

/**
 * On macOS, each native module in `dir`'s tools made a link to the one copy of it every project shares
 * (native-store.ts), so macOS checks it once for them all, `mayWrite` asked before each is put in place. Gives back
 * every native module, relative to `dir`, to load once; on other platforms, none.
 */
async function shareToolNatives(dir: string, mayWrite: () => Promise<boolean>): Promise<string[]> {
  const store = nativeStore(app.getPath('userData'));
  if (!store) return [];
  const sharing = perf.span('tools.shareNatives');
  const { linked, added, own } = await shareNatives(dir, store, mayWrite);
  sharing({ linked: linked.length, added: added.length, own: own.length });
  return [...linked, ...added, ...own].sort();
}

/**
 * Whether `npm ci` would install `dir`'s lock as it is (in step with package.json): npm's own check, the one `npm ci`
 * makes before it removes anything, run on its own, offline and writing nothing.
 */
async function installsLock(dir: string, cache: string, signal: AbortSignal | undefined): Promise<boolean> {
  try {
    await runNpm([...npmArgs('ci', cache, true), '--offline'], dir, () => undefined, signal);
    return true;
  } catch (e) {
    // A check that stalled says the install would too (a file held open), so it is not run for as long again.
    if (signal?.aborted || (e as Error).message === 'Canceled' || (e as NpmError).code === NPM_STALLED) throw e;
    return false;
  }
}

/**
 * `dir`'s node_modules made ready for npm to install into, marked never to be synced by a cloud drive while it is still
 * empty (cloud-files.ts): npm keeps the folder and its mark, emptying it first (`ci`), and a staged one moves into the
 * project with its mark. A full folder is never marked where it is (#3437): one there without the mark is made again
 * only when a drive has let some of its files go (what dependenciesReady sets the tools up again for, and of no use
 * offline) and npm is about to empty it anyway (`ci`), once `stillMine` agrees. Any other (whole on this computer, kept
 * by npm should it refuse the lock; added to by an install without one; one that cannot be looked at; a link) is left
 * to npm as it is, synced.
 */
async function toolsFolder(dir: string, stillMine: () => Promise<void>, ci: boolean): Promise<void> {
  const path = join(dir, 'node_modules');
  const found = await fs.lstat(path).catch(() => null);
  if (found && (!ci || !found.isDirectory() || (await cloudFiles().marked(path)) !== false || !(await cloudFiles().cloudOnly(path))))
    return;
  // Called off, or taken over, while it was looked at: nothing of the project is removed.
  await stillMine();
  try {
    if (found) await fs.rm(path, { recursive: true, force: true });
    await makeLocalFolder(dir, 'node_modules');
  } catch {
    // A folder that cannot be removed or made: npm meets the same, and says so in its own words.
  }
}

/**
 * The marker that `dir`'s tools are set up for its lock (dependenciesReady), written once `stillMine` agrees: for the
 * package files that hashed to `hash` when given, else for them as they are now; with the note of npm's `record` of the
 * install, as it was read once the install ended.
 */
async function markTools(dir: string, stillMine: () => Promise<void>, hash: string | null, record: string | null): Promise<void> {
  const marking = perf.span('tools.marker');
  hash ??= await lockHash(dir);
  // Cancelled or taken over as the install finished: the project may belong to someone else now.
  await stillMine();
  await writeMarker(dir, hash, record);
  marking();
}

/** Which folder `path` is (its inode, and when it was made), whatever its path: null when it is not there. */
const folderId = (path: string) =>
  fs.lstat(path, { bigint: true }).then(
    (st) => `${st.ino}:${st.birthtimeNs}`,
    () => null
  );

/**
 * The marker, with the tools' folder (`local`) when it is marked never to be synced by a cloud drive (read, never
 * marked here), and the note of npm's `record` of the install just finished, for a later setup to trust (keepable):
 * rewritten since it was read, it no longer matches the note.
 */
async function writeMarker(dir: string, hash: string, record: string | null): Promise<void> {
  const tools = toolsLocation(dir);
  // Placed outside the project as its own install finished: that install is no longer what serves it, and the one that
  // does is never noted from here.
  if (tools.owner !== 'project') return;
  const local = (await cloudFiles().marked(tools.modules)) === true ? await folderId(tools.modules) : null;
  await noteRecord(tools.root, record);
  await makeLocalFolder(dir, '.siteorigin/cache');
  await fs.writeFile(
    toolsMarker(dir),
    JSON.stringify({ lockHash: hash, preparedAt: new Date().toISOString(), ...(local ? { local } : {}) })
  );
}

/** One of the bundled npm's own modules (`npm-package-arg`), as the npm that runs the installs has it. */
export function npmModule<T>(name: string): T {
  return createRequire(join(npmDir(), 'package.json'))(name) as T;
}

/** npm settings of the author's that reach the network or settle peers, never a registry or a credential. */
const NETWORK_SETTINGS = new Set([
  'proxy',
  'https-proxy',
  'http-proxy',
  'noproxy',
  'no-proxy',
  'cafile',
  'ca',
  'ca[]',
  'strict-ssl',
  'local-address',
  'maxsockets',
  'fetch-retries',
  'fetch-timeout',
  'legacy-peer-deps',
  'strict-peer-deps'
]);
/** The lines of `.npmrc` texts that set NETWORK_SETTINGS, later texts winning. */
const networkSettings = (...texts: Array<string | null | undefined>) =>
  texts.flatMap((t) => (t ?? '').split(/\r?\n/).filter((l) => NETWORK_SETTINGS.has(l.split('=')[0].trim().toLowerCase()))).join('\n');

/** A project's package files, with its own npm settings (`.npmrc`) when it has them. */
export type ProjectPackageFiles = PackageFiles & { '.npmrc'?: string | null };

/**
 * What npm makes of a project's package files for one change to its packages (#1480): `npm <command> <options> --
 * <spec>` (or several specs at once) with `--package-lock-only`, run in a private folder that holds a copy of them. Nothing of the project is
 * touched (its files, its tools, its preview), so a change npm refuses, a package or version the registry does not
 * have or no network, leaves everything as it was. The project's own npm settings (a registry of its own) come along,
 * unless `publicRegistry`: then no npm settings are read at all (the project's, this computer's user or global ones),
 * and every package is worked out from the public npm registry, so the lock records the checksums it publishes, which
 * any later install verifies what it downloads against, from whatever mirror the author's settings name (#3820).
 * `onLine` is given npm's lines as it writes them, but its request lines (#4634).
 */
export async function resolvePackageFiles(
  files: ProjectPackageFiles,
  command: 'install' | 'uninstall',
  options: string[],
  spec: string | readonly string[],
  signal?: AbortSignal,
  opts: { publicRegistry?: boolean; onLine?: (line: string) => void } = {}
): Promise<PackageFiles> {
  const dir = await fs.mkdtemp(join(tmpdir(), 'siteorigin-packages-'));
  try {
    for (const name of ['package.json', 'package-lock.json', ...(opts.publicRegistry ? [] : ['.npmrc' as const])] as const) {
      const text = files[name];
      if (typeof text === 'string') await fs.writeFile(join(dir, name), text);
    }
    let settings: string[] = [];
    if (opts.publicRegistry) {
      // Two files: npm refuses one loaded as both. The user's keeps only the author's network settings.
      const [user, global] = [join(dir, '.siteorigin-user-npmrc'), join(dir, '.siteorigin-global-npmrc')];
      await fs.writeFile(
        user,
        networkSettings(
          await fs.readFile(join(process.env.HOME ?? app.getPath('home'), '.npmrc'), 'utf8').catch(() => null),
          files['.npmrc']
        )
      );
      await fs.writeFile(global, '');
      settings = [`--userconfig=${user}`, `--globalconfig=${global}`, `--registry=${PUBLIC_NPM_REGISTRY}`];
    }
    const cache = userCache();
    // An install asks the registry what is there now (`zod@latest` is the latest), where a removal needs nothing new.
    // Whatever the author's own npm settings say, the change is saved and made for real.
    const fresh = command === 'install' ? ['--prefer-online', '--prefer-offline=false'] : ['--prefer-offline'];
    await runNpm(
      [
        ...npmArgs(command, cache),
        ...settings,
        '--package-lock-only',
        ...fresh,
        '--save=true',
        ...options,
        '--',
        ...(typeof spec === 'string' ? [spec] : spec)
      ],
      dir,
      opts.onLine ?? (() => undefined),
      signal
    );
    const [pkg, lock] = await Promise.all(['package.json', 'package-lock.json'].map((f) => fs.readFile(join(dir, f), 'utf8')));
    return { 'package.json': pkg, 'package-lock.json': lock };
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** How many of npm's lines a new project's install keeps before the creation adopts it (stageDependencies). */
const HELD_LINES = 20;
/** Where a new project's website tools are installed before they are moved into it (stageDependencies). */
const stagingRoot = () => join(app.getPath('userData'), 'tools-staging');
/** Stages are named after the app process that made them, so one a crash left behind can be told apart. */
const TOOLS_STAGE_RE = /^tools-(\d+)-[0-9a-f]{12}$/;
/** Every stage carries this mark: only a folder with it is ever removed as one. */
const TOOLS_STAGE_MARK = '.siteorigin-tools-stage';
/** The stages in use in this app. */
const activeStages = new Set<string>();
/** Windows can refuse to move a folder of files just written while something (an indexer, antivirus) holds one open. */
const MOVE_RETRY = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** How many times a refused move is tried, each under its own claim on the lock, with a longer wait after each. */
const MOVE_ATTEMPTS = 8;

/** The package files a new project is made with, as the app wrote them: what npm installs from. */
export interface PackageFiles {
  'package.json': string;
  'package-lock.json': string;
}

/** What a staged install may do in the project it is moved into: its session's checks of the lock. */
export interface ToolsOwner {
  /** Asked before an install runs in the project itself (prepareDependencies' `mayWrite`). */
  mayWrite(): Promise<boolean>;
  /** Run `fn` only while this app owns the project, holding its lock's claim throughout (ProjectSession.whileOwner). */
  whileOwner(fn: () => Promise<unknown>): Promise<boolean>;
}

/** A new project's website tools being installed beside it, until they are moved in (`adopt`) or dropped (`discard`). */
export interface StagedDependencies {
  /**
   * Wait for the install, then, holding the project's lock claim, move its `node_modules` into the project and mark
   * the tools set up, as prepareDependencies leaves them. npm's lines so far go to `onLine` at once, later ones as they
   * come. When the install could not be staged (no stage could be made on the project's volume) or the project is no
   * longer as it was staged for (its package files changed, it has npm settings of its own, something is where its
   * node_modules go), or the move is refused, the install runs in the project now instead.
   */
  adopt(onLine: (line: string) => void, owner: ToolsOwner): Promise<void>;
  /** Stop the install and everything it started, and remove what it left; nothing goes into the project. */
  discard(): Promise<void>;
}

/**
 * Start installing the website tools of the project being made in `dir` from `files`, the package files the app wrote
 * there, in a folder of the app's own, so npm's run overlaps the writing of the project's documents while nothing is
 * written into the project before it is locked: `adopt` moves the install in by a rename, which keeps every file npm
 * wrote as it wrote it. npm installs from the same lock and manifest, in a folder of the project's name, so the project
 * gets the node_modules an install in place makes (npm's hidden lockfile names the package, and every link in it is
 * relative). Aborting `signal` stops it.
 */
export function stageDependencies(dir: string, files: PackageFiles, signal?: AbortSignal): StagedDependencies {
  const shared = choiceFor(files['package.json'], files['package-lock.json']);
  if (shared && store) return storeDependencies(store, dir, files, shared, signal);
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  const stage = join(stagingRoot(), `tools-${process.pid}-${randomBytes(6).toString('hex')}`);
  const cwd = join(stage, basename(dir));
  // As lockHash reads the project's own.
  const hash = sha(files['package-lock.json'] + files['package.json']);
  activeStages.add(stage);
  let sink: ((line: string) => void) | null = null;
  const held: string[] = [];
  // Until the creation adopts it, only the latest lines are kept: they are what its progress shows.
  const onLine = (line: string) => (sink ? sink(line) : held.push(line) > HELD_LINES && held.shift());
  let warmer: Warmer | null = null;
  // Set once this made the stage: only then is it this one's to remove.
  let made = false;
  // A folder to install in, on the project's volume (a rename cannot cross volumes), never through a link. One that
  // cannot be made is no failure of the install: it runs in the project instead, as before.
  const prepare = async () => {
    try {
      await fs.mkdir(stagingRoot(), { recursive: true });
      if ((await fs.lstat(stagingRoot())).isSymbolicLink()) return false;
      await fs.mkdir(stage);
      made = true;
      await fs.writeFile(join(stage, TOOLS_STAGE_MARK), JSON.stringify({ pid: process.pid }));
      await fs.mkdir(cwd);
      if ((await fs.stat(cwd)).dev !== (await fs.stat(dir)).dev) return false;
      for (const [name, text] of Object.entries(files)) await fs.writeFile(join(cwd, name), text);
      return true;
    } catch {
      return false;
    }
  };
  // Whether the install is in the stage, ready to move in.
  const work = (async () => {
    if (abort.signal.aborted) throw new Error('Canceled');
    void clearLeftStages();
    if (!(await prepare())) return false;
    warmer = startWarmer(abort.signal);
    try {
      // The stage is in the app's data folder, beside the shared native modules, and the links move in with the rest.
      const natives = await installTools(
        cwd,
        onLine,
        abort.signal,
        ownership(abort.signal, async () => true)
      );
      // A mark that did not take as the folder was made (a look that stalled) is made now: no drive holds the stage, so
      // marking it full forks nothing, and the tools never move into the project unmarked (#3437).
      const staged = join(cwd, 'node_modules');
      if ((await cloudFiles().marked(staged)) !== true)
        await cloudFiles()
          .keepLocal(staged)
          .catch(() => false);
      // Noted as the install ended, so the record moves in with the tools as one the app saw finish (#3434).
      await noteRecord(cwd, await readRecord(cwd));
      // What there is to load is read while it is all still here; the tools move in once installed, loaded or not.
      warmer?.load(cwd, natives);
      return true;
    } catch (e) {
      warmer?.stop();
      throw e;
    }
  })();
  work.catch(() => undefined);
  let removed: Promise<void> | null = null;
  const remove = () =>
    (removed ??= work
      .catch(() => undefined)
      .then(() => (made ? fs.rm(stage, { recursive: true, force: true }) : undefined))
      .catch(() => undefined)
      .finally(() => {
        activeStages.delete(stage);
        signal?.removeEventListener('abort', stop);
      }));
  // The process loading native modules stopped and gone, when there is one.
  const ended = async () => {
    await warmer?.end();
  };
  // Each attempt under its own claim, every check made again: a wait between two never holds the claim, which an
  // unlock passes over once it has sat unchanged for a while.
  const moveIn = async (owner: ToolsOwner) => {
    // Ended only with the marker written: a move that does not happen leaves the marker to the install in place.
    const marking = perf.span('tools.marker');
    let moved = false;
    let marked = false;
    try {
      for (let attempt = 1; ; attempt++) {
        let busy = false;
        const ran = await owner.whileOwner(async () => {
          if (signal?.aborted) return;
          // Where the project's install keeps its packages (project-tools.ts), never through a link.
          const target = safeJoin(toolsLocation(dir).root, 'node_modules');
          // Installed for the package files the project has now, with no npm settings of its own, into a place
          // nothing has taken meanwhile.
          if ((await lockHash(dir)) !== hash || (await taken(join(dir, '.npmrc'))) || (await taken(target))) return;
          try {
            await fs.rename(join(cwd, 'node_modules'), target);
          } catch (e) {
            busy = MOVE_RETRY.has((e as NodeJS.ErrnoException).code ?? '');
            return;
          }
          moved = true;
          await writeMarker(dir, hash, await readRecord(toolsLocation(dir).root));
          marked = true;
        });
        if (!ran || signal?.aborted) throw new Error('Canceled');
        if (moved || !busy || attempt === MOVE_ATTEMPTS) return moved;
        await new Promise((r) => setTimeout(r, 100 * attempt));
      }
    } finally {
      if (marked) marking();
    }
  };
  return {
    async adopt(lines, owner) {
      sink = lines;
      for (const line of held.splice(0)) lines(line);
      try {
        // Served by tools kept outside the project: nothing staged moves into it, and nothing is installed there; only
        // its view of them is made.
        if (toolsLocation(dir).owner !== 'project') {
          // The install staged for it is not needed: stopped, with anything it started, before the view is made.
          stop();
          await remove();
          await ended();
          await prepareDependencies(dir, lines, signal, () => owner.mayWrite());
          return;
        }
        const { root } = toolsLocation(dir);
        const moved = (await work) && (await moveIn(owner));
        if (moved) warmer?.moved(root);
        else {
          await ended();
          const stillMine = ownership(signal, () => owner.mayWrite());
          // What is where its node_modules go is set up from nothing, and never kept if stopped part way.
          await unmarkTools(dir, stillMine);
          const natives = await installTools(root, lines, signal, stillMine);
          await markTools(dir, stillMine, null, await readRecord(root));
          // Loaded only when installed from the package files the app wrote, the ones the new project is trusted with.
          if (natives.length && (await lockHash(dir)) === hash) warmInPlace(root, natives, signal);
        }
      } catch (e) {
        // A project opened without its tools (a download that failed) has nothing of this running on.
        await ended();
        throw e;
      } finally {
        await remove();
      }
    },
    async discard() {
      stop();
      await remove();
      await ended();
    }
  };
}

/**
 * A new project's website tools from the store (#3826), for package files it serves (`shared`): its entry is looked for
 * at once, and installed there when it is not, while the project is made, so a second project with the starter's lock
 * runs no npm at all. Nothing is written into the project until `adopt`, which links it to the entry as any setup does
 * (prepareDependencies), once it is this app's to write; package files changed since go through that setup as they
 * are then. `discard` stops this project's wait, and the install with it unless another project waits on it too.
 */
/**
 * store.acquire, timed for the benchmark (`tools.store`): whether the entry was installed, or found there, and whether
 * it was installed from the tools shipped with the app (installShipped), with no npm.
 */
function acquireTimed(shared: ToolsStore, choice: StoreChoice, onLine: (line: string) => void, signal?: AbortSignal) {
  const timing = perf.span('tools.store');
  const acquiring = shared.acquire(choice.key, choice.files, onLine, signal);
  acquiring.then(
    (got) => timing({ installed: got.installed, shipped: got.installed && shippedKeys.has(choice.key) }),
    () => timing({ failed: true })
  );
  return acquiring;
}

function storeDependencies(
  shared: ToolsStore,
  dir: string,
  files: PackageFiles,
  choice: StoreChoice,
  signal?: AbortSignal
): StagedDependencies {
  const abort = new AbortController();
  const stop = () => abort.abort();
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  // As lockHash reads the project's own.
  const hash = sha(files['package-lock.json'] + files['package.json']);
  let sink: ((line: string) => void) | null = null;
  const held: string[] = [];
  // Until the creation adopts it, only the latest lines are kept: they are what its progress shows.
  const onLine = (line: string) => (sink ? sink(line) : held.push(line) > HELD_LINES && held.shift());
  const acquiring = acquireTimed(shared, choice, (line) => onLine(line), abort.signal);
  acquiring.catch(() => undefined);
  const done = () => signal?.removeEventListener('abort', stop);
  return {
    async adopt(lines, owner) {
      sink = lines;
      for (const line of held.splice(0)) lines(line);
      try {
        // A download that failed is said as a setup in the project would say it, and tried again by the next start.
        const got = await acquiring;
        await prepareDependencies(dir, lines, signal, () => owner.mayWrite());
        // Installed just now from the package files the app wrote, the ones the new project is trusted with.
        if (got.natives.length && toolsLocation(dir).root === got.root && (await lockHash(dir)) === hash)
          warmInPlace(got.root, got.natives, signal);
      } finally {
        done();
      }
    },
    async discard() {
      stop();
      await acquiring.catch(() => undefined);
      done();
    }
  };
}

/**
 * How long a process loading native modules may run (startWarmer); how long it has to end once asked before it is
 * killed; and how long, after that, anything waiting for it to go waits before carrying on without it.
 */
export const WARMER_LIMITS = { timeoutMs: 60_000, killMs: 2_000, giveUpMs: 2_000 };

/** What kills each process loading native modules that has not gone yet. */
const warmers = new Set<() => void>();

/** Kill every process still loading native modules: the app is quitting, and one left would outlive it. */
export function stopWarmers(): void {
  for (const kill of [...warmers]) kill();
}

/** The process loading a project's newly installed native modules once (startWarmer). */
interface Warmer {
  /** The native modules to load, relative to `root`, where they are now. */
  load(root: string, files: string[]): void;
  /** They are in `root` now, moved there by the app: the rest load from there. */
  moved(root: string): void;
  /** They stay where they are: nothing more is coming. */
  done(): void;
  /** Asked to end, then killed outright once it has had `killMs` to. */
  stop(): void;
  /**
   * Stop it, and settle once it has gone, or `giveUpMs` after it was killed and has not (it is still tracked to kill on
   * quit). Every call shares the first one's wait.
   */
  end(): Promise<void>;
}

/**
 * macOS checks a native binary the first time anything loads it, which for one npm has just written takes a while
 * (on an M4 Max, ~240 ms for Rolldown's 18 MB binding and ~130 ms for the file watcher's 160 KB one, one check at a time
 * for the whole system), and remembers the check for that file wherever it is moved or linked. So the native modules an
 * install leaves are loaded once in a process of their own, while a new project is still being made or as tools set up
 * again at open finish, and the preview's start finds them checked. Most are links to a copy macOS has checked already
 * (native-store.ts), which load at once; loading them all also covers a stored copy whose first load was cut short (the
 * install discarded, the app quit). A staged install's process starts with the install and waits for it (`load`), so
 * its own start is not waited for too, and loads from the stage, and from the project only once the app has moved that
 * install there itself (`moved`); an install in the project starts it once done and its package files are known to be
 * the ones the user trusted (loading a module runs its code), to load from there (`done`). Failing or slow, it is only
 * time not saved. Null where there is nothing to gain.
 *
 * A load waiting on that check (syspolicyd busy) can hold off SIGTERM, so one asked to end is killed outright a moment
 * later, and the app kills any still running as it quits (stopWarmers). One whose app crashed stops before its next load.
 */
function startWarmer(signal: AbortSignal): Warmer | null {
  if (process.platform !== 'darwin' || signal.aborted) return null;
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(process.execPath, ['-e', WARM_NATIVES, String(process.pid)], {
      env: projectEnv({ ELECTRON_RUN_AS_NODE: '1' }),
      stdio: ['pipe', 'ignore', 'ignore']
    });
  } catch {
    return null;
  }
  let gone = false;
  let stopping = false;
  let settle!: () => void;
  const exited = new Promise<void>((resolve) => (settle = resolve));
  let escalate: ReturnType<typeof setTimeout> | undefined;
  let ending: Promise<void> | null = null;
  const send = (name: NodeJS.Signals) => {
    if (gone) return;
    try {
      child.kill(name);
    } catch {
      /* already gone */
    }
  };
  const kill = () => {
    stopping = true;
    clearTimeout(escalate);
    send('SIGKILL');
  };
  const stop = () => {
    if (gone || stopping) return;
    stopping = true;
    clearTimeout(timer);
    send('SIGTERM');
    escalate = setTimeout(kill, WARMER_LIMITS.killMs);
  };
  const finish = () => {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    clearTimeout(escalate);
    warmers.delete(kill);
    signal.removeEventListener('abort', stop);
    settle();
  };
  // Gone once it exits, or when it never started; a signal that could not be sent leaves it running, and tracked.
  child.on('exit', finish);
  child.on('error', () => {
    if (child.pid === undefined) finish();
  });
  child.stdin?.on('error', () => undefined);
  warmers.add(kill);
  // One that never got its list, or never finished it, is ended.
  const timer = setTimeout(stop, WARMER_LIMITS.timeoutMs);
  signal.addEventListener('abort', stop, { once: true });
  const write = (m: { root: string; files?: string[] }) => {
    if (!stopping) child.stdin?.write(`${JSON.stringify(m)}\n`);
  };
  return {
    load(root, files) {
      if (!files.length) return stop();
      const warming = perf.span('tools.warm', { files: files.length });
      void exited.then(() => warming());
      write({ root, files });
    },
    moved(root) {
      write({ root });
      child.stdin?.end();
    },
    done() {
      if (!stopping) child.stdin?.end();
    },
    stop,
    end() {
      stop();
      // One wait for every caller: a cancel that ends it again after a discard did adds no more.
      if (!ending) {
        let wait: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<void>((r) => (wait = setTimeout(r, WARMER_LIMITS.killMs + WARMER_LIMITS.giveUpMs)));
        ending = Promise.race([exited, late]).finally(() => clearTimeout(wait));
      }
      return ending;
    }
  };
}

/**
 * Reads lines of `{ root, files }` (the modules to load, relative to `root`) and then `{ root }` (they were moved there)
 * and loads each native module, as Node's require would, and nothing else. One no longer where it was waits to be told
 * where it went; once its input ends it loads what it can and stops. Its last argument is the app's pid: once the app is
 * gone (quit or crashed, so nothing is left to kill it) it stops before its next load.
 */
export const WARM_NATIVES = `const path = require('node:path');
const fs = require('node:fs');
const app = Number(process.argv[process.argv.length - 1]) || 0;
let root = '';
let files = [];
let input = '';
let ended = false;
const step = () => {
  while (files.length) {
    if (app && process.ppid !== app) process.exit(0);
    const file = path.join(root, files[0]);
    try {
      process.dlopen({ exports: {} }, file);
    } catch {
      if (!ended && !fs.existsSync(file)) return;
    }
    files.shift();
  }
  if (ended) process.exit(0);
};
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => {
  input += d;
  for (let i; (i = input.indexOf('\\n')) >= 0; ) {
    const m = JSON.parse(input.slice(0, i));
    input = input.slice(i + 1);
    root = m.root;
    if (m.files) files = m.files;
  }
  step();
});
process.stdin.on('end', () => {
  ended = true;
  step();
});`;

/** Whether anything is at `path`, a link included. */
async function taken(path: string): Promise<boolean> {
  perf.count('files.stats');
  return fs.lstat(path).then(
    () => true,
    (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return false;
      throw e;
    }
  );
}

/**
 * Remove the stages a creation that never finished (the app quit or crashed meanwhile) left behind: only folders with
 * the mark, made by an app that is no longer running, or by this one and no longer in use; never through a link.
 */
async function clearLeftStages(): Promise<void> {
  const root = stagingRoot();
  if (!(await fs.lstat(root).catch(() => null))?.isDirectory()) return;
  for (const name of await fs.readdir(root).catch(() => [] as string[])) {
    const pid = Number(TOOLS_STAGE_RE.exec(name)?.[1]);
    const path = join(root, name);
    if (!pid || activeStages.has(path) || (pid !== process.pid && running(pid))) continue;
    if (
      !(await fs.lstat(path).catch(() => null))?.isDirectory() ||
      !(await fs.lstat(join(path, TOOLS_STAGE_MARK)).catch(() => null))?.isFile()
    )
      continue;
    await fs.rm(path, { recursive: true, force: true }).catch(() => undefined);
  }
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function runNpm(args: string[], dir: string, onLine: (line: string) => void, signal?: AbortSignal): Promise<void> {
  const running = perf.span('tools.npm', { command: args[1] ?? null, offline: args.includes('--offline') });
  perf.count('tools.npmRuns');
  return runNpmProcess({
    execPath: process.execPath,
    args,
    cwd: dir,
    env: projectEnv({ ELECTRON_RUN_AS_NODE: '1', npm_config_update_notifier: 'false' }),
    onLine,
    signal
  }).finally(() => running());
}

/** Numbers each preview process forked, so the benchmark's marks can tell one from the next. */
let forks = 0;

/**
 * V8 settings of the preview's dev server: compiled code is never thrown away for being idle. The server collects its
 * garbage once it has gone quiet (src/runtime/idle-collect.ts), a collection that would otherwise drop the bytecode of
 * everything it has not just run, and the next save would compile the toolchain's code all over again. Given as
 * Chromium's switch, which the utility process reads before it creates its V8 isolate.
 */
export const DEV_SERVER_V8_FLAGS = ['--no-flush-bytecode'];

/** How long a stopping preview process gets: asked to stop, then terminated, then killed, then no longer waited for. */
export const STOP_LIMITS = { termMs: 1500, killMs: 3000, giveUpMs: 5000 };

/** Numbers the lines every preview server logs, in one sequence for the app's life, so one started again goes on from the last. */
let logSeq = 0;

/**
 * How long a preview start may stay on one step before it is taken as stuck (#3264; see PREVIEW_STEP_LIMIT_MS), or on
 * one native binary (macOS); `stuckCheckMs`, on a binary macOS's security check was stuck on before (#3439), which loads
 * in a moment once the check works again; `sampleMs`, how long the look at that check's process may take.
 */
export const START_LIMITS = { stepMs: PREVIEW_STEP_LIMIT_MS, pipeWaitMs: 500, stuckCheckMs: 15_000, sampleMs: 1_000 };

/**
 * What a start held up by macOS's security check of a native binary says (#3439): the check, never the project, and
 * what clears it. Said again, sooner, by a start held up on a binary the check was stuck on before.
 */
export const CHECK_STUCK =
  'macOS’s security check of the website tools appears to be stuck. Nothing is wrong with the project: restarting your Mac clears a stuck check.';
export const CHECK_STILL_STUCK =
  'macOS’s security check of the website tools still appears to be stuck. Nothing is wrong with the project: restarting your Mac clears a stuck check.';

/**
 * A native binary a preview start was held up loading on macOS (#3439): the project whose start it was (a read-only
 * project's, not its private copy's), the binary by its path there, which file it is (`id`, device and inode: macOS
 * remembers its check per file), and what (`binary`, its path from node_modules on: the project's next copy of it, a
 * reinstall or another private copy, needs the same check).
 */
interface StuckCheck {
  project: string;
  file: string;
  id: string | null;
  binary: string;
}

/** The binaries macOS's check is known stuck on, newest last, at most STUCK_KEPT; each goes once it has loaded. */
const stuckChecks: StuckCheck[] = [];
const STUCK_KEPT = 16;

/** Whether a preview start of `dir` was held up by macOS's check of one of its binaries that has not loaded since (#3439). */
export function nativeCheckStuck(dir: string): boolean {
  if (!stuckChecks.length) return false;
  const real = canonicalDir(dir);
  return stuckChecks.some((c) => c.project === dir || canonicalDir(c.project) === real);
}

/** A binary's path from its package on (`@rolldown/binding-darwin-arm64/rolldown-binding.darwin-arm64.node`). */
function binaryName(file: string): string {
  const path = file.replace(/\\/g, '/');
  const at = path.lastIndexOf('node_modules/');
  return at < 0 ? path : path.slice(at + 'node_modules/'.length);
}

/** Whether `c` is about this load: the same file, or this project's copy of the same binary. */
function sameCheck(c: StuckCheck, load: { project: string; id: string | null; binary: string }): boolean {
  return (!!load.id && c.id === load.id) || (c.project === load.project && c.binary === load.binary);
}

/**
 * What a look at syspolicyd, the process that runs macOS's security check, found: its CPU use (percent), null when it
 * is not running, undefined when it could not be looked at.
 */
export type CheckSample = number | null | undefined;

/** syspolicyd's CPU use in what `ps -A -c -o pcpu=,comm=` printed, or null when it is not there. */
export function syspolicydCpu(ps: string): number | null {
  for (const line of ps.split('\n')) {
    const m = /^\s*(\d+(?:[.,]\d+)?)\s+syspolicyd\s*$/.exec(line);
    if (m) return Number(m[1].replace(',', '.'));
  }
  return null;
}

/** How syspolicyd is looked at: every process's CPU use and name, unprivileged, in a few milliseconds. */
const PS: readonly [string, string[]] = ['/bin/ps', ['-A', '-c', '-o', 'pcpu=,comm=']];

/**
 * Look at syspolicyd's CPU use once, in at most `limitMs`, with `command` (tests give their own): one that takes longer,
 * or prints far too much, is killed and not waited for, and gives undefined.
 */
export function sampleSyspolicyd(limitMs: number, command: readonly [string, string[]] = PS): Promise<CheckSample> {
  return new Promise<CheckSample>((resolve) => {
    let out = '';
    let done = false;
    let child: ReturnType<typeof spawn>;
    const finish = (sample: CheckSample) => {
      if (done) return;
      done = true;
      clearTimeout(limit);
      resolve(sample);
    };
    const end = () => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* gone */
      }
      child.stdout?.destroy();
      // Not waited for, nor kept alive for: one the kill could not end goes when it goes.
      child.unref();
      finish(undefined);
    };
    const limit = setTimeout(() => end(), limitMs);
    try {
      child = spawn(command[0], command[1], { stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      return finish(undefined);
    }
    child.on('error', () => finish(undefined));
    child.stdout?.on('error', () => end());
    child.stdout?.on('data', (d: Buffer) => {
      out += d.toString();
      if (out.length > 4_000_000) end();
    });
    child.on('close', (code) => finish(code === 0 ? syspolicydCpu(out) : undefined));
  });
}

/** How syspolicyd is looked at; tests set their own (null puts back `ps`). */
let checkSampler: (limitMs: number) => Promise<CheckSample> = sampleSyspolicyd;
export function setCheckSampler(sampler: ((limitMs: number) => Promise<CheckSample>) | null): void {
  checkSampler = sampler ?? sampleSyspolicyd;
}

/** Forget every binary macOS's check was known stuck on (tests). */
export function clearStuckChecks(): void {
  stuckChecks.splice(0);
}

/** A busy syspolicyd: well over its usual idle. */
const CHECK_BUSY_CPU = 50;

/** What a start held up by macOS's check saw, for its details: which binary, for how long, and syspolicyd's CPU use. */
function checkLines(file: string, waitedMs: number, again: boolean, sample: CheckSample | 'pending'): string[] {
  const cpu = (n: number) => `${Math.round(n)}% CPU`;
  const seen: string[] =
    sample === 'pending'
      ? []
      : sample === undefined
        ? ['syspolicyd’s CPU use could not be read.']
        : sample === null
          ? ['syspolicyd was not running.']
          : [sample >= CHECK_BUSY_CPU ? `syspolicyd was busy, at ${cpu(sample)}.` : `syspolicyd was at ${cpu(sample)}.`];
  // Not busy, or not there: the check may not be what holds the load (a binary's own start that never ends).
  if (sample !== 'pending' && sample !== undefined && (sample === null || sample < CHECK_BUSY_CPU))
    seen.push('With syspolicyd not busy, something other than the check may be holding the load.');
  return [
    '',
    `Waited ${formatStepTime(waitedMs)} for macOS’s security check (syspolicyd) of ${file}${again ? ', which it was stuck on in an earlier start too' : ''}.`,
    ...seen,
    'A stuck check holds every native binary this Mac has not checked before. Restarting the Mac clears it, as does running “sudo killall syspolicyd” in Terminal (macOS starts the check again).'
  ];
}

/**
 * Lines a tool prints about its own timing, which read like an error and never are one (Rolldown's report of how long
 * its plugins ran): kept in the Preview log, left out of what a stopped preview gives as its cause (#3264).
 */
const CHATTER = /\[PLUGIN_TIMINGS\]/;

/**
 * The lines of what a process printed, each piece split into its lines (a pipe hands over chunks, not lines), with a
 * timing report left out: its heading, and the indented or listed rows under it.
 */
function causeLines(pieces: string[]): string[] {
  const out: string[] = [];
  for (const piece of pieces) {
    let report = false;
    for (const line of piece.split('\n')) {
      if (CHATTER.test(line)) report = true;
      else if (!(report && /^\s+\S|^\s*[-*•]\s/.test(line))) {
        report = false;
        if (line.trim()) out.push(line.trimEnd());
      }
    }
  }
  return out;
}

/** How many of the server's last lines a stopped preview's details carry. */
const TAIL_LINES = 12;

/** The first line of what a start threw, as the card says it: no bare “Error:” before it, and not too long to read. */
function causeLine(stack: string): string {
  const line = (stack.split('\n').find((l) => l.trim()) ?? '').trim().replace(/^Error: /, '');
  return line.length > 300 ? `${line.slice(0, 300)}…` : line;
}

/**
 * A preview start that takes at least this long, from the fork to the home page answering, is written to the main
 * process's log (#3416): the file a person attaches to a report, which keeps no trace of a start that worked.
 */
export const SLOW_START_MS = 10_000;

/** Where a slow start's line goes (main.log, index.ts); nowhere until set. */
let slowStartLog: ((line: string) => void) | null = null;

/** Send each slow preview start's line to `log` (main.log), or nowhere with null. */
export function setSlowStartLog(log: ((line: string) => void) | null): void {
  slowStartLog = log;
}

/** A start's one line: how long it took, each step, and the parts of creating the server where the worker sent them. */
export function slowStartLine(steps: PreviewStartMark[], now: number, parts: CreatePartTime[] | null): string {
  const each = steps.map((s, i) => {
    const took = `${PREVIEW_START_LABELS[s.step]} ${formatMs((steps[i + 1]?.at ?? now) - s.at)}`;
    return s.step === 'creating' && parts?.length ? `${took} (${formatParts(parts)})` : took;
  });
  return `A preview start took ${formatMs(now - steps[0].at)}: ${each.join(', ')}.`;
}

/** The parts of creating the server a worker sent, if they read as parts; null otherwise. */
function createParts(value: unknown): CreatePartTime[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const parts: CreatePartTime[] = [];
  for (const p of value as Array<{ part?: unknown; ms?: unknown } | null>) {
    if (
      !p ||
      typeof p.part !== 'string' ||
      !Object.hasOwn(CREATE_PARTS, p.part) ||
      typeof p.ms !== 'number' ||
      !Number.isFinite(p.ms) ||
      p.ms < 0
    )
      return null;
    parts.push({ part: p.part as CreatePartTime['part'], ms: p.ms });
  }
  return parts;
}

/**
 * Vite's own debug output for the preview (#3416), opted into with SITEORIGIN_VITE_DEBUG: `1` (or `true`) for every
 * `vite:` namespace but those that print the project's values, or the namespaces to show (`vite:config,vite:deps`),
 * handed to the preview's process as DEBUG. Its records are written while the trace is (a build from the source, or
 * Developer mode on, which can be turned on while the preview runs) and dropped while it is not.
 * The preview's process sends each record to the trace, not the server's log (src/runtime/debug-output.ts), and only the
 * trace: a record can hold any value of the project's config. Null when off.
 */
export function viteDebugNamespaces(value = process.env.SITEORIGIN_VITE_DEBUG): string | null {
  const v = value?.trim();
  if (!v || v === '0' || v.toLowerCase() === 'false') return null;
  return v === '1' || v.toLowerCase() === 'true' ? VITE_DEBUG_ALL : v;
}

/**
 * Every `vite:` namespace but the two that print the project's values: its environment variables, private ones
 * included (`vite:env`), and its whole resolved config (`vite:config`). Named, they are shown.
 */
const VITE_DEBUG_ALL = 'vite:*,-vite:env,-vite:config';

/** How long each step of a start took, the last one up to `now`, marked as where the start stopped. */
function stepTimes(steps: PreviewStartMark[], now: number): string[] {
  return [
    'Steps:',
    ...steps.map(
      (s, i) =>
        `  ${PREVIEW_START_LABELS[s.step]}: ${formatStepTime((steps[i + 1]?.at ?? now) - s.at)}${i === steps.length - 1 ? ' (stopped here)' : ''}`
    )
  ];
}

/** After a process exits its pipes may still hold what it printed last: wait for them to end, but not for long. */
function pipesEnded(proc: UtilityProcess, limitMs: number): Promise<void> {
  return new Promise<void>((resume) => {
    const open = [proc.stdout, proc.stderr].filter(
      (s): s is NonNullable<typeof s> =>
        !!s && (s as { readable?: boolean }).readable === true && !(s as { readableEnded?: boolean }).readableEnded
    );
    if (!open.length) return resume();
    let left = open.length;
    const cleanups: Array<() => void> = [];
    const stop = () => {
      clearTimeout(limit);
      for (const c of cleanups.splice(0)) c();
      resume();
    };
    const limit = setTimeout(stop, limitMs);
    for (const s of open) {
      let ended = false;
      const end = () => {
        if (ended) return;
        ended = true;
        if (--left === 0) stop();
      };
      s.once('end', end);
      s.once('close', end);
      cleanups.push(() => {
        s.off('end', end);
        s.off('close', end);
      });
    }
  });
}

/**
 * How long a preview must have run since it was ready for a crash to be met with a restart again (#3834): a process that
 * dies sooner than this after its last restart is left stopped, with its error, rather than started over and over.
 */
export const PREVIEW_HEALTHY_MS = 60_000;

/** Dev server for one project, in its own utility process. */
export class DevServer {
  private proc: UtilityProcess | null = null;
  status: RuntimeStatus = { state: 'idle' };
  private restarts = 0;
  private listeners = new Set<(s: RuntimeStatus) => void>();
  private publishedListeners = new Set<(revision: number, ticket: number) => void>();
  private goneListeners = new Set<() => void>();
  /** Holds asked for and not yet released: a save's files are landing. */
  private activeHolds = 0;
  /** The last lines the server logged, each numbered (`seq`) in the order it was logged, for the code workspace to follow. */
  logs: Array<{ seq: number; level: string; message: string; time: number }> = [];
  private stopped = false;
  /** Ends a start still waiting for its process: a stopped server has nothing left to wait for. */
  private settleStart: (() => void) | null = null;
  /** Holds asked of the worker, answered when it holds its updates. */
  private holdAcks = new Map<string, () => void>();
  private holdCount = 0;
  /** Which shop the pages show (setShopView). */
  private shopView: ShopView = 'samples';

  /**
   * `mayRestart` is asked before a process that stopped unexpectedly is started again in the same folder. `project` is
   * the project the server previews, when `dir` is a private copy of it (a read-only project's): what macOS's check is
   * remembered stuck on is the project's (#3439).
   */
  constructor(
    private dir: string,
    private mayRestart: () => Promise<boolean> = async () => true,
    private project: string = dir
  ) {}

  onStatus(fn: (s: RuntimeStatus) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Called each time a revision told to the preview (notifyRevision) has reached Vite: its files' updates have gone, so
   * a page loaded from here on is that revision. `ticket` is the notification's own, given back.
   */
  onPublished(fn: (revision: number, ticket: number) => void) {
    this.publishedListeners.add(fn);
    return () => this.publishedListeners.delete(fn);
  }

  /** Called the moment the server's process is stopped or exits, before anything is waited for (see `url`). */
  onGone(fn: () => void) {
    this.goneListeners.add(fn);
    return () => this.goneListeners.delete(fn);
  }

  private gone() {
    for (const fn of this.goneListeners) fn();
  }

  /** Whether a save's files are landing now (a hold asked for and not yet released): pages loaded meanwhile may mix the two. */
  get holding(): boolean {
    return this.activeHolds > 0;
  }

  /**
   * The preview's address while its process is running and has said it is ready; null from the moment that process
   * is stopped or exits, even while `status` still reads ready (a restart being considered), so nothing is sent to a
   * port the process no longer holds.
   */
  get url(): string | null {
    return this.proc && this.status.state === 'ready' ? this.status.url : null;
  }

  private set(s: RuntimeStatus) {
    this.status = s;
    trace(
      'preview',
      `server in ${this.dir}: ${s.state}${'message' in s && s.message ? `: ${s.message}` : ''}${'url' in s && s.url ? ` at ${s.url}` : ''}`
    );
    for (const l of this.listeners) l(s);
  }

  private log(level: string, message: string) {
    const text = message.replace(/\x1b\[[0-9;]*m/g, '');
    this.logs.push({ seq: ++logSeq, level, message: text, time: Date.now() });
    if (this.logs.length > 200) this.logs.shift();
    // Its warnings and errors: the lines it logs for each request it answers would crowd out everything else.
    if (level !== 'info') trace('vite', `${level}: ${text.trim().slice(0, 600)}`);
  }

  /** The server's last lines for a stopped preview's details: timing chatter left out, secrets masked. */
  /**
   * What the process forked after line `since` printed last, for a stopped preview's details: timing reports left out,
   * secrets masked; `skip`, a line given in the details already.
   */
  private tail(since: number, skip = -1): string[] {
    // Masked whole, before it is split, so a credential written over two lines is still found.
    const lines = causeLines(this.logs.filter((l) => l.seq > since && l.seq !== skip).map((l) => maskSecrets(l.message))).slice(
      -TAIL_LINES
    );
    return lines.length ? ['', 'Last output:', ...lines.map((l) => l.slice(0, 2000))] : [];
  }

  /**
   * Say the process has gone, at once, so nothing takes the server for one still starting, and again once its pipes
   * have given what they still held, which is often why it went.
   */
  private reportExit(proc: UtilityProcess, message: string, detail: () => string) {
    const said: RuntimeStatus = { state: 'error', message, detail: detail() };
    this.set(said);
    this.diagnosed = pipesEnded(proc, START_LIMITS.pipeWaitMs).then(() => {
      if (this.status !== said || this.stopped || this.proc) return;
      const full = detail();
      if (full !== said.detail) this.set({ state: 'error', message, detail: full });
    });
  }

  /** Settles once the last failure this server reported has its full details (reportExit): soon, and never rejects. */
  diagnosed: Promise<void> = Promise.resolve();

  async start(): Promise<void> {
    this.stopped = false;
    const worker = ++forks;
    // What this process prints, apart from any before it, is what its details give.
    const since = logSeq;
    // The steps this start has begun (#3264): the process first, then each the worker reports.
    const steps: PreviewStartMark[] = [{ step: 'process', at: Date.now() }];
    const starting = () => this.set({ state: 'starting', attempt: worker, steps: [...steps] });
    starting();
    // The preview's own output folder, made before the start by those that start it (previewOutputReady), so the
    // fork waits on nothing after their last look. One not there by now is made here, its mark asked for before the
    // process is forked: the process takes far longer to write into it than the mark takes. One there already is left
    // as it is (cloud-files.ts, #3437).
    try {
      mkdirSync(join(this.dir, '.svelte-kit'));
      void markMadeFolder(this.dir, '.svelte-kit');
    } catch {
      // There already, or a folder that cannot be written: the start says what is wrong with it.
    }
    const debug = viteDebugNamespaces();
    const proc = utilityProcess.fork(workerPath(), [], {
      cwd: this.dir,
      env: projectEnv(debug ? { DEBUG: debug, DEBUG_COLORS: '0' } : {}),
      execArgv: [`--js-flags=${DEV_SERVER_V8_FLAGS.join(' ')}`],
      serviceName: 'SiteOrigin project runtime',
      stdio: 'pipe'
    });
    perf.mark('runtime.forked', { worker });
    trace('preview', `forked worker ${worker} for ${this.dir}`);
    this.proc = proc;
    proc.stdout?.on('data', (d) => this.log('info', String(d)));
    proc.stderr?.on('data', (d) => this.log('error', String(d)));
    /** Reached ready: what it does from here is the running server's, not the start's. */
    let ready = false;
    /**
     * When it first said it was ready (monotonic, so a clock change neither refills nor holds back the restart budget):
     * how long it has run since decides whether that budget has recovered.
     */
    let readyAt = 0;
    /** The first error it reported while starting without the start failing (a plugin's stray rejection), and its line. */
    let reported: { stack: string; seq: number } | null = null;
    /** How long each part of creating the server took, as the worker timed them. */
    let parts: CreatePartTime[] | null = null;
    const phrase = () => previewStepPhrase(steps[steps.length - 1].step);
    /**
     * A start's details: how it ended, what it saw (`seen`), what it reported first, how long each step took, and what
     * it printed last.
     */
    const details = (head: string, at: number, skip = reported?.seq, seen: string[] = []) =>
      [
        head,
        ...seen,
        ...(reported ? ['', 'It reported an error first:', reported.stack] : []),
        '',
        ...stepTimes(steps, at),
        ...this.tail(since, skip)
      ].join('\n');
    /**
     * The native binary being loaded (macOS, #3439): its path in the project, which file it is, when its load began,
     * and whether macOS's check was known stuck on it (or on the project's copy of it before) then.
     */
    let native: { file: string; id: string | null; binary: string; at: number; stuck: boolean } | null = null;
    /** The project, as the record of checks known stuck names it (as given: nothing on disk is looked at to start). */
    const project = this.project;
    await new Promise<void>((resolve) => {
      // Given up on only once a step has gone on too long: a start that keeps moving is waited for however long it
      // takes, and one stuck on a step ends within the limit, with the step it stuck on (#3264).
      let stall: NodeJS.Timeout | undefined;
      const settle = () => {
        clearTimeout(stall);
        if (this.settleStart === settle) this.settleStart = null;
        resolve();
      };
      const watch = (limitMs = START_LIMITS.stepMs) => {
        clearTimeout(stall);
        stall = setTimeout(() => {
          if (this.proc !== proc || this.status.state !== 'starting') return settle();
          const at = Date.now();
          // Held up loading a native binary (macOS): its security check of that binary is what never finished (#3439).
          if (native && steps[steps.length - 1].step === 'natives') return checkStuck(native, at);
          const message = `The preview timed out while ${phrase()}: that step went ${formatStepTime(limitMs)} without finishing.`;
          trace('preview', `worker ${worker} stalled while ${phrase()}`);
          // Stopped, keeping the failure: nothing a stuck process says later speaks for this server.
          this.abandon(proc, { state: 'error', message, detail: details(message, at) });
          settle();
        }, limitMs);
      };
      /**
       * Stop a start macOS's check of a native binary has held up, saying so, and remember the binary, so a start that
       * loads it again (Try again, the app's own) is given only a short while on it. Its details say what was seen,
       * syspolicyd's CPU use once it has been looked at.
       */
      const checkStuck = (held: NonNullable<typeof native>, at: number) => {
        const message = held.stuck ? CHECK_STILL_STUCK : CHECK_STUCK;
        trace(
          'preview',
          `worker ${worker} stalled loading ${held.file}: macOS’s security check of it ${held.stuck ? 'is still' : 'appears'} stuck`
        );
        // One record per file in each project; a private copy's file goes with the copy, so its record is the
        // project's copies'.
        const id = this.dir === this.project ? held.id : null;
        for (let i = stuckChecks.length - 1; i >= 0; i--) {
          const c = stuckChecks[i];
          if (c.id === id && c.project === project && (id !== null || c.binary === held.binary)) stuckChecks.splice(i, 1);
        }
        stuckChecks.push({ project, id, binary: held.binary, file: held.file });
        if (stuckChecks.length > STUCK_KEPT) stuckChecks.shift();
        const said: RuntimeStatus = {
          state: 'error',
          message,
          detail: details(message, at, undefined, checkLines(held.file, at - held.at, held.stuck, 'pending'))
        };
        const sampled = Promise.resolve()
          .then(() => checkSampler(START_LIMITS.sampleMs))
          .catch((): CheckSample => undefined);
        this.diagnosed = sampled
          .then((sample) => {
            if (this.status !== said || this.stopped || this.proc) return;
            this.set({
              state: 'error',
              message,
              detail: details(message, at, undefined, checkLines(held.file, at - held.at, held.stuck, sample))
            });
          })
          .catch(() => undefined);
        this.abandon(proc, said);
        settle();
      };
      watch();
      this.settleStart = settle;
      proc.on(
        'message',
        (m: {
          type: string;
          url?: string;
          message?: unknown;
          level?: string;
          id?: string;
          revision?: number;
          ticket?: unknown;
          name?: unknown;
          at?: unknown;
          by?: unknown;
          step?: unknown;
          parts?: unknown;
          file?: unknown;
          ok?: unknown;
        }) => {
          // What it says in words is text, whatever arrives.
          const said = typeof m.message === 'string' ? m.message : '';
          // The worker's own timing marks, taken at the time it gives (src/runtime/worker.ts; sent only while marks are on).
          if (m.type === 'perf') {
            if (typeof m.name === 'string' && m.name.startsWith('runtime.') && typeof m.at === 'number' && Number.isFinite(m.at))
              perf.mark(m.name, { worker }, m.at);
            return;
          }
          // Its counters (`preview.…`), added to this process's.
          if (m.type === 'perf-count') {
            if (typeof m.name === 'string' && m.name.startsWith('preview.') && typeof m.by === 'number' && Number.isFinite(m.by))
              perf.count(m.name, m.by);
            return;
          }
          // A process that has been stopped or replaced no longer speaks for this server.
          if (this.proc !== proc) return;
          if (m.type === 'step') {
            // Only a step after the one under way is progress: a repeat, or one out of order, renews nothing.
            const next = PREVIEW_START_STEPS.indexOf(m.step as PreviewStartStep);
            if (ready || this.status.state !== 'starting' || next <= PREVIEW_START_STEPS.indexOf(steps[steps.length - 1].step)) return;
            // Past the native binaries: whatever one was being loaded is no longer.
            native = null;
            steps.push({ step: m.step as PreviewStartStep, at: Date.now() });
            watch();
            starting();
          } else if (m.type === 'native') {
            // A native binary's load begins (macOS, #3439), once the one before has ended: progress. Each is given a
            // step's limit, or a short while when macOS's check was stuck on that file, or on the project's copy of it.
            if (
              ready ||
              native ||
              this.status.state !== 'starting' ||
              steps[steps.length - 1].step !== 'natives' ||
              typeof m.file !== 'string' ||
              !m.file
            )
              return;
            const id = typeof m.id === 'string' && m.id ? m.id.slice(0, 100) : null;
            const binary = binaryName(m.file);
            const stuck = stuckChecks.some((c) => sameCheck(c, { project, id, binary }));
            native = { file: m.file.slice(0, 1000), id, binary, at: Date.now(), stuck };
            trace(
              'preview',
              `worker ${worker} loading native binary ${native.file}${stuck ? ', which macOS’s check was stuck on before' : ''}`
            );
            watch(stuck ? START_LIMITS.stuckCheckMs : START_LIMITS.stepMs);
          } else if (m.type === 'native-loaded') {
            // Its load ended. Loaded, macOS's check of it, stuck before, is stuck no longer; failed, it says nothing of that.
            if (!native || typeof m.file !== 'string' || m.file.slice(0, 1000) !== native.file) return;
            const done = native;
            native = null;
            // Ended: progress, whatever its limit was. The next binary, or the next step, is given its own.
            watch();
            if (m.ok !== true) return;
            for (let i = stuckChecks.length - 1; i >= 0; i--) {
              if (!sameCheck(stuckChecks[i], { project, id: done.id, binary: done.binary })) continue;
              trace('preview', `macOS’s check of ${stuckChecks[i].file} is no longer stuck`);
              stuckChecks.splice(i, 1);
            }
          } else if (m.type === 'create-parts') {
            if (!ready) parts = createParts(m.parts);
          } else if (m.type === 'held') this.holdAcks.get(String(m.id))?.();
          else if (m.type === 'published') {
            perf.mark('runtime.published', { revision: Number(m.revision) });
            for (const fn of this.publishedListeners) fn(Number(m.revision), Number.isSafeInteger(m.ticket) ? (m.ticket as number) : 0);
          } else if (m.type === 'ready') {
            perf.mark('runtime.ready', { worker });
            // Its first word that it is ready is the start's end: one said again is no second start.
            const first = !ready;
            ready = true;
            settle();
            const at = Date.now();
            if (first) readyAt = performance.now();
            // A slow start that worked leaves its timings where a person reporting it later will find them (#3416).
            if (first && at - steps[0].at >= SLOW_START_MS) {
              const line = slowStartLine(steps, at, parts);
              trace('preview', line);
              slowStartLog?.(line);
            }
            this.set({ state: 'ready', url: m.url! });
          } else if (m.type === 'log') this.log(m.level ?? 'info', said);
          else if (m.type === 'trace' && said) trace('preview worker', said.slice(0, 600));
          else if (m.type === 'vite-debug' && said) trace('vite debug', maskSecrets(said).slice(0, 1800));
          else if (m.type === 'start-failed') {
            this.log('error', said);
            if (ready) return;
            // What it threw is the cause: said on the card, and first in the details, before how far the start got. The
            // process, its start over with nothing to serve, is stopped.
            const thrown = logSeq;
            const stack = said.trim();
            const message = `The preview hit an error while ${phrase()}${stack ? `: ${causeLine(stack)}` : '.'}`;
            reported = null;
            this.abandon(proc, { state: 'error', message, detail: details(stack || message, Date.now(), thrown) });
            settle();
          } else if (m.type === 'error') {
            // Reported while the start goes on (an error nothing caught), which it may well survive: kept, and given
            // first in the details should the start then stall or the process exit; the start is still waited for.
            this.log('error', said);
            if (!ready && !reported && said.trim()) reported = { stack: said.trim(), seq: logSeq };
          }
        }
      );
      proc.on('exit', (code) => {
        perf.mark('runtime.exited', { worker });
        trace('preview', `worker ${worker} exited (${code})${this.stopped ? ', stopped' : ''}`);
        settle();
        if (this.proc !== proc) return;
        this.proc = null;
        this.gone();
        if (this.stopped) return;
        const exited = typeof code === 'number' ? `exited with code ${code}` : 'exited unexpectedly';
        // Exited while starting: said as it is, where, and with what it printed; started again, it would most likely
        // stop the same way, and later, with this cause behind it.
        if (!ready) {
          const head = `The preview process ${exited} while ${phrase()}.`;
          const at = Date.now();
          return this.reportExit(proc, head, () => details(head, at));
        }
        // Once running, it stopped: started again once. Only a run that stayed up a while earns the budget back
        // (#3834): one that serves its first page and then dies would otherwise be started again without end.
        if (performance.now() - readyAt >= PREVIEW_HEALTHY_MS) this.restarts = 0;
        const head = `The preview process ${exited}.`;
        const failed = () =>
          this.reportExit(proc, 'The preview process stopped unexpectedly.', () => [head, ...this.tail(since)].join('\n'));
        if (this.restarts < 1) {
          this.restarts++;
          this.log('warn', `Preview process exited (${code}); restarting once.`);
          void this.mayRestart()
            .catch(() => false)
            .then((ok) => {
              if (this.stopped || this.proc) return;
              if (ok) void this.start();
              else failed();
            });
        } else failed();
      });
      // No port: the worker binds port 0 and reports the one it got.
      proc.postMessage({
        type: 'start',
        dir: this.dir,
        publicationTempPrefix,
        tools: toolsRun(this.dir),
        ...(toolsLocation(this.dir).placement === 'external'
          ? { compileCache: mainCodeCacheDir(app.getPath('userData'), mainCodeBuild(app.getVersion())) }
          : {}),
        packaged: app.isPackaged,
        ...(perf.on ? { perf: true } : {}),
        // A server started again (a crash, a restart) shows the shop as the editor last chose.
        ...(this.shopView !== 'samples' ? { shopView: this.shopView } : {})
      });
    });
  }

  /** `ticket` numbers this notification: the preview gives it back once it has published the revision (onPublished). */
  notifyRevision(revision: number, ticket = 0) {
    this.proc?.postMessage({ type: 'revision', revision, ticket });
  }

  /**
   * Show the shop as `view` (shared/shop-view.ts, #6474): kept for a server started later, and sent to the one running.
   * A revision notified after it is published once the pages have it.
   */
  setShopView(view: ShopView) {
    this.shopView = view;
    this.proc?.postMessage({ type: 'shopView', view });
  }

  /** Compile the modules of the page at `route` ahead of it being opened (worker.ts warmRoute); nothing until ready. */
  warmRoute(route: string) {
    if (this.status.state === 'ready') this.proc?.postMessage({ type: 'warmRoute', route });
  }

  /**
   * Ask the preview to hold its hot updates while a batch of files lands, so the page takes the batch as one update
   * (src/runtime/publication-gate.ts). Resolves once the preview holds them, or has not said so in time, with the call
   * that hands it the files the batch changed (project-relative). Nothing is held while no preview is running.
   */
  async hold(): Promise<(files: string[]) => void> {
    const proc = this.proc;
    if (!proc || this.status.state !== 'ready') return () => {};
    this.activeHolds++;
    const id = String(++this.holdCount);
    // The wait for the preview to hold, the page's catch-up with the save before included (src/runtime/worker.ts).
    const waiting = perf.span('runtime.hold');
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => done(false), HOLD_ACK_MS);
      const acks = this.holdAcks;
      function done(acked = true) {
        clearTimeout(timer);
        if (!acks.delete(id)) return;
        waiting({ acked });
        resolve();
      }
      acks.set(id, () => done());
      try {
        proc.postMessage({ type: 'hold', id });
      } catch {
        done(false);
      }
    });
    let released = false;
    return (files) => {
      if (released) return;
      released = true;
      this.activeHolds--;
      // A worker stopped or replaced meanwhile held nothing of this server's; one that ends its holds on its own.
      if (this.proc !== proc) return;
      try {
        proc.postMessage({ type: 'release', id, files });
        perf.mark('runtime.release', { files: files.length });
      } catch {
        /* the process is gone */
      }
    };
  }

  private stopping: Promise<void> | null = null;
  /** Settles when the last process this server stopped has really exited. */
  exited: Promise<void> = Promise.resolve();

  /**
   * Stop the server and wait for its process to exit, so a restart never overlaps the old one: asked first, then
   * terminated, then killed outright when it ignores both (a plugin still shutting down must not keep writing).
   */
  stop(): Promise<void> {
    this.stopped = true;
    // A server stopped and started again is a start of its own, with its restart back (#3834): the automatic restart
    // never goes through here.
    this.restarts = 0;
    const p = this.proc;
    this.proc = null;
    if (p) this.gone();
    this.settleStart?.();
    this.settleStart = null;
    if (p) this.halt(p);
    const done = (this.stopping ?? Promise.resolve()).then(() => this.set({ state: 'idle' }));
    return done;
  }

  /**
   * Stop a process whose start has failed, keeping that failure as what the server says (#3264): it no longer speaks
   * for the server from now, and a stop or a start after waits for it to exit, as after any stop.
   */
  private abandon(p: UtilityProcess, failure: RuntimeStatus) {
    this.proc = null;
    this.gone();
    this.set(failure);
    this.halt(p);
  }

  /** Ask a process to stop, then terminate it, then kill it outright when it ignores both (see stop). */
  private halt(p: UtilityProcess) {
    const exited = new Promise<void>((resolve) => p.once('exit', () => resolve()));
    this.exited = exited;
    try {
      p.postMessage({ type: 'stop' });
    } catch {
      /* the process is gone */
    }
    const term = setTimeout(() => p.kill(), STOP_LIMITS.termMs);
    const kill = setTimeout(() => {
      try {
        if (p.pid) process.kill(p.pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }, STOP_LIMITS.killMs);
    // Every caller waits for the same exit, including one that arrives after this.proc was cleared.
    this.stopping = Promise.race([exited, new Promise<void>((r) => setTimeout(r, STOP_LIMITS.giveUpMs))]).finally(() => {
      clearTimeout(term);
      clearTimeout(kill);
    });
  }
}

/** How long a build may take, and how long a build that reported an error may still finish on its own. */
export const BUILD_LIMITS = { timeoutMs: 10 * 60_000, errorGraceMs: 5_000, exitWaitMs: 3_000, streamWaitMs: 500 };

/** A production build's result. A failed one carries what the build threw and everything it printed. */
export interface BuildOutcome {
  ok: boolean;
  error?: string;
  /** What the build threw, with its causes, when the worker could report it. */
  failure?: BuildErrorInfo;
  /** On failure: the worker's own warnings, then the build's stdout and stderr. */
  logs: string[];
  /** Whether the worker had exited when the build settled: one that had not may still be writing where it ran. */
  exited?: boolean;
  /** The build was called off (its signal) before it finished: the worker was stopped, and nothing it made is used. */
  cancelled?: boolean;
}

/**
 * The production build's own environment. Rolldown's native heap (mimalloc) keeps the pages each bundle frees for a
 * second before handing them back, so the SSR bundle's are still held while the client bundle and then prerendering
 * add theirs: on a site of 550 pages some 150 MB of the build's peak. With no delay they go back as they are freed.
 * The dev server is not given it: its native heap is live data.
 */
export const BUILD_ENV = { NODE_ENV: 'production', MIMALLOC_PURGE_DELAY: '0' } as const;

/**
 * V8 settings of the production build, given as Chromium's switch as the dev server's are. Its heaps (the build's own
 * and those of SvelteKit's analysis and prerendering workers) grow by a fifth at a time instead of the factor of up
 * to four V8 picks for itself, with young generations of 4 MB semi-spaces: on a site of 550 pages some 190 MB less at
 * the build's peak, for no measurable change in how long it takes. Neither lowers the old generation's limit, so a
 * large site still has the room V8 gives it.
 */
export const BUILD_V8_FLAGS = ['--heap-growing-percent=20', '--max-semi-space-size=4'];

/** How long a built Node.js server may take to start for the export's checks, and to stop once asked to. */
export const SERVE_BUILT_LIMITS = { startMs: 30_000, exitWaitMs: 3_000 };

/** A website built as a Node.js server, running on loopback for the export's checks (serveBuiltServer). */
export interface BuiltServer {
  /** Its origin, `http://127.0.0.1:<port>`, with no path. */
  url: string;
  /** Stop it; settles once its process has gone, or has not left after a few seconds. */
  stop(): Promise<void>;
}

/**
 * Start the Node.js server built into `dir` (adapter-node's output) in a worker of its own, on loopback, so the export
 * opens its pages as visitors will get them, its API endpoints answering (runtime/serve-built.ts). Its environment is
 * the project processes' own: no credential of the app's, and none of the project's .env, which no export carries.
 * Rejects, with the worker gone, when the server cannot be loaded or does not start in time.
 */
export function serveBuiltServer(dir: string, opts: { cwd?: string; signal?: AbortSignal } = {}): Promise<BuiltServer> {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) return reject(new Error('The check was called off.'));
    const proc = utilityProcess.fork(workerPath(), [], {
      cwd: opts.cwd ?? dir,
      env: projectEnv({ NODE_ENV: 'production' }),
      serviceName: 'SiteOrigin website check',
      stdio: 'ignore'
    });
    let exited = false;
    let settled = false;
    const exits: Array<() => void> = [];
    const stop = () =>
      new Promise<void>((done) => {
        if (exited) return done();
        // One that has not gone a few seconds after it was asked to is ended outright, and given a moment more.
        const stuck = setTimeout(() => {
          try {
            if (!exited && proc.pid) process.kill(proc.pid, 'SIGKILL');
          } catch {
            /* already gone */
          }
          setTimeout(done, SERVE_BUILT_LIMITS.exitWaitMs);
        }, SERVE_BUILT_LIMITS.exitWaitMs);
        exits.push(() => {
          clearTimeout(stuck);
          done();
        });
        try {
          proc.kill();
        } catch {
          /* already gone */
        }
      });
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', calledOff);
      void stop().then(() => reject(new Error(message)));
    };
    const calledOff = () => fail('The check was called off.');
    opts.signal?.addEventListener('abort', calledOff, { once: true });
    const timer = setTimeout(() => fail('The website’s Node.js server took too long to start.'), SERVE_BUILT_LIMITS.startMs);
    proc.on('message', (m: { type?: string; url?: unknown; message?: unknown }) => {
      if (m?.type === 'serving' && typeof m.url === 'string' && /^http:\/\/127\.0\.0\.1:\d+$/.test(m.url)) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', calledOff);
        resolve({ url: m.url, stop });
      } else if (m?.type === 'error') fail(`The website’s Node.js server could not start: ${String(m.message ?? '').split('\n')[0]}`);
    });
    proc.on('exit', (code) => {
      exited = true;
      for (const fn of exits.splice(0)) fn();
      fail(`The website’s Node.js server stopped before it started (${code}).`);
    });
    proc.postMessage({ type: 'serve-built', dir });
  });
}

/**
 * The public variables a static website is built with (#3041), as its build's environment holds them: only names that
 * start with PUBLIC_ and that a variable may take, with text values, so nothing else (a private value, or a name the
 * build or Node.js reads itself) ever reaches it this way.
 */
export function publicBuildEnv(values: Readonly<Record<string, unknown>> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(values ?? {}))
    if (isPublicEnvName(name) && !envNameProblem(name) && typeof value === 'string') out[name] = value;
  return out;
}

/**
 * Run a production build of the project in a one-shot worker. It always settles: on the build's result, the
 * worker exiting, an error the worker reports without exiting, a time limit, or `signal` calling it off (#1891). The
 * worker never outlives it. A website built as a server is built for Node.js unless `host` names a host whose own
 * adapter builds it instead, for this build alone (shared/deploy-target.ts); a static website ignores it. `publicEnv`:
 * the public variables a static website has built in (publicBuildEnv), which its build reads from its environment.
 * `bundlePackages`: a Node.js server holds the packages its server code imports, so nothing is installed where it runs,
 * and one that can't be bundled fails the build (runtime/bundle-packages.ts).
 */
export function buildProject(
  dir: string,
  signal?: AbortSignal,
  options: {
    host?: ServerHost;
    publicEnv?: Readonly<Record<string, string>>;
    bundlePackages?: boolean;
    /** The day (YYYY-MM-DD) a website is built for, in place of today: a preview's (#3882), an export's (#4227). */ buildDay?: string;
  } = {}
): Promise<BuildOutcome> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve({ ok: false, cancelled: true, error: 'The build was called off.', logs: [], exited: true });
    const env = projectEnv({
      ...publicBuildEnv(options.publicEnv),
      ...BUILD_ENV,
      ...(options.host ? { [SERVER_HOST_VARIABLE]: options.host } : {}),
      ...(options.buildDay ? { SITEORIGIN_BUILD_DAY: options.buildDay } : {})
    });
    const proc = utilityProcess.fork(workerPath(), [], {
      cwd: dir,
      env,
      execArgv: [`--js-flags=${BUILD_V8_FLAGS.join(' ')}`],
      serviceName: 'SiteOrigin project build',
      stdio: 'pipe'
    });
    let done = false;
    let exited = false;
    const onExit: Array<() => void> = [];
    // SvelteKit prints what went wrong while prerendering straight to the process's streams, before the build throws a
    // generic error, so both streams are kept for a failure to explain itself: their last lines, and the lines that
    // state an error with the lines after them, which a long build's progress would otherwise push out.
    const stdout = new LineTail(200, 2000, statesFailure);
    const stderr = new LineTail(200, 2000, statesFailure);
    const timers: NodeJS.Timeout[] = [];
    /** An error the worker reported without a result: it is the build's own account if the process then exits. */
    let reported: { error: string; failure?: BuildErrorInfo } | null = null;
    /** What the worker reported after its first error: the first is the cause, the rest is context for it. */
    const later: string[] = [];
    /** After the worker exits its pipes may still hold output: wait for them to end, but not for long. */
    const drained = () => pipesEnded(proc, BUILD_LIMITS.streamWaitMs);
    /** Settle once the worker is gone (or has not left after a few seconds), so callers can clean up its folder. */
    const finish = (outcome: BuildOutcome) => {
      if (done) return;
      done = true;
      for (const t of timers) clearTimeout(t);
      signal?.removeEventListener('abort', calledOff);
      // The streams can still be delivering when the worker reports, so they are read only once the worker has gone.
      const result = (): BuildOutcome =>
        outcome.ok ? outcome : { ...outcome, logs: [...outcome.logs, ...later, ...stdout.read(), ...stderr.read()] };
      let settled = false;
      const settle = (wait: boolean) => {
        if (settled) return;
        settled = true;
        void (wait ? drained() : Promise.resolve()).then(() => {
          resolve({ ...result(), exited: wait });
          // Nothing reads what the pipes still carry once the result is out.
          proc.stdout?.off('data', onOut);
          proc.stderr?.off('data', onErr);
        });
      };
      if (exited) return settle(true);
      const stuck = setTimeout(() => settle(false), BUILD_LIMITS.exitWaitMs);
      onExit.push(() => {
        clearTimeout(stuck);
        settle(true);
      });
      // Not started yet (called off at once): it is ended once it is, as killing it now does nothing and the worker no
      // longer goes by itself when its build is done.
      if (proc.pid === undefined) proc.once('spawn', () => proc.kill());
      try {
        proc.kill();
      } catch {
        /* already gone */
      }
    };
    const onOut = (d: string | Uint8Array) => stdout.write(d);
    const onErr = (d: string | Uint8Array) => stderr.write(d);
    proc.stdout?.on('data', onOut);
    proc.stderr?.on('data', onErr);
    proc.on('message', (m: { type: string; ok?: boolean; error?: string; failure?: BuildErrorInfo; message?: string; logs?: string[] }) => {
      if (done) return;
      // A failed build often explains itself only on its streams (the static build lists links to missing sections there).
      if (m.type === 'built') {
        // An exception the worker reported earlier is the cause when the result only says the build failed.
        const failure =
          !m.ok && reported?.failure
            ? m.failure
              ? { ...m.failure, cause: m.failure.cause ?? reported.failure }
              : reported.failure
            : m.failure;
        finish({ ok: !!m.ok, error: m.error, failure, logs: m.logs ?? [] });
      } else if (m.type === 'error') {
        // The worker hit an error it could not hand back as a result (an uncaught exception, a failed plugin).
        // Give the build a moment in case it still completes, then stop waiting for it.
        const detail = String(m.message ?? '')
          .split('\n')
          .slice(0, 6)
          .join('\n');
        if (reported) later.push(detail);
        else {
          reported = { error: `The build stopped with an error: ${detail}`, failure: m.failure };
          timers.push(setTimeout(() => finish({ ok: false, ...reported!, logs: [] }), BUILD_LIMITS.errorGraceMs));
        }
      }
    });
    proc.on('exit', (code) => {
      exited = true;
      // An error the worker reported just before it went is the cause; the exit code only adds to it.
      finish(
        reported
          ? { ok: false, ...reported, logs: [`Build process exited (${code}).`] }
          : { ok: false, error: `Build process exited (${code}).`, logs: [] }
      );
      for (const fn of onExit.splice(0)) fn();
    });
    timers.push(
      setTimeout(() => finish({ ok: false, error: 'The build took too long and was stopped.', logs: [] }), BUILD_LIMITS.timeoutMs)
    );
    // Called off: the worker is stopped as a build out of time is, and settles once it has gone.
    function calledOff() {
      finish({ ok: false, cancelled: true, error: 'The build was called off.', logs: [] });
    }
    signal?.addEventListener('abort', calledOff, { once: true });
    proc.postMessage({ type: 'build', dir, tools: toolsRun(dir), ...(options.bundlePackages ? { bundlePackages: true } : {}) });
  });
}
