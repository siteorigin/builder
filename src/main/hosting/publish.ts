/**
 * Handing a built and verified website to a hosting provider (#2492). The controller builds and checks the website as
 * the website export does (buildFromStaging), in its isolated staging copy; what this module gets is that build's root
 * folder, or for a full site (#2522) the host adapter's build in its parts (provider.ts, StagedServerBuild). It lists
 * every file of it with their digests, searches each for the user's secrets, server code and host configuration as
 * much as pages, and only then hands the files to the provider's adapter, saying each stage as it reaches it.
 *
 * The search is for what the user saved in the app (source secrets, AI keys, remote and hosting tokens), in each file's
 * name, its text in every form a secret can be written, and its raw bytes. A pattern for credentials in general is not
 * applied here: the built website holds bundled packages' code, whose examples the author could not take out.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { decodeEntities } from '@shared/html-entities';
import { holdsSecretValue, MIN_SECRET_LENGTH } from '@shared/sources';
import { HOSTING_OUTCOME_UNKNOWN, HOSTING_CANCELLED, hostingKindTakes, type HostingFailure, type HostingStage, type HostingTargetKind } from '@shared/hosting';
import type { ExportStage } from '@shared/api';
import { holdsSecret } from '../sources/sync';
import { perf } from '../perf';
import { redactSecrets } from '../sources/redact';
import { opaqueOk } from '../remote/binding';
import { publicHttpsUrl } from './binding';
import { HostingError, type DeployFile, type DeployOutcome, type HostingProviderAdapter, type ServerBuildArtifact, type StagedServerBuild } from './provider';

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
  return listedFiles(root, paths, '', opts);
}

/** `paths` below `root`, each read once to be searched (by `prefix` + its path) and hashed. */
async function listedFiles(root: string, paths: readonly string[], prefix: string, opts: { signal?: AbortSignal; inspect?: (path: string, bytes: Buffer) => string | null }): Promise<DeployFile[]> {
  const files: DeployFile[] = [];
  for (const path of paths) {
    if (opts.signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
    const abs = join(root, ...path.split('/'));
    const bytes = await fs.readFile(abs);
    perf.count('deploy.filesRead');
    perf.count('deploy.bytesRead', bytes.length);
    const refused = opts.inspect?.(prefix + path, bytes);
    if (refused) throw new DeployListError(refused, 'secret');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    // SHA-256 and SHA-1, each over every byte.
    perf.count('deploy.bytesHashed', bytes.length * 2);
    const mode = (await fs.lstat(abs)).mode;
    files.push({
      path,
      size: bytes.length,
      sha1: createHash('sha1').update(bytes).digest('hex'),
      sha256,
      ...(mode & 0o111 ? { executable: true as const } : {}),
      read: async () => {
        // Still the plain file that was searched: never a link put there since, nor other bytes.
        const st = await fs.lstat(abs);
        if (!st.isFile()) throw new DeployListError(`${path} changed after the website was checked, so it was not uploaded.`);
        const now = await fs.readFile(abs);
        perf.count('deploy.uploadReads');
        perf.count('deploy.uploadBytes', now.length);
        if (createHash('sha256').update(now).digest('hex') !== sha256) throw new DeployListError(`${path} changed after the website was checked, so it was not uploaded.`);
        return now;
      }
    });
  }
  return files;
}

/**
 * One digest of everything a publish hands the host (#2651): each file's path, bytes (its SHA-256) and whether it is a
 * link or may be run, and for a full site the part each is in, the part's folder, the server's entry modules and the
 * host it was built for; and `packaging`, what else shapes the upload (the app's version, whose adapters package it).
 * Two builds with the same digest upload the same thing; any file added, removed, moved or changed, in pages or in
 * code, gives another.
 */
export function deployDigest(build: { files: readonly DeployFile[] } | { artifact: ServerBuildArtifact }, packaging: string): string {
  const h = createHash('sha256');
  const line = (...parts: unknown[]) => h.update(`${JSON.stringify(parts)}\n`);
  const list = (part: string, dir: string, files: readonly DeployFile[]) => {
    line(part, dir, files.length);
    for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))) line(f.path, f.sha256, !!f.link, !!f.executable);
  };
  line('packaging', packaging);
  if ('artifact' in build) {
    const { artifact } = build;
    line('full', artifact.provider, artifact.server.entries);
    list('assets', artifact.assets.dir, artifact.assets.files);
    list('server', artifact.server.dir, artifact.server.files);
    list('links', artifact.server.dir, artifact.server.links ?? []);
    list('config', artifact.config.dir, artifact.config.files);
  } else list('static', '', build.files);
  return h.digest('hex');
}

/** The longest a host is asked which deployment it serves before a publish sends the website rather than wait (#2651). */
export const LIVE_LOOKUP_MS = 15_000;

/** A path below a folder as a build names it: forward slashes, no empty, `.` or `..` part, nothing absolute. */
const relOk = (v: unknown, allowEmpty = false): v is string =>
  typeof v === 'string' && v.length <= 1024 && (v === '' ? allowEmpty : !v.includes('\\') && !v.includes('\0') && v.split('/').every((p) => p !== '' && p !== '.' && p !== '..'));

/**
 * A full site's build (#2522) as it is handed to a provider: every file of its three parts, each read once to be
 * searched and hashed as a static site's are. The build must lie inside `within` (the staged project), and each of its
 * files be a plain file reached through plain folders only: a link anywhere on the way leads somewhere that is no part
 * of the build. Its server code names its entry modules among its own files.
 */
export async function serverArtifact(build: StagedServerBuild, opts: { within: string; signal?: AbortSignal; inspect?: (path: string, bytes: Buffer) => string | null }): Promise<ServerBuildArtifact> {
  const unreadable = () => new DeployListError('The website’s server build could not be read, so it was not published.');
  if (!build || typeof build.root !== 'string' || !isAbsolute(build.root)) throw unreadable();
  // The staged project itself is a root too: Netlify's adapter, for one, writes the pages and the functions apart.
  const inside = relative(opts.within, build.root);
  if (inside.split(sep)[0] === '..' || isAbsolute(inside)) throw unreadable();
  const parts = [build.assets, build.server, build.config];
  if (parts.some((p) => !p || !relOk(p.dir, true) || !Array.isArray(p.files))) throw unreadable();
  const links = build.server.links === undefined ? [] : build.server.links;
  if (!Array.isArray(links)) throw unreadable();
  // The server's links are named alongside its files: every name once, in the same count.
  const lists = [build.assets.files, build.server.files, links, build.config.files];
  if (lists.reduce((n, l) => n + l.length, 0) > MAX_DEPLOY_FILES) throw new DeployListError(`The built website has more than ${MAX_DEPLOY_FILES} files, more than can be published directly.`);
  // Spread first, so a list with holes is read as the undefined it holds there, never skipped.
  if (lists.some((l) => ![...l].every((f) => relOk(f)) || new Set(l).size !== l.length)) throw unreadable();
  const serverFiles = new Set(build.server.files);
  if (!Array.isArray(build.server.entries) || !build.server.entries.length || ![...build.server.entries].every((e) => typeof e === 'string' && serverFiles.has(e))) throw unreadable();
  // Each file is one part's alone, as the staged project names it: never server code listed as an asset too, which
  // the host would serve to anyone; and never in the staged project's own node_modules, the build tools kept for the
  // next build once this one is handed over.
  const listed = new Set<string>();
  const atRoot = inside ? inside.split(sep).join('/') : '';
  for (const p of [...parts, { dir: build.server.dir, files: links }])
    for (const f of p.files) {
      const rel = [p.dir, f].filter(Boolean).join('/');
      // Compared as a disk that ignores case, or the form of an accented letter, would find the file: lower-cased, and
      // folded up and down too, so letters with two lower-case forms (σ and ς) meet, and ß still meets ẞ.
      const n = rel.normalize('NFC');
      const keys = [n.toLowerCase(), n.toUpperCase().toLowerCase()];
      if (keys.some((k) => listed.has(k))) throw new DeployListError(`The website’s server build lists ${rel} twice, so it was not published.`);
      for (const k of keys) listed.add(k);
      if ([atRoot, rel].filter(Boolean).join('/').split('/')[0].normalize('NFC').toUpperCase().toLowerCase() === 'node_modules') throw unreadable();
    }
  const stopped = () => {
    if (opts.signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
  };
  // Every folder from the staged project to the build's root, and on to each file, is looked at once: a plain folder,
  // never a link, which would lead to files that are no part of the build.
  const seen = new Set<string>();
  const plainFrom = async (base: string, rel: string, lastIsFile: boolean, shown: (part: string) => string) => {
    if (!rel) return;
    const at = rel.split('/');
    for (let i = 1; i <= at.length; i++) {
      stopped();
      const abs = join(base, ...at.slice(0, i));
      const last = i === at.length;
      const file = last && lastIsFile;
      if (!file && seen.has(abs)) continue;
      const st = await fs.lstat(abs).catch(() => null);
      if (!st || (file ? !st.isFile() : !st.isDirectory())) throw new DeployListError(`The website’s server build has ${shown(at.slice(0, i).join('/'))}, which is not a plain ${file ? 'file' : 'folder'}, so it was not published.`);
      if (!file) seen.add(abs);
    }
  };
  // The staged project itself too: never a link put in its place.
  stopped();
  const withinSt = await fs.lstat(opts.within).catch(() => null);
  if (!withinSt?.isDirectory()) throw unreadable();
  await plainFrom(opts.within, atRoot, false, () => 'a folder on the way to it');
  stopped();
  const rootSt = await fs.lstat(build.root).catch(() => null);
  if (!rootSt?.isDirectory()) throw unreadable();
  const list = async (dir: string, files: readonly string[]) => {
    const prefix = dir ? `${dir}/` : '';
    for (const f of files) await plainFrom(build.root, prefix + f, true, (part) => part);
    return listedFiles(dir ? join(build.root, ...dir.split('/')) : build.root, files, prefix, opts);
  };
  const serverFilesListed = await list(build.server.dir, build.server.files);
  return {
    provider: build.provider,
    assets: { dir: build.assets.dir, files: await list(build.assets.dir, build.assets.files) },
    server: {
      dir: build.server.dir,
      entries: [...build.server.entries],
      files: serverFilesListed,
      links: await linkedFolders(build.root, build.server.dir, links, build.server.files, {
        ...opts,
        plainFolders: (rel) => plainFrom(build.root, rel, false, (part) => part)
      })
    },
    config: { dir: build.config.dir, files: await list(build.config.dir, build.config.files) }
  };
}

/**
 * The server code's symbolic links (ServerBuildParts.server.links), each listed as a file whose bytes are the relative
 * path it leads to: found on disk as a link, reached through plain folders, and leading to a folder of the server's own
 * listed files that is no link itself, never out of the server's folder or to one of its own folders. Its path is
 * searched for the user's secrets as a file's bytes are, and read again as it is uploaded.
 */
async function linkedFolders(
  root: string,
  dir: string,
  links: readonly string[],
  serverFiles: readonly string[],
  opts: { signal?: AbortSignal; inspect?: (path: string, bytes: Buffer) => string | null; plainFolders(rel: string): Promise<void> }
): Promise<DeployFile[]> {
  const prefix = dir ? `${dir}/` : '';
  const linked = new Set(links);
  const out: DeployFile[] = [];
  for (const path of links) {
    if (opts.signal?.aborted) throw new DeployListError(HOSTING_CANCELLED);
    const shown = `${prefix}${path}`;
    const refused = () => new DeployListError(`The website’s server build has ${shown}, a link that does not lead to a folder of its own server code, so it was not published.`);
    const parent = path.split('/').slice(0, -1).join('/');
    if (prefix || parent) await opts.plainFolders([dir, parent].filter(Boolean).join('/'));
    const abs = join(root, ...shown.split('/'));
    const st = await fs.lstat(abs).catch(() => null);
    if (!st?.isSymbolicLink()) throw new DeployListError(`The website’s server build has ${shown}, which is not a link, so it was not published.`);
    const raw = await fs.readlink(abs).catch(() => null);
    // Windows writes a relative link with its own separator; the host reads one with forward slashes.
    const target = typeof raw === 'string' && sep === '\\' ? raw.replace(/\\/g, '/') : raw;
    if (typeof target !== 'string' || !target || target.length > 1024 || isAbsolute(target) || /^[a-z]:/i.test(target) || target.includes('\\') || target.includes('\0')) throw refused();
    const bytes = Buffer.from(target, 'utf8');
    const why = opts.inspect?.(shown, bytes);
    if (why) throw new DeployListError(why, 'secret');
    // Where it leads, as a path in the server's folder: steps up, then names down (so it leads where it says on any
    // disk, whatever is on the way), inside the folder, to a folder some of its own listed files are in.
    const at: string[] = parent ? parent.split('/') : [];
    let down = false;
    for (const part of target.replace(/\/+$/, '').split('/')) {
      if (part === '' || part === '.' || (part === '..' && down)) throw refused();
      if (part === '..') {
        if (!at.length) throw refused();
        at.pop();
      } else {
        down = true;
        at.push(part);
      }
    }
    const to = at.join('/');
    if (!to || to === path || path.startsWith(`${to}/`) || [...linked].some((l) => to === l || to.startsWith(`${l}/`)) || !serverFiles.some((f) => f.startsWith(`${to}/`))) throw refused();
    out.push({
      path,
      size: bytes.length,
      sha1: createHash('sha1').update(bytes).digest('hex'),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      link: true,
      read: async () => {
        // Still the link that was checked, leading where it did.
        const now = await fs.lstat(abs).catch(() => null);
        if (!now?.isSymbolicLink() || (await fs.readlink(abs).catch(() => null)) !== raw) throw new DeployListError(`${shown} changed after the website was checked, so it was not uploaded.`);
        return Buffer.from(target, 'utf8');
      }
    });
  }
  return out;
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
    perf.count('deploy.bytesSearched', b.length);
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
export function siteAddress(v: unknown): string | null {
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
  /**
   * A full site (#2522): the host adapter's build, inside `within` (the staged project), deployed to a target of
   * `kind` through the adapter's deployServer in place of `root`'s files.
   */
  server?: { build: StagedServerBuild; within: string; kind: HostingTargetKind };
  adapter: HostingProviderAdapter;
  token: string;
  accountId: string;
  siteId: string;
  /** Every secret the user saved, the provider's token among them: none may be in what is uploaded, or said. */
  secrets: readonly string[];
  signal: AbortSignal;
  stage(stage: HostingStage, done?: number, total?: number): void;
  /**
   * Asked just before the upload starts, or before a website the host already serves is said to be (`unchanged`): why
   * it must not go on after all (the project closed, its target changed).
   */
  beforeUpload?(): Promise<HostingFailure | null>;
  /** What else shapes the upload than the website's files (the app's version): folded into its digest (deployDigest). */
  packaging?: string;
  /**
   * Nothing is sent when the website built the same as the last publish to the target (`last`, asked once the website
   * is listed: its digest and the deployment it made, or null when there is none to compare with) and the host still
   * serves that deployment (#2651), unless `force`. `kind`: the target's.
   */
  unchanged?: { kind: HostingTargetKind; last(): Promise<{ digest: string; deployId: string } | null> };
  /** Publish anyway (#2651): sent whatever the host serves, as a new deployment (DeployRequest.force). */
  force?: boolean;
  /**
   * Asked once the files are listed and searched, before beforeUpload, for the token to upload with in place of
   * `token`: a sign-in that would expire during the upload, the polling and the cleanup is renewed first (#2629). A
   * failure stops it before anything is sent.
   */
  uploadToken?(): Promise<{ ok: true; token: string; secrets: readonly string[] } | HostingFailure>;
  /** Handed to the adapter (DeployRequest.beforeLive): asked just before the request that can put the deployment live. */
  beforeLive?(): Promise<void>;
  /** Handed to the adapter (DeployRequest.passwordGate): the website carries the password check, which must go live with it. */
  passwordGate?: boolean;
  /** Handed to the adapter too (DeployRequest.beforeRetry): asked before such a request is sent again. */
  beforeRetry?(): void;
  /** Handed to the adapter (DeployRequest.netlifyForms): a page the website ships sends a form through Netlify Forms. */
  netlifyForms?: boolean;
  /** What the adapter says the author has to do at the host (DeployRequest.warn), with no secret in it. */
  warn?(message: string): void;
}

/** What a publish handed over, or found it need not (`upToDate`), and the digest of the website it built (deployDigest). */
export type DeployBuiltResult = { ok: true; outcome: DeployOutcome; files: number; digest: string } | { ok: true; upToDate: true; files: number; digest: string } | (HostingFailure & { deployId?: string; mayBeLive?: true });

/**
 * List, search and upload the website built in `opts.root`, and wait until the provider confirms the deployment.
 * Never throws: whatever stops it is a failure the author is told, with no secret in it. The `finalize` stage is the
 * caller's to say, as it records what the provider confirmed.
 */
export async function deployBuilt(opts: DeployBuiltOptions): Promise<DeployBuiltResult> {
  const values = [...new Set([opts.token, ...opts.secrets].filter((v) => typeof v === 'string' && v.length >= MIN_SECRET_LENGTH))];
  const redact = (text: string) => redactSecrets(text, values);
  const cancelled: HostingFailure = { ok: false, code: 'cancelled', message: HOSTING_CANCELLED };
  const inspect = (path: string, bytes: Buffer) => secretInFile(path, bytes, values);
  let files: DeployFile[];
  let artifact: ServerBuildArtifact | null = null;
  const listing = perf.span('hosting.list');
  try {
    if (opts.server) {
      artifact = await serverArtifact(opts.server.build, { within: opts.server.within, signal: opts.signal, inspect });
      files = [...artifact.assets.files, ...artifact.server.files, ...(artifact.server.links ?? []), ...artifact.config.files];
    } else files = await deployManifest(opts.root, { signal: opts.signal, inspect });
    listing({ files: files.length });
  } catch (e) {
    listing({ failed: true });
    if (opts.signal.aborted) return cancelled;
    const message = e instanceof DeployListError ? e.message : `The built website could not be read (${(e as Error).message}).`;
    return { ok: false, code: e instanceof DeployListError ? e.code : 'failed', message: redact(message) };
  }
  if (opts.signal.aborted) return cancelled;
  if (!files.length) return { ok: false, code: 'failed', message: 'The built website has no files, so nothing was published.' };
  // Built with another host's adapter, it would not run there.
  if (artifact && artifact.provider !== opts.adapter.id) return { ok: false, code: 'failed', message: 'The website’s server was built for another host, so nothing was published.' };
  // A full site goes only to an adapter that can deploy one, to a kind of target that takes one: the controller checked
  // its capabilities, and this is its method.
  const deployServer = opts.adapter.deployServer?.bind(opts.adapter);
  if (artifact && opts.server && !hostingKindTakes(opts.adapter.id, opts.server.kind, 'full')) return { ok: false, code: 'unsupported-target', message: 'That kind of site cannot take a site with a server, so nothing was published.' };
  if (artifact && !deployServer) return { ok: false, code: 'unsupported-target', message: 'This host cannot publish a site with a server from the app yet, so nothing was published.' };
  let token = opts.token;
  if (opts.uploadToken) {
    const fresh = await opts.uploadToken();
    // Called off while it waited: that is what is said, whatever the renewal answered.
    if (opts.signal.aborted) return cancelled;
    if (!fresh.ok) return { ...fresh, message: redact(fresh.message) };
    // A token renewed now was issued after the files were searched, so it cannot be in them: it is kept out of what is said.
    token = fresh.token;
    // With every secret saved now, a refresh token the renewal rotated among them: none may be in what is said or kept.
    for (const v of [token, ...fresh.secrets]) if (typeof v === 'string' && v.length >= MIN_SECRET_LENGTH && !values.includes(v)) values.push(v);
  }
  const digest = deployDigest(artifact ? { artifact } : { files }, opts.packaging ?? '');
  // Asked before anything is sent, with the token the upload would go with: on Netlify, before the deployment is made,
  // which counts even with no file to upload.
  const comparing = perf.span('hosting.unchanged');
  const upToDate = opts.unchanged && !opts.force ? await stillLive(opts, opts.unchanged, digest, token) : false;
  comparing({ upToDate });
  if (opts.signal.aborted) return cancelled;
  // Asked after any renewal, and after every wait whether it is sent or not, so the project, its target and its owner
  // are checked last, just before anything is sent: what is said of a target changed meanwhile is never said of it.
  const stop = await opts.beforeUpload?.();
  if (stop) return stop;
  if (opts.signal.aborted) return cancelled;
  if (upToDate) return { ok: true, upToDate: true, files: files.length, digest };
  // A full site's count is the adapter's to say: what it uploads is not the build's files one for one (Netlify zips the
  // server code into functions).
  if (artifact) opts.stage('upload');
  else opts.stage('upload', 0, files.length);
  let outcome: DeployOutcome;
  const request = {
    accountId: opts.accountId,
    siteId: opts.siteId,
    signal: opts.signal,
    ...(opts.force ? { force: true as const } : {}),
    ...(opts.beforeLive ? { beforeLive: opts.beforeLive } : {}),
    ...(opts.passwordGate ? { passwordGate: true as const } : {}),
    ...(opts.beforeRetry ? { beforeRetry: opts.beforeRetry } : {}),
    ...(opts.netlifyForms ? { netlifyForms: true as const } : {}),
    ...(opts.warn ? { warn: (message: string) => opts.warn!(redact(message)) } : {}),
    onProgress: (done: number, total: number) => {
      if (Number.isSafeInteger(done) && Number.isSafeInteger(total) && done >= 0 && done <= total) opts.stage('upload', done, total);
    }
  };
  const uploading = perf.span('hosting.upload');
  try {
    outcome = artifact && deployServer && opts.server ? await deployServer(token, { ...request, kind: opts.server.kind, artifact }) : await opts.adapter.deployFiles(token, { ...request, files });
    uploading();
  } catch (e) {
    uploading({ failed: true });
    if (e instanceof HostingError) {
      if (e.code === 'cancelled') return cancelled;
      // The deployment that may have gone live, when the provider named one: Check what's live looks for it (#2656).
      if (e.code === 'outcome-unknown') return { ok: false, code: 'outcome-unknown', message: HOSTING_OUTCOME_UNKNOWN, ...(typeof e.deployId === 'string' && opaqueOk(e.deployId) && !holdsSecretValue(e.deployId, values) ? { deployId: e.deployId } : {}) };
      return { ok: false, code: e.code, message: redact(e.message), ...(e.live ? { mayBeLive: true as const } : {}) };
    }
    // Anything but the provider's definite answer leaves it open whether the deployment went live (provider.ts).
    return { ok: false, code: 'outcome-unknown', message: HOSTING_OUTCOME_UNKNOWN };
  }
  // What is kept and shown of the deployment is a public address and the provider's name for it, and never a secret.
  // A query or fragment (a signed preview address's) is no part of where the site is served.
  const url = siteAddress(outcome?.url);
  if (!outcome || !url || !opaqueOk(outcome.deployId) || holdsSecretValue(`${url}\n${outcome.deployId}`, values))
    return { ok: false, code: 'failed', mayBeLive: true, message: 'The host confirmed the deployment, but its reply could not be read. Check the site at the host.' };
  return { ok: true, outcome: { url, deployId: outcome.deployId }, files: files.length, digest };
}

/**
 * Whether the last publish to the target built the website `digest` names and the host still serves the deployment it
 * made, wholly (AdapterLiveDeployment.whole). Anything that leaves it unclear (no answer in time, a refusal) is no: the
 * website is sent.
 */
async function stillLive(opts: DeployBuiltOptions, unchanged: NonNullable<DeployBuiltOptions['unchanged']>, digest: string, token: string): Promise<boolean> {
  const ask = opts.adapter.liveDeployment?.bind(opts.adapter);
  if (!ask) return false;
  const last = await unchanged.last().catch(() => null);
  if (!last || last.digest !== digest || opts.signal.aborted) return false;
  const signal = AbortSignal.any([opts.signal, AbortSignal.timeout(LIVE_LOOKUP_MS)]);
  // Settled by the signal whenever it ends, even during the adapter's own call: an answer that never comes is no answer.
  let stop = () => undefined as void;
  const stopped = new Promise<null>((resolve) => (stop = () => resolve(null)));
  signal.addEventListener('abort', stop, { once: true });
  try {
    const live = await Promise.race([Promise.resolve().then(() => ask(token, { accountId: opts.accountId, kind: unchanged.kind, siteId: opts.siteId }, signal)), stopped]);
    return !signal.aborted && !!live && typeof live === 'object' && live.deployId === last.deployId && live.whole !== false;
  } catch {
    return false;
  } finally {
    signal.removeEventListener('abort', stop);
  }
}
