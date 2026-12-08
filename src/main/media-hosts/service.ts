/**
 * External media hosts for a project (#4643): discovering what a token reaches, saving a connection once the host has
 * proved it takes the credentials, and browsing, uploading, replacing, renaming and removing its files. Each call is
 * for one owner (a project in a folder), whose connections alone it reaches. No Electron here: the controller
 * (controller/media-hosts.ts) gives the owner, the files the author chose and the signal that ends a call with its
 * project, and tests give a transport of their own.
 *
 * What discovery finds is kept in memory only, for the scope (the opening of the project) that asked, by a random
 * candidate ID that is all the editor gets: a zone's password or a token's derived keys never reach the editor, and the
 * discovery token itself is dropped once it has been used.
 */
import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { Readable } from 'node:stream';
import type { FileHandle } from 'node:fs/promises';
import { isIP } from 'node:net';
import {
  isBunnyStorageHost,
  MEDIA_HOST_CANDIDATE_RE,
  MEDIA_HOST_ID_RE,
  MEDIA_HOST_MAX_FILE_BYTES,
  MEDIA_HOST_MAX_UPLOADS,
  MEDIA_HOST_SECRET_MAX,
  mediaHostContentType,
  mediaHostFolderProblem,
  mediaHostKeyProblem,
  mediaHostNameProblem,
  mediaHostPreviewKind,
  mediaHostPublicUrl,
  mediaHostTypeOf,
  R2_JURISDICTIONS,
  splitMediaHostKey,
  type MediaHostCandidate,
  type MediaHostChange,
  type MediaHostConnection,
  type MediaHostDiscovered,
  type MediaHostFile,
  type MediaHostList,
  type MediaHostListing,
  type MediaHostPreviewKind,
  type MediaHostSaved,
  type MediaHostUploaded,
  type MediaHostUploadResult,
  type R2Jurisdiction
} from '@shared/media-hosts';
import { openRegularFile } from '../regular-file';
import { sniffImageType } from '../project/photo-metadata';
import { mayConnect } from '../public-address';
import { isPrivateFileName } from '../project/private-files';
import { errorText } from '../main-errors';
import { MediaHostError, type MediaHostAdapter } from './adapter';
import { createBunnyAdapter, BUNNY_ZONE_RE, discoverBunnyZones } from './bunny';
import { discoverR2Buckets, R2_ACCOUNT_RE } from './r2';
import { createS3Adapter, r2Endpoint, S3_BUCKET_RE, S3_REGION_RE, S3_VIRTUAL_BUCKET_RE } from './s3';
import {
  createMediaTransport,
  MEDIA_HOST_REQUEST_MS,
  MediaHostNetError,
  mediaAddressProblem,
  systemLookup,
  type Lookup,
  type MediaResponse,
  type MediaTransport
} from './net';
import { MediaHostCredentialError, type MediaHostOwner, type MediaHostPlace, type MediaHostSecret, type MediaHostStore } from './store';

/** How long a discovered bucket or zone may be connected to before Discover is asked again. */
export const MEDIA_HOST_CANDIDATE_MS = 30 * 60_000;

export interface MediaHostsOptions {
  store: MediaHostStore;
  transport?: MediaTransport;
  /** How a public address's host name is looked up, to check it is public. */
  resolve?: Lookup;
  /** Whether an address looked up is public. */
  allowed?: (address: string) => boolean;
  now?: () => number;
}

interface Candidate {
  scope: string;
  expires: number;
  place: MediaHostPlace;
  secret: MediaHostSecret;
}

const CANCELED = 'Canceled.';

/** What went wrong, in words for the author: a host's own words where it gave them, never a secret. */
export function mediaHostFailure(e: unknown, signal?: AbortSignal): string {
  if (signal?.aborted) return CANCELED;
  if (e instanceof MediaHostError || e instanceof MediaHostNetError || e instanceof MediaHostCredentialError) return e.message;
  if (e instanceof Error && (e.name === 'TimeoutError' || (e.name === 'AbortError' && !signal?.aborted)))
    return 'The host took too long to answer. Try again.';
  const code = (e as NodeJS.ErrnoException)?.code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'The host could not be found. Check its address.';
  if (code && /^(ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EPIPE)$/.test(code))
    return 'The host could not be reached. Try again.';
  if (code && /CERT|SSL|TLS/i.test(code)) return 'The host’s certificate could not be trusted.';
  return `The host could not be reached: ${errorText(e)}`;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const oneLine = (v: unknown, max = MEDIA_HOST_SECRET_MAX): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max && !/[\0\r\n]/.test(v);
const trimmed = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Whether a file starting with `h` is of `type` (an extension, as mediaHostTypeOf reads it), by the signature every file
 * of that type starts with; undefined for a type with none checked here, which its extension alone decides.
 */
export function headIs(type: string, h: Buffer): boolean | undefined {
  const at = (offset: number, s: string) => h.length >= offset + s.length && h.toString('latin1', offset, offset + s.length) === s;
  const brands = at(4, 'ftyp') ? h.toString('latin1', 8, Math.min(h.length, 64)) : '';
  // A still image (AVIF, HEIC) is an ISO file too: its major brand says so, and it is never a video or a sound.
  const still = /^(avi[fs]|hei[cxsm]|hev[cx]|mif1|msf1)/.test(brands);
  switch (type) {
    case 'jpg':
      return sniffImageType(h) === 'image/jpeg';
    case 'png':
      return sniffImageType(h) === 'image/png';
    case 'gif':
      return sniffImageType(h) === 'image/gif';
    case 'webp':
      return sniffImageType(h) === 'image/webp';
    case 'tif':
      return sniffImageType(h) === 'image/tiff';
    case 'avif':
      return /avi[fs]/.test(brands);
    case 'heic':
    case 'heif':
      return /hei[cxsm]|mif1|msf1/.test(brands);
    case 'mp4':
    case 'm4a':
      return !!brands && !still;
    case 'mov':
      return (!!brands && !still) || at(4, 'moov') || at(4, 'mdat') || at(4, 'wide') || at(4, 'free');
    case 'webm':
    case 'mkv':
      return h.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
    case 'ogg':
    case 'ogv':
    case 'opus':
      return at(0, 'OggS');
    case 'mp3':
    case 'aac':
      return at(0, 'ID3') || (h.length > 1 && h[0] === 0xff && (h[1] & 0xe0) === 0xe0);
    case 'wav':
      return at(0, 'RIFF') && at(8, 'WAVE');
    case 'flac':
      return at(0, 'fLaC');
    case 'pdf':
      return at(0, '%PDF-');
    case 'woff2':
      return at(0, 'wOF2');
    case 'woff':
      return at(0, 'wOFF');
    case 'zip':
    case 'docx':
    case 'xlsx':
    case 'pptx':
      // A file's header, an empty archive's end record, or a spanned archive's marker.
      return at(0, 'PK\x03\x04') || at(0, 'PK\x05\x06') || at(0, 'PK\x07\x08');
    case 'svg':
      return /<svg[\s>]/i.test(h.toString('utf8'));
    default:
      return undefined;
  }
}

export function createMediaHosts(opts: MediaHostsOptions) {
  const { store } = opts;
  const transport = opts.transport ?? createMediaTransport();
  const resolve = opts.resolve ?? systemLookup;
  const allowed = opts.allowed ?? ((a: string) => mayConnect(a));
  const now = opts.now ?? Date.now;
  const candidates = new Map<string, Candidate>();
  /**
   * The names renames are making now, by connection: a host copies over a name without asking, so two renames to the
   * same new name at once would each find it free, and the second copy would replace the first file.
   */
  const claimed = new Set<string>();

  /** A public base address as kept (ending in "/"), null for none, or why it cannot be one. */
  async function publicBase(raw: unknown, signal?: AbortSignal): Promise<{ base: string | null } | { message: string }> {
    const v = trimmed(raw);
    if (!v) return { base: null };
    const problem = mediaAddressProblem(v, 'The public address');
    if (problem) return { message: problem };
    const u = new URL(v);
    if (u.search || u.hash) return { message: 'The public address cannot hold a query (?) or a fragment (#).' };
    const base = u.href.endsWith('/') ? u.href : `${u.href}/`;
    // Its name must lead to the web: a public address on the local network would show nobody the media.
    const literal = u.hostname.replace(/^\[|\]$/g, '');
    const found = isIP(literal) ? [{ address: literal }] : await lookUp(literal.replace(/\.+$/, ''), signal);
    if (!found?.length) return { message: 'The public address’s host could not be found. Check it.' };
    if (!found.every((a) => allowed(a.address))) return { message: 'The public address leads to this computer or the local network.' };
    return { base };
  }

  /**
   * What `host` resolves to, or null when it resolves to nothing within a request's deadline: a slow name is one that
   * cannot be checked, not a failure of everything around it. Called off with the call.
   */
  async function lookUp(host: string, signal?: AbortSignal): Promise<Array<{ address: string }> | null> {
    const ends = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(MEDIA_HOST_REQUEST_MS)])
      : AbortSignal.timeout(MEDIA_HOST_REQUEST_MS);
    let stop: (() => void) | undefined;
    const ended = new Promise<null>((give, fail) => {
      stop = () => (signal?.aborted ? fail(signal.reason) : give(null));
      if (ends.aborted) stop();
      else ends.addEventListener('abort', stop, { once: true });
    });
    try {
      return await Promise.race([resolve(host).catch(() => null), ended]);
    } finally {
      if (stop) ends.removeEventListener('abort', stop);
    }
  }

  /** The endpoint an S3 draft names, as kept (`https://host[:port]`), or why it cannot be one. */
  function s3Endpoint(raw: unknown): { endpoint: string } | { message: string } {
    let v = trimmed(raw);
    if (v && !/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) v = `https://${v}`;
    const problem = mediaAddressProblem(v, 'The endpoint');
    if (problem) return { message: problem };
    const u = new URL(v);
    if ((u.pathname && u.pathname !== '/') || u.search || u.hash) return { message: 'The endpoint is a host name alone, without a path.' };
    return { endpoint: u.origin };
  }

  /** The connection a draft from the editor makes, or why it cannot make one. */
  async function fromDraft(
    scope: string,
    draft: unknown,
    signal?: AbortSignal
  ): Promise<{ place: MediaHostPlace; secret: MediaHostSecret } | { message: string }> {
    if (!isRecord(draft)) return { message: 'Choose a media host to connect.' };
    const base = await publicBase(draft.publicBaseUrl, signal);
    if ('message' in base) return base;
    switch (draft.kind) {
      case 'candidate': {
        const id = draft.candidate;
        const c = typeof id === 'string' && MEDIA_HOST_CANDIDATE_RE.test(id) ? candidates.get(id) : undefined;
        if (!c || c.scope !== scope || c.expires < now())
          return { message: 'That bucket or zone was found too long ago. Look again, then connect it.' };
        // The author may change or clear the address the host said; leaving it out keeps the host's, checked again now.
        if (Object.hasOwn(draft, 'publicBaseUrl')) return { place: { ...c.place, publicBaseUrl: base.base }, secret: c.secret };
        const kept = await publicBase(c.place.publicBaseUrl, signal);
        if ('message' in kept) return kept;
        return { place: { ...c.place, publicBaseUrl: kept.base }, secret: c.secret };
      }
      case 'r2': {
        const accountId = trimmed(draft.accountId).toLowerCase();
        if (!R2_ACCOUNT_RE.test(accountId)) return { message: 'Enter the account ID: 32 letters and digits, from the R2 overview.' };
        const jurisdiction = (draft.jurisdiction ?? 'default') as R2Jurisdiction;
        if (!R2_JURISDICTIONS.includes(jurisdiction)) return { message: 'Choose the bucket’s jurisdiction.' };
        const bucket = trimmed(draft.bucket);
        if (!S3_VIRTUAL_BUCKET_RE.test(bucket)) return { message: 'Enter the bucket’s name: lower-case letters, digits and hyphens.' };
        if (!oneLine(draft.accessKeyId) || !oneLine(draft.secretAccessKey))
          return { message: 'Enter the access key ID and secret access key.' };
        return {
          place: { provider: 'r2', label: bucket, publicBaseUrl: base.base, accountId, jurisdiction, bucket },
          secret: { accessKeyId: draft.accessKeyId.trim(), secretAccessKey: draft.secretAccessKey.trim() }
        };
      }
      case 's3': {
        const at = s3Endpoint(draft.endpoint);
        if ('message' in at) return at;
        const region = trimmed(draft.region) || 'us-east-1';
        if (!S3_REGION_RE.test(region)) return { message: 'Enter the region in lower-case letters, digits and hyphens (us-east-1).' };
        const addressing = draft.addressing === 'virtual' ? 'virtual' : draft.addressing === 'path' ? 'path' : null;
        if (!addressing) return { message: 'Choose how the bucket is addressed.' };
        const bucket = trimmed(draft.bucket);
        if (addressing === 'virtual' ? !S3_VIRTUAL_BUCKET_RE.test(bucket) : !S3_BUCKET_RE.test(bucket))
          return {
            message:
              addressing === 'virtual'
                ? 'A bucket in the host name is lower-case letters, digits and hyphens, without dots. Use path addressing for others.'
                : 'Enter the bucket’s name: letters, digits, dots, hyphens and underscores.'
          };
        if (addressing === 'virtual') {
          const host = mediaAddressProblem(`https://${bucket}.${new URL(at.endpoint).host}/`, 'The bucket’s address');
          if (host) return { message: host };
        }
        if (!oneLine(draft.accessKeyId) || !oneLine(draft.secretAccessKey))
          return { message: 'Enter the access key ID and secret access key.' };
        return {
          place: { provider: 's3', label: bucket, publicBaseUrl: base.base, endpoint: at.endpoint, region, bucket, addressing },
          secret: { accessKeyId: draft.accessKeyId.trim(), secretAccessKey: draft.secretAccessKey.trim() }
        };
      }
      case 'bunny': {
        const zone = trimmed(draft.zone);
        if (!BUNNY_ZONE_RE.test(zone)) return { message: 'Enter the storage zone’s name.' };
        if (!isBunnyStorageHost(draft.storageHost)) return { message: 'Choose the storage zone’s main region.' };
        if (!oneLine(draft.password)) return { message: 'Enter the storage zone’s password.' };
        return {
          place: { provider: 'bunny', label: zone, publicBaseUrl: base.base, zone, storageHost: draft.storageHost },
          secret: { password: draft.password.trim() }
        };
      }
      default:
        return { message: 'Choose a media host to connect.' };
    }
  }

  function adapterFor(place: MediaHostPlace, secret: MediaHostSecret): MediaHostAdapter {
    if (place.provider === 'bunny') {
      if (!('password' in secret)) throw new MediaHostError('That media host signs in with a password.');
      return createBunnyAdapter(place, secret.password, transport);
    }
    if ('password' in secret) throw new MediaHostError('That media host signs in with keys.');
    const loc =
      place.provider === 'r2'
        ? {
            endpoint: r2Endpoint(place.accountId, place.jurisdiction),
            region: 'auto',
            bucket: place.bucket,
            addressing: 'path' as const,
            preconditions: 'r2' as const
          }
        : { ...place, preconditions: /\.amazonaws\.com$/.test(new URL(place.endpoint).hostname) ? ('aws' as const) : null };
    return createS3Adapter(loc, secret, transport);
  }

  /** Connection `id` of `owner`, ready to use, or why not. */
  async function open(
    owner: MediaHostOwner,
    id: unknown
  ): Promise<{ adapter: MediaHostAdapter; connection: MediaHostConnection } | { message: string }> {
    if (typeof id !== 'string' || !MEDIA_HOST_ID_RE.test(id)) return { message: 'Choose a media host.' };
    const got = await store.access(id, owner);
    if (!got) return { message: 'That media host is no longer connected to this project.' };
    return { adapter: adapterFor(got.connection, got.secret), connection: got.connection };
  }

  const fileOf = (c: MediaHostConnection, f: { key: string; size: number; modified: number | null }): MediaHostFile => ({
    key: f.key,
    name: splitMediaHostKey(f.key).name,
    size: f.size,
    modified: f.modified,
    url: mediaHostPublicUrl(c.publicBaseUrl, f.key)
  });

  /** A local file opened to send: checked to be a regular file of at most MEDIA_HOST_MAX_FILE_BYTES. */
  async function openLocal(path: string): Promise<{ handle: FileHandle; size: number } | { message: string }> {
    try {
      const { handle, stat } = await openRegularFile(path);
      if (stat.size > MEDIA_HOST_MAX_FILE_BYTES) {
        await handle.close().catch(() => undefined);
        return { message: 'it is larger than 1 GB, the most a media host upload sends.' };
      }
      return { handle, size: stat.size };
    } catch (e) {
      return { message: `it could not be read: ${errorText(e)}` };
    }
  }

  const bodyOf = (handle: FileHandle, size: number) => ({
    length: size,
    open: (): Readable => (size === 0 ? Readable.from([]) : handle.createReadStream({ start: 0, end: size - 1, autoClose: false }))
  });

  async function guard<T extends { ok: boolean }>(
    signal: AbortSignal | undefined,
    run: () => Promise<T>
  ): Promise<T | { ok: false; message: string }> {
    try {
      return await run();
    } catch (e) {
      return { ok: false, message: mediaHostFailure(e, signal) };
    }
  }

  return {
    /** `owner`'s connections. */
    async connections(owner: MediaHostOwner): Promise<MediaHostList> {
      try {
        return { ok: true, connections: await store.list(owner) };
      } catch (e) {
        return { ok: false, message: mediaHostFailure(e) };
      }
    },

    /** The buckets or zones a token reaches, kept for `scope` alone; the token itself is not kept. */
    async discover(scope: string, request: unknown, signal?: AbortSignal): Promise<MediaHostDiscovered> {
      if (!isRecord(request)) return { ok: false, message: 'Choose a media host.' };
      // Each discovery starts afresh: what an earlier one found for this scope goes. What this one finds is kept only
      // once it has finished, uncalled off: a discovery overtaken, or ended by its project's close, keeps nothing.
      for (const [id, c] of candidates) if (c.scope === scope || c.expires < now()) candidates.delete(id);
      const found = new Map<string, Candidate>();
      const keep = (place: MediaHostPlace, secret: MediaHostSecret): string => {
        const id = `mc_${randomBytes(12).toString('hex')}`;
        found.set(id, { scope, expires: now() + MEDIA_HOST_CANDIDATE_MS, place, secret });
        return id;
      };
      const r = await guard(signal, async (): Promise<MediaHostDiscovered> => {
        if (request.provider === 'r2') {
          if (!oneLine(request.token)) return { ok: false, message: 'Paste a Cloudflare API token.' };
          const accountId = trimmed(request.accountId).toLowerCase();
          if (accountId && !R2_ACCOUNT_RE.test(accountId))
            return { ok: false, message: 'The account ID is 32 letters and digits, from the R2 overview.' };
          const r2 = await discoverR2Buckets(request.token.trim(), accountId || undefined, transport, signal);
          const out: MediaHostCandidate[] = [];
          for (const b of r2.buckets) {
            if (!S3_VIRTUAL_BUCKET_RE.test(b.bucket)) continue;
            const base = b.publicBaseUrl ? await publicBase(b.publicBaseUrl, signal) : { base: null };
            const publicBaseUrl = 'base' in base ? base.base : null;
            const place: MediaHostPlace = {
              provider: 'r2',
              label: b.bucket,
              publicBaseUrl,
              accountId: b.accountId,
              jurisdiction: b.jurisdiction,
              bucket: b.bucket
            };
            out.push({
              candidate: keep(place, r2.credentials),
              provider: 'r2',
              label: b.bucket,
              accountId: b.accountId,
              accountName: b.accountName,
              jurisdiction: b.jurisdiction,
              publicBaseUrl
            });
          }
          return { ok: true, candidates: out };
        }
        if (request.provider === 'bunny') {
          if (!oneLine(request.apiKey)) return { ok: false, message: 'Paste your Bunny account API key.' };
          const zones = await discoverBunnyZones(request.apiKey.trim(), transport, signal);
          const out: MediaHostCandidate[] = [];
          for (const z of zones) {
            const base = z.publicBaseUrl ? await publicBase(z.publicBaseUrl, signal) : { base: null };
            const publicBaseUrl = 'base' in base ? base.base : null;
            const place: MediaHostPlace = { provider: 'bunny', label: z.zone, publicBaseUrl, zone: z.zone, storageHost: z.storageHost };
            out.push({
              candidate: keep(place, { password: z.password }),
              provider: 'bunny',
              label: z.zone,
              storageHost: z.storageHost,
              publicBaseUrl
            });
          }
          return { ok: true, candidates: out };
        }
        return { ok: false, message: 'Only R2 and Bunny find their buckets or zones with a token.' };
      });
      if (!r.ok || signal?.aborted) return r.ok ? { ok: false, message: CANCELED } : r;
      for (const [id, c] of found) candidates.set(id, c);
      return r;
    },

    /** Forget what discovery found for `scope`: its project closed. */
    dropCandidates(scope: string) {
      for (const [id, c] of candidates) if (c.scope === scope) candidates.delete(id);
    },

    /**
     * Connect `owner` to what `draft` names, once the host has listed its top with the credentials: reachable, and
     * taking them. Only then is anything kept. `beforeKeep` is asked last, so a project closed meanwhile keeps nothing.
     */
    async save(
      owner: MediaHostOwner,
      scope: string,
      draft: unknown,
      signal?: AbortSignal,
      beforeKeep?: () => boolean
    ): Promise<MediaHostSaved> {
      return guard(signal, async () => {
        const made = await fromDraft(scope, draft, signal);
        if ('message' in made) return { ok: false, message: made.message };
        await adapterFor(made.place, made.secret).probe(signal);
        if (signal?.aborted || (beforeKeep && !beforeKeep())) return { ok: false, message: CANCELED };
        return { ok: true, connection: await store.save(owner, made.place, made.secret) };
      });
    },

    /** Disconnect `owner` from connection `id`: nothing at the host changes. */
    async remove(owner: MediaHostOwner, id: unknown): Promise<{ ok: true } | { ok: false; message: string }> {
      if (typeof id !== 'string') return { ok: false, message: 'Choose a media host.' };
      return guard(undefined, async () => {
        await store.forget(id, owner);
        return { ok: true as const };
      });
    },

    /** The folders and files in `folder` of connection `id`. */
    async list(owner: MediaHostOwner, id: unknown, folder: unknown, signal?: AbortSignal): Promise<MediaHostListing> {
      const problem = mediaHostFolderProblem(folder);
      if (problem) return { ok: false, message: problem };
      return guard(signal, async () => {
        const at = await open(owner, id);
        if ('message' in at) return { ok: false, message: at.message };
        const l = await at.adapter.list(folder as string, signal);
        return {
          ok: true,
          folder: folder as string,
          folders: l.folders.map((key) => ({ key, name: key.slice(0, -1).split('/').pop() ?? key })),
          files: l.files.map((f) => fileOf(at.connection, f)),
          truncated: l.truncated
        };
      });
    },

    /** Make folder `name` in `folder`. */
    async createFolder(owner: MediaHostOwner, id: unknown, folder: unknown, name: unknown, signal?: AbortSignal): Promise<MediaHostChange> {
      const problem = mediaHostFolderProblem(folder) ?? mediaHostNameProblem(name);
      if (problem) return { ok: false, message: problem };
      const key = `${folder as string}${name as string}/`;
      const tooLong = mediaHostFolderProblem(key);
      if (tooLong) return { ok: false, message: tooLong };
      return guard(signal, async () => {
        const at = await open(owner, id);
        if ('message' in at) return { ok: false, message: at.message };
        // A folder already there is left as it is, with whatever it holds.
        if (await at.adapter.folderExists(key, signal)) return { ok: false, message: `A folder named ${name as string} is already there.` };
        if (await at.adapter.stat(key.slice(0, -1), signal))
          return { ok: false, message: `A file named ${name as string} is already there. Choose another name.` };
        await at.adapter.createFolder(key, signal);
        return { ok: true, folder: { key, name: name as string } };
      });
    },

    /**
     * Upload the files at `paths` into `folder`, one after another, each under its own name; a name already there is
     * left as it is (Replace is for that). At most MEDIA_HOST_MAX_UPLOADS files, refused whole before any is opened.
     */
    async upload(owner: MediaHostOwner, id: unknown, folder: unknown, paths: unknown, signal?: AbortSignal): Promise<MediaHostUploaded> {
      const problem = mediaHostFolderProblem(folder);
      if (problem) return { ok: false, message: problem };
      if (!Array.isArray(paths) || !paths.length || !paths.every((p) => typeof p === 'string' && p.length > 0))
        return { ok: false, message: 'Choose the files to upload.' };
      if (paths.length > MEDIA_HOST_MAX_UPLOADS)
        return { ok: false, message: `Upload at most ${MEDIA_HOST_MAX_UPLOADS} files at a time. ${paths.length} were chosen.` };
      return guard(signal, async () => {
        const at = await open(owner, id);
        if ('message' in at) return { ok: false, message: at.message };
        const results: MediaHostUploadResult[] = [];
        const names = new Set<string>();
        for (const path of paths as string[]) {
          const name = basename(path);
          if (signal?.aborted) {
            results.push({ name, ok: false, message: CANCELED });
            continue;
          }
          const bad = mediaHostNameProblem(name);
          const key = `${folder as string}${name}`;
          const keyBad = bad ?? mediaHostKeyProblem(key);
          if (keyBad) {
            results.push({ name, ok: false, message: keyBad });
            continue;
          }
          if (names.has(name)) {
            results.push({ name, ok: false, message: 'Another file of this upload has the same name.' });
            continue;
          }
          names.add(name);
          // The app's credential files, keys and .env files never leave this computer, whoever asks.
          if (isPrivateFileName(name)) {
            results.push({ name, ok: false, message: `${name} holds credentials or keys, so it is never uploaded.` });
            continue;
          }
          const local = await openLocal(path);
          if ('message' in local) {
            results.push({ name, ok: false, message: `${name}: ${local.message}` });
            continue;
          }
          try {
            if (await at.adapter.stat(key, signal)) {
              results.push({ name, ok: false, message: `${name} is already in this folder. Replace it instead, or rename one of them.` });
              continue;
            }
            await at.adapter.put(key, bodyOf(local.handle, local.size), mediaHostContentType(name), signal, { create: true });
            results.push({ name, ok: true, file: fileOf(at.connection, { key, size: local.size, modified: now() }) });
          } catch (e) {
            results.push({ name, ok: false, message: mediaHostFailure(e, signal) });
          } finally {
            await local.handle.close().catch(() => undefined);
          }
        }
        return { ok: true, results };
      });
    },

    /** Replace the file at `key` with the one at `path`, of the same type, under the same name. */
    async replace(owner: MediaHostOwner, id: unknown, key: unknown, path: unknown, signal?: AbortSignal): Promise<MediaHostChange> {
      const problem = mediaHostKeyProblem(key);
      if (problem) return { ok: false, message: problem };
      if (typeof path !== 'string' || !path) return { ok: false, message: 'Choose the file to replace it with.' };
      const k = key as string;
      const type = mediaHostTypeOf(k);
      if (!type || mediaHostTypeOf(basename(path)) !== type)
        return {
          ok: false,
          message: `Replace ${splitMediaHostKey(k).name} with another ${type ? type.toUpperCase() : 'file of its type'} file, so every page using it still can.`
        };
      if (isPrivateFileName(basename(path)))
        return { ok: false, message: `${basename(path)} holds credentials or keys, so it is never uploaded.` };
      return guard(signal, async () => {
        const at = await open(owner, id);
        if ('message' in at) return { ok: false, message: at.message };
        const local = await openLocal(path);
        if ('message' in local) return { ok: false, message: `${basename(path)}: ${local.message}` };
        try {
          // A file is what its bytes say, whatever its name: a PNG named .jpg is not a JPEG, nor a text file an MP4.
          const head = Buffer.alloc(1024);
          const { bytesRead } = await local.handle.read(head, 0, head.length, 0);
          if (headIs(type, head.subarray(0, bytesRead)) === false)
            return { ok: false, message: `${basename(path)} is not really a ${type.toUpperCase()} file, whatever its name says.` };
          if (!(await at.adapter.stat(k, signal)))
            return { ok: false, message: `${splitMediaHostKey(k).name} is no longer there. Upload the file instead.` };
          await at.adapter.put(k, bodyOf(local.handle, local.size), mediaHostContentType(k), signal);
          return { ok: true, file: fileOf(at.connection, { key: k, size: local.size, modified: now() }) };
        } finally {
          await local.handle.close().catch(() => undefined);
        }
      });
    },

    /** Rename the file at `key` to `name`, in the same folder: copied first, and only then is the old one removed. */
    async rename(owner: MediaHostOwner, id: unknown, key: unknown, name: unknown, signal?: AbortSignal): Promise<MediaHostChange> {
      const problem = mediaHostKeyProblem(key) ?? mediaHostNameProblem(name);
      if (problem) return { ok: false, message: problem };
      const from = key as string;
      const to = `${splitMediaHostKey(from).folder}${name as string}`;
      const tooLong = mediaHostKeyProblem(to);
      if (tooLong) return { ok: false, message: tooLong };
      const claim = `${String(id)}\u0000${to}`;
      if (to !== from && claimed.has(claim))
        return { ok: false, message: `Another file is being renamed ${name as string} in this folder. Choose another name.` };
      if (to !== from) claimed.add(claim);
      try {
        return await guard(signal, async () => {
          const at = await open(owner, id);
          if ('message' in at) return { ok: false, message: at.message };
          const was = await at.adapter.stat(from, signal);
          if (!was) return { ok: false, message: `${splitMediaHostKey(from).name} is no longer there.` };
          if (to === from) return { ok: true, file: fileOf(at.connection, { key: from, size: was.size, modified: null }) };
          if (await at.adapter.stat(to, signal))
            return { ok: false, message: `${name as string} is already in this folder. Choose another name.` };
          await at.adapter.copy(from, to, was.size, mediaHostContentType(to), signal);
          const file = fileOf(at.connection, { key: to, size: was.size, modified: now() });
          try {
            await at.adapter.remove(from, signal);
          } catch (e) {
            return {
              ok: false,
              message: `A copy named ${name as string} was made, but ${splitMediaHostKey(from).name} could not be removed: ${mediaHostFailure(e, signal)}`
            };
          }
          return { ok: true, file };
        });
      } finally {
        if (to !== from) claimed.delete(claim);
      }
    },

    /** Remove the file at `key`. Folders are not removed here: Bunny removes a folder with everything in it. */
    async delete(owner: MediaHostOwner, id: unknown, key: unknown, signal?: AbortSignal): Promise<MediaHostChange> {
      const problem = mediaHostKeyProblem(key);
      if (problem) return { ok: false, message: problem };
      return guard(signal, async () => {
        const at = await open(owner, id);
        if ('message' in at) return { ok: false, message: at.message };
        await at.adapter.remove(key as string, signal);
        return { ok: true };
      });
    },

    /**
     * How the file at `key` is read for a preview (#4644): by connection `id` of `owner`, and only a file the editor
     * previews (a picture, a video, a recording), served as the type its name says, never the host's.
     */
    async reader(
      owner: MediaHostOwner,
      id: unknown,
      key: unknown
    ): Promise<
      | {
          read: (range: string | undefined, signal?: AbortSignal) => Promise<MediaResponse>;
          kind: MediaHostPreviewKind;
          contentType: string;
        }
      | { message: string }
    > {
      const problem = mediaHostKeyProblem(key);
      if (problem) return { message: problem };
      const k = key as string;
      const kind = mediaHostPreviewKind(k);
      if (!kind) return { message: `${splitMediaHostKey(k).name} has no preview here. Open its public address instead.` };
      try {
        const at = await open(owner, id);
        if ('message' in at) return at;
        const adapter = at.adapter;
        return { read: (range, signal) => adapter.read(k, range, signal), kind, contentType: mediaHostContentType(k) };
      } catch (e) {
        return { message: mediaHostFailure(e) };
      }
    },

    /** Every secret kept: for a website to be searched for before it goes out. */
    values: () => store.values()
  };
}

export type MediaHosts = ReturnType<typeof createMediaHosts>;
