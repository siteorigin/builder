/**
 * Uploading a built static website to a folder on the author's own web server (#2658), over SFTP or explicit FTPS:
 * never plain FTP, which sends the password unencrypted. Each protocol's connection lives in its own module
 * (web-server-sftp.ts, web-server-ftps.ts) behind the small RemoteFolder contract below; this module decides what to
 * send and in what order.
 *
 * Builder keeps a record in the target folder (PUBLISH_RECORD): each path it put there, with its digest and size. A
 * publish sends only the files whose bytes the record says differ, or that are missing or of another size at the
 * server, and afterwards deletes only paths the record lists that the new build no longer has, so a file Builder did
 * not upload (`.well-known`, `cgi-bin`, another app's) is never touched.
 *
 * Every file is first written beside its place under a temporary name, then renamed into place, so a visitor never
 * gets a half-written page. The record is written ahead of each phase, so a connection that drops at any point leaves
 * the folder in a state the next attempt can read: which temporary files are complete and can be renamed into place
 * without being sent again, which renames landed (their files become Builder's), and which temporary files are left
 * over to remove. Nothing Builder wrote is ever forgotten, so it can always be deleted later.
 */
import { createHash, randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import { HOSTING_CANCELLED, type HostingErrorCode } from '@shared/hosting';
import {
  NODE_APP_RELEASE_FILE,
  NODE_APP_RESTART_FILE,
  NODE_SERVER_RESERVED,
  WEB_SERVER_STARTUP_FILE,
  type WebServerHostReport
} from '@shared/web-server-app';
import { HostingError, type DeployFile } from './provider';
import { newReleaseKey, readReleaseFile, releaseFileText, type AppRelease } from './web-server-release';
import type { WebServerLog } from './web-server-log';
import {
  finishNodeApp,
  nodeAppHost,
  nodeAppProgress,
  planNodeApp,
  prepareNodeApp,
  appChangeMessage,
  ownApp,
  type NodeAppSetup,
  type NodeAppWanted
} from './web-server-node-app';
import { hostReportText, logHostReport, probeWebServer, type HostCheck, type HostProbe, type PROBE_TIMEOUTS } from './web-server-probe';

/**
 * The step an upload was at when it failed, named in its error: `app`, a Node.js app set up or changed through the
 * server's Node.js selector before its files go up (#3341); `restart`, a Node.js app's, once its files are in place (#3339).
 */
export type WebServerStep = 'connect' | 'authenticate' | 'folder' | 'app' | 'upload' | 'restart';

export type WebServerProtocol = 'sftp' | 'ftps';

/** The web server and folder a site is uploaded to, and how to sign in. */
export interface WebServerTarget {
  protocol: WebServerProtocol;
  host: string;
  /** 22 for SFTP and 21 for FTPS when not given. */
  port?: number;
  username: string;
  password?: string;
  /** SFTP only: a private key (OpenSSH or PEM) to sign in with, in place of or as well as the password. */
  privateKey?: string;
  passphrase?: string;
  /** The folder the site is served from, relative to the account's home folder or absolute. */
  folder: string;
  /**
   * The fingerprint (`SHA256:...`) of the server's identity the author accepted: for SFTP its host key, which must
   * always match it; for FTPS a certificate that does not verify, which is then accepted for this server and no other.
   */
  trustedFingerprint?: string;
}

/** The server's identity, when it needs the author's word before anything is sent to it. */
export interface WebServerIdentity {
  kind: 'host-key' | 'certificate';
  /** `SHA256:` and the base64 digest of its key (SFTP) or its certificate (FTPS), as OpenSSH prints a host key's. */
  fingerprint: string;
  /** The server shows a different identity from the one the author accepted. */
  changed: boolean;
  /** Why a certificate failed to verify (Node's code for it), for the author to judge. */
  reason?: string;
}

export class WebServerError extends HostingError {
  /** What Test and connect found of the server before it stopped, to copy beside the error (#4241). */
  readonly hostReport?: WebServerHostReport;
  constructor(
    code: HostingErrorCode,
    message: string,
    readonly step: WebServerStep,
    /** Set with the code `untrusted-server`: what to show the author to accept. */
    readonly identity?: WebServerIdentity,
    /** `live`: the files went into place before it failed (HostingError.live). */
    opts: { live?: boolean; hostReport?: WebServerHostReport } = {}
  ) {
    super(code, message, opts);
    this.hostReport = opts.hostReport;
    this.name = 'WebServerError';
  }
}

/**
 * A Node.js app's folder that isn't there, on a server Test and connect found runs no Node.js apps (#3343): the reason
 * there is no app. `host` is what was found, with the host report.
 */
export class NodeAppsUnavailableError extends WebServerError {
  constructor(readonly host: WebServerHostReport & { status: 'unavailable' }) {
    super('unsupported-target', 'The server runs no Node.js apps.', 'folder');
    this.name = 'NodeAppsUnavailableError';
  }
}

/**
 * The folder already holds a website Builder didn't put there (#2659), found before the first upload to it: `found`
 * names what showed it. Nothing was changed.
 */
export class ExistingSiteError extends WebServerError {
  constructor(
    message: string,
    readonly found: string[],
    /** The Node.js app in the folder as it was found, when what the author is asked is to change it (#3341): their word is for it alone. */
    readonly app?: string
  ) {
    super('existing-site', message, 'folder');
    this.name = 'ExistingSiteError';
  }
}

/**
 * The target folder isn't on the server and the folder it would be in is (#3293): Test and connect can make it, at the
 * author's word. Nothing was changed.
 */
export class MissingFolderError extends WebServerError {
  constructor(message: string) {
    super('not-found', message, 'folder');
    this.name = 'MissingFolderError';
  }
}

/** A connection that dropped (or was closed under the upload): the next attempt picks up from what is there. */
export class ConnectionLost extends Error {
  /** The step the upload was at, once known. */
  step?: WebServerStep;
  /** The server's reply that ended it, when it gave one (FTP's 425, say), for the log. */
  code?: number;
}

/**
 * A folder the server refused to list for this account (SFTP's permission denied), with the server's reply as its
 * message. FTPS says the same of a folder it won't list as of one that isn't there (RemoteFolder.list's null). Where
 * the folder is a Node.js app's (#3339), either is a folder the connection can't open (appFolderMissingMessage).
 */
export class FolderRefused extends Error {
  /** The server's status code. */
  code?: number;
}

/** The server would not run a command (#3336): it refused the request, as an SFTP-only account or a server with no shell does. */
export class CommandRefused extends Error {}

/** A command run on the server gave no answer in time (#3336): it was stopped. */
export class CommandTimedOut extends Error {}

/** What a command run on the server came to. */
export interface RemoteRun {
  /** Its exit status; null when the server said none (it was stopped, or the server doesn't send one). */
  code: number | null;
  stdout: string;
  stderr: string;
  /** More came than was kept (`maxBytes` of each), and the command was stopped. */
  truncated: boolean;
}

/** An entry of a folder on the server. */
export interface RemoteEntry {
  type: 'file' | 'dir' | 'other';
  size: number;
}

/**
 * A signed-in connection to the server, as each protocol's module gives it. Paths are the server's, below the target
 * folder (`posix.join(folder, path)`). Any method throws ConnectionLost once the connection is gone.
 */
export interface RemoteFolder {
  /**
   * How many requests the connection takes under way at once (#3290): the upload sends, renames, reads and deletes that
   * many files together, so a far server's round trip is waited on once for the lot rather than once for each. 1 when
   * not given: every request then waits for the one before it.
   */
  readonly parallel?: number;
  /** The entries of folder `dir` by name, or null when there is no such folder. */
  list(dir: string): Promise<Map<string, RemoteEntry> | null>;
  /** The file's bytes, or null when there is no such file. */
  read(path: string): Promise<Buffer | null>;
  /** Write `bytes` as the file at `path`, in place of any file there. */
  write(path: string, bytes: Buffer): Promise<void>;
  /** Add `bytes` to the end of the file at `path`, which is `offset` bytes long. */
  append(path: string, bytes: Buffer, offset: number): Promise<void>;
  /** Make folder `path`, whose parent exists. */
  mkdir(path: string): Promise<void>;
  /** Rename file `from` to `to`, replacing a file at `to` where the server can do so in one step; else it refuses. */
  rename(from: string, to: string): Promise<void>;
  /** Delete file `path`. */
  remove(path: string): Promise<void>;
  /**
   * Run `command` in the account's shell (#3336), with nothing sent to it: SFTP alone, as an SSH session can. Rejects
   * with CommandRefused when the server won't run it, CommandTimedOut after `timeoutMs`, and ConnectionLost once the
   * connection is gone. Absent where commands can't be run at all (FTPS).
   */
  run?(command: string, opts: { timeoutMs: number; maxBytes: number }): Promise<RemoteRun>;
  /** The absolute path the server takes `path` to be, links followed (#3336): SFTP alone. */
  realpath?(path: string): Promise<string>;
  /** The server software as it named itself on connecting (an SSH server's version, an FTP server's welcome), when it did. */
  readonly software?: string;
  /** Close the connection, whatever is under way. */
  close(): void;
}

/** Opens a signed-in connection, or throws WebServerError at the `connect` or `authenticate` step. What happens on the way goes to `log`. */
export type WebServerConnector = (target: WebServerTarget, signal: AbortSignal, log?: WebServerLog) => Promise<RemoteFolder>;

/** A connection whose requests, and whatever stops it being made, are in the log. */
async function openRemote(
  connect: WebServerConnector,
  target: WebServerTarget,
  signal: AbortSignal,
  log: WebServerLog | undefined
): Promise<RemoteFolder> {
  try {
    const remote = await connect(target, signal, log);
    return log?.watch(remote) ?? remote;
  } catch (e) {
    log?.stopped(e);
    throw e;
  }
}

export interface WebServerProgress {
  step: WebServerStep;
  /** Files sent (or found already in place) of those to send. */
  done: number;
  total: number;
}

export interface WebServerUploadRequest {
  target: WebServerTarget;
  files: readonly DeployFile[];
  /** Called off by the author or the project closing: the connection closes at once. */
  signal: AbortSignal;
  onProgress?(progress: WebServerProgress): void;
  log?: WebServerLog;
  /** How many times a dropped connection is opened again within this upload; 1 when not given. */
  reconnects?: number;
  /**
   * What the upload does about files in the folder Builder didn't put there (#2659). Before the first upload to a
   * folder that holds a website (existingSiteFound), it stops with ExistingSiteError unless `replace` says the author
   * confirmed replacing it. On any upload, the files it would replace that Builder didn't put there (and the folder's
   * own `.htaccess`) are handed to `backup` first, before anything is changed; a backup that fails stops the upload.
   * Left out, neither is done.
   */
  existingSite?: {
    /** The project publishing (its ID), written in the record: a record another project wrote is another website. */
    owner?: string;
    replace: boolean;
    backup(files: { path: string; bytes: Buffer }[]): Promise<void>;
  };
  /**
   * The target folder is a Node.js app's (#3339), which cPanel's Setup Node.js App made: one that can't be opened is
   * never made (appFolderMissingMessage), what shows another app there is its own (APP_SITE_MARKERS), and once the files
   * are in place, whether or not any changed, the app is asked to restart (NODE_APP_RESTART_FILE), on the same connection.
   */
  app?: true;
  /**
   * The app is set up and kept as the build needs it through the server's Node.js selector (#3341), which the check
   * before the build found it can be: on each connection, before the files go up, the app is created or its Node.js
   * version changed (prepareNodeApp); once they are in place, its startup file and address are changed and it is
   * restarted through the selector (finishNodeApp), in place of the restart file. With `app` alone.
   */
  nodeApp?: NodeAppSetup;
  /** How long the selector's commands may take: tests shorten them. */
  selectorTimeouts?: Partial<typeof PROBE_TIMEOUTS> & { change?: number };
  /**
   * With `app`, the release this publish names (#3340): its value and the publish's ID, written with the record once the
   * files are in place, and in the release file (NODE_APP_RELEASE_FILE) with the key the app's folder keeps, just before
   * the app is asked to restart (by the restart file, or through the selector with `nodeApp`).
   */
  release?: { release: string; deployId: string };
}

export interface WebServerUploadResult {
  /** Files sent, or put in place from an earlier attempt's upload. */
  uploaded: number;
  /** Files already at the server as built. */
  unchanged: number;
  /** Files of an earlier publish deleted because the build no longer has them. */
  deleted: number;
  /**
   * Files of an earlier publish the build no longer has that were changed on the server since Builder put them there:
   * not Builder's any more, so they were left, and are no longer in its record.
   */
  kept: string[];
  /** The release the app's folder now names, and the key it keeps (#3340): with `release`, once the app was asked to restart. */
  release?: AppRelease;
}

/** The record of what Builder put in the target folder, at its root. */
export const PUBLISH_RECORD = '.siteorigin-publish.json';
/** The record as it is written, before it is renamed into place. */
export const PUBLISH_RECORD_TEMP = '.siteorigin-publish.json.part';
/** The record moved aside, on a server that won't rename over a file, while its new one is renamed into place. */
export const PUBLISH_RECORD_ASIDE = '.siteorigin-publish.json.old';
/** The largest file of Builder's whose bytes are read back before it is replaced, to see whether it was changed on the server. */
const CHANGED_CHECK_BYTES = 256 * 1024;
/** A partly uploaded file is picked up where it stopped from this size on; a smaller one is sent again whole. */
const RESUME_FROM_BYTES = 64 * 1024;
/** The most bytes of files read into memory at once, to be sent or checked several at a time (#3290); a bigger file goes alone. */
const BYTES_UNDER_WAY = 32 * 1024 * 1024;

const DIGEST = /^[0-9a-f]{64}$/;
/**
 * A file's temporary names: beside it, hidden, with the upload's id. `.so-part` while it is uploaded; `.so-old` for the
 * file it replaces, moved aside on a server that won't rename over a file.
 */
const TEMP_NAME = /^\.(.+)\.([0-9a-f]{16})\.so-(part|old)$/;
const TEMP_NAME_ANY_CASE = new RegExp(TEMP_NAME.source, 'i');

export const tempPathOf = (path: string, id: string, kind: 'part' | 'old' = 'part'): string => {
  const dir = posix.dirname(path);
  const name = `.${posix.basename(path)}.${id}.so-${kind}`;
  return dir === '.' ? name : `${dir}/${name}`;
};
/** Where the file a temporary file replaces is moved aside to. */
const asideOf = (temp: string) => temp.replace(/\.so-part$/, '.so-old');

interface RecordedFile {
  sha256: string;
  size: number;
}

interface PendingPut extends RecordedFile {
  /** Its temporary file, below the target folder. */
  temp: string;
}

/**
 * The record: `files`, what is in place and Builder's; `pending`, the upload under way, whose temporary files are
 * Builder's and, once `phase` is `applying`, are being renamed into place; `leftovers`, temporary files of an earlier
 * attempt still to delete.
 */
interface PublishRecord {
  version: 1;
  /**
   * The project that published there (#2659), when the upload names one: another project's record is not this one's
   * to go on, so its files are another website's, asked about and backed up as one.
   */
  owner?: string;
  /**
   * Written by a publish to a Node.js app (#3341): with `owner`, it shows the app in the folder is that project's, its
   * Node.js selector settings Builder's to keep as the build needs, where it starts from a file the record lists (or,
   * listing none, as Builder created it).
   */
  app?: true;
  files: Record<string, RecordedFile>;
  pending?: { phase: 'staging' | 'applying'; puts: Record<string, PendingPut> };
  leftovers?: string[];
  /**
   * In a Node.js app's folder, the publish whose files these are (#3340): a restart asked for later is for that publish
   * only while the record and the release file both still name it.
   */
  deployId?: string;
}

/** A path below the target folder as Builder writes one: forward slashes, no empty, `.` or `..` part, nothing absolute. */
const pathOk = (v: unknown): v is string =>
  typeof v === 'string' &&
  v.length > 0 &&
  v.length <= 1024 &&
  !v.includes('\\') &&
  // eslint-disable-next-line no-control-regex
  !/[\u0000-\u001f\u007f]/.test(v) &&
  // A part with space at either end is refused: FTP servers trim a command's argument, and would act on another name.
  v.split('/').every((p) => p !== '' && p !== '.' && p !== '..' && p === p.trim());

/** Whether `path` is a name Builder keeps for itself: its record, or a temporary file. */
const RECORD_NAMES = new Set([PUBLISH_RECORD, PUBLISH_RECORD_TEMP, PUBLISH_RECORD_ASIDE]);
/** Whether `path` uses a name Builder keeps for itself in any part, in any case (a server may ignore case). */
const reserved = (path: string) => path.split('/').some((p) => RECORD_NAMES.has(p.toLowerCase()) || TEMP_NAME_ANY_CASE.test(p));
/** A map by path with no prototype, so that no path (`__proto__`) is anything but a key. */
const byPath = <T>(from?: Record<string, T>): Record<string, T> => Object.assign(Object.create(null) as Record<string, T>, from);

const isTempOf = (temp: string, path: string): boolean => {
  const m = TEMP_NAME.exec(posix.basename(temp));
  return !!m && m[3] === 'part' && posix.dirname(temp) === posix.dirname(path) && m[1] === posix.basename(path);
};

const recordedOk = (v: unknown): v is RecordedFile => {
  const r = v as RecordedFile;
  return (
    !!r && typeof r === 'object' && typeof r.sha256 === 'string' && DIGEST.test(r.sha256) && Number.isSafeInteger(r.size) && r.size >= 0
  );
};

/** The record read back, or why it can't be trusted: an upload never guesses which files are Builder's. */
export function parsePublishRecord(bytes: Buffer): PublishRecord | string {
  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString('utf8'));
  } catch {
    return 'it is not valid JSON';
  }
  const r = raw as PublishRecord;
  if (!r || typeof r !== 'object' || r.version !== 1 || !r.files || typeof r.files !== 'object' || Array.isArray(r.files))
    return 'it is not a record this version of Builder writes';
  for (const [path, file] of Object.entries(r.files))
    if (!pathOk(path) || reserved(path) || !recordedOk(file))
      return `it lists ${JSON.stringify(path).slice(0, 80)}, which is not a file Builder writes`;
  if (r.pending !== undefined) {
    const p = r.pending;
    if (
      !p ||
      typeof p !== 'object' ||
      (p.phase !== 'staging' && p.phase !== 'applying') ||
      !p.puts ||
      typeof p.puts !== 'object' ||
      Array.isArray(p.puts)
    )
      return 'its upload under way is not one Builder writes';
    for (const [path, put] of Object.entries(p.puts)) {
      if (!pathOk(path) || reserved(path) || !recordedOk(put) || !pathOk(put.temp) || !isTempOf(put.temp, path))
        return 'its upload under way is not one Builder writes';
    }
  }
  if (r.owner !== undefined && !(typeof r.owner === 'string' && r.owner.length > 0 && r.owner.length <= 200))
    return 'it names a project that is not one Builder writes';
  if (r.app !== undefined && r.app !== true) return 'it is not a record this version of Builder writes';
  if (r.leftovers !== undefined) {
    if (!Array.isArray(r.leftovers) || !r.leftovers.every((t) => pathOk(t) && TEMP_NAME.test(posix.basename(t))))
      return 'its left-over files are not ones Builder writes';
  }
  if (r.deployId !== undefined && !(typeof r.deployId === 'string' && WEB_SERVER_DEPLOY_ID.test(r.deployId)))
    return 'it names a publish that is not one Builder writes';
  return {
    version: 1,
    ...(r.owner !== undefined ? { owner: r.owner } : {}),
    ...(r.app ? { app: true as const } : {}),
    files: byPath(r.files),
    ...(r.pending ? { pending: { phase: r.pending.phase, puts: byPath(r.pending.puts) } } : {}),
    ...(r.leftovers?.length ? { leftovers: r.leftovers } : {}),
    ...(r.deployId !== undefined ? { deployId: r.deployId } : {})
  };
}

/** A publish's ID on a web server, as its adapter names it (web-server-host.ts). */
export const WEB_SERVER_DEPLOY_ID = /^ws_[0-9a-f]{16}$/;

const remoteOf = (folder: string, path: string) => (folder === '.' ? path : posix.join(folder, path));

/** The names at a folder's root that show a website already being served there, as Apache would pick its home page. */
const SITE_MARKERS = ['index.php', 'wp-config.php', 'index.html'];
/**
 * What shows an app of the author's own in a Node.js app's folder (#3339): a package.json, which cPanel never writes,
 * or a startup file of its own (appFound). cPanel does write the startup file it is given when there is none, a page
 * saying "It works!" (cpanelStartupStub): that one is backed up and replaced without asking, as any file the upload
 * replaces is.
 */
export const APP_SITE_MARKERS = ['package.json', WEB_SERVER_STARTUP_FILE];

/** The most bytes the startup file cPanel writes for a new app may have: its own is a few lines. */
const CPANEL_STUB_MAX_BYTES = 2048;

/** Whether `bytes` are the startup file cPanel's Setup Node.js App writes for a new app: a small page saying "It works!". */
export const cpanelStartupStub = (bytes: Buffer | null): boolean =>
  !!bytes && bytes.length <= CPANEL_STUB_MAX_BYTES && bytes.toString('utf8').includes('It works!');

/**
 * What shows an app of the author's own in a Node.js app's folder, from its root listing (APP_SITE_MARKERS): those not
 * in `owned`, but for a startup file that `read` shows is cPanel's stub. One that can't be read is taken as the
 * author's, so the author is asked.
 */
async function appFound(
  root: ReadonlyMap<string, RemoteEntry> | null,
  owned: Readonly<Record<string, unknown>>,
  read: (name: string) => Promise<Buffer | null>
): Promise<string[]> {
  const found: string[] = [];
  for (const name of existingSiteFound(root, owned, APP_SITE_MARKERS)) {
    if (
      name.toLowerCase() === WEB_SERVER_STARTUP_FILE &&
      root!.get(name)!.size <= CPANEL_STUB_MAX_BYTES &&
      cpanelStartupStub(await read(name))
    )
      continue;
    found.push(name);
  }
  return found;
}

/** Read `path`, or null when the server won't hand it over; a lost connection still throws. */
const readOrNull = (remote: RemoteFolder, path: string): Promise<Buffer | null> =>
  remote.read(path).catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null));

/** What a publish to an app whose folder isn't there yet says when what the server can run couldn't be found out (#3341). */
const unsureFolderMessage =
  'The app’s folder isn’t there yet, and SiteOrigin Builder couldn’t find out this time whether the server’s Node.js selector can set up the app (it gave no answer Builder could read), so nothing was published. Publish again, or set up the app in cPanel’s Setup Node.js App first.';

/**
 * What a Node.js app's folder the connection can't open is said as (#3339): never the server's raw reply, and never
 * made, as cPanel makes it when it sets the app up. An FTP account limited to one folder sees nothing outside it.
 */
export const appFolderMissingMessage = (folder: string): string =>
  `SiteOrigin Builder can’t open the app’s folder ${folder} with this connection. Check it is the Application root cPanel’s Setup Node.js App shows for the app. An FTP account limited to one folder can’t reach an app outside that folder: sign in with your cPanel account’s own user name instead.`;

/**
 * What shows that a folder already holds a website Builder didn't put there (#2659), from its root listing: an
 * `index.php` or `wp-config.php` (an old WordPress site, whose index.php Apache may serve ahead of the new pages), or
 * an `index.html` Builder didn't upload (not in `owned`). Whether Builder has published there is the caller's to say:
 * only a record that reads proves it, never a temporary file's name.
 */
export function existingSiteFound(
  root: ReadonlyMap<string, RemoteEntry> | null,
  owned: Readonly<Record<string, unknown>> = {},
  markers: readonly string[] = SITE_MARKERS
): string[] {
  if (!root) return [];
  const found: string[] = [];
  for (const marker of markers)
    for (const [name, entry] of root)
      if (entry.type === 'file' && name.toLowerCase() === marker && !Object.hasOwn(owned, name)) found.push(name);
  return found;
}

/** Whether `record` is another project's, with files of its own there: `owner` is the project publishing. */
const recordOfAnother = (record: PublishRecord, owner: string): boolean =>
  record.owner !== owner && (Object.keys(record.files).length > 0 || !!record.pending);

/** What the author is told of a folder that holds a website already, naming what showed it; `app`, a Node.js app's folder (#3339). */
export function existingSiteMessage(folder: string, found: readonly string[], app = false): string {
  if (app) {
    const what = found.includes(PUBLISH_RECORD)
      ? 'a website published from another SiteOrigin Builder project'
      : `an app of its own (${found.join(', ')})`;
    return `The app’s folder ${folder} on the server already holds ${what}, so nothing was uploaded. Replace it to publish there: Builder backs up the files it replaces first, and leaves the rest of the folder as it is.`;
  }
  // Only rules of its own: an .htaccess Builder didn't write, or one changed on the server since Builder put it there.
  if (found.length === 1 && found[0].toLowerCase() === '.htaccess')
    return `The folder ${folder} on the server has an .htaccess that SiteOrigin Builder didn't write, or that was changed there since, so nothing was uploaded. Publishing replaces it, which ends any password protection or other rules it sets (the PHP version, say): Builder backs it up first. Replace it, or publish into a new subfolder.`;
  const wordpress = found.some((n) => /^(index\.php|wp-config\.php)$/i.test(n));
  const what = found.includes(PUBLISH_RECORD)
    ? 'a website published from another SiteOrigin Builder project'
    : `a website (${found.join(', ')})${wordpress ? ', which looks like a WordPress site' : ''}`;
  return `The folder ${folder} on the server already holds ${what}, so nothing was uploaded. Publish into a new subfolder to try it first, or replace the site: Builder backs up the files it replaces and the folder’s .htaccess first. Replacing the .htaccess ends any password protection or other rules it set there.`;
}

/** What the log says a listing held. */
const entriesSaid = (root: ReadonlyMap<string, RemoteEntry> | null) =>
  root ? `${root.size} entries` : 'no such folder, or the server won’t list it';
/** What the log says of a website already there. */
const foundSaid = (found: readonly string[]) => (found.length ? `a website there: ${found.join(', ')}` : 'no other website there');

/**
 * Sign in and look at the target folder before anything is built (#2659): throws WebServerError at the step that
 * fails (an identity to accept, a refused password) and says what shows a website already there that Builder didn't
 * put there (existingSiteFound). A folder that isn't there yet holds nothing. Changes nothing on the server.
 *
 * A Node.js app's folder (`app`) with what the build needs of the app (`nodeApp`, #3341) is looked at for whether
 * Builder sets the app up itself through the server's Node.js selector (`managed`: true, or 'unsure' where what the
 * server can run couldn't be found out this time, for the upload to look again): then a folder that isn't there yet is
 * one the publish makes, another app at the address stops the publish (WebServerError), and an app in the folder that
 * isn't this project's is said as `change`, for the author's word.
 */
export async function inspectWebServer(
  target: WebServerTarget,
  connect: WebServerConnector,
  signal: AbortSignal,
  owner?: string,
  log?: WebServerLog,
  app = false,
  nodeApp?: NodeAppWanted
): Promise<{ found: string[]; managed?: true | 'unsure'; change?: { message: string; app: string } }> {
  const folder = normalizeFolder(target.folder);
  const remote = await openRemote(connect, target, signal, log);
  const onAbort = () => remote.close();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const host = app && nodeApp ? nodeAppHost(await probeWebServer(remote, target, { log }), folder, nodeApp) : null;
    const plan = host?.managed && nodeApp ? planNodeApp(host, nodeApp) : null;
    if (plan?.do === 'refuse') throw new WebServerError('invalid', plan.message, 'app');
    const looked = log?.stage('look at folder');
    const listed = app
      ? await remote.list(folder).catch((e: unknown) => (e instanceof FolderRefused ? ('refused' as const) : Promise.reject(e)))
      : await remote.list(folder);
    const root = listed === 'refused' ? null : listed;
    // A Node.js app's folder is cPanel's to make (#3339), or the publish's where Builder sets the app up and it isn't
    // there yet (#3341): one this connection can't open is otherwise said before anything is built.
    if (!root && app && (!plan || listed === 'refused')) {
      looked?.(entriesSaid(root));
      if (listed !== 'refused' && host && !host.managed && host.unsure) throw new WebServerError('failed', unsureFolderMessage, 'app');
      throw new WebServerError(
        'not-found',
        (listed !== 'refused' && host && !host.managed && host.why) || appFolderMissingMessage(folder),
        'folder'
      );
    }
    const found = await siteFoundIn(remote, folder, root, owner, app);
    looked?.(`${entriesSaid(root)}, ${foundSaid(found)}`);
    if (!plan) return { found, ...(host && !host.managed && host.unsure ? { managed: 'unsure' as const } : {}) };
    // An app in the folder is published to only as this project's, or at the author's word.
    const asked =
      plan.do === 'keep' &&
      !(
        owner !== undefined &&
        nodeApp &&
        host?.managed &&
        (await ownApp(remote, folder, owner, plan.app, nodeApp, { major: host.version.name, claims: true }))
      );
    return {
      found,
      managed: true,
      ...(asked && plan.do === 'keep' ? { change: { message: appChangeMessage(plan.app, plan.changes), app: plan.seen } } : {})
    };
  } catch (e) {
    log?.stopped(signal.aborted ? 'canceled' : e);
    if (signal.aborted) throw new WebServerError('cancelled', HOSTING_CANCELLED, 'folder');
    if (e instanceof WebServerError) throw e;
    throw new WebServerError(
      'failed',
      `The folder ${folder} could not be read on the server: ${reasonOf(e, credentialSecrets(target))}.`,
      'folder'
    );
  } finally {
    signal.removeEventListener('abort', onAbort);
    remote.close();
  }
}

/**
 * What shows a website Builder didn't put in `folder`, whose listing is `root` (null: no such folder, which holds
 * nothing): inspectWebServer's answer, read over a connection already signed in. `owner` is the project publishing.
 */
async function siteFoundIn(
  remote: RemoteFolder,
  folder: string,
  root: Map<string, RemoteEntry> | null,
  owner?: string,
  app = false
): Promise<string[]> {
  // The folder's own .htaccess, in whatever case the server spells it: publishing replaces it. A Node.js app's folder
  // has none of Builder's (NODE_SERVER_RESERVED): Apache reads the domain's own, which cPanel keeps elsewhere.
  const htaccess = app ? undefined : [...(root ?? [])].find(([name, e]) => e.type === 'file' && name.toLowerCase() === '.htaccess');
  // Builder's record in place: the folder is Builder's (the upload reads it, and stops on one it can't), unless
  // another project wrote it. A record only being written (a temporary name) proves nothing, so the folder is looked
  // at as it is.
  const read = (name: string) => readOrNull(remote, remoteOf(folder, name));
  if (root?.get(PUBLISH_RECORD)?.type !== 'file')
    return app ? appFound(root, {}, read) : [...existingSiteFound(root, {}, SITE_MARKERS), ...(htaccess ? [htaccess[0]] : [])];
  if (owner === undefined) return [];
  const bytes = await remote.read(remoteOf(folder, PUBLISH_RECORD));
  const record = bytes ? parsePublishRecord(bytes) : null;
  if (!record || typeof record === 'string') return [];
  if (recordOfAnother(record, owner)) return [PUBLISH_RECORD];
  // A Node.js app's folder Builder published to (a static site, say, before the app was set up there): an app's files it
  // didn't put there are still the author's.
  if (app) return appFound(root, { ...record.files, ...(record.pending?.puts ?? {}) }, read);
  // Builder's folder: its .htaccess changed on the server since Builder put it there (by size, else by its bytes).
  if (!htaccess) return [];
  const [name, entry] = htaccess;
  // Builder's as recorded, or as an interrupted upload put it in place (which the upload picks up as its own).
  const ours = [
    Object.hasOwn(record.files, name) ? record.files[name] : null,
    record.pending?.phase === 'applying' && Object.hasOwn(record.pending.puts, name) ? record.pending.puts[name] : null
  ].filter((r): r is RecordedFile => !!r && r.size === entry.size);
  if (!ours.length) return [name];
  // One the server won't hand over is left to the upload, which asks only when it would replace it.
  const live = await remote.read(remoteOf(folder, name)).catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null));
  return !live || ours.some((r) => sha256(live) === r.sha256) ? [] : [name];
}

/**
 * The file Test and connect writes in the target folder and deletes again, to show the folder takes files (#3161). Not
 * hidden: some servers leave dot files out of a listing, and it is looked for there when the folder looks empty.
 */
export const WRITE_TEST_PREFIX = 'siteorigin-write-test-';
const WRITE_TEST_TEXT = 'SiteOrigin Builder checked it can publish to this folder. It deletes this file at once.\n';
const WRITE_TEST_NAME = new RegExp(`^${WRITE_TEST_PREFIX}[0-9a-f]{16}$`);

/** Whether `folder` lists the file `name` just written there. A listing refused shows nothing. */
const showsFile = async (remote: RemoteFolder, folder: string, name: string): Promise<boolean> =>
  !!(await remote.list(folder).catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null)))?.has(name);

/** What a folder that takes files and won't list them is refused as: a site there would be replaced unasked. */
const unlistedMessage = (where: string) =>
  `${where} takes files, but the server doesn’t list them, so SiteOrigin Builder can’t tell what is there. Check the folder’s permissions, or choose another folder.`;

/** The server's own reply, after what it means in plain words: for whoever supports the server. */
const serverSaid = (reason: string) => `The server’s reply: ${reason.replace(/\.$/, '')}.`;

/**
 * Why `folder`, which the server lists as none, can't be used (#3293): the nearest folder above it that can be listed
 * shows which part of its path isn't there. MissingFolderError when that is the folder itself, so it can be made.
 */
async function missingFolder(remote: RemoteFolder, folder: string): Promise<WebServerError> {
  const choose = 'Check its name, or choose a folder with Browse….';
  const unknown = new WebServerError('not-found', `The server has no folder ${folder}, or won’t list it. ${choose}`, 'folder');
  for (let part = folder; part !== '.' && part !== '/'; part = posix.dirname(part)) {
    let above: Map<string, RemoteEntry> | null;
    try {
      above = await remote.list(posix.dirname(part));
    } catch (e) {
      if (e instanceof ConnectionLost) throw e;
      // A folder that is there and can't be listed: what is in it can't be told.
      return unknown;
    }
    if (!above) continue;
    const entry = above.get(posix.basename(part));
    if (entry)
      return entry.type === 'file'
        ? new WebServerError('not-found', `${part} on the server is a file, not a folder. ${choose}`, 'folder')
        : new WebServerError(
            'not-found',
            `${part} is on the server, but can’t be opened as a folder. Check its permissions, or choose another folder.`,
            'folder'
          );
    if (part === folder)
      return new MissingFolderError(`${folder} isn’t on the server yet. If the name is right, SiteOrigin Builder can make the folder.`);
    return new WebServerError('not-found', `${part} isn’t on the server, so ${folder} can’t be made in it. ${choose}`, 'folder');
  }
  return unknown;
}

/** How long Test and connect waits on the server, once signed in, before giving up. */
const TEST_TIMEOUT_MS = 30_000;

/**
 * Test and connect (#3161): sign in as the target says, check its folder is there, and put a small file in it and
 * delete it again, so a refused password, a folder that isn't there or one that takes no files is said before the
 * target is saved rather than at the first publish. One connection, closed whatever happens. Throws WebServerError at
 * the step that fails: an identity to accept, a refused password, no answer, `not-found` for a missing folder
 * (MissingFolderError when it can be made, else naming the part of its path that isn't there: missingFolder). Says
 * what shows a website already in the folder that Builder didn't put there (inspectWebServer), which publishing asks
 * about. With `makeFolder`, a missing folder whose parent is there is made first, as the first publish would make it.
 *
 * Then, on the same connection, it finds out what the server can run (#3336, probeWebServer) and says it as a host
 * report, for the author to copy and in the log. That has a deadline of its own and never fails the test: a probe
 * refused or with no answer is a report that says so. Cancelling still stops it. `builder` is the app's version, which
 * the report names.
 */
export async function testWebServer(
  target: WebServerTarget,
  connect: WebServerConnector,
  signal: AbortSignal,
  opts: {
    owner?: string;
    makeFolder?: boolean;
    timeoutMs?: number;
    log?: WebServerLog;
    app?: boolean;
    /** What the build needs of the app, for an app's folder (`app`) that isn't there yet: where Builder sets the app up itself (#3341), the first publish makes it. */
    nodeApp?: NodeAppWanted;
    builder?: string;
    probeTimeouts?: Partial<typeof PROBE_TIMEOUTS>;
  } = {}
): Promise<{ found: string[]; host: WebServerHostReport }> {
  const { log, timeoutMs = TEST_TIMEOUT_MS } = opts;
  const secrets = credentialSecrets(target);
  const folder = normalizeFolder(target.folder);
  const where = folder === '.' ? 'your account’s home folder' : `the folder ${folder}`;
  const Where = `${where[0].toUpperCase()}${where.slice(1)}`;
  const remote = await openRemote(connect, target, signal, log);
  let timedOut = false;
  const onAbort = () => remote.close();
  const timer = setTimeout(() => ((timedOut = true), remote.close()), timeoutMs);
  signal.addEventListener('abort', onAbort, { once: true });
  /** What failing at the step under way is said as. */
  let failing = (reason: string) => `${Where} could not be read on the server. ${serverSaid(reason)}`;
  /** The test file, once it may be on the server, and whether its deletion's own message names it. */
  let probe: string | null = null;
  let removing = false;
  /** What the server can run, said as the host report once the folder is settled. */
  const reported = async (runs: HostProbe, appToMake = false, stopped?: HostCheck) => {
    if (signal.aborted) throw new WebServerError('cancelled', WEB_SERVER_TEST_CANCELLED, 'folder');
    // The check of the folder Test and connect stopped at (#3343) is said first among the report's checks.
    if (stopped) runs.checks.unshift(stopped);
    const text = hostReportText(runs, {
      builder: opts.builder ?? 'unknown',
      at: new Date(),
      credential: target,
      appToMake,
      wrote: !stopped
    });
    if (log) logHostReport(log, text);
    return { status: runs.report.status, reason: runs.report.reason, text } as WebServerHostReport;
  };
  try {
    if (signal.aborted) throw new WebServerError('cancelled', WEB_SERVER_TEST_CANCELLED, 'folder');
    const looked = log?.stage('look at folder');
    let refused = false;
    let root = opts.app
      ? await remote.list(folder).catch((e: unknown) => (e instanceof FolderRefused ? ((refused = true), null) : Promise.reject(e)))
      : await remote.list(folder);
    looked?.(entriesSaid(root));
    if (!root && opts.app) {
      // A Node.js app's folder is cPanel's to make, as it sets the app up (#3339): never made here, nor offered to be.
      clearTimeout(timer);
      const runs = await probeWebServer(remote, target, { log, timeouts: opts.probeTimeouts });
      // Where Builder sets the app up itself (#3341), the first publish makes its folder: what the server can run says so.
      const host = !refused && opts.nodeApp ? nodeAppHost(runs, folder, opts.nodeApp) : null;
      if (host?.managed) {
        // Another app at the address is said now, rather than at the first publish.
        const plan = planNodeApp(host, opts.nodeApp!);
        if (plan.do === 'refuse') throw new WebServerError('invalid', plan.message, 'app');
        log?.note('done: the app’s folder isn’t there yet, and the first publish sets up the app');
        return { found: [], host: await reported(runs, true) };
      }
      // On a server found to run no Node.js apps, that is why it isn't there (#3343), and the report says so.
      const report = await reported(runs, false, { name: 'The app’s folder', outcome: 'not found, so Test and connect stopped there' });
      if (report.status === 'unavailable') throw new NodeAppsUnavailableError(report);
      throw new WebServerError('not-found', host?.why ?? appFolderMissingMessage(folder), 'folder', undefined, { hostReport: report });
    }
    if (!root) {
      const missing = await missingFolder(remote, folder);
      if (!(missing instanceof MissingFolderError) || !opts.makeFolder) throw missing;
      failing = (reason) =>
        `The folder ${folder} could not be made on the server. Check the permissions of the folder it goes in, or choose another folder. ${serverSaid(reason)}`;
      const made = log?.stage('make folder');
      await remote.mkdir(folder);
      made?.();
      failing = (reason) => `The folder ${folder} was made on the server, but can’t be opened. ${serverSaid(reason)}`;
      root = await remote.list(folder);
      if (!root) throw new WebServerError('failed', `The folder ${folder} was made on the server, but can’t be opened.`, 'folder');
    }
    let name: string;
    do name = `${WRITE_TEST_PREFIX}${randomBytes(8).toString('hex')}`;
    while (root.has(name));
    const at = remoteOf(folder, name);
    failing = (reason) =>
      `SiteOrigin Builder can’t put files in ${where} on the server. Check the folder’s permissions, or choose another folder. ${serverSaid(reason)}`;
    probe = name;
    const tried = log?.stage('put a test file and delete it');
    try {
      await remote.write(at, Buffer.from(WRITE_TEST_TEXT));
    } catch (e) {
      // A write refused part way may have left the file: taken away when the connection still allows it.
      if (!(e instanceof ConnectionLost))
        await remote.remove(at).then(
          () => (probe = null),
          () => undefined
        );
      throw e;
    }
    // A folder that takes files and won't list them looks empty whatever is in it: a site there would be replaced unasked.
    const listed = root.size > 0 || (await showsFile(remote, folder, name));
    failing = (reason) =>
      `SiteOrigin Builder could put a file in ${where} on the server but not delete it (${name}). Publishing deletes old files, so check the folder’s permissions. ${serverSaid(reason)}`;
    removing = true;
    await remote.remove(at);
    probe = null;
    tried?.(listed ? undefined : 'but the folder doesn’t list it');
    if (!listed) throw new WebServerError('failed', unlistedMessage(Where), 'folder');
    failing = (reason) => `${Where} could not be read on the server. ${serverSaid(reason)}`;
    const found = await siteFoundIn(remote, folder, root, opts.owner, opts.app);
    if (signal.aborted) throw new WebServerError('cancelled', WEB_SERVER_TEST_CANCELLED, 'folder');
    log?.note(`done: the folder takes files, ${foundSaid(found)}`);
    // The folder is settled: what the server can run has a deadline of its own, and is never why the test fails, but
    // for another app at the address where Builder sets the app up (#3341), said now rather than at the first publish.
    clearTimeout(timer);
    const runs = await probeWebServer(remote, target, { log, timeouts: opts.probeTimeouts });
    const host = opts.app && opts.nodeApp ? nodeAppHost(runs, folder, opts.nodeApp) : null;
    const plan = host?.managed && opts.nodeApp ? planNodeApp(host, opts.nodeApp) : null;
    if (plan?.do === 'refuse') throw new WebServerError('invalid', plan.message, 'app');
    return { found, host: await reported(runs) };
  } catch (e) {
    log?.stopped(timedOut ? `timeout: no answer within ${timeoutMs}ms` : signal.aborted ? 'canceled' : e);
    if (e instanceof WebServerError) throw e;
    if (signal.aborted) throw new WebServerError('cancelled', WEB_SERVER_TEST_CANCELLED, 'folder');
    // Named once: a deletion refused says it in its own message, one that never answered doesn't.
    const left = probe && (timedOut || !removing) ? ` A test file, ${probe}, may be left in ${where}: it can be deleted.` : '';
    if (timedOut) throw new WebServerError('failed', `The server at ${target.host} did not answer in time.${left}`, 'folder');
    throw new WebServerError('failed', `${failing(reasonOf(e, secrets))}${left}`, 'folder');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    remote.close();
  }
}

/** What a Test and connect called off says: nothing was saved. */
export const WEB_SERVER_TEST_CANCELLED = 'Testing the connection was canceled, so the web server wasn’t saved.';

/** The target folder as the server is asked for it: `.` for the home folder, without a trailing slash. */
/** How long a browse waits for the server to list a folder before giving up. */
const BROWSE_TIMEOUT_MS = 30_000;

/** A folder name as it can be chosen: one part of a path the target keeps (webServerFolder), shown as the server gives it. */
const browsableName = (name: string): boolean =>
  name !== '.' &&
  name !== '..' &&
  name.length > 0 &&
  name.length <= 255 &&
  !name.includes('/') &&
  !name.includes('\\') &&
  name === name.trim() &&
  !/[\u0000-\u001f\u007f]/.test(name);

/**
 * Sign in and list the folders in `dir` on the server (#2660), for the author to choose where the website goes: one
 * connection, closed whatever happens, that changes nothing there. Their names sorted, or null when there is no such
 * folder. Throws WebServerError at the step that fails: an identity to accept, a refused password, no answer.
 */
export async function listWebServerFolders(
  target: WebServerTarget,
  connect: WebServerConnector,
  dir: string,
  signal: AbortSignal,
  timeoutMs = BROWSE_TIMEOUT_MS,
  log?: WebServerLog
): Promise<string[] | null> {
  const secrets = credentialSecrets(target);
  const remote = await openRemote(connect, target, signal, log);
  let timedOut = false;
  const onAbort = () => remote.close();
  const timer = setTimeout(() => ((timedOut = true), remote.close()), timeoutMs);
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    if (signal.aborted) throw new WebServerError('cancelled', 'Looking at the server’s folders was canceled.', 'folder');
    const looked = log?.stage('list folder');
    const entries = await remote.list(normalizeFolder(dir));
    looked?.(entriesSaid(entries));
    if (!entries) return null;
    return [...entries]
      .filter(([name, e]) => e.type === 'dir' && browsableName(name))
      .map(([name]) => name)
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base', numeric: true }));
  } catch (e) {
    log?.stopped(timedOut ? `timeout: no answer within ${timeoutMs}ms` : signal.aborted ? 'canceled' : e);
    if (e instanceof WebServerError) throw e;
    if (signal.aborted) throw new WebServerError('cancelled', 'Looking at the server’s folders was canceled.', 'folder');
    if (timedOut) throw new WebServerError('failed', `The server at ${target.host} did not list the folder in time.`, 'folder');
    throw new WebServerError('failed', `The server at ${target.host} could not list the folder: ${reasonOf(e, secrets)}.`, 'folder');
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
    remote.close();
  }
}

export function normalizeFolder(folder: string): string {
  const trimmed = folder.trim();
  if (trimmed === '' || trimmed === '.' || trimmed === './') return '.';
  const n = posix.normalize(trimmed.replace(/\/+$/, '') || '/');
  return n === '' ? '.' : n;
}

/** The values of a target's credential that no message may hold: its password, its passphrase, and its private key (whole, and each line of it, as a message may quote a part). */
export const credentialSecrets = (target: Pick<WebServerTarget, 'password' | 'privateKey' | 'passphrase'>): string[] => [
  ...[target.password, target.passphrase, target.privateKey].filter((v): v is string => !!v),
  ...(target.privateKey ? privateKeyLines(target.privateKey) : [])
];

/**
 * The lines of a private key that are its secret: the base64 of its body, each long enough to be nothing else. Never
 * its `-----BEGIN ...-----` and `-----END ...-----` lines or a PEM header (`Proc-Type: ...`), which any page about SSH
 * may quote.
 */
export const privateKeyLines = (key: string): string[] =>
  key
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^[A-Za-z0-9+/=]{16,}$/.test(l));

/**
 * What went wrong, in a few words fit to show: never a password or key, and never a whole reply from the server. `max`
 * is the longest it may be, longer for a message of the app's own that already has the server's part cut short.
 */
export function reasonOf(e: unknown, secrets: readonly (string | undefined)[] = [], max = 200): string {
  // Taken out before spaces are folded, so a secret spread over lines (a private key) is still found whole.
  let text = e instanceof Error ? e.message : String(e);
  for (const s of [...secrets].sort((a, b) => (b?.length ?? 0) - (a?.length ?? 0)))
    if (s && s.length >= 3) text = text.split(s).join('***');
  text = text.replace(/\s+/g, ' ').trim();
  for (const s of secrets) if (s && s.length >= 3) text = text.split(s.replace(/\s+/g, ' ').trim()).join('***');
  if (text.length > max) text = `${text.slice(0, max - 1)}…`;
  return text || 'no reason was given';
}

const cancelled = (live: boolean) =>
  live
    ? new WebServerError(
        'outcome-unknown',
        'Publishing was canceled while files were being put in place, so the server may have some of the new version. Publish again to finish it.',
        'upload'
      )
    : new WebServerError('cancelled', HOSTING_CANCELLED, 'upload');

/**
 * Upload `files` (a built website, as publish.ts lists it) to the target folder, sending only what changed, and
 * delete the files of the previous publish the build no longer has. Throws WebServerError naming the step it failed
 * at; `untrusted-server` carries the identity the author must accept first.
 */
export async function uploadToWebServer(request: WebServerUploadRequest, connect: WebServerConnector): Promise<WebServerUploadResult> {
  const { target, files, signal, log } = request;
  const folder = normalizeFolder(target.folder);
  for (const f of files) {
    if (!pathOk(f.path) || !DIGEST.test(f.sha256))
      throw new WebServerError('invalid', `${f.path} is not a file path that can be uploaded.`, 'upload');
    if (reserved(f.path))
      throw new WebServerError(
        'invalid',
        `The website has a file named ${f.path}, a name Builder keeps for its own record on the server, so it was not uploaded.`,
        'upload'
      );
  }
  const progress = { done: 0, total: 0 };
  const say = (step: WebServerStep) => request.onProgress?.({ step, done: progress.done, total: progress.total });
  let attemptsLeft = Math.max(0, request.reconnects ?? 1);
  // Whether a file may already have been put in place or deleted, in this attempt or an earlier one; and the files an
  // earlier attempt of this upload put in place, which count as uploaded when a later attempt finds them there.
  const state = { live: false, placed: new Set<string>(), deleted: 0, kept: new Set<string>(), backedUp: new Set<string>() };
  // What this publish has done about the app through the Node.js selector, whichever connection did it (#3341).
  const appProgress = nodeAppProgress();
  /**
   * A Node.js app's files were all in place once, on this connection or one before (#3339), and only its restart is left
   * to ask for: whatever stops the upload now, the new version is on the server, and the app may run the old one.
   */
  let inPlace = false;
  /** The key the release file names (#3340), once one was written: the same on a connection made again. */
  let releaseKey: string | undefined;
  const restartFailed = (why: string) =>
    new WebServerError(
      'failed',
      `The new version is on the server, but SiteOrigin Builder couldn’t ask the app to restart (${why.replace(/\.$/, '')}), so it may still be running the old one. Publish again to restart it, or restart the app in cPanel’s Setup Node.js App.`,
      'restart',
      undefined,
      { live: true }
    );
  const stopped = () =>
    inPlace
      ? new WebServerError(
          'failed',
          'Publishing was canceled as the app was being asked to restart: the new version is on the server, but the app may still be running the old one. Publish again to restart it.',
          'restart',
          undefined,
          { live: true }
        )
      : cancelled(state.live);
  for (;;) {
    if (signal.aborted) throw stopped();
    say('connect');
    let remote: RemoteFolder;
    try {
      remote = await openRemote(connect, target, signal, log);
    } catch (e) {
      if (signal.aborted) throw stopped();
      // Dropped while the app was asked to restart, and not signed in to again: a question for the author keeps its code.
      if (inPlace && e instanceof WebServerError && e.code !== 'untrusted-server') throw restartFailed(e.message);
      if (state.live && e instanceof WebServerError) {
        // Files had begun going into place when the connection dropped: whatever stops the reconnect, the author must
        // know the site may be part new. A question for the author (a changed host key) keeps its code to be asked.
        const message = `${e.message} The connection had dropped while files were going into place, so some of the new version may already be on the server: publish again to finish it.`;
        throw new WebServerError(e.code === 'failed' ? 'outcome-unknown' : e.code, message, e.step, e.identity);
      }
      throw e;
    }
    const onAbort = () => remote.close();
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      // Looked at again on a connection made again: an app's restart that dropped is asked for once its files are seen in place.
      // The app as the build needs it, looked at afresh on each connection: what an attempt before did is found, never done again.
      if (request.app && request.nodeApp) say('app');
      const ready =
        request.app && request.nodeApp
          ? await prepareNodeApp(remote, target, request.nodeApp, appProgress, log, request.selectorTimeouts)
          : null;
      const done = await uploadOnce(
        remote,
        folder,
        files,
        signal,
        progress,
        say,
        state,
        target,
        request.existingSite,
        log,
        request.app === true,
        ready,
        request.app ? request.release?.deployId : undefined
      );
      if (request.app) {
        inPlace = true;
        // Where the selector keeps the app, the release file is written here and the selector restarts it (#3341).
        // The key is held as soon as it is chosen: a connection lost as the release file is written leaves it unfinished.
        const named =
          !ready || request.release
            ? await restartApp(
                remote,
                folder,
                signal,
                log,
                request.release && { ...request.release, ...(releaseKey ? { key: releaseKey } : {}), chosen: (key) => (releaseKey = key) },
                !ready
              )
            : null;
        if (ready) await finishNodeApp(remote, target, ready, appProgress, log, request.selectorTimeouts);
        if (named) return { ...done, release: named };
      }
      return done;
    } catch (e) {
      log?.stopped(signal.aborted ? 'canceled' : e);
      if (signal.aborted) throw stopped();
      if (e instanceof ConnectionLost && attemptsLeft > 0) {
        attemptsLeft--;
        log?.note('the connection was lost, so it is made again to pick up where it stopped');
        continue;
      }
      // One that already says the new version is on the server (an app's change that failed, #3341) is said as it is.
      if (inPlace)
        throw e instanceof WebServerError && e.live
          ? e
          : restartFailed(e instanceof WebServerError ? e.message : reasonOf(e, credentialSecrets(target)));
      if (e instanceof WebServerError) {
        // Once files are going into place, a failure leaves some of the new version live: the author must know.
        if (state.live && e.code === 'failed')
          throw new WebServerError(
            'outcome-unknown',
            `${e.message} Some of the new version may already be on the server: publish again to finish it.`,
            e.step
          );
        throw e;
      }
      const reason = reasonOf(e, credentialSecrets(target));
      if (e instanceof ConnectionLost) {
        throw new WebServerError(
          state.live ? 'outcome-unknown' : 'failed',
          `The connection to the server dropped (${reason}). ${state.live ? 'The server may have some of the new version: publish' : 'Publish'} again to pick up where it stopped.`,
          e.step ?? 'upload'
        );
      }
      throw new WebServerError(
        state.live ? 'outcome-unknown' : 'failed',
        `The upload failed: ${reason}.${state.live ? ' Some of the new version may already be on the server: publish again to finish it.' : ''}`,
        'upload'
      );
    } finally {
      signal.removeEventListener('abort', onAbort);
      remote.close();
    }
  }
}

async function uploadOnce(
  remote: RemoteFolder,
  folder: string,
  files: readonly DeployFile[],
  signal: AbortSignal,
  progress: { done: number; total: number },
  say: (step: WebServerStep) => void,
  state: { live: boolean; placed: Set<string>; deleted: number; kept: Set<string>; backedUp: Set<string> },
  target: WebServerTarget,
  existingSite?: WebServerUploadRequest['existingSite'],
  log?: WebServerLog,
  app = false,
  /** The app as the Node.js selector keeps it for this publish (#3341): its record says so, and the file it starts from until then stays. */
  managed: { hold: string | null } | null = null,
  deployId?: string
): Promise<WebServerUploadResult> {
  const hold = managed?.hold ?? null;
  const at = (path: string) => remoteOf(folder, path);
  const fail = (step: WebServerStep, message: string, e?: unknown): never => {
    if (e instanceof ConnectionLost) {
      e.step ??= step;
      throw e;
    }
    if (e instanceof WebServerError) throw e;
    throw new WebServerError('failed', e === undefined ? message : `${message}: ${reasonOf(e, credentialSecrets(target))}.`, step);
  };

  // Requests sent together, as many as the connection takes (#3290).
  const parallel = remote.parallel ?? 1;
  const together = <T, R>(items: readonly T[], work: (item: T) => Promise<R>, weight?: (item: T) => number) =>
    inParallel(items, parallel, work, weight ? { weight, max: BYTES_UNDER_WAY } : undefined);
  /**
   * The same, but items whose paths differ only in case go one after another, in order, as every item did before
   * (#3290): on a server that ignores case they are one file, and their temporary names one file too. So does a file
   * with each file below a folder of its name in another case (`Assets` and `assets/logo.svg`), which such a server
   * can't hold both of.
   */
  const togetherByCase = async <T>(
    items: readonly T[],
    path: (item: T) => string,
    work: (item: T) => Promise<void>,
    weight?: (item: T) => number
  ) => {
    // One at a time: in the order given, as before.
    if (parallel <= 1) return void (await together(items, work, weight));
    const folded = new Set(items.map((item) => path(item).toLowerCase()));
    const groups = new Map<string, T[]>();
    for (const item of items) {
      const parts = path(item).toLowerCase().split('/');
      let key = parts.join('/');
      for (let i = 1; i < parts.length; i++) {
        const above = parts.slice(0, i).join('/');
        if (folded.has(above)) {
          key = above;
          break;
        }
      }
      const group = groups.get(key);
      if (group) group.push(item);
      else groups.set(key, [item]);
    }
    // Once any item has failed, a group starts no more of its own, as the pool starts no more groups.
    let failed = false;
    await together(
      [...groups.values()],
      async (group) => {
        for (const item of group) {
          if (failed) return;
          try {
            await work(item);
          } catch (e) {
            failed = true;
            throw e;
          }
        }
      },
      weight && ((group) => Math.max(...group.map(weight)))
    );
  };

  // The folder: made when it isn't there, and its record read.
  say('folder');
  const opened = log?.stage('open folder');
  const listings = new Map<string, Map<string, RemoteEntry> | null>();
  /** Listings asked for and not yet answered, so a folder several files share is asked for once. */
  const asked = new Map<string, Promise<Map<string, RemoteEntry> | null>>();
  const listing = async (dir: string): Promise<Map<string, RemoteEntry> | null> => {
    if (listings.has(dir)) return listings.get(dir)!;
    let answer = asked.get(dir);
    if (!answer) {
      answer = remote
        .list(at(dir))
        .then((entries) => {
          if (!listings.has(dir)) listings.set(dir, entries);
          return listings.get(dir)!;
        })
        .finally(() => asked.delete(dir));
      asked.set(dir, answer);
    }
    return answer;
  };
  let madeFolder = false;
  try {
    // Upward from the folder to the first one that is there: one above it (/home, say) may not be the account's to list.
    const missing: string[] = [];
    for (let dir = folder; dir !== '.' && dir !== '/'; dir = posix.dirname(dir)) {
      // One above the folder that can't be listed is there, and may still take a new folder.
      const entries = await remote
        .list(dir)
        .catch((e: unknown) =>
          app && e instanceof FolderRefused
            ? null
            : dir === folder || e instanceof ConnectionLost
              ? Promise.reject(e)
              : new Map<string, RemoteEntry>()
        );
      // Kept, so the folder is listed once.
      if (entries && dir === folder) listings.set('.', entries);
      if (entries) break;
      // A Node.js app's folder is cPanel's to make (#3339): one this connection can't open is not made, wherever it would go.
      if (app) throw new WebServerError('not-found', appFolderMissingMessage(folder), 'folder');
      missing.unshift(dir);
    }
    madeFolder = missing.length > 0;
    let refusal: unknown;
    for (const dir of missing) {
      try {
        await remote.mkdir(dir);
      } catch (e) {
        // One above the folder may be there and not be listed: what counts is that the folder itself can be made.
        refusal ??= e;
        if (e instanceof ConnectionLost || dir === folder) throw e instanceof ConnectionLost ? e : refusal;
      }
    }
  } catch (e) {
    fail('folder', `The folder ${folder} could not be opened or made on the server`, e);
  }
  let record: PublishRecord = { version: 1, files: {} };
  try {
    let root = await listing('.');
    if (root === null) fail('folder', `The folder ${folder} could not be opened on the server`);
    // A test file a dropped connection left here, whole or cut short, is Builder's own: taken away, and no sign of a
    // website. One with other bytes is not, whatever its name.
    for (const name of [...root!.keys()]) {
      if (!WRITE_TEST_NAME.test(name) || root!.get(name)!.type !== 'file') continue;
      const bytes = await remote.read(at(name));
      if (!bytes || !WRITE_TEST_TEXT.startsWith(bytes.toString('utf8'))) continue;
      await remote.remove(at(name)).then(
        () => root!.delete(name),
        (e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : undefined)
      );
    }
    // A folder that was there and looks empty is seen to list a file before anything is taken as missing from it. What it
    // lists then is what is there.
    if (existingSite && !madeFolder && root!.size === 0) {
      const name = `${WRITE_TEST_PREFIX}${randomBytes(8).toString('hex')}`;
      try {
        await remote.write(at(name), Buffer.from(WRITE_TEST_TEXT));
      } catch (e) {
        if (!(e instanceof ConnectionLost)) await remote.remove(at(name)).catch(() => undefined);
        fail('folder', `SiteOrigin Builder can’t put files in the folder ${folder} on the server`, e);
      }
      const seen = await remote.list(folder).catch((e: unknown) => (e instanceof ConnectionLost ? Promise.reject(e) : null));
      await remote
        .remove(at(name))
        .catch((e: unknown) => fail('folder', `The test file ${name} could not be deleted from the folder ${folder} on the server`, e));
      if (!seen?.has(name)) throw new WebServerError('failed', unlistedMessage(`The folder ${folder}`), 'folder');
      seen.delete(name);
      listings.set('.', seen);
      root = seen;
    }
    const recordEntry = root!.get(PUBLISH_RECORD);
    if (recordEntry && recordEntry.type !== 'file')
      fail('folder', `The folder ${folder} has a ${PUBLISH_RECORD} that is not a file, so Builder can't tell which files it put there`);
    /**
     * The record under `name`, or null when there is none or it doesn't read as one. One the listing shows but the
     * server won't hand over fails the upload: reading it as no record would forget the files it lists.
     */
    const readRecord = async (name: string): Promise<PublishRecord | null> => {
      if (root!.get(name)?.type !== 'file') return null;
      const bytes = await remote.read(at(name));
      if (!bytes)
        fail('folder', `Builder's record of the files it put in ${folder} (${name}) can't be read from the server. So no file was changed`);
      const parsed = parsePublishRecord(bytes!);
      if (typeof parsed !== 'string') return parsed;
      if (name === PUBLISH_RECORD)
        fail(
          'folder',
          `Builder's record of the files it put in ${folder} (${PUBLISH_RECORD}) can't be read, as ${parsed}. So no file was changed`
        );
      return null;
    };
    const current = await readRecord(PUBLISH_RECORD);
    if (current) record = current;
    else {
      // A server that can't rename over a file has the record moved aside (.old) before the new one (.part) is renamed
      // into place: a drop between leaves the newer one under its temporary name or, when that didn't read whole, the
      // older one aside. Whichever reads is put in place before anything else is written, so the next record written
      // never overwrites the only copy.
      for (const name of [PUBLISH_RECORD_TEMP, PUBLISH_RECORD_ASIDE]) {
        const found = await readRecord(name);
        if (!found) continue;
        record = found;
        await remote.rename(at(name), at(PUBLISH_RECORD));
        root!.set(PUBLISH_RECORD, root!.get(name)!);
        root!.delete(name);
        break;
      }
    }
    // The record moved aside by an earlier attempt is not needed once the record is in place.
    const aside = root!.get(PUBLISH_RECORD_ASIDE);
    if (root!.get(PUBLISH_RECORD)?.type === 'file' && aside?.type === 'file') {
      // Left alone when it can't be read: only a record of Builder's is deleted.
      const bytes = await remote.read(at(PUBLISH_RECORD_ASIDE)).catch((e: unknown) => {
        if (e instanceof ConnectionLost) throw e;
        return null;
      });
      if (bytes && typeof parsePublishRecord(bytes) !== 'string') {
        await remote.remove(at(PUBLISH_RECORD_ASIDE));
        root!.delete(PUBLISH_RECORD_ASIDE);
      }
    }
  } catch (e) {
    if (e instanceof WebServerError) throw e;
    fail('folder', `The folder ${folder} could not be read on the server`, e);
  }

  opened?.(
    `${madeFolder ? 'made' : entriesSaid(listings.get('.') ?? null)}, Builder’s record there lists ${Object.keys(record.files).length} files${record.pending ? ` and an upload stopped while ${record.pending.phase}` : ''}`
  );

  // Another project's record (#2659): its files are another website's. Asked about first; at the author's word nothing
  // of it is Builder's to go on, so nothing of it is deleted, and what this upload replaces is backed up.
  if (existingSite?.owner !== undefined && recordOfAnother(record, existingSite.owner)) {
    if (!existingSite.replace) throw new ExistingSiteError(existingSiteMessage(folder, [PUBLISH_RECORD], app), [PUBLISH_RECORD]);
    record = { version: 1, files: {} };
  }
  // In a Node.js app's folder (#3339), what Passenger serves itself, what restarts the app and what cPanel keeps there
  // (NODE_SERVER_RESERVED) is never Builder's to replace or delete, even where an earlier publish of a static site to the
  // same folder put it there: let go of. An upload of it under way is first put back as it was (below), and its
  // temporary file then cleared as the build has no such file.
  const hostKeeps = (path: string) => app && NODE_SERVER_RESERVED.includes(path.split('/')[0].toLowerCase());
  if (app) record = { ...record, files: byPath(Object.fromEntries(Object.entries(record.files).filter(([path]) => !hostKeeps(path)))) };
  const recordOwner = existingSite?.owner;

  const compared = log?.stage('compare with what is there', `${files.length} files in the website`);

  // What is there now: the folders the build, the record and its upload under way name.
  const owned = byPath<RecordedFile>(record.files);
  const leftovers = new Set(record.leftovers ?? []);
  const staged = new Map<string, PendingPut>();
  /** The folders files are in; with each folder on the way to them, which plainWay looks at too, in `dirs`. */
  const holding = new Set<string>(['.']);
  const dirs = new Set<string>(['.']);
  for (const p of [...files.map((f) => f.path), ...Object.keys(owned), ...Object.keys(record.pending?.puts ?? {}), ...leftovers]) {
    holding.add(posix.dirname(p));
    for (let dir = posix.dirname(p); !dirs.has(dir); dir = posix.dirname(dir)) dirs.add(dir);
  }
  const entryOf = async (path: string) => {
    const dir = await listing(posix.dirname(path));
    return dir?.get(posix.basename(path)) ?? null;
  };
  try {
    // Parent first, a level at a time: a folder the server listed its parent without, in any case, isn't there, nor is
    // anything below it, so none of them is asked for. On a first publish that leaves only the target folder to list. A
    // folder the server wouldn't list (or said isn't there) tells nothing of those below it: each is listed itself.
    const levels: string[][] = [];
    for (const dir of dirs) (levels[dir === '.' ? 0 : dir.split('/').length] ??= []).push(dir);
    const absent = new Set<string>();
    for (const level of levels) {
      if (!level) continue;
      await together(level, async (dir) => {
        if (dir !== '.') {
          const up = posix.dirname(dir);
          const parent = listings.get(up);
          const name = posix.basename(dir).toLowerCase();
          if (absent.has(up) || (parent && ![...parent.keys()].some((n) => n.toLowerCase() === name))) {
            absent.add(dir);
            if (!listings.has(dir)) listings.set(dir, null);
            return;
          }
        }
        try {
          await listing(dir);
        } catch (e) {
          // A folder only on the way to others is looked at again when a file needs it (plainWay), as before.
          if (e instanceof ConnectionLost || holding.has(dir)) throw e;
        }
      });
    }
  } catch (e) {
    fail('folder', `The folder ${folder} could not be read on the server`, e);
  }

  // An upload an earlier attempt left: a complete temporary file can still be put in place, and a partly uploaded one
  // picked up where it stopped; once they were being put in place, a temporary file that is gone was renamed into
  // place, so that file is Builder's in its new form. A file moved aside for one is left over, to delete.
  const partial = new Map<string, { put: PendingPut; size: number }>();
  /** Whether the file at `path` has the bytes whose digest is `digest`: read back, so nothing is taken on its size. */
  /** Whether the file at `path` has the bytes whose digest is `digest` (read back, never taken on its size), or null when the server won't hand it over. */
  const holds = async (path: string, digest: string): Promise<boolean | null> => {
    try {
      // Only listed files are asked for, so one the server doesn't hand over is unreadable, not missing.
      const bytes = await remote.read(at(path));
      return bytes ? sha256(bytes) === digest : null;
    } catch (e) {
      if (e instanceof ConnectionLost) return fail('upload', `${path} could not be read`, e);
      return null;
    }
  };
  /**
   * Whether no folder on the way to `path` is anything but a plain folder (a link, say), so nothing is written, renamed
   * or deleted outside the target folder. A folder not there yet is made as one.
   */
  const plainWay = async (path: string) => {
    for (let dir = posix.dirname(path); dir !== '.'; dir = posix.dirname(dir)) {
      const parent = await listing(posix.dirname(dir));
      const name = posix.basename(dir);
      // Under its own spelling, or failing that any other case of it, as a server that ignores case would follow.
      const entry = parent?.get(name) ?? [...(parent?.entries() ?? [])].find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];
      if (entry && entry.type !== 'dir') return false;
    }
    return true;
  };
  if (record.pending) {
    for (const [path, put] of Object.entries(record.pending.puts)) {
      const temp = await entryOf(put.temp);
      if (!temp) {
        // Gone once it was being put in place: renamed there, when the file there now has its bytes.
        const live = await entryOf(path);
        if (record.pending.phase === 'applying' && live?.type === 'file' && live.size === put.size) {
          const landed = await holds(path, put.sha256);
          // A file that may be Builder's but can't be read now is not forgotten on a guess: the upload stops.
          if (landed === null)
            fail('upload', `${path}, which an earlier upload may have put in place, can't be read from the server, so no file was changed`);
          if (landed) owned[path] = { sha256: put.sha256, size: put.size };
        }
      } else if (temp.type === 'file' && temp.size === put.size && (await holds(put.temp, put.sha256)) === true) staged.set(path, put);
      else if (temp.type === 'file' && temp.size >= RESUME_FROM_BYTES && temp.size < put.size) partial.set(path, { put, size: temp.size });
      else if (temp.type === 'file') leftovers.add(put.temp);
      const aside = asideOf(put.temp);
      const asideEntry = await entryOf(aside);
      if (asideEntry?.type !== 'file') continue;
      // Deleted only once the file in place has the new bytes: until then it may be the only whole copy of the old one.
      if (await entryOf(path)) {
        if ((await holds(path, put.sha256)) === true) leftovers.add(aside);
      } else if (!(await plainWay(path)))
        fail(
          'upload',
          `A folder on the way to ${path} is no longer a plain folder, so the file an earlier upload moved aside there was not put back`
        );
      else {
        // Moved aside, and the connection dropped before its new file took its place: it goes back first.
        try {
          await remote.rename(at(aside), at(path));
        } catch (e) {
          fail('upload', `${path}, moved aside by an earlier upload, could not be put back`, e);
        }
        const dir = await listing(posix.dirname(path));
        dir?.delete(posix.basename(aside));
        dir?.set(posix.basename(path), asideEntry);
      }
    }
    // A file of the host's an earlier upload put in place is let go of, as the record's are (hostKeeps).
    for (const path of Object.keys(owned)) if (hostKeeps(path)) delete owned[path];
  }

  // A website already there (#2659): before the first upload, the author decides; and whatever Builder is about to
  // replace that it didn't put there (the old site's pages, its .htaccess) is backed up first, before anything changes.
  if (existingSite) {
    const root = await listing('.');
    const foreign: string[] = [];
    for (const f of files) {
      const live = await entryOf(f.path);
      if (live?.type !== 'file') continue;
      const was = Object.hasOwn(owned, f.path) ? owned[f.path] : null;
      if (!was) foreign.push(f.path);
      // Builder's, and about to be replaced (as the plan below decides: other bytes, or another size there): kept first
      // when it was changed on the server since Builder put it there (an .htaccess edited in cPanel, say). Its size
      // tells, else its bytes, read back for a small file; one that can't be read is taken as changed.
      // An .htaccess is read back even when the build's is unchanged: its rules are the author's to give up.
      else if (
        (!(was.sha256 === f.sha256 && live.size === f.size) || f.path === '.htaccess') &&
        (live.size !== was.size || (live.size <= CHANGED_CHECK_BYTES && (await holds(f.path, was.sha256)) !== true))
      )
        foreign.push(f.path);
    }
    // The folder's own .htaccess, in whatever case the server spells it. A Node.js app's folder keeps cPanel's (#3339).
    if (!app)
      for (const [name, entry] of root ?? [])
        if (entry.type === 'file' && name.toLowerCase() === '.htaccess' && !Object.hasOwn(owned, name) && !foreign.includes(name))
          foreign.push(name);
    // A website there already (#2659): before the first upload, its home page or WordPress files. And on any upload, an
    // .htaccess Builder didn't write, or changed on the server since, which it would replace: its rules (a password on
    // a folder, the PHP version) end with it, so the author decides first.
    // In a Node.js app's folder, on any upload: an app's files Builder didn't put there are the author's (appFound).
    const found = app
      ? await appFound(root, owned, (name) => readOrNull(remote, at(name)))
      : !Object.keys(record.files).length && !record.pending
        ? existingSiteFound(root, owned, SITE_MARKERS)
        : [];
    // Only when the build puts an .htaccess there: one it leaves alone keeps its rules.
    const htaccess = files.some((f) => f.path === '.htaccess') ? foreign.find((p) => p.toLowerCase() === '.htaccess') : undefined;
    if (htaccess && !found.includes(htaccess)) found.push(htaccess);
    if (found.length && !existingSite.replace) throw new ExistingSiteError(existingSiteMessage(folder, found, app), found);
    // Replaced at the author's word, though the build's is the one Builder last put there: sent again, over the edit.
    if (htaccess) delete owned[htaccess];
    const toKeep = foreign.filter((p) => !state.backedUp.has(p));
    if (toKeep.length) {
      const kept: { path: string; bytes: Buffer }[] = [];
      for (const path of toKeep) {
        let bytes: Buffer | null;
        try {
          bytes = await remote.read(at(path));
        } catch (e) {
          return fail('folder', `${path}, which the upload would replace, could not be read for the backup, so nothing was changed`, e);
        }
        if (!bytes) fail('folder', `${path}, which the upload would replace, could not be read for the backup, so nothing was changed`);
        kept.push({ path, bytes: bytes! });
      }
      try {
        await existingSite.backup(kept);
      } catch (e) {
        fail('folder', `The files the upload would replace could not be backed up on this computer, so nothing was changed`, e);
      }
      for (const p of toKeep) state.backedUp.add(p);
      log?.note(`backed up ${kept.length} files there that Builder didn’t put there (${total(kept, (f) => f.bytes.length)} bytes)`);
    }
  }

  // The plan: what to send (from where a partly uploaded file stopped), what to put in place from a temporary file
  // already there, and what to delete.
  const id = randomBytes(8).toString('hex');
  const puts = byPath<PendingPut>();
  const toSend: { file: DeployFile; resumeFrom: number }[] = [];
  let unchanged = 0;
  let placedBefore = 0;
  const wanted = new Set(files.map((f) => f.path));
  for (const f of files) {
    const live = await entryOf(f.path);
    const was = owned[f.path];
    if (was && was.sha256 === f.sha256 && live?.type === 'file' && live.size === f.size) {
      if (state.placed.has(f.path)) placedBefore++;
      else unchanged++;
      continue;
    }
    if (live && live.type !== 'file')
      fail('upload', `The server has a folder or link at ${f.path}, where the website has a file, so it was not uploaded`);
    if (!(await plainWay(f.path)))
      fail('upload', `A folder on the way to ${f.path} is a link or a file on the server, so nothing was uploaded through it`);
    const earlier = staged.get(f.path);
    const cut = partial.get(f.path);
    if (earlier && earlier.sha256 === f.sha256 && earlier.size === f.size) {
      puts[f.path] = earlier;
      staged.delete(f.path);
    } else if (cut && cut.put.sha256 === f.sha256 && cut.put.size === f.size) {
      puts[f.path] = cut.put;
      partial.delete(f.path);
      toSend.push({ file: f, resumeFrom: cut.size });
    } else {
      puts[f.path] = { sha256: f.sha256, size: f.size, temp: tempPathOf(f.path, id) };
      toSend.push({ file: f, resumeFrom: 0 });
    }
  }
  for (const put of staged.values()) leftovers.add(put.temp);
  for (const { put } of partial.values()) leftovers.add(put.temp);
  const deletes: string[] = [];
  // The file the app starts from until the selector starts it from the build's own (#3341): left in place, and listed.
  for (const path of Object.keys(owned)) if (!wanted.has(path) && path !== hold) deletes.push(path);
  for (const temp of [...leftovers]) if (!(await entryOf(temp)) || !(await plainWay(temp))) leftovers.delete(temp);
  const putCount = Object.keys(puts).length;
  const toPlace = total(Object.values(puts), (p) => p.size);
  const left = total(toSend, ({ file, resumeFrom }) => file.size - resumeFrom);
  compared?.(
    `${toSend.length} files to send (${left} bytes), ${unchanged + placedBefore} skipped as already there (${total(files, (f) => f.size) - toPlace} bytes), ${putCount - toSend.length} sent by an earlier upload (${toPlace - total(toSend, ({ file }) => file.size)} bytes), ${deletes.length} to delete, ${leftovers.size} left over to clear`
  );
  progress.total = putCount;
  progress.done = putCount - toSend.length;
  say('upload');
  const nothingToChange = putCount === 0 && deletes.length === 0 && leftovers.size === 0 && !record.pending;
  // A Node.js app's record names the publish its files are (#3340): one that changes no file still names itself there.
  if (nothingToChange && record.deployId === deployId)
    return { uploaded: placedBefore, unchanged, deleted: state.deleted, kept: [...state.kept] };

  const step = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    if (signal.aborted) throw new ConnectionLost('canceled');
    try {
      return await run();
    } catch (e) {
      return fail('upload', what, e);
    }
  };
  /**
   * Put file `from` in place at `to`. A server that won't rename over a file gets the file there moved aside first and
   * put back when the rename still fails, so the old file stays whole and in place on every path but a dropped
   * connection, which the record picks up from.
   */
  /** The old files being written back, one at a time whatever their size: their bytes are held while they are. */
  let writingBack: Promise<unknown> = Promise.resolve();
  const replace = async (from: string, to: string, aside: string, existed: boolean) => {
    try {
      await remote.rename(at(from), at(to));
      return;
    } catch (e) {
      if (e instanceof ConnectionLost || !existed) throw e;
    }
    await remote.rename(at(to), at(aside));
    try {
      await remote.rename(at(from), at(to));
    } catch (e) {
      if (e instanceof ConnectionLost) throw e;
      try {
        await remote.rename(at(aside), at(to));
      } catch (back) {
        // A server that won't rename into this name at all gets the old file's bytes written back to it instead.
        if (back instanceof ConnectionLost) throw back;
        const writeBack = async () => {
          const bytes = await remote.read(at(aside));
          if (!bytes) throw back;
          await remote.write(at(to), bytes);
          await remote.remove(at(aside));
        };
        const turn = writingBack.then(writeBack, writeBack);
        writingBack = turn.catch(() => {});
        await turn;
      }
      throw e;
    }
    await remote.remove(at(aside));
  };
  let recordThere = !!(await listing('.'))?.get(PUBLISH_RECORD);
  const writeRecord = async (next: PublishRecord) => {
    // Marked as this project's app where the selector keeps it, now or (by this project's record) before.
    const mark = app && (managed !== null || (record.app === true && record.owner === recordOwner));
    const bytes = Buffer.from(
      JSON.stringify({ ...next, ...(recordOwner !== undefined ? { owner: recordOwner } : {}), ...(mark ? { app: true } : {}) })
    );
    await remote.write(at(PUBLISH_RECORD_TEMP), bytes);
    await replace(PUBLISH_RECORD_TEMP, PUBLISH_RECORD, PUBLISH_RECORD_ASIDE, recordThere);
    recordThere = true;
  };
  /** What the record says once every file is in place: each file's digest and size, and for an app, this publish. */
  const final = (): PublishRecord => {
    const next = byPath<RecordedFile>();
    for (const f of files) next[f.path] = { sha256: f.sha256, size: f.size };
    if (hold !== null && owned[hold] && !next[hold]) next[hold] = owned[hold];
    return { version: 1, files: next, ...(deployId ? { deployId } : {}) };
  };
  if (nothingToChange) {
    const named = log?.stage('write record');
    await step('The record of the upload could not be written to the server', () => writeRecord(final()));
    named?.();
    return { uploaded: placedBefore, unchanged, deleted: state.deleted, kept: [...state.kept] };
  }

  // 1. Say what is about to be written, before writing any of it.
  const recorded = log?.stage('write record');
  await step('The record of the upload could not be written to the server', () =>
    writeRecord({ version: 1, files: owned, pending: { phase: 'staging', puts }, ...(leftovers.size ? { leftovers: [...leftovers] } : {}) })
  );
  await together([...leftovers], (temp) =>
    step(`A file left over from an earlier upload (${temp}) could not be deleted`, () => remote.remove(at(temp)))
  );

  recorded?.();

  // 2. Each file to its temporary name, its folder made first when the server has none: several at a time, each
  // folder made once, before the first file that goes in it.
  const made = new Map<string, Promise<void>>();
  const ensureDir = (dir: string): Promise<void> => {
    if (dir === '.') return Promise.resolve();
    let making = made.get(dir);
    if (!making) {
      making = (async () => {
        const parent = posix.dirname(dir);
        await ensureDir(parent);
        const entry = (await listing(parent))?.get(posix.basename(dir));
        if (entry && entry.type !== 'dir')
          fail('upload', `The server has a file at ${dir}, where the website has a folder, so it was not uploaded`);
        if (!entry) {
          await remote.mkdir(at(dir));
          listings.set(dir, new Map());
          listings.get(parent)?.set(posix.basename(dir), { type: 'dir', size: 0 });
        }
      })();
      made.set(dir, making);
    }
    return making;
  };
  const sent = log?.stage('send files', `${toSend.length} files, ${left} bytes`);
  /** What was sent, which is the whole file when a partly uploaded one could not be picked up. */
  let sentBytes = 0;
  await togetherByCase(
    toSend,
    ({ file }) => file.path,
    async ({ file: f, resumeFrom }) => {
      await step(`${f.path} could not be uploaded`, async () => {
        await ensureDir(posix.dirname(f.path));
        if (signal.aborted) throw new ConnectionLost('canceled');
        const bytes = await f.read();
        if (signal.aborted) throw new ConnectionLost('canceled');
        const temp = at(puts[f.path].temp);
        if (resumeFrom > 0 && (await resumed(remote, temp, bytes, resumeFrom))) return void (sentBytes += bytes.length - resumeFrom);
        await remote.write(temp, bytes);
        sentBytes += bytes.length;
      });
      progress.done++;
      say('upload');
    },
    // A file picked up where it stopped holds what reached the server too, while the two are compared.
    ({ file, resumeFrom }) => file.size + resumeFrom
  );

  sent?.(`${toSend.length} files, ${sentBytes} bytes`);

  // 3. Put them in place, then delete what the build no longer has, saying first that this has begun. A file that is
  // gone from the record's list since, or changed on the server since Builder put it there, is not Builder's to delete.
  await step('The record of the upload could not be written to the server', () =>
    writeRecord({ version: 1, files: owned, pending: { phase: 'applying', puts } })
  );
  state.live = true;
  const placed = log?.stage('put files in place', `${putCount} files`);
  await togetherByCase(
    Object.entries(puts),
    ([path]) => path,
    async ([path, put]) => {
      // Counted before the rename is asked for: a rename that lands with its reply lost is found in place next attempt.
      state.placed.add(path);
      // Any file there, in any case: a server that ignores case refuses to rename over it under another spelling too.
      const dir = await listing(posix.dirname(path));
      const folded = posix.basename(path).toLowerCase();
      const existed = [...(dir?.entries() ?? [])].some(([name, e]) => e.type === 'file' && name.toLowerCase() === folded);
      await step(`${path} could not be put in place`, () => replace(put.temp, path, asideOf(put.temp), existed));
    }
  );
  placed?.();
  const cleared = log?.stage('delete old files', `${deletes.length} files`);
  const wantedFolded = new Map([...wanted].map((p) => [p.toLowerCase(), p]));
  /**
   * Whether `path` and `spelling`, the same but for case, are two files on this server: at the first part where they
   * differ, a server that heeds case lists both names; one that ignores case lists only one, the same file.
   */
  const twoFiles = async (path: string, spelling: string) => {
    const a = path.split('/');
    const b = spelling.split('/');
    const i = a.findIndex((part, n) => part !== b[n]);
    const parent = i === 0 ? '.' : a.slice(0, i).join('/');
    const fresh = await step(`The folder of ${path} could not be read`, () => remote.list(at(parent)));
    return !!fresh?.has(a[i]) && fresh.has(b[i]);
  };
  await together(
    deletes,
    async (path) => {
      const spelling = wantedFolded.get(path.toLowerCase());
      if (spelling && !(await twoFiles(path, spelling))) return;
      const live = await entryOf(path);
      if (live?.type !== 'file') return;
      if (!(await plainWay(path))) {
        state.kept.add(path);
        return;
      }
      const bytes =
        live.size === owned[path].size
          ? await step(`${path}, from the previous publish, could not be read`, () => remote.read(at(path)))
          : undefined;
      if (bytes === null) return;
      if (!bytes || sha256(bytes) !== owned[path].sha256) {
        state.kept.add(path);
        return;
      }
      await step(`${path}, from the previous publish, could not be deleted`, () => remote.remove(at(path)));
      state.deleted++;
    },
    (path) => owned[path].size
  );

  cleared?.(`${state.deleted} deleted, ${state.kept.size} kept as changed on the server`);

  // 4. The record of what is there now.
  const finished = log?.stage('write record');
  await step('The record of the upload could not be written to the server', () => writeRecord(final()));
  finished?.();
  return { uploaded: putCount + placedBefore, unchanged, deleted: state.deleted, kept: [...state.kept] };
}

/**
 * Ask the Node.js app in `folder` to restart (#3339): its restart file (NODE_APP_RESTART_FILE) written afresh, in a tmp/
 * folder made when there is none, so its new modification time has Passenger (or LiteSpeed's lsnode.js) start the app
 * again at its next request, from the files just put in place. Never in Builder's record: the host's to keep.
 *
 * With `release`, the release file (NODE_APP_RELEASE_FILE) beside it is written first (#3340), naming that release with
 * the key the app's folder already keeps (one is made when it has none), so the app that starts reads it. Gives back
 * what it names; null without `release`.
 */
async function restartApp(
  remote: RemoteFolder,
  folder: string,
  signal: AbortSignal,
  log?: WebServerLog,
  release?: { release: string; deployId: string; key?: string; chosen?: (key: string) => void },
  /** Whether the restart file is written: not where the server's Node.js selector restarts the app (#3341). */
  touch = true
): Promise<AppRelease | null> {
  if (signal.aborted) throw new ConnectionLost('canceled');
  const dir = posix.dirname(NODE_APP_RESTART_FILE);
  const root = await remote.list(folder);
  if (!root) throw new Error(`the app’s folder ${folder} can’t be opened any more`);
  const entry = root.get(dir);
  if (entry && entry.type !== 'dir') throw new Error(`${dir} in the app’s folder is not a plain folder`);
  if (!entry) await remote.mkdir(remoteOf(folder, dir));
  else {
    // Written only as files of their own, in any case the server spells them: a link there would have the write go
    // wherever it points. A folder that won't list them can't show they aren't.
    const listed = await remote.list(remoteOf(folder, dir));
    if (!listed) throw new Error(`${dir} in the app’s folder can’t be listed`);
    for (const file of [...(release ? [NODE_APP_RELEASE_FILE] : []), ...(touch ? [NODE_APP_RESTART_FILE] : [])]) {
      const name = posix.basename(file).toLowerCase();
      if ([...listed].some(([n, e]) => n.toLowerCase() === name && e.type !== 'file'))
        throw new Error(`${file} in the app’s folder is not a plain file`);
    }
  }
  let named: AppRelease | null = null;
  if (release) {
    if (signal.aborted) throw new ConnectionLost('canceled');
    const releasing = log?.stage('name release', NODE_APP_RELEASE_FILE);
    // The key the app running now holds, so it can say it runs another release; any other file there is replaced.
    const key = release.key ?? readReleaseFile(await readOrNull(remote, remoteOf(folder, NODE_APP_RELEASE_FILE)))?.key ?? newReleaseKey();
    release.chosen?.(key);
    await remote.write(
      remoteOf(folder, NODE_APP_RELEASE_FILE),
      Buffer.from(releaseFileText({ key, release: release.release, deployId: release.deployId }))
    );
    named = { key, release: release.release };
    releasing?.();
  }
  if (!touch) return named;
  if (signal.aborted) throw new ConnectionLost('canceled');
  const asked = log?.stage('restart app', NODE_APP_RESTART_FILE);
  await remote.write(
    remoteOf(folder, NODE_APP_RESTART_FILE),
    Buffer.from(`SiteOrigin Builder published a new version at ${new Date().toISOString()}.\n`)
  );
  asked?.();
  return named;
}

/**
 * Ask the Node.js app in the target folder to restart again (#3340), for the publish `deployId` only: once its files'
 * record and its release file both still name that publish, with no upload under way since, only the restart file is
 * written, and the release the app is to answer as is given back. Throws WebServerError, naming the step it failed at.
 */
export async function restartWebServerApp(
  request: { target: WebServerTarget; deployId: string; signal: AbortSignal; log?: WebServerLog },
  connect: WebServerConnector
): Promise<AppRelease> {
  const { target, deployId, signal, log } = request;
  const folder = normalizeFolder(target.folder);
  const remote = await openRemote(connect, target, signal, log);
  const onAbort = () => remote.close();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const looked = log?.stage('look at folder');
    const root = await remote.list(folder).catch((e: unknown) => (e instanceof FolderRefused ? null : Promise.reject(e)));
    if (!root) throw new WebServerError('not-found', appFolderMissingMessage(folder), 'folder');
    const recordBytes = root.get(PUBLISH_RECORD)?.type === 'file' ? await readOrNull(remote, remoteOf(folder, PUBLISH_RECORD)) : null;
    const record = recordBytes ? parsePublishRecord(recordBytes) : null;
    // Read only as a file of its own, in any case the server spells it: a link there names whatever it points at.
    const dir = posix.dirname(NODE_APP_RELEASE_FILE);
    const listed = root.get(dir)?.type === 'dir' ? await remote.list(remoteOf(folder, dir)) : null;
    const name = posix.basename(NODE_APP_RELEASE_FILE).toLowerCase();
    const entries = listed ? [...listed].filter(([n]) => n.toLowerCase() === name) : [];
    const plain = entries.length === 1 && entries[0][1].type === 'file';
    const file = plain ? readReleaseFile(await readOrNull(remote, remoteOf(folder, NODE_APP_RELEASE_FILE))) : null;
    looked?.();
    // Another publish since, finished or not, or files changed by hand under Builder's record: restarting would start
    // them, and the check would take them for this publish's.
    if (!record || typeof record === 'string' || record.pending || record.deployId !== deployId || file?.deployId !== deployId)
      throw new WebServerError(
        'failed',
        `The app’s folder ${folder} no longer holds just what this publish put there, so the app wasn’t asked to restart. Publish again to put the website there and restart it.`,
        'folder'
      );
    await restartApp(remote, folder, signal, log);
    return { key: file.key, release: file.release };
  } catch (e) {
    log?.stopped(signal.aborted ? 'canceled' : e);
    if (signal.aborted) throw new WebServerError('cancelled', HOSTING_CANCELLED, 'restart');
    if (e instanceof WebServerError) throw e;
    throw new WebServerError(
      'failed',
      `SiteOrigin Builder couldn’t ask the app to restart (${reasonOf(e, credentialSecrets(target)).replace(/\.$/, '')}). Try again, or restart the app in cPanel’s Setup Node.js App.`,
      'restart'
    );
  } finally {
    signal.removeEventListener('abort', onAbort);
    remote.close();
  }
}

const total = <T>(items: readonly T[], size: (item: T) => number): number => items.reduce((sum, item) => sum + size(item), 0);

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

/**
 * Run `work` on each of `items`, at most `limit` at once (#3290) and, given a `budget`, with no more than `budget.max`
 * of their weight under way at once (an item over it runs alone). Resolves to the results in the items' order. The
 * first failure stops any more starting, and is thrown once those under way have settled, so nothing is still running
 * on the connection when the caller goes on (to close it, or to reconnect). A lost connection among the failures is
 * thrown in place of any other, so the upload reconnects and finds what the others left.
 */
export function inParallel<T, R>(
  items: readonly T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
  budget?: { weight: (item: T) => number; max: number }
): Promise<R[]> {
  const cap = limit >= 1 ? Math.floor(limit) : 1;
  const results: R[] = new Array<R>(items.length);
  let next = 0;
  let running = 0;
  let held = 0;
  let failure: { error: unknown } | null = null;
  return new Promise<R[]>((resolve, reject) => {
    const pump = () => {
      while (!failure && next < items.length && running < cap) {
        let weight = 0;
        try {
          weight = budget ? Math.max(0, budget.weight(items[next])) : 0;
        } catch (e) {
          failure = { error: e };
          break;
        }
        if (running > 0 && held + weight > (budget?.max ?? Infinity)) break;
        const i = next++;
        running++;
        held += weight;
        let run: Promise<R>;
        try {
          run = work(items[i], i);
        } catch (e) {
          // Thrown before it could be awaited: nothing more starts, as for any failure.
          failure ??= { error: e };
          run = Promise.reject(e);
        }
        void run
          .then(
            (r) => void (results[i] = r),
            (e: unknown) => {
              if (!failure || (e instanceof ConnectionLost && !(failure.error instanceof ConnectionLost))) failure = { error: e };
            }
          )
          .finally(() => {
            running--;
            held -= weight;
            pump();
          });
      }
      if (running === 0 && (failure || next >= items.length)) {
        if (failure) reject(failure.error);
        else resolve(results);
      }
    };
    pump();
  });
}

/**
 * Finish a partly uploaded temporary file from where it stopped, when what is there is the start of `bytes`: false
 * when it isn't, or the server won't add to a file, so it is sent again whole.
 */
async function resumed(remote: RemoteFolder, temp: string, bytes: Buffer, from: number): Promise<boolean> {
  const there = await remote.read(temp).catch((e: unknown) => {
    if (e instanceof ConnectionLost) throw e;
    return null;
  });
  if (!there || there.length !== from || from >= bytes.length || !there.equals(bytes.subarray(0, from))) return false;
  try {
    await remote.append(temp, bytes.subarray(from), from);
    return true;
  } catch (e) {
    if (e instanceof ConnectionLost) throw e;
    return false;
  }
}
