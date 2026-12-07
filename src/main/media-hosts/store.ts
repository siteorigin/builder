/**
 * The external media hosts each project is connected to (#4643): a file of the user's own
 * (`userData/media-host-credentials.json`), readable only by their account, as API keys, hosting tokens and web server
 * passwords are, and encrypted when they turned that on in App settings (credential-protection.ts); never a project,
 * its history, logs, exports or the editor's window.
 *
 * Each connection is kept whole (where it is, and the keys or password it signs in with) for one project in one folder,
 * and given out only to that project in that folder: a copy of the project made elsewhere, or another project, sees
 * none of them. What the editor is told of one (`MediaHostConnection`) is built field by field, so no secret reaches it.
 * A discovery token is never given to this store.
 */
import { randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { readCredentialFile, unreadableCredentials, writeCredentialFile } from '../credential-protection';
import {
  isBunnyStorageHost,
  MEDIA_HOST_ID_RE,
  MEDIA_HOST_SECRET_MAX,
  R2_JURISDICTIONS,
  type MediaHostConnection
} from '@shared/media-hosts';

/** The credential file's name in the app's data folder (private-files.ts keeps it, and copies of it, out of projects). */
export const MEDIA_HOST_CREDENTIALS_FILE = 'media-host-credentials.json';

/** How a connection signs in: S3 keys (R2 and S3), or a zone's password (Bunny). */
export type MediaHostSecret = { accessKeyId: string; secretAccessKey: string } | { password: string };

/** What a connection is kept for: a project, and the folder it is in (canonical). */
export interface MediaHostOwner {
  projectId: string;
  dir: string;
}

/** A connection without its ID, as it is saved. */
export type MediaHostPlace = DistributiveOmit<MediaHostConnection, 'id'>;
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

interface Entry extends MediaHostOwner {
  id: string;
  connection: MediaHostPlace;
  secret: MediaHostSecret;
}
interface CredentialFile {
  connections: Entry[];
}

export class MediaHostCredentialError extends Error {}

export interface MediaHostStore {
  /** `owner`'s connections, oldest first: never a secret. */
  list(owner: MediaHostOwner): Promise<MediaHostConnection[]>;
  /** Connection `id` and how it signs in, only for `owner`: for the main process alone. */
  access(id: string, owner: MediaHostOwner): Promise<{ connection: MediaHostConnection; secret: MediaHostSecret } | null>;
  /** Keep a connection for `owner`, in place of `owner`'s connection to the same bucket or zone; says what the editor may see of it. */
  save(owner: MediaHostOwner, connection: MediaHostPlace, secret: MediaHostSecret): Promise<MediaHostConnection>;
  /** Forget `owner`'s connection `id`. Says whether there was one. */
  forget(id: string, owner: MediaHostOwner): Promise<boolean>;
  /** Every secret kept, for what is published or exported to be searched for: never shown, logged or sent. */
  values(): Promise<string[]>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, max = 2048): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\0\r\n]/.test(v);
const keysAre = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));

export function secretOk(s: unknown): s is MediaHostSecret {
  if (!isRecord(s)) return false;
  if (keysAre(s, ['password'])) return text(s.password, MEDIA_HOST_SECRET_MAX);
  return (
    keysAre(s, ['accessKeyId', 'secretAccessKey']) &&
    text(s.accessKeyId, MEDIA_HOST_SECRET_MAX) &&
    text(s.secretAccessKey, MEDIA_HOST_SECRET_MAX)
  );
}

const baseOk = (v: unknown) => v === null || (text(v) && /^https:\/\/[^/]+\/.*\/$|^https:\/\/[^/]+\/$/.test(v as string));

/** Exactly what the editor may be told of a connection, field by field. */
function shown(id: string, c: MediaHostPlace): MediaHostConnection {
  const common = { id, label: c.label, publicBaseUrl: c.publicBaseUrl };
  switch (c.provider) {
    case 'r2':
      return { ...common, provider: 'r2', accountId: c.accountId, jurisdiction: c.jurisdiction, bucket: c.bucket };
    case 's3':
      return { ...common, provider: 's3', endpoint: c.endpoint, region: c.region, bucket: c.bucket, addressing: c.addressing };
    case 'bunny':
      return { ...common, provider: 'bunny', zone: c.zone, storageHost: c.storageHost };
  }
}

export function placeOk(c: unknown): c is MediaHostPlace {
  if (!isRecord(c) || !text(c.label, 255) || !baseOk(c.publicBaseUrl)) return false;
  switch (c.provider) {
    case 'r2':
      return (
        keysAre(c, ['provider', 'label', 'publicBaseUrl', 'accountId', 'jurisdiction', 'bucket']) &&
        typeof c.accountId === 'string' &&
        /^[0-9a-f]{32}$/.test(c.accountId) &&
        R2_JURISDICTIONS.includes(c.jurisdiction as never) &&
        text(c.bucket, 255)
      );
    case 's3':
      return (
        keysAre(c, ['provider', 'label', 'publicBaseUrl', 'endpoint', 'region', 'bucket', 'addressing']) &&
        text(c.endpoint) &&
        /^https:\/\/[^/]+$/.test(c.endpoint) &&
        text(c.region, 64) &&
        text(c.bucket, 255) &&
        (c.addressing === 'path' || c.addressing === 'virtual')
      );
    case 'bunny':
      return (
        keysAre(c, ['provider', 'label', 'publicBaseUrl', 'zone', 'storageHost']) && text(c.zone, 64) && isBunnyStorageHost(c.storageHost)
      );
    default:
      return false;
  }
}

const entryOk = (e: unknown): e is Entry =>
  isRecord(e) &&
  keysAre(e, ['id', 'projectId', 'dir', 'connection', 'secret']) &&
  typeof e.id === 'string' &&
  MEDIA_HOST_ID_RE.test(e.id) &&
  text(e.projectId, 256) &&
  typeof e.dir === 'string' &&
  isAbsolute(e.dir) &&
  placeOk(e.connection) &&
  secretOk(e.secret) &&
  kindsMatch(e.connection, e.secret);

/** A Bunny zone signs in with a password, a bucket with keys. */
const kindsMatch = (c: MediaHostPlace, s: MediaHostSecret) => (c.provider === 'bunny') === 'password' in s;

/** Where a connection's files are: the same bucket or zone is one connection per project. */
const placeKey = (c: MediaHostPlace): string =>
  c.provider === 'bunny'
    ? `bunny ${c.zone}`
    : c.provider === 'r2'
      ? `r2 ${c.accountId} ${c.jurisdiction} ${c.bucket}`
      : `s3 ${c.endpoint} ${c.addressing} ${c.bucket}`;
const owns = (e: Entry, owner: MediaHostOwner) => e.projectId === owner.projectId && e.dir === owner.dir;

export function createMediaHostStore(file: () => string): MediaHostStore {
  // Changes go one after another, each reading the file afresh, so two at once never lose one of them.
  let writes: Promise<unknown> = Promise.resolve();
  /** The file as stored. Only a file that is not there is empty: a damaged or unreadable one stops every change. */
  const read = async (): Promise<CredentialFile> => {
    const raw = await readCredentialFile(file()).catch((e: unknown) =>
      Promise.reject(new MediaHostCredentialError(unreadableCredentials('Your saved media host connections', e)))
    );
    if (raw === null) return { connections: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (!isRecord(parsed) || !keysAre(parsed, ['connections']) || !Array.isArray(parsed.connections) || !parsed.connections.every(entryOk))
      throw new MediaHostCredentialError(
        `Your saved media host connections are damaged, so they were left as they are. Remove ${MEDIA_HOST_CREDENTIALS_FILE} from the app’s data folder to start again.`
      );
    return parsed as unknown as CredentialFile;
  };
  const change = <T>(f: (all: CredentialFile) => { result: T; write: boolean }): Promise<T> => {
    const run = writes.then(async () => {
      const all = await read();
      const { result, write } = f(all);
      if (write) await writeCredentialFile(file(), JSON.stringify(all));
      return result;
    });
    writes = run.catch(() => undefined);
    return run;
  };
  const settled = () => writes.then(() => undefined);
  const ownerOk = (o: MediaHostOwner) => text(o?.projectId, 256) && typeof o.dir === 'string' && isAbsolute(o.dir);

  return {
    async list(owner) {
      await settled();
      if (!ownerOk(owner)) return [];
      return (await read()).connections.filter((e) => owns(e, owner)).map((e) => shown(e.id, e.connection));
    },
    async access(id, owner) {
      await settled();
      if (!MEDIA_HOST_ID_RE.test(id) || !ownerOk(owner)) return null;
      const e = (await read()).connections.find((c) => c.id === id && owns(c, owner));
      return e ? { connection: shown(e.id, e.connection), secret: { ...e.secret } } : null;
    },
    save(owner, connection, secret) {
      // Checked before anything is read or written, so a refused connection leaves the saved ones as they were.
      if (!ownerOk(owner)) return Promise.reject(new MediaHostCredentialError('A media host belongs to a project.'));
      if (!placeOk(connection)) return Promise.reject(new MediaHostCredentialError('That media host’s details are not complete.'));
      if (!secretOk(secret)) return Promise.reject(new MediaHostCredentialError('Enter the keys or password of one line each.'));
      if (!kindsMatch(connection, secret)) return Promise.reject(new MediaHostCredentialError('That media host signs in another way.'));
      return change((all) => {
        const same = all.connections.find((e) => owns(e, owner) && placeKey(e.connection) === placeKey(connection));
        const id = same?.id ?? `mh_${randomBytes(12).toString('hex')}`;
        const entry: Entry = { id, projectId: owner.projectId, dir: owner.dir, connection: { ...connection }, secret: { ...secret } };
        if (same) all.connections[all.connections.indexOf(same)] = entry;
        else all.connections.push(entry);
        return { result: shown(id, entry.connection), write: true };
      });
    },
    forget(id, owner) {
      if (!MEDIA_HOST_ID_RE.test(id) || !ownerOk(owner)) return Promise.resolve(false);
      return change((all) => {
        const at = all.connections.findIndex((e) => e.id === id && owns(e, owner));
        if (at < 0) return { result: false, write: false };
        all.connections.splice(at, 1);
        return { result: true, write: true };
      });
    },
    async values() {
      await settled();
      return (await read()).connections.flatMap((e) => ('password' in e.secret ? [e.secret.password] : [e.secret.secretAccessKey]));
    }
  };
}
