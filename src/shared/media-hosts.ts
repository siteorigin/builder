/**
 * External media hosts (#4643): a project's connections to a Cloudflare R2 bucket, a Bunny Storage zone or an
 * S3-compatible bucket, where media too large for the library (25 MB) is kept and uploaded to from the editor. What the
 * editor and the main process share: the providers, what a connection shows (never a secret), what Discover and Save
 * are asked with, what a folder lists, and the checks on the names and addresses both sides use.
 *
 * Secrets are the main process's alone: a key, password or token goes to it when the author types it and never comes
 * back. A discovery token (R2's API token, Bunny's account API key) is used once, to find what it reaches, and never kept.
 */

export type MediaHostProvider = 'r2' | 'bunny' | 's3';
export const MEDIA_HOST_PROVIDERS: readonly MediaHostProvider[] = ['r2', 'bunny', 's3'];
export const MEDIA_HOST_LABELS: Readonly<Record<MediaHostProvider, string>> = {
  r2: 'Cloudflare R2',
  bunny: 'Bunny Storage',
  s3: 'S3-compatible storage'
};
export const isMediaHostProvider = (v: unknown): v is MediaHostProvider => v === 'r2' || v === 'bunny' || v === 's3';

/** A connection's ID: random, and nothing else. */
export const MEDIA_HOST_ID_RE = /^mh_[0-9a-f]{24}$/;
/** A discovered bucket's or zone's ID, while the dialog that found it is open: random, never a secret. */
export const MEDIA_HOST_CANDIDATE_RE = /^mc_[0-9a-f]{24}$/;

/** The most files one upload takes. */
export const MEDIA_HOST_MAX_UPLOADS = 100;
/** The largest file an upload or replace sends: 1 GiB. */
export const MEDIA_HOST_MAX_FILE_BYTES = 1024 * 1024 * 1024;
/** The most entries a folder lists at once; a folder with more says it was cut short. */
export const MEDIA_HOST_LIST_MAX = 1000;
/** The longest key (a file's path in its bucket or zone), in UTF-8 bytes, as S3 allows. */
export const MEDIA_HOST_KEY_MAX = 1024;
/** The longest secret or token taken. */
export const MEDIA_HOST_SECRET_MAX = 512;

/** How an S3 host is addressed: the bucket in the path (`host/bucket/key`), or in the host name (`bucket.host/key`). */
export type S3Addressing = 'path' | 'virtual';
/** R2's jurisdictions: each has its own endpoint. */
export type R2Jurisdiction = 'default' | 'eu' | 'fedramp';
export const R2_JURISDICTIONS: readonly R2Jurisdiction[] = ['default', 'eu', 'fedramp'];

/** Bunny Storage's regions, by the code its API gives, and the storage host each is reached at. */
export const BUNNY_STORAGE_HOSTS: Readonly<Record<string, string>> = {
  DE: 'storage.bunnycdn.com',
  UK: 'uk.storage.bunnycdn.com',
  SE: 'se.storage.bunnycdn.com',
  NY: 'ny.storage.bunnycdn.com',
  LA: 'la.storage.bunnycdn.com',
  SG: 'sg.storage.bunnycdn.com',
  SYD: 'syd.storage.bunnycdn.com',
  BR: 'br.storage.bunnycdn.com',
  JH: 'jh.storage.bunnycdn.com'
};
export const isBunnyStorageHost = (host: unknown): host is string =>
  typeof host === 'string' && Object.values(BUNNY_STORAGE_HOSTS).includes(host);

/** A connection as the editor sees it: where it is, never how it signs in. */
export type MediaHostConnection = {
  id: string;
  /** The bucket's or zone's name, as the source switcher shows it. */
  label: string;
  /** The address its files are served from, ending in "/", or null when it has none: then a file has no public address. */
  publicBaseUrl: string | null;
} & (
  | { provider: 'r2'; accountId: string; jurisdiction: R2Jurisdiction; bucket: string }
  | { provider: 's3'; endpoint: string; region: string; bucket: string; addressing: S3Addressing }
  | { provider: 'bunny'; zone: string; storageHost: string }
);

/** What Discover is asked with: a token that is used and never kept. */
export type MediaHostDiscoverRequest = { provider: 'r2'; token: string; accountId?: string } | { provider: 'bunny'; apiKey: string };

/** A bucket or zone Discover found, to connect to with its candidate ID: its credentials stay in the main process. */
export interface MediaHostCandidate {
  candidate: string;
  provider: 'r2' | 'bunny';
  label: string;
  /** R2: the account it is in. */
  accountId?: string;
  accountName?: string;
  /** R2: the jurisdiction it is in. */
  jurisdiction?: R2Jurisdiction;
  /** Bunny: the storage host its region is reached at. */
  storageHost?: string;
  /** The public address the host says it is served from, when it says one. */
  publicBaseUrl: string | null;
}

export type MediaHostDiscovered = { ok: true; candidates: MediaHostCandidate[] } | { ok: false; message: string };

/** What Save is asked with. */
export type MediaHostDraft =
  /** A bucket or zone Discover found, with the public address the author settled on. */
  | { kind: 'candidate'; candidate: string; publicBaseUrl?: string | null }
  | {
      kind: 'r2';
      accountId: string;
      jurisdiction?: R2Jurisdiction;
      bucket: string;
      accessKeyId: string;
      secretAccessKey: string;
      publicBaseUrl?: string | null;
    }
  | {
      kind: 's3';
      endpoint: string;
      region: string;
      bucket: string;
      addressing: S3Addressing;
      accessKeyId: string;
      secretAccessKey: string;
      publicBaseUrl?: string | null;
    }
  | { kind: 'bunny'; zone: string; storageHost: string; password: string; publicBaseUrl?: string | null };

export type MediaHostSaved = { ok: true; connection: MediaHostConnection } | { ok: false; message: string };
export type MediaHostList = { ok: true; connections: MediaHostConnection[] } | { ok: false; message: string };

/** A file in a folder of a host. */
export interface MediaHostFile {
  /** Its key: the folder's path and its name. */
  key: string;
  name: string;
  size: number;
  /** When it last changed (ms since the epoch), or null when the host does not say. */
  modified: number | null;
  /** Its public address, or null without a public base address. */
  url: string | null;
}

export interface MediaHostFolder {
  /** Its path, ending in "/". */
  key: string;
  name: string;
}

export type MediaHostListing =
  { ok: true; folder: string; folders: MediaHostFolder[]; files: MediaHostFile[]; truncated: boolean } | { ok: false; message: string };

/** How one file of an upload went. */
export type MediaHostUploadResult = { name: string; ok: true; file: MediaHostFile } | { name: string; ok: false; message: string };
export type MediaHostUploaded = { ok: true; results: MediaHostUploadResult[] } | { ok: false; message: string; canceled?: boolean };
export type MediaHostChange = { ok: true; file?: MediaHostFile; folder?: MediaHostFolder } | { ok: false; message: string };

/** How the editor shows a file of a host in its preview: a picture, a player, or neither. */
export type MediaHostPreviewKind = 'image' | 'video' | 'audio';

/**
 * A preview of a host's file (#4644): an address on this computer that streams it from the host, with the host's own
 * credentials, for as long as the preview is open (`ticket` ends it). The editor shows nothing from the web itself.
 */
export type MediaHostPreview = { ok: true; url: string; ticket: string; kind: MediaHostPreviewKind } | { ok: false; message: string };

const PREVIEW_KINDS: Readonly<Record<string, MediaHostPreviewKind>> = {
  jpg: 'image',
  png: 'image',
  webp: 'image',
  gif: 'image',
  avif: 'image',
  svg: 'image',
  ico: 'image',
  mp4: 'video',
  webm: 'video',
  ogv: 'video',
  mp3: 'audio',
  m4a: 'audio',
  wav: 'audio',
  ogg: 'audio',
  flac: 'audio',
  aac: 'audio',
  opus: 'audio'
};

/** What the editor previews a file as, by its name, or null for a file it has no preview of (a PDF, a ZIP). */
export function mediaHostPreviewKind(name: string): MediaHostPreviewKind | null {
  return PREVIEW_KINDS[mediaHostTypeOf(name)] ?? null;
}

/** One segment of a key: a file or folder name. */
function nameProblem(name: string): string | null {
  if (!name) return 'A name cannot be empty.';
  if (name === '.' || name === '..') return 'A name cannot be “.” or “..”.';
  // Control characters (line breaks above all) could split a header; a backslash reads as a slash on some hosts.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(name)) return 'A name cannot hold control characters or backslashes.';
  if (name !== name.trim()) return 'A name cannot start or end with a space.';
  return null;
}

/** Why `name` cannot be a file or folder name, or null. */
export function mediaHostNameProblem(name: unknown): string | null {
  if (typeof name !== 'string') return 'A name must be text.';
  if (name.includes('/')) return 'A name cannot hold a slash.';
  return nameProblem(name);
}

/**
 * Why `folder` cannot be a folder's path, or null: "" for the top, or segments each ending in "/". Never starting with
 * "/", never with an empty, "." or ".." segment.
 */
export function mediaHostFolderProblem(folder: unknown): string | null {
  if (typeof folder !== 'string') return 'A folder must be a path.';
  if (folder === '') return null;
  if (!folder.endsWith('/')) return 'A folder’s path ends in a slash.';
  if (new TextEncoder().encode(folder).length > MEDIA_HOST_KEY_MAX) return 'That folder’s path is too long.';
  for (const s of folder.slice(0, -1).split('/')) {
    const p = nameProblem(s);
    if (p) return p;
  }
  return null;
}

/** Why `key` cannot be a file's key, or null. */
export function mediaHostKeyProblem(key: unknown): string | null {
  if (typeof key !== 'string' || !key) return 'A file must be named.';
  if (key.endsWith('/')) return 'That is a folder, not a file.';
  if (new TextEncoder().encode(key).length > MEDIA_HOST_KEY_MAX) return 'That file’s path is too long.';
  for (const s of key.split('/')) {
    const p = nameProblem(s);
    if (p) return p;
  }
  return null;
}

/** The folder a key is in ("" for the top) and its name. */
export function splitMediaHostKey(key: string): { folder: string; name: string } {
  const at = key.lastIndexOf('/');
  return { folder: key.slice(0, at + 1), name: key.slice(at + 1) };
}

/** What a file is served as, by its extension: the type a browser needs to show it from a host. */
export function mediaHostContentType(name: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  return CONTENT_TYPES[ext] ?? 'application/octet-stream';
}

/** The extension a file's type is told by, with each type's other spellings read as one (jpeg is jpg). */
export function mediaHostTypeOf(name: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? '';
  return SAME_TYPE[ext] ?? ext;
}

const SAME_TYPE: Readonly<Record<string, string>> = { jpeg: 'jpg', jpe: 'jpg', tiff: 'tif', htm: 'html', m4v: 'mp4', oga: 'ogg' };

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  gif: 'image/gif',
  avif: 'image/avif',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  heic: 'image/heic',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  opus: 'audio/opus',
  pdf: 'application/pdf',
  zip: 'application/zip',
  json: 'application/json',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  vtt: 'text/vtt; charset=utf-8',
  woff2: 'font/woff2',
  woff: 'font/woff',
  glb: 'model/gltf-binary',
  gltf: 'model/gltf+json',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};

/** A file's public address under `base` (ending in "/"), each segment of its key encoded. */
export function mediaHostPublicUrl(base: string | null, key: string): string | null {
  if (!base) return null;
  return base + key.split('/').map(encodeURIComponent).join('/');
}
