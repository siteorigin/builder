/**
 * Handing a built and verified static website to a hosting provider (#2492). The controller builds and checks the
 * website as the website export does (buildFromStaging), in its isolated staging copy; what this module gets is that
 * build's root folder. It lists every file of it with their digests, searches each for the user's secrets, and only
 * then hands the files to the provider's adapter, saying each stage as it reaches it.
 *
 * The search is for what the user saved in the app (source secrets, AI keys, remote and hosting tokens), in each file's
 * name, its text in every form a secret can be written, and its raw bytes. A pattern for credentials in general is not
 * applied here: the built website holds bundled packages' code, whose examples the author could not take out.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { decodeEntities } from '@shared/html-entities';
import { holdsSecretValue, MIN_SECRET_LENGTH } from '@shared/sources';
import { HOSTING_OUTCOME_UNKNOWN, HOSTING_CANCELLED, type HostingFailure, type HostingStage } from '@shared/hosting';
import type { ExportStage } from '@shared/api';
import { holdsSecret } from '../sources/sync';
import { redactSecrets } from '../sources/redact';
import { opaqueOk } from '../remote/binding';
import { publicHttpsUrl } from './binding';
import { HostingError, type DeployFile, type DeployOutcome, type HostingProviderAdapter } from './provider';

/** The most files a website handed to a provider may have: more than any brochure or blog site builds. */
export const MAX_DEPLOY_FILES = 20_000;

/** A website export's stage as a publish run says it, or null for the stages that only a local export has. */
export function hostingStageOf(stage: ExportStage): { stage: HostingStage; done?: number; total?: number } | null {
  switch (stage.phase) {
    case 'prepare':
    case 'build':
    case 'verify':
      return { stage: stage.phase };
    case 'browser':
      return { stage: 'verify', done: stage.done, total: stage.total };
    default:
      return null;
  }
}

export class DeployListError extends Error {
  constructor(
    message: string,
    readonly code: 'failed' | 'secret' = 'failed'
  ) {
    super(message);
  }
}

/**
 * Every file of the website built in `root`, sorted by path, each read once to be searched and hashed: a link, or
 * anything else that is not a plain file or folder, stops the list, since what it leads to is no file of the website.
 * `inspect` sees each file's bytes as they are listed, and may refuse the file by returning why.
 */
export async function deployManifest(root: string, opts: { signal?: AbortSignal; inspect?: (path: string, bytes: Buffer) => string | null } = {}): Promise<DeployFile[]> {
  const paths: string[] = [];
  const walk = async (rel: string) => {
    for (const e of await fs.readdir(rel ? join(root, rel) : root, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) await walk(r);
      else if (e.isFile()) paths.push(r);
      else throw new DeployListError(`The built website has ${r}, which is not a plain file, so it was not published.`);
      if (paths.length > MAX_DEPLOY_FILES) throw new DeployListError(`The built website has more than ${MAX_DEPLOY_FILES} files, more than can be published directly.`);
    }
  };
  await walk('');
  paths.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const files: DeployFile[] = [];
  for (const path of paths) {
    if (opts.signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
    const abs = join(root, ...path.split('/'));
    const bytes = await fs.readFile(abs);
    const refused = opts.inspect?.(path, bytes);
    if (refused) throw new DeployListError(refused, 'secret');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    files.push({
      path,
      size: bytes.length,
      sha1: createHash('sha1').update(bytes).digest('hex'),
      sha256,
      read: async () => {
        // Still the plain file that was searched: never a link put there since, nor other bytes.
        const st = await fs.lstat(abs);
        if (!st.isFile()) throw new DeployListError(`${path} changed after the website was checked, so it was not uploaded.`);
        const now = await fs.readFile(abs);
        if (createHash('sha256').update(now).digest('hex') !== sha256) throw new DeployListError(`${path} changed after the website was checked, so it was not uploaded.`);
        return now;
      }
    });
  }
  return files;
}

/** The most a compressed file of the website is read to once unpacked, to be searched. */
const MAX_UNPACKED = 64 * 1024 * 1024;

/** The text in `bytes`, as UTF-8 or as UTF-16 with its byte order mark; null for a file that is not text. */
function textOf(bytes: Buffer): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le');
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return Buffer.from(bytes.subarray(2, 2 + ((bytes.length - 2) & ~1))).swap16().toString('utf16le');
  return bytes.subarray(0, 8000).includes(0) ? null : bytes.toString('utf8');
}

/**
 * What a precompressed file of the website (`.gz`, `.br`, as SvelteKit's precompress writes them) holds: null when it
 * is not compressed after all, `too-large` when it unpacks to more than can be searched here.
 */
function unpacked(path: string, bytes: Buffer): Buffer | 'too-large' | null {
  try {
    if (/\.gz$/i.test(path)) return gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED });
    if (/\.br$/i.test(path)) return brotliDecompressSync(bytes, { maxOutputLength: MAX_UNPACKED });
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE' ? 'too-large' : null;
  }
  return null;
}

/**
 * Why a file of the website cannot be published, when it holds one of `values`: in its name, its text (UTF-8 or
 * UTF-16, and with HTML's character references read), its raw bytes, or what it unpacks to when it is precompressed.
 */
export function secretInFile(path: string, bytes: Buffer, values: readonly string[]): string | null {
  if (!values.length) return null;
  if (holdsSecret(path, values)) return 'A file of the website is named with one of your secrets. Rename it, then publish again.';
  const held = `${path} holds one of your secrets. Take it out, then publish again.`;
  const holds = (b: Buffer): boolean => {
    if (values.some((v) => b.includes(v))) return true;
    const text = textOf(b);
    return text !== null && (holdsSecretValue(text, values) || (text.includes('&') && holdsSecretValue(decodeEntities(text), values)));
  };
  if (holds(bytes)) return held;
  // One not compressed after all is searched as its raw bytes alone (above); one too large to search is not published.
  const inner = unpacked(path, bytes);
  if (inner === 'too-large') return `${path} unpacks to more than ${MAX_UNPACKED / 1024 / 1024} MB, too much to search for your secrets. Remove it, then publish again.`;
  return inner && holds(inner) ? held : null;
}

/** `v` as a public HTTPS address without its query or fragment, or null when it is none. */
function siteAddress(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  try {
    const u = new URL(v);
    u.search = '';
    u.hash = '';
    return publicHttpsUrl(u.href) ? u.href : null;
  } catch {
    return null;
  }
}

export interface DeployBuiltOptions {
  /** The built website's root folder. */
  root: string;
  adapter: HostingProviderAdapter;
  token: string;
  accountId: string;
  siteId: string;
  /** Every secret the user saved, the provider's token among them: none may be in what is uploaded, or said. */
  secrets: readonly string[];
  signal: AbortSignal;
  stage(stage: HostingStage, done?: number, total?: number): void;
  /** Asked just before the upload starts: why it must not start after all (the project closed, its target changed). */
  beforeUpload?(): Promise<HostingFailure | null>;
}

/**
 * List, search and upload the website built in `opts.root`, and wait until the provider confirms the deployment.
 * Never throws: whatever stops it is a failure the author is told, with no secret in it. The `finalize` stage is the
 * caller's to say, as it records what the provider confirmed.
 */
export async function deployBuilt(opts: DeployBuiltOptions): Promise<{ ok: true; outcome: DeployOutcome; files: number } | HostingFailure> {
  const values = [...new Set([opts.token, ...opts.secrets].filter((v) => typeof v === 'string' && v.length >= MIN_SECRET_LENGTH))];
  const redact = (text: string) => redactSecrets(text, values);
  const cancelled: HostingFailure = { ok: false, code: 'cancelled', message: HOSTING_CANCELLED };
  let files: DeployFile[];
  try {
    files = await deployManifest(opts.root, { signal: opts.signal, inspect: (path, bytes) => secretInFile(path, bytes, values) });
  } catch (e) {
    if (opts.signal.aborted) return cancelled;
    const message = e instanceof DeployListError ? e.message : `The built website could not be read (${(e as Error).message}).`;
    return { ok: false, code: e instanceof DeployListError ? e.code : 'failed', message: redact(message) };
  }
  if (opts.signal.aborted) return cancelled;
  if (!files.length) return { ok: false, code: 'failed', message: 'The built website has no files, so nothing was published.' };
  const stop = await opts.beforeUpload?.();
  if (stop) return stop;
  if (opts.signal.aborted) return cancelled;
  opts.stage('upload', 0, files.length);
  let outcome: DeployOutcome;
  try {
    outcome = await opts.adapter.deployFiles(opts.token, {
      accountId: opts.accountId,
      siteId: opts.siteId,
      files,
      signal: opts.signal,
      onProgress: (done, total) => {
        if (Number.isSafeInteger(done) && Number.isSafeInteger(total) && done >= 0 && done <= total) opts.stage('upload', done, total);
      }
    });
  } catch (e) {
    if (e instanceof HostingError) {
      if (e.code === 'cancelled') return cancelled;
      if (e.code === 'outcome-unknown') return { ok: false, code: 'outcome-unknown', message: HOSTING_OUTCOME_UNKNOWN };
      return { ok: false, code: e.code, message: redact(e.message) };
    }
    // Anything but the provider's definite answer leaves it open whether the deployment went live (provider.ts).
    return { ok: false, code: 'outcome-unknown', message: HOSTING_OUTCOME_UNKNOWN };
  }
  // What is kept and shown of the deployment is a public address and the provider's name for it, and never a secret.
  // A query or fragment (a signed preview address's) is no part of where the site is served.
  const url = siteAddress(outcome?.url);
  if (!outcome || !url || !opaqueOk(outcome.deployId) || holdsSecretValue(`${url}\n${outcome.deployId}`, values))
    return { ok: false, code: 'failed', message: 'The host confirmed the deployment, but its reply could not be read. Check the site at the host.' };
  return { ok: true, outcome: { url, deployId: outcome.deployId }, files: files.length };
}
