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
import { HostingError, type DeployFile } from './provider';

/** The step an upload was at when it failed, named in its error. */
export type WebServerStep = 'connect' | 'authenticate' | 'folder' | 'upload';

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
  constructor(
    code: HostingErrorCode,
    message: string,
    readonly step: WebServerStep,
    /** Set with the code `untrusted-server`: what to show the author to accept. */
    readonly identity?: WebServerIdentity
  ) {
    super(code, message);
    this.name = 'WebServerError';
  }
}

/** A connection that dropped (or was closed under the upload): the next attempt picks up from what is there. */
export class ConnectionLost extends Error {
  /** The step the upload was at, once known. */
  step?: WebServerStep;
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
  /** Close the connection, whatever is under way. */
  close(): void;
}

/** Opens a signed-in connection, or throws WebServerError at the `connect` or `authenticate` step. */
export type WebServerConnector = (target: WebServerTarget, signal: AbortSignal) => Promise<RemoteFolder>;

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
  /** How many times a dropped connection is opened again within this upload; 1 when not given. */
  reconnects?: number;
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
}

/** The record of what Builder put in the target folder, at its root. */
export const PUBLISH_RECORD = '.siteorigin-publish.json';
/** The record as it is written, before it is renamed into place. */
export const PUBLISH_RECORD_TEMP = '.siteorigin-publish.json.part';
/** The record moved aside, on a server that won't rename over a file, while its new one is renamed into place. */
export const PUBLISH_RECORD_ASIDE = '.siteorigin-publish.json.old';
/** A partly uploaded file is picked up where it stopped from this size on; a smaller one is sent again whole. */
const RESUME_FROM_BYTES = 64 * 1024;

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
  files: Record<string, RecordedFile>;
  pending?: { phase: 'staging' | 'applying'; puts: Record<string, PendingPut> };
  leftovers?: string[];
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
  return !!r && typeof r === 'object' && typeof r.sha256 === 'string' && DIGEST.test(r.sha256) && Number.isSafeInteger(r.size) && r.size >= 0;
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
  if (!r || typeof r !== 'object' || r.version !== 1 || !r.files || typeof r.files !== 'object' || Array.isArray(r.files)) return 'it is not a record this version of Builder writes';
  for (const [path, file] of Object.entries(r.files)) if (!pathOk(path) || reserved(path) || !recordedOk(file)) return `it lists ${JSON.stringify(path).slice(0, 80)}, which is not a file Builder writes`;
  if (r.pending !== undefined) {
    const p = r.pending;
    if (!p || typeof p !== 'object' || (p.phase !== 'staging' && p.phase !== 'applying') || !p.puts || typeof p.puts !== 'object' || Array.isArray(p.puts)) return 'its upload under way is not one Builder writes';
    for (const [path, put] of Object.entries(p.puts)) {
      if (!pathOk(path) || reserved(path) || !recordedOk(put) || !pathOk(put.temp) || !isTempOf(put.temp, path)) return 'its upload under way is not one Builder writes';
    }
  }
  if (r.leftovers !== undefined) {
    if (!Array.isArray(r.leftovers) || !r.leftovers.every((t) => pathOk(t) && TEMP_NAME.test(posix.basename(t)))) return 'its left-over files are not ones Builder writes';
  }
  return {
    version: 1,
    files: byPath(r.files),
    ...(r.pending ? { pending: { phase: r.pending.phase, puts: byPath(r.pending.puts) } } : {}),
    ...(r.leftovers?.length ? { leftovers: r.leftovers } : {})
  };
}

const remoteOf = (folder: string, path: string) => (folder === '.' ? path : posix.join(folder, path));

/** The target folder as the server is asked for it: `.` for the home folder, without a trailing slash. */
export function normalizeFolder(folder: string): string {
  const trimmed = folder.trim();
  if (trimmed === '' || trimmed === '.' || trimmed === './') return '.';
  const n = posix.normalize(trimmed.replace(/\/+$/, '') || '/');
  return n === '' ? '.' : n;
}

/** What went wrong, in a few words fit to show: never a password, and never a whole reply from the server. */
export function reasonOf(e: unknown, secrets: readonly (string | undefined)[] = []): string {
  let text = (e instanceof Error ? e.message : String(e)).replace(/\s+/g, ' ').trim();
  for (const s of secrets) if (s && s.length >= 3) text = text.split(s).join('***');
  if (text.length > 200) text = `${text.slice(0, 199)}…`;
  return text || 'no reason was given';
}

const cancelled = (live: boolean) =>
  live
    ? new WebServerError('outcome-unknown', 'Publishing was canceled while files were being put in place, so the server may have some of the new version. Publish again to finish it.', 'upload')
    : new WebServerError('cancelled', HOSTING_CANCELLED, 'upload');

/**
 * Upload `files` (a built website, as publish.ts lists it) to the target folder, sending only what changed, and
 * delete the files of the previous publish the build no longer has. Throws WebServerError naming the step it failed
 * at; `untrusted-server` carries the identity the author must accept first.
 */
export async function uploadToWebServer(request: WebServerUploadRequest, connect: WebServerConnector): Promise<WebServerUploadResult> {
  const { target, files, signal } = request;
  const folder = normalizeFolder(target.folder);
  for (const f of files) {
    if (!pathOk(f.path) || !DIGEST.test(f.sha256)) throw new WebServerError('invalid', `${f.path} is not a file path that can be uploaded.`, 'upload');
    if (reserved(f.path)) throw new WebServerError('invalid', `The website has a file named ${f.path}, a name Builder keeps for its own record on the server, so it was not uploaded.`, 'upload');
  }
  const progress = { done: 0, total: 0 };
  const say = (step: WebServerStep) => request.onProgress?.({ step, done: progress.done, total: progress.total });
  let attemptsLeft = Math.max(0, request.reconnects ?? 1);
  // Whether a file may already have been put in place or deleted, in this attempt or an earlier one; and the files an
  // earlier attempt of this upload put in place, which count as uploaded when a later attempt finds them there.
  const state = { live: false, placed: new Set<string>(), deleted: 0, kept: new Set<string>() };
  for (;;) {
    if (signal.aborted) throw cancelled(state.live);
    say('connect');
    let remote: RemoteFolder;
    try {
      remote = await connect(target, signal);
    } catch (e) {
      if (signal.aborted) throw cancelled(state.live);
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
      return await uploadOnce(remote, folder, files, signal, progress, say, state, target);
    } catch (e) {
      if (signal.aborted) throw cancelled(state.live);
      if (e instanceof ConnectionLost && attemptsLeft > 0) {
        attemptsLeft--;
        continue;
      }
      if (e instanceof WebServerError) {
        // Once files are going into place, a failure leaves some of the new version live: the author must know.
        if (state.live && e.code === 'failed') throw new WebServerError('outcome-unknown', `${e.message} Some of the new version may already be on the server: publish again to finish it.`, e.step);
        throw e;
      }
      const reason = reasonOf(e, [target.password, target.passphrase]);
      if (e instanceof ConnectionLost) {
        throw new WebServerError(
          state.live ? 'outcome-unknown' : 'failed',
          `The connection to the server dropped (${reason}). ${state.live ? 'The server may have some of the new version: publish' : 'Publish'} again to pick up where it stopped.`,
          e.step ?? 'upload'
        );
      }
      throw new WebServerError(state.live ? 'outcome-unknown' : 'failed', `The upload failed: ${reason}.${state.live ? ' Some of the new version may already be on the server: publish again to finish it.' : ''}`, 'upload');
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
  state: { live: boolean; placed: Set<string>; deleted: number; kept: Set<string> },
  target: WebServerTarget
): Promise<WebServerUploadResult> {
  const at = (path: string) => remoteOf(folder, path);
  const fail = (step: WebServerStep, message: string, e?: unknown): never => {
    if (e instanceof ConnectionLost) {
      e.step ??= step;
      throw e;
    }
    if (e instanceof WebServerError) throw e;
    throw new WebServerError('failed', e === undefined ? message : `${message}: ${reasonOf(e, [target.password, target.passphrase])}.`, step);
  };

  // The folder: made when it isn't there, and its record read.
  say('folder');
  const listings = new Map<string, Map<string, RemoteEntry> | null>();
  const listing = async (dir: string) => {
    if (!listings.has(dir)) listings.set(dir, await remote.list(at(dir)));
    return listings.get(dir)!;
  };
  try {
    if ((await remote.list(folder)) === null) {
      const parts = folder === '.' ? [] : folder.split('/');
      for (let i = 1; i <= parts.length; i++) {
        const dir = parts.slice(0, i).join('/') || '/';
        if (dir === '/' || (await remote.list(dir)) !== null) continue;
        await remote.mkdir(dir);
      }
    }
  } catch (e) {
    fail('folder', `The folder ${folder} could not be opened or made on the server`, e);
  }
  let record: PublishRecord = { version: 1, files: {} };
  try {
    const root = await listing('.');
    if (root === null) fail('folder', `The folder ${folder} could not be opened on the server`);
    const recordEntry = root!.get(PUBLISH_RECORD);
    if (recordEntry && recordEntry.type !== 'file') fail('folder', `The folder ${folder} has a ${PUBLISH_RECORD} that is not a file, so Builder can't tell which files it put there`);
    /**
     * The record under `name`, or null when there is none or it doesn't read as one. One the listing shows but the
     * server won't hand over fails the upload: reading it as no record would forget the files it lists.
     */
    const readRecord = async (name: string): Promise<PublishRecord | null> => {
      if (root!.get(name)?.type !== 'file') return null;
      const bytes = await remote.read(at(name));
      if (!bytes) fail('folder', `Builder's record of the files it put in ${folder} (${name}) can't be read from the server. So no file was changed`);
      const parsed = parsePublishRecord(bytes!);
      if (typeof parsed !== 'string') return parsed;
      if (name === PUBLISH_RECORD) fail('folder', `Builder's record of the files it put in ${folder} (${PUBLISH_RECORD}) can't be read, as ${parsed}. So no file was changed`);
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

  // What is there now: the folders the build, the record and its upload under way name.
  const owned = byPath<RecordedFile>(record.files);
  const leftovers = new Set(record.leftovers ?? []);
  const staged = new Map<string, PendingPut>();
  const dirs = new Set<string>(['.']);
  for (const p of [...files.map((f) => f.path), ...Object.keys(owned), ...Object.keys(record.pending?.puts ?? {}), ...leftovers]) dirs.add(posix.dirname(p));
  const entryOf = async (path: string) => {
    const dir = await listing(posix.dirname(path));
    return dir?.get(posix.basename(path)) ?? null;
  };
  try {
    for (const dir of dirs) await listing(dir);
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
          if (landed === null) fail('upload', `${path}, which an earlier upload may have put in place, can't be read from the server, so no file was changed`);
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
      }
      else if (!(await plainWay(path))) fail('upload', `A folder on the way to ${path} is no longer a plain folder, so the file an earlier upload moved aside there was not put back`);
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
    if (live && live.type !== 'file') fail('upload', `The server has a folder or link at ${f.path}, where the website has a file, so it was not uploaded`);
    if (!(await plainWay(f.path))) fail('upload', `A folder on the way to ${f.path} is a link or a file on the server, so nothing was uploaded through it`);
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
  for (const path of Object.keys(owned)) if (!wanted.has(path)) deletes.push(path);
  for (const temp of [...leftovers]) if (!(await entryOf(temp)) || !(await plainWay(temp))) leftovers.delete(temp);
  const putCount = Object.keys(puts).length;
  progress.total = putCount;
  progress.done = putCount - toSend.length;
  say('upload');
  if (putCount === 0 && deletes.length === 0 && leftovers.size === 0 && !record.pending) {
    return { uploaded: placedBefore, unchanged, deleted: state.deleted, kept: [...state.kept] };
  }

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
        const bytes = await remote.read(at(aside));
        if (!bytes) throw back;
        await remote.write(at(to), bytes);
        await remote.remove(at(aside));
      }
      throw e;
    }
    await remote.remove(at(aside));
  };
  let recordThere = !!(await listing('.'))?.get(PUBLISH_RECORD);
  const writeRecord = async (next: PublishRecord) => {
    const bytes = Buffer.from(JSON.stringify(next));
    await remote.write(at(PUBLISH_RECORD_TEMP), bytes);
    await replace(PUBLISH_RECORD_TEMP, PUBLISH_RECORD, PUBLISH_RECORD_ASIDE, recordThere);
    recordThere = true;
  };

  // 1. Say what is about to be written, before writing any of it.
  await step('The record of the upload could not be written to the server', () => writeRecord({ version: 1, files: owned, pending: { phase: 'staging', puts }, ...(leftovers.size ? { leftovers: [...leftovers] } : {}) }));
  for (const temp of leftovers) await step(`A file left over from an earlier upload (${temp}) could not be deleted`, () => remote.remove(at(temp)));

  // 2. Each file to its temporary name, its folder made first when the server has none.
  const made = new Set<string>();
  const ensureDir = async (dir: string) => {
    if (dir === '.' || made.has(dir)) return;
    const parent = posix.dirname(dir);
    await ensureDir(parent);
    const entry = (await listing(parent))?.get(posix.basename(dir));
    if (entry && entry.type !== 'dir') fail('upload', `The server has a file at ${dir}, where the website has a folder, so it was not uploaded`);
    if (!entry) {
      await remote.mkdir(at(dir));
      listings.set(dir, new Map());
      listings.get(parent)?.set(posix.basename(dir), { type: 'dir', size: 0 });
    }
    made.add(dir);
  };
  for (const { file: f, resumeFrom } of toSend) {
    await step(`${f.path} could not be uploaded`, async () => {
      await ensureDir(posix.dirname(f.path));
      const bytes = await f.read();
      if (signal.aborted) throw new ConnectionLost('canceled');
      const temp = at(puts[f.path].temp);
      if (resumeFrom > 0 && (await resumed(remote, temp, bytes, resumeFrom))) return;
      await remote.write(temp, bytes);
    });
    progress.done++;
    say('upload');
  }

  // 3. Put them in place, then delete what the build no longer has, saying first that this has begun. A file that is
  // gone from the record's list since, or changed on the server since Builder put it there, is not Builder's to delete.
  await step('The record of the upload could not be written to the server', () => writeRecord({ version: 1, files: owned, pending: { phase: 'applying', puts } }));
  state.live = true;
  for (const [path, put] of Object.entries(puts)) {
    // Counted before the rename is asked for: a rename that lands with its reply lost is found in place next attempt.
    state.placed.add(path);
    // Any file there, in any case: a server that ignores case refuses to rename over it under another spelling too.
    const dir = await listing(posix.dirname(path));
    const folded = posix.basename(path).toLowerCase();
    const existed = [...(dir?.entries() ?? [])].some(([name, e]) => e.type === 'file' && name.toLowerCase() === folded);
    await step(`${path} could not be put in place`, () => replace(put.temp, path, asideOf(put.temp), existed));
  }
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
  for (const path of deletes) {
    const spelling = wantedFolded.get(path.toLowerCase());
    if (spelling && !(await twoFiles(path, spelling))) continue;
    const live = await entryOf(path);
    if (live?.type !== 'file') continue;
    if (!(await plainWay(path))) {
      state.kept.add(path);
      continue;
    }
    const bytes = live.size === owned[path].size ? await step(`${path}, from the previous publish, could not be read`, () => remote.read(at(path))) : undefined;
    if (bytes === null) continue;
    if (!bytes || sha256(bytes) !== owned[path].sha256) {
      state.kept.add(path);
      continue;
    }
    await step(`${path}, from the previous publish, could not be deleted`, () => remote.remove(at(path)));
    state.deleted++;
  }

  // 4. The record of what is there now.
  const next = byPath<RecordedFile>();
  for (const f of files) next[f.path] = { sha256: f.sha256, size: f.size };
  await step('The record of the upload could not be written to the server', () => writeRecord({ version: 1, files: next }));
  return { uploaded: putCount + placedBefore, unchanged, deleted: state.deleted, kept: [...state.kept] };
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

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
