/**
 * The Node.js app a full site is published to, set up and kept as the build needs it over SSH (#3341). Where commands
 * run and CloudLinux's Node.js selector offers a Node.js the build runs on (the host report's *available*, #3336), and
 * the folder the upload names is the app's folder below the home folder as the selector names it, nothing has to be
 * done in cPanel: the first publish makes the folder and creates the app at the target's address (`cloudlinux-selector
 * create`) on the newest Node.js the host offers that the build runs on, starting from the build's startup file, in
 * production; later publishes change what the build needs changed (`set`), and the app is restarted through the
 * selector. Anywhere else the author sets the app up in cPanel (#3339), and the upload restarts it with tmp/restart.txt.
 *
 * Builder never removes an app, nor moves one out of its folder. What it finds decides what it does:
 * - No app in the folder, and none at the address: one is created.
 * - Another app at the address, in another folder: nothing is published, and the author is told what is there.
 * - An app in the folder already as the build needs it: published to, as nothing of it changes.
 * - An app in the folder that the build needs changed (an older Node.js, another startup file or address): changed when
 *   it is this project's (its record in the folder names this project, and holds the file the app starts from), else
 *   only at the author's word, for the app as they were shown it.
 *
 * The selector's answers are read for what they say and never repeated, as they may quote the account's secrets: its
 * success, or a failure in a few words of the app's own. Whatever a command was answered, what the selector lists
 * afterwards is what happened: a create whose answer was lost is found by the next look, never made twice.
 */
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { NODE_SERVER_MIN_VERSION } from '@shared/deploy-target';
import {
  nodeVersionMeets,
  WEB_SERVER_STARTUP_FILE,
  webServerAppAddress,
  type WebServerExistingApp,
  type WebServerNodeVersion
} from '@shared/web-server-app';
import {
  appFolderMissingMessage,
  CommandRefused,
  CommandTimedOut,
  ConnectionLost,
  credentialSecrets,
  ExistingSiteError,
  FolderRefused,
  normalizeFolder,
  parsePublishRecord,
  PUBLISH_RECORD,
  PUBLISH_RECORD_ASIDE,
  PUBLISH_RECORD_TEMP,
  reasonOf,
  WebServerError,
  type RemoteEntry,
  type RemoteFolder,
  type RemoteRun,
  type WebServerTarget
} from './web-server';
import type { WebServerLog } from './web-server-log';
import {
  jsonIn,
  PROBE_TIMEOUTS,
  probeWebServer,
  readSelectorAnswer,
  SELECTOR_CHECK,
  SELECTOR_MAX_BYTES,
  type HostProbe
} from './web-server-probe';

/** What the build needs of the app it is published to: where it is, the address it answers at, the file it starts from and the Node.js it runs on. */
export interface NodeAppWanted {
  /** The app's folder as cPanel names it (Application root), below the home folder. */
  root: string;
  domain: string;
  /** Below the domain, without slashes at either end: '' at its root. */
  path: string;
  startupFile: string;
  /** The oldest Node.js the build runs on. */
  minNode: string;
}

/** What the build this Builder makes needs of an app in `root` that answers at `publicUrl`; null where cPanel can't mount one there. */
export function nodeAppWanted(root: string, publicUrl: string): NodeAppWanted | null {
  const address = webServerAppAddress(publicUrl);
  return address ? { root, ...address, startupFile: WEB_SERVER_STARTUP_FILE, minNode: NODE_SERVER_MIN_VERSION } : null;
}

/**
 * The author's word to change the app in the folder, as a publish carries it: for the app as they were shown it
 * (`NodeAppPlan` `seen`), so an app put there since is asked about again.
 */
export interface NodeAppSetup {
  wanted: NodeAppWanted;
  /** The project publishing (its ID), which its record in the app's folder names. */
  owner: string;
  /** The app the author agreed to publish to, as they were shown it; null without their word. */
  approved: string | null;
  /**
   * Whether the look before the build found Builder sets the app up here. Where it couldn't find out, the upload looks
   * again, and publishes as to an app set up in cPanel (#3339) if it still can't.
   */
  sure: boolean;
}

/**
 * What one publish has done about the app, whichever of its connections did it (#3341): whether it asked the selector
 * to create the app, which it never asks twice, and the app it went on with, as found then, so the app as the
 * publish's own changes leave it is still the one the author's word or this project's record was for.
 */
export interface NodeAppProgress {
  /** The Node.js major the publish asked the selector to create the app on; null before it asks. */
  created: string | null;
  /** The selector refused the create: no app found at the folder afterwards is Builder's, nor is the folder's claim any word for one. */
  refused: boolean;
  going: WebServerExistingApp | null;
  /** What the publish asked the selector to change of `going`, done or not: all it may have become. */
  sent: { version: string | null; startupFile: boolean; address: boolean };
}

export const nodeAppProgress = (): NodeAppProgress => ({
  created: null,
  refused: false,
  going: null,
  sent: { version: null, startupFile: false, address: false }
});

/** Whether `app` is just as Builder creates the app `wanted` names on Node.js `major`. */
const asCreated = (app: WebServerExistingApp, wanted: NodeAppWanted, major: string | null): boolean =>
  major !== null &&
  app.version?.split('.')[0] === major &&
  app.startupFile === wanted.startupFile &&
  app.domain?.toLowerCase() === wanted.domain &&
  app.path === wanted.path &&
  app.mode === 'production';

/** Whether Builder sets up the app at this host itself, and if so what the selector offers and lists there. */
export type NodeAppHost =
  | { managed: true; apps: WebServerExistingApp[]; version: WebServerNodeVersion; homes: string[] }
  /**
   * `why`: what stops it that the author can change, said when the app's folder isn't there; null where cPanel's own
   * setup is the way. `unsure`: what the server can run couldn't be found out this time.
   */
  | { managed: false; why: string | null; unsure?: true };

/** The newest Node.js `versions` offers that a build needing `minNode` runs on, surely; null when none is. */
export function newestUsable(versions: readonly WebServerNodeVersion[], minNode: string): WebServerNodeVersion | null {
  const usable = versions.filter((v) => v.enabled && nodeVersionMeets(v.full ?? v.name, minNode) === true);
  return usable.reduce<WebServerNodeVersion | null>((best, v) => (!best || Number(v.name) > Number(best.name) ? v : best), null);
}

/**
 * Whether the account's shell takes `value` as it is in single quotes, whatever the shell (sh, bash, csh, tcsh, fish):
 * none has a `'` or `!` in it, nor a backslash or control character, which a target's folder and address never hold.
 */
const quotable = (value: string): boolean => !/['!\\\u0000-\u001f\u007f]/.test(value);

/**
 * Whether Builder sets up the app in `folder` itself (#3341), from what the probe found on the upload's own connection:
 * the selector offers a Node.js the build runs on, its apps could be read, and `folder` is the app's folder below the
 * home folder, as the selector takes `--app-root`. A folder named below where a session starts is so only when the
 * session starts in the home folder; one named absolutely, when it is the home folder (as either name of it) and the
 * app's folder below it.
 */
export function nodeAppHost(probe: HostProbe, folder: string, wanted: NodeAppWanted): NodeAppHost {
  const { facts, status } = probe.report;
  if (status !== 'available' || !facts.apps || !facts.versions || !facts.home)
    return { managed: false, why: null, ...(status === 'unknown' && probe.report.reason === 'unsettled' ? { unsure: true as const } : {}) };
  const homes = [...new Set([facts.home, probe.homeReal].filter((h): h is string => !!h))];
  const at = normalizeFolder(folder);
  const placed = at.startsWith('/')
    ? homes.some((home) => at === `${home === '/' ? '' : home}/${wanted.root}`)
    : at === wanted.root && probe.homeReal !== null && probe.startReal === probe.homeReal;
  if (!placed) return { managed: false, why: null };
  if (!quotable(wanted.root) || !quotable(wanted.path))
    return {
      managed: false,
      why: `SiteOrigin Builder can’t set up an app over SSH when its folder or address has a ' or ! in it. Rename the folder, or set up the app in cPanel’s Setup Node.js App first.`
    };
  const version = newestUsable(facts.versions, wanted.minNode);
  return version ? { managed: true, apps: facts.apps, version, homes } : { managed: false, why: null };
}

/** What a publish changes of an app already in the folder: its Node.js version first, its startup file and address once the files are in place. */
export interface NodeAppChanges {
  /** The version to run on, as the selector takes it (its major). */
  version: string | null;
  startupFile: string | null;
  address: { domain: string; path: string } | null;
}

/**
 * What a publish does about the app: create one (on `version`), go on with the one in the folder (changing `changes`,
 * when there are any), or nothing, saying why. `seen` names the app as it was found, which the author's word is for.
 */
export type NodeAppPlan =
  | { do: 'create'; version: string }
  | { do: 'keep'; app: WebServerExistingApp; changes: NodeAppChanges | null; seen: string }
  | { do: 'refuse'; message: string };

/** An app's address as the author reads it: its domain and the path below it. */
const addressOf = (a: { domain: string | null; path: string | null }): string => `${a.domain ?? 'no domain'}${a.path ? `/${a.path}` : ''}`;

/** What the selector says an app is, in plain words, leaving out what it doesn't say. */
function appSaid(app: WebServerExistingApp): string {
  const parts = [
    app.version && `Node.js ${app.version}`,
    app.startupFile && `starting from ${app.startupFile}`,
    app.domain && `at ${addressOf(app)}`,
    app.mode
  ];
  return parts.filter(Boolean).join(', ') || 'with settings the server doesn’t say';
}

/** What `changes` change, in plain words. */
function changesSaid(changes: NodeAppChanges): string {
  const parts = [
    changes.version && `Node.js ${changes.version}`,
    changes.startupFile && `starting from ${changes.startupFile}`,
    changes.address && `at ${addressOf(changes.address)}`
  ];
  return parts.filter(Boolean).join(', ');
}

/** The author's word is asked for the app in the folder, as found, before the publish changes it. */
export const appChangeMessage = (app: WebServerExistingApp, changes: NodeAppChanges | null): string =>
  `The folder ${app.root} on the server is already an app in cPanel’s Setup Node.js App (${appSaid(app)}), so nothing was published. Replace it to publish there: SiteOrigin Builder ${changes ? `changes the app to ${changesSaid(changes)}, ` : ''}publishes the site into it and restarts it, and backs up the files it replaces first.`;

/** What the author is told of another app at the address: Builder never takes it over. */
const addressTakenMessage = (wanted: NodeAppWanted, other: WebServerExistingApp): string =>
  `${addressOf(wanted)} is already the address of another app on the server, in the folder ${other.root} (${appSaid(other)}), so nothing was published. Choose another address, set the App folder to ${other.root} to publish to that app instead (SiteOrigin Builder asks before changing it), or remove that app in cPanel’s Setup Node.js App first.`;

/** `app` as it was found, for the author's word to name. */
const seenOf = (app: WebServerExistingApp): string =>
  JSON.stringify([app.root, app.domain, app.path, app.version, app.startupFile, app.mode]);

/** Whether `now` is the app a publish went on with as its own changes leave it: the same folder and mode, each setting as it was or as the publish asked. */
const carried = ({ going, sent }: NodeAppProgress, now: WebServerExistingApp, wanted: NodeAppWanted): boolean =>
  !!going &&
  now.root === going.root &&
  now.mode === going.mode &&
  (now.version === going.version ||
    (sent.version !== null &&
      now.version !== null &&
      now.version.split('.')[0] === sent.version &&
      nodeVersionMeets(now.version, wanted.minNode) === true)) &&
  (now.startupFile === going.startupFile || (sent.startupFile && now.startupFile === wanted.startupFile)) &&
  ((now.domain === going.domain && now.path === going.path) ||
    (sent.address && now.domain?.toLowerCase() === wanted.domain && now.path === wanted.path));

/** What a publish to `wanted` does about the apps `host` lists. */
export function planNodeApp(host: Extract<NodeAppHost, { managed: true }>, wanted: NodeAppWanted): NodeAppPlan {
  const mine = (a: WebServerExistingApp) => a.domain?.toLowerCase() === wanted.domain && a.path === wanted.path;
  const other = host.apps.find((a) => a.root !== wanted.root && mine(a));
  if (other) return { do: 'refuse', message: addressTakenMessage(wanted, other) };
  const app = host.apps.find((a) => a.root === wanted.root);
  if (!app) return { do: 'create', version: host.version.name };
  const changes: NodeAppChanges = {
    // A version the selector doesn't say, or one that may be older than the build needs, is changed for one it surely runs on.
    version: app.version !== null && nodeVersionMeets(app.version, wanted.minNode) === true ? null : host.version.name,
    startupFile: app.startupFile === wanted.startupFile ? null : wanted.startupFile,
    address: mine(app) ? null : { domain: wanted.domain, path: wanted.path }
  };
  return { do: 'keep', app, changes: changes.version || changes.startupFile || changes.address ? changes : null, seen: seenOf(app) };
}

/** How long a create, a change or a restart may take: the selector may install the app's packages and wait for it to answer. */
export const SELECTOR_CHANGE_TIMEOUT = 120_000;
/** The most of a create's, change's or restart's answer read: a line of JSON, after anything a login script prints. */
const REPLY_MAX_BYTES = 64 * 1024;

/**
 * The selector's command line for `action` on the app in `root`, as the account's shell runs it: every value of the
 * app's own a single word in single quotes (quotable), each flag `--name=value` so a value starting with `-` is never
 * taken for a flag. No shell syntax, so the account's own shell runs it as it is, whichever it is.
 */
export function selectorCommand(
  action: 'create' | 'set' | 'restart',
  root: string,
  flags: readonly (readonly [string, string])[] = []
): string {
  const values = [root, ...flags.map(([, v]) => v)];
  if (!values.every(quotable)) throw new Error('a value the shell can’t be given as it is');
  return [
    'cloudlinux-selector',
    action,
    '--json',
    '--interpreter',
    'nodejs',
    `--app-root='${root}'`,
    ...flags.map(([flag, value]) => `--${flag}='${value}'`)
  ].join(' ');
}

/** The create of the app `wanted` names, on Node.js `version`, in production. */
export const createCommand = (wanted: NodeAppWanted, version: string): string =>
  selectorCommand('create', wanted.root, [
    ['domain', wanted.domain],
    ['app-uri', wanted.path],
    ['version', version],
    ['app-mode', 'production'],
    ['startup-file', wanted.startupFile]
  ]);

/** The change of the app in `root` to `changes`. */
export const setCommand = (root: string, changes: NodeAppChanges): string =>
  selectorCommand('set', root, [
    ...(changes.version ? [['new-version', changes.version] as const] : []),
    ...(changes.startupFile ? [['startup-file', changes.startupFile] as const] : []),
    ...(changes.address ? [['new-domain', changes.address.domain] as const, ['new-app-uri', changes.address.path] as const] : [])
  ]);

export const restartCommand = (root: string): string => selectorCommand('restart', root);

/**
 * What a create, change or restart was answered: done only where the selector says so, else why in a few words of
 * Builder's own. `sure`: it ended with a failing exit status, so what the selector lists afterwards is what it left; not
 * sure (no answer in time, one cut short), it may still be at work.
 */
export type SelectorReply = { ok: true } | { ok: false; why: string; sure: boolean };

/** Failures the selector words in ways that say what to do, as a few words of the app's own: its words themselves are never repeated. */
const KNOWN_FAILURES: readonly [RegExp, string][] = [
  [/permission denied/i, 'permission denied'],
  [/\bdomain\b[^\n]{0,80}\b(?:not|isn['’]t)\b[^\n]{0,40}\b(?:own|belong|found|exist|valid)/i, 'the domain isn’t one of this account’s'],
  [/\balready\b[^\n]{0,40}\b(?:exists?|in use|used|taken|registered)\b/i, 'something already has that folder or address'],
  [
    /\b(?:version|interpreter)\b[^\n]{0,80}\b(?:not (?:installed|enabled|available|supported)|disabled)\b/i,
    'that Node.js version can’t be used'
  ]
];

/** What the selector answered a create, change or restart (`--json`): `success` with exit status 0, else a failure. */
export function readSelectorReply(run: RemoteRun): SelectorReply {
  if (run.truncated) return { ok: false, why: 'its answer was too long to read', sure: false };
  const json = jsonIn(run.stdout);
  const result = typeof json?.result === 'string' ? json.result : null;
  if (result === 'success' && run.code === 0) return { ok: true };
  const sure = run.code !== null && run.code !== 0;
  const status = `exit status ${run.code ?? 'unknown'}`;
  if (result === null) return { ok: false, why: run.code === 0 ? 'its answer wasn’t one it gives' : `it stopped with ${status}`, sure };
  const known = KNOWN_FAILURES.find(([re]) => re.test(result))?.[1];
  return { ok: false, why: `it answered with an error${known ? `: ${known}` : ''} (${status})`, sure };
}

/** Why a command gave no answer, in a few words of Builder's own. */
const unanswered = (e: unknown): string =>
  e instanceof CommandTimedOut ? 'no answer in time' : e instanceof CommandRefused ? 'the server refused to run it' : 'it failed';

/** Run `command` (one of the selector's), saying it and how it went in the log. A lost connection throws; any other failure is a reply. */
export async function runChange(
  remote: RemoteFolder,
  command: string,
  what: string,
  log: WebServerLog | undefined,
  timeoutMs: number
): Promise<SelectorReply> {
  const said = log?.stage(`Node.js selector: ${what}`, command);
  try {
    const reply = readSelectorReply(await remote.run!(command, { timeoutMs, maxBytes: REPLY_MAX_BYTES }));
    said?.(reply.ok ? 'success' : `not done: ${reply.why}`);
    return reply;
  } catch (e) {
    if (e instanceof ConnectionLost) throw e;
    const why = unanswered(e);
    said?.(`not done: ${why}`);
    // Refused, it never ran; with no answer in time, it may still be at work.
    return { ok: false, why, sure: e instanceof CommandRefused };
  }
}

/** The account's apps as the selector lists them now; null when it can't say. A lost connection throws. */
async function appsNow(
  remote: RemoteFolder,
  target: Pick<WebServerTarget, 'username'>,
  homes: readonly string[],
  log: WebServerLog | undefined,
  timeoutMs: number
): Promise<WebServerExistingApp[] | null> {
  const said = log?.stage('ask the Node.js selector what it has now', SELECTOR_CHECK);
  try {
    const answer = readSelectorAnswer(await remote.run!(SELECTOR_CHECK, { timeoutMs, maxBytes: SELECTOR_MAX_BYTES }), {
      username: target.username,
      homes
    });
    const apps = answer.selector === 'on' ? answer.apps : null;
    said?.(apps ? `${apps.length} apps` : `not read${answer.unread ? `: ${answer.unread}` : ''}`);
    return apps;
  } catch (e) {
    if (e instanceof ConnectionLost) throw e;
    said?.(`not read: ${unanswered(e)}`);
    return null;
  }
}

/**
 * Make the app's folder where it isn't there yet, a part at a time from the home folder (or where the session starts),
 * as cPanel makes it: what it holds, or null when it was made now. An app's folder the server refuses this account, or
 * one it won't make, stops the publish before the selector is asked anything.
 */
async function makeAppFolder(
  remote: RemoteFolder,
  target: WebServerTarget,
  root: string,
  log: WebServerLog | undefined
): Promise<Map<string, RemoteEntry> | null> {
  const at = normalizeFolder(target.folder);
  // The part of the folder's path above the app's folder: the home folder, or nothing where it is named below where a session starts.
  const base = at === root ? '' : at.slice(0, -root.length - 1);
  const parts = root.split('/');
  let path = base;
  for (const [i, part] of parts.entries()) {
    path = path ? posix.join(path, part) : part;
    const last = i === parts.length - 1;
    // A folder above the app's that the server won't list is there (it may still let the account through).
    const listing = await remote.list(path).catch((e: unknown) => {
      if (!(e instanceof FolderRefused)) return Promise.reject(e);
      if (last) throw new WebServerError('not-found', appFolderMissingMessage(at), 'folder');
      return new Map<string, RemoteEntry>();
    });
    if (listing) {
      if (last) return listing;
      continue;
    }
    const made = log?.stage('make the app’s folder', path);
    await remote.mkdir(path).catch((e: unknown) => {
      if (e instanceof ConnectionLost) return Promise.reject(e);
      throw new WebServerError(
        'failed',
        `SiteOrigin Builder couldn’t make the app’s folder ${path} on the server (${reasonOf(e, credentialSecrets(target))}), so nothing was published. Check the folder it goes in takes new folders, or set up the app in cPanel’s Setup Node.js App first.`,
        'app'
      );
    });
    made?.();
  }
  return null;
}

/** A record's name in the app's folder. */
const recordNamed = (folder: string, name: string): string =>
  normalizeFolder(folder) === '.' ? name : posix.join(normalizeFolder(folder), name);

type PublishRecord = Exclude<ReturnType<typeof parsePublishRecord>, string>;

/**
 * The record in the app's folder as the upload takes it: the one in place, else (none in place) the one under its
 * temporary name or moved aside by an upload that stopped between the two. 'unreadable' for one in place that doesn't
 * read, which stops the upload; null for none.
 */
async function recordFound(remote: RemoteFolder, folder: string): Promise<{ record: PublishRecord; name: string } | 'unreadable' | null> {
  const listing = await remote
    .list(normalizeFolder(folder))
    .catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null));
  if (!listing) return null;
  for (const name of [PUBLISH_RECORD, PUBLISH_RECORD_TEMP, PUBLISH_RECORD_ASIDE]) {
    const entry = listing.get(name);
    if (!entry) continue;
    // One in place that isn't a plain file stops the upload, as one that doesn't read does.
    if (entry.type !== 'file') {
      if (name === PUBLISH_RECORD) return 'unreadable';
      continue;
    }
    const bytes = await remote
      .read(recordNamed(folder, name))
      .catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null));
    const record = bytes ? parsePublishRecord(bytes) : null;
    if (record && typeof record !== 'string') return { record, name };
    if (name === PUBLISH_RECORD) return 'unreadable';
  }
  return null;
}

/** Whether `found` is this project's claim of the folder for a create: its app's record, in place, naming no files. */
const ownClaim = (found: Awaited<ReturnType<typeof recordFound>>, owner: string): boolean =>
  !!found &&
  found !== 'unreadable' &&
  found.name === PUBLISH_RECORD &&
  found.record.owner === owner &&
  found.record.app === true &&
  Object.keys(found.record.files).length === 0 &&
  !found.record.pending;

/** Whether this project's records show the selector keeps the app in the folder for it: then it is never published as cPanel's own setup. */
async function keptForProject(remote: RemoteFolder, folder: string, owner: string): Promise<boolean> {
  const found = await recordFound(remote, folder);
  return !!found && (found === 'unreadable' || (found.record.owner === owner && found.record.app === true));
}

/**
 * Claim the app's folder for this project before the create, where it holds nothing (or only a claim's write cut
 * short): a record of its app naming no files shows a later publish that the app found
 * there is the one Builder asked for, though the create's answer was lost. Written under the record's temporary name
 * and renamed into place, as the upload writes it, so a write cut short is never taken for it.
 */
async function claimFolder(
  remote: RemoteFolder,
  folder: string,
  owner: string,
  listing: Map<string, RemoteEntry> | null,
  log: WebServerLog | undefined
): Promise<void> {
  const names = [...(listing?.keys() ?? [])];
  if (!names.every((n) => n === PUBLISH_RECORD_TEMP)) return;
  // Only a plain file under the temporary name that doesn't read as a record: a claim's write cut short, nobody's upload.
  if (names.length) {
    if (listing!.get(PUBLISH_RECORD_TEMP)!.type !== 'file') return;
    const bytes = await remote
      .read(recordNamed(folder, PUBLISH_RECORD_TEMP))
      .catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null));
    if (!bytes || typeof parsePublishRecord(bytes) !== 'string') return;
  }
  const said = log?.stage('write record', 'the app’s folder claimed for this project before the app is created');
  await remote.write(recordNamed(folder, PUBLISH_RECORD_TEMP), Buffer.from(JSON.stringify({ version: 1, owner, app: true, files: {} })));
  await remote.rename(recordNamed(folder, PUBLISH_RECORD_TEMP), recordNamed(folder, PUBLISH_RECORD));
  said?.();
}

/** Take back this project's claim of a folder whose app the selector refused to create: an app set up there since isn't Builder's. */
async function unclaimFolder(remote: RemoteFolder, folder: string, owner: string, log: WebServerLog | undefined): Promise<void> {
  if (!ownClaim(await recordFound(remote, folder), owner)) return;
  const said = log?.stage('delete record', 'the app wasn’t created, so the folder isn’t claimed for this project');
  await remote.remove(recordNamed(folder, PUBLISH_RECORD)).then(
    () => said?.(),
    (e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : said?.('not deleted'))
  );
}

/**
 * Whether this project's record in the app's folder shows the app is its own: written by a publish of this project's
 * app through the selector, with the app starting from the very file (by its contents) that publish put there; or,
 * where claims count, the folder claimed for a create and the app just as Builder creates it, on Node.js `major` (the
 * newest the host offers that the build runs on). The record is read as the upload reads it (recordFound).
 */
export async function ownApp(
  remote: RemoteFolder,
  folder: string,
  owner: string,
  app: WebServerExistingApp,
  wanted: NodeAppWanted,
  opts: { major: string | null; claims: boolean }
): Promise<boolean> {
  if (app.startupFile === null) return false;
  const found = await recordFound(remote, folder);
  if (!found || found === 'unreadable' || found.record.owner !== owner || found.record.app !== true) return false;
  const entry = found.record.files[app.startupFile];
  if (entry) {
    const bytes = await remote
      .read(recordNamed(folder, app.startupFile))
      .catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null));
    return !!bytes && bytes.length === entry.size && createHash('sha256').update(bytes).digest('hex') === entry.sha256;
  }
  return opts.claims && ownClaim(found, owner) && asCreated(app, wanted, opts.major);
}

/** The app set up for the upload: the changes left to make once its files are in place. */
export interface NodeAppReady {
  root: string;
  after: NodeAppChanges | null;
  /** The home folder, by each name it has, as the selector's list of apps is read. */
  homes: string[];
  /** The file the app starts from until the selector starts it from the build's own: the upload leaves it in place. */
  hold: string | null;
}

/**
 * Before the upload, on its own connection (#3341): find out again what the server has, and create the app or change
 * its Node.js version as the build needs. An app already in the folder is published to only as this publish's own (the
 * one it created, or went on with before a connection dropped), at the author's word for it as they were shown it
 * (ExistingSiteError carries it), or as this project's by its record. Throws WebServerError (step `app`) for what stops
 * the publish before anything is uploaded, and ConnectionLost for a connection to make again: the next attempt looks
 * again first, and `progress` keeps what was done, so nothing is done twice. Null where the look before the build
 * couldn't find out whether Builder sets the app up, and this one can't either: published as cPanel's own setup.
 */
export async function prepareNodeApp(
  remote: RemoteFolder,
  target: WebServerTarget,
  setup: NodeAppSetup,
  progress: NodeAppProgress,
  log?: WebServerLog,
  timeouts: Partial<typeof PROBE_TIMEOUTS> & { change?: number } = {}
): Promise<NodeAppReady | null> {
  const { wanted } = setup;
  const changeMs = timeouts.change ?? SELECTOR_CHANGE_TIMEOUT;
  const probe = await probeWebServer(remote, target, { log, timeouts, lost: 'throw' });
  let host = nodeAppHost(probe, target.folder, wanted);
  if (!host.managed) {
    // Where it couldn't be found out before the build either, cPanel's own setup: never for an app the selector already keeps for this project.
    if (!setup.sure && progress.created === null && !progress.going && !(await keptForProject(remote, target.folder, setup.owner)))
      return null;
    const why = host.why ?? notManaged(probe);
    throw new WebServerError(
      'failed',
      `SiteOrigin Builder couldn’t set up the app this time: ${why} So nothing was published. Publish again.`,
      'app'
    );
  }
  for (;;) {
    const plan = planNodeApp(host, wanted);
    if (plan.do === 'refuse') throw new WebServerError('invalid', plan.message, 'app');
    if (plan.do === 'create') {
      // Asked for once in a publish: one the selector still doesn't list, on this connection or the next, is looked for again by the next publish.
      if (progress.created) throw new WebServerError('failed', createUnconfirmed, 'app');
      await claimFolder(remote, target.folder, setup.owner, await makeAppFolder(remote, target, wanted.root, log), log);
      progress.created = plan.version;
      const reply = await runChange(remote, createCommand(wanted, plan.version), 'create the app', log, changeMs);
      if (reply.ok) return { root: wanted.root, after: null, homes: host.homes, hold: null };
      if (reply.sure) {
        // Refused: whatever the selector lists there now isn't the app Builder asked for, nor is the folder's claim any word for one.
        progress.refused = true;
        await unclaimFolder(remote, target.folder, setup.owner, log);
        throw new WebServerError('failed', createFailed(reply.why), 'app');
      }
      // With no answer, the app listed there now may be the one asked for: gone on with only as created.
      const apps = await appsNow(remote, target, host.homes, log, timeouts.selector ?? PROBE_TIMEOUTS.selector);
      if (!apps?.some((a) => a.root === wanted.root)) throw new WebServerError('failed', createUnconfirmed, 'app');
      host = { ...host, apps };
      continue;
    }
    const { app, changes } = plan;
    const made = progress.created !== null && !progress.refused && asCreated(app, wanted, progress.created);
    const ours =
      made ||
      carried(progress, app, wanted) ||
      setup.approved === plan.seen ||
      (await ownApp(remote, target.folder, setup.owner, app, wanted, { major: host.version.name, claims: !progress.refused }));
    if (!ours) throw new ExistingSiteError(appChangeMessage(app, changes), [app.root], plan.seen);
    progress.going ??= app;
    // An app whose folder has gone has it made again, as cPanel would: nothing of anyone's is in it.
    await makeAppFolder(remote, target, wanted.root, log);
    if (!changes) return { root: wanted.root, after: null, homes: host.homes, hold: null };
    if (changes.version) {
      const version = { version: changes.version, startupFile: null, address: null };
      progress.sent.version = changes.version;
      const reply = await runChange(
        remote,
        setCommand(wanted.root, version),
        `change the app to Node.js ${changes.version}`,
        log,
        changeMs
      );
      if (!reply.ok) {
        const now = (await appsNow(remote, target, host.homes, log, timeouts.selector ?? PROBE_TIMEOUTS.selector))?.find(
          (a) => a.root === wanted.root
        );
        // Changed all the same (its answer was lost): the app gone on with, on the version asked for and otherwise as it was. Else nothing has been uploaded yet.
        if (!now || now.version === app.version || !carried(progress, now, wanted))
          throw new WebServerError(
            'failed',
            `The server’s Node.js selector couldn’t change the app to Node.js ${changes.version} (${reply.why}), so nothing was published. Publish again, or change the app’s Node.js version in cPanel’s Setup Node.js App.`,
            'app'
          );
      }
    }
    return {
      root: wanted.root,
      after: changes.startupFile || changes.address ? { ...changes, version: null } : null,
      homes: host.homes,
      hold: changes.startupFile && app.startupFile ? app.startupFile : null
    };
  }
}

/** What the author is told when the selector didn't say whether it created the app, and doesn't list it. */
const createUnconfirmed =
  'SiteOrigin Builder asked the server’s Node.js selector to set up the app, but had no answer it could read, so nothing was published. Publish again: SiteOrigin Builder looks for the app first, and goes on with it if it was set up.';

/** What the author is told when the selector refused to create the app. */
const createFailed = (why: string) =>
  `The server’s Node.js selector couldn’t set up the app (${why}), so nothing was published. Check the app’s folder and address, or set up the app in cPanel’s Setup Node.js App first.`;

/** Why the server can't be asked to set up the app now, though it could when the publish began. */
function notManaged({ report }: HostProbe): string {
  if (report.facts.commands !== true) return 'the server didn’t run its commands.';
  if (report.status === 'unavailable') return 'its Node.js selector no longer offers a Node.js the build runs on.';
  if (report.facts.selector !== 'on' || !report.facts.apps) return 'its Node.js selector gave no answer it could read.';
  return 'the app’s folder isn’t where the connection starts in the home folder.';
}

/**
 * Once the files are in place (#3341): change the app's startup file and address as the build needs, then restart it
 * through the selector. A change that fails throws WebServerError at step `restart`, the new version being on the
 * server; a restart that fails throws an Error saying why, which the upload says as a restart it couldn't ask for.
 */
export async function finishNodeApp(
  remote: RemoteFolder,
  target: WebServerTarget,
  ready: NodeAppReady,
  progress: NodeAppProgress,
  log?: WebServerLog,
  timeouts: { change?: number; selector?: number } = {}
): Promise<void> {
  const changeMs = timeouts.change ?? SELECTOR_CHANGE_TIMEOUT;
  if (ready.after) {
    progress.sent.startupFile ||= !!ready.after.startupFile;
    progress.sent.address ||= !!ready.after.address;
    const reply = await runChange(
      remote,
      setCommand(ready.root, ready.after),
      `change the app to ${changesSaid(ready.after)}`,
      log,
      changeMs
    );
    if (!reply.ok) {
      const now = (await appsNow(remote, target, ready.homes, log, timeouts.selector ?? PROBE_TIMEOUTS.selector))?.find(
        (a) => a.root === ready.root
      );
      const landed =
        !!now &&
        (!ready.after.startupFile || now.startupFile === ready.after.startupFile) &&
        (!ready.after.address || (now.domain?.toLowerCase() === ready.after.address.domain && now.path === ready.after.address.path));
      if (!landed)
        throw new WebServerError(
          'failed',
          `The new version is on the server, but the server’s Node.js selector couldn’t change the app to ${changesSaid(ready.after)} (${reply.why}), so it may still be running the old one. Publish again, or change the app in cPanel’s Setup Node.js App.`,
          'restart',
          undefined,
          { live: true }
        );
    }
  }
  const reply = await runChange(remote, restartCommand(ready.root), 'restart the app', log, changeMs);
  if (!reply.ok) throw new Error(`the server’s Node.js selector: ${reply.why}`);
}
