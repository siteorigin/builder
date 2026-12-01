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
import { randomBytes } from 'node:crypto';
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
export class ConnectionLost extends Error {}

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
  /** Make folder `path`, whose parent exists. */
  mkdir(path: string): Promise<void>;
  /** Rename file `from` to `to`, replacing a file at `to`. */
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
}

/** The record of what Builder put in the target folder, at its root. */
export const PUBLISH_RECORD = '.siteorigin-publish.json';
/** The record as it is written, before it is renamed into place. */
export const PUBLISH_RECORD_TEMP = '.siteorigin-publish.json.part';

const DIGEST = /^[0-9a-f]{64}$/;
/** A file's temporary name while it is uploaded: beside it, hidden, with the upload's id. */
const TEMP_NAME = /^\.(.+)\.([0-9a-f]{16})\.so-part$/;

export const tempPathOf = (path: string, id: string): string => {
  const dir = posix.dirname(path);
  const name = `.${posix.basename(path)}.${id}.so-part`;
  return dir === '.' ? name : `${dir}/${name}`;
};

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
  v.split('/').every((p) => p !== '' && p !== '.' && p !== '..');

/** Whether `path` is a name Builder keeps for itself: its record, or a temporary file. */
const reserved = (path: string) => path === PUBLISH_RECORD || path === PUBLISH_RECORD_TEMP || TEMP_NAME.test(posix.basename(path));

const isTempOf = (temp: string, path: string): boolean => {
  const m = TEMP_NAME.exec(posix.basename(temp));
  return !!m && posix.dirname(temp) === posix.dirname(path) && m[1] === posix.basename(path);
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
  return { version: 1, files: r.files, ...(r.pending ? { pending: r.pending } : {}), ...(r.leftovers?.length ? { leftovers: r.leftovers } : {}) };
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
  const state = { live: false, placed: new Set<string>(), deleted: 0 };
  for (;;) {
    if (signal.aborted) throw cancelled(state.live);
    say('connect');
    let remote: RemoteFolder;
    try {
      remote = await connect(target, signal);
    } catch (e) {
      if (signal.aborted) throw cancelled(state.live);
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
      if (e instanceof WebServerError) throw e;
      const reason = reasonOf(e, [target.password, target.passphrase]);
      if (e instanceof ConnectionLost) {
        throw new WebServerError(
          state.live ? 'outcome-unknown' : 'failed',
          `The connection to the server dropped during the upload (${reason}). ${state.live ? 'The server may have some of the new version: publish' : 'Publish'} again to pick up where it stopped.`,
          'upload'
        );
      }
      throw new WebServerError('failed', `The upload failed: ${reason}.`, 'upload');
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
  state: { live: boolean; placed: Set<string>; deleted: number },
  target: WebServerTarget
): Promise<WebServerUploadResult> {
  const at = (path: string) => remoteOf(folder, path);
  const fail = (step: WebServerStep, message: string, e?: unknown): never => {
    if (e instanceof ConnectionLost || e instanceof WebServerError) throw e;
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
    const tempEntry = root!.get(PUBLISH_RECORD_TEMP);
    // A server that can't rename over a file deletes the record before renaming its new one into place, so a record
    // found only under its temporary name is the latest, when it reads whole.
    const source = recordEntry?.type === 'file' ? PUBLISH_RECORD : !recordEntry && tempEntry?.type === 'file' ? PUBLISH_RECORD_TEMP : null;
    if (recordEntry && recordEntry.type !== 'file') fail('folder', `The folder ${folder} has a ${PUBLISH_RECORD} that is not a file, so Builder can't tell which files it put there`);
    if (source) {
      const bytes = await remote.read(at(source));
      if (bytes) {
        const parsed = parsePublishRecord(bytes);
        if (typeof parsed === 'string') {
          if (source === PUBLISH_RECORD) fail('folder', `Builder's record of the files it put in ${folder} (${PUBLISH_RECORD}) can't be read, as ${parsed}. So no file was changed`);
        } else record = parsed;
      }
    }
  } catch (e) {
    if (e instanceof WebServerError) throw e;
    fail('folder', `The folder ${folder} could not be read on the server`, e);
  }

  // What is there now: the folders the build, the record and its upload under way name.
  const owned: Record<string, RecordedFile> = { ...record.files };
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

  // An upload an earlier attempt left: a complete temporary file can still be put in place, and once it was being
  // put in place, a temporary file that is gone was renamed into place, so that file is Builder's in its new form.
  if (record.pending) {
    for (const [path, put] of Object.entries(record.pending.puts)) {
      const temp = await entryOf(put.temp);
      if (!temp) {
        if (record.pending.phase === 'applying') owned[path] = { sha256: put.sha256, size: put.size };
      } else if (temp.type === 'file' && temp.size === put.size) staged.set(path, put);
      else if (temp.type === 'file') leftovers.add(put.temp);
    }
  }

  // The plan: what to send, what to put in place from a temporary file already there, and what to delete.
  const id = randomBytes(8).toString('hex');
  const puts: Record<string, PendingPut> = {};
  const toSend: DeployFile[] = [];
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
    const earlier = staged.get(f.path);
    if (earlier && earlier.sha256 === f.sha256 && earlier.size === f.size) {
      puts[f.path] = earlier;
      staged.delete(f.path);
    } else {
      puts[f.path] = { sha256: f.sha256, size: f.size, temp: tempPathOf(f.path, id) };
      toSend.push(f);
    }
  }
  for (const put of staged.values()) leftovers.add(put.temp);
  const deletes: string[] = [];
  for (const path of Object.keys(owned)) if (!wanted.has(path)) deletes.push(path);
  for (const temp of [...leftovers]) if (!(await entryOf(temp))) leftovers.delete(temp);
  const putCount = Object.keys(puts).length;
  progress.total = putCount;
  progress.done = putCount - toSend.length;
  say('upload');
  if (putCount === 0 && deletes.length === 0 && leftovers.size === 0 && !record.pending) {
    return { uploaded: placedBefore, unchanged, deleted: state.deleted };
  }

  const writeRecord = async (next: PublishRecord) => {
    const bytes = Buffer.from(JSON.stringify(next));
    await remote.write(at(PUBLISH_RECORD_TEMP), bytes);
    await remote.rename(at(PUBLISH_RECORD_TEMP), at(PUBLISH_RECORD));
  };
  const step = async <T>(what: string, run: () => Promise<T>): Promise<T> => {
    if (signal.aborted) throw new ConnectionLost('canceled');
    try {
      return await run();
    } catch (e) {
      return fail('upload', what, e);
    }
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
  for (const f of toSend) {
    await step(`${f.path} could not be uploaded`, async () => {
      await ensureDir(posix.dirname(f.path));
      const bytes = await f.read();
      if (signal.aborted) throw new ConnectionLost('canceled');
      await remote.write(at(puts[f.path].temp), bytes);
    });
    progress.done++;
    say('upload');
  }

  // 3. Put them in place, then delete what the build no longer has, saying first that this has begun.
  await step('The record of the upload could not be written to the server', () => writeRecord({ version: 1, files: owned, pending: { phase: 'applying', puts } }));
  state.live = true;
  for (const [path, put] of Object.entries(puts)) {
    await step(`${path} could not be put in place`, () => remote.rename(at(put.temp), at(path)));
    state.placed.add(path);
  }
  for (const path of deletes) {
    const live = await entryOf(path);
    if (live?.type !== 'file') continue;
    await step(`${path}, from the previous publish, could not be deleted`, () => remote.remove(at(path)));
    state.deleted++;
  }

  // 4. The record of what is there now.
  const next: Record<string, RecordedFile> = {};
  for (const f of files) next[f.path] = { sha256: f.sha256, size: f.size };
  await step('The record of the upload could not be written to the server', () => writeRecord({ version: 1, files: next }));
  return { uploaded: putCount + placedBefore, unchanged, deleted: state.deleted };
}
