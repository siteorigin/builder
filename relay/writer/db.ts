import type { EntryDraft, InvitationPayload } from '../../src/shared/editorial/briefs';
import type { ClaimResponse, Receipt } from '../../src/shared/editorial/mailbox';
import type { SigningKeyPair } from '../../src/shared/editorial/signatures';
import type { AttachmentMediaType, ReviewDecision } from '../../src/shared/editorial/limits';
import type { GrantRegistration, SignedDeviceClaim, SubmissionEnvelope } from '../../src/shared/editorial/wire';

/**
 * What the writer keeps in this browser, in IndexedDB on the mailbox origin: the links it claimed (each with its
 * device's signing key, which Web Crypto made non-extractable, so its private half can be used here but never read
 * out), the drafts being written, and every submission it sealed, from before it is sent until the owner has
 * decided on it. Nothing here is sent anywhere but sealed.
 *
 * - `claims`: a link being claimed, by its lookup ID: the device key made for it, the link's own claim key and the
 *   invitation it opened, kept before the claim is sent so a claim cut off half way (a closed tab, a lost answer) is
 *   finished by the same device without the link (the relay answers its bound device's retry as it did the first
 *   time) rather than leaving the link claimed by a key this browser lost.
 * - `grants`: a claimed link, by `<mailboxId>/<grantId>/<generation>`: a reissued link is a new grant here, with
 *   nothing of the old one's.
 * - `drafts`: the writer's working draft of one assignment, saved as it is typed, its photos named in order.
 * - `photos`: each attached photo's file, by its attachment ID, apart from the draft so typing never rewrites them.
 * - `outbox`: each sealed submission (its envelope and every encrypted chunk), written before any of it is sent, so a
 *   closed tab or a lost connection resumes the upload with the same bytes, and the writer can keep a copy of the
 *   ciphertext; with what the mailbox and the reviewers have said of it since.
 * - `meta`: small records, such as how far the replies have been read.
 */

const DB_NAME = 'siteorigin-writer';
const DB_VERSION = 1;

export interface DeviceKey extends SigningKeyPair {}

export interface ClaimRecord {
  lookupId: string;
  mailboxId: string;
  device: DeviceKey;
  /** The link's Ed25519 claim key (non-extractable), the one thing of the link a claim still needs. */
  claimKey: CryptoKey;
  invitation: InvitationPayload;
  registration: GrantRegistration;
  startedAt: number;
}

export interface GrantRecord {
  /** `<mailboxId>/<grantId>/<generation>`. */
  key: string;
  mailboxId: string;
  grantId: string;
  generation: number;
  lookupId: string;
  invitation: InvitationPayload;
  registration: GrantRegistration;
  /** The owner's signed record of this device's claim, which a downloaded copy carries for the owner to check. */
  signedClaim: SignedDeviceClaim;
  claim: ClaimResponse;
  device: DeviceKey;
}

/** A photo attached to a draft, as the draft names it; its file is in `photos`. */
export interface DraftAttachment {
  attachmentId: string;
  name: string;
  mediaType: AttachmentMediaType;
  bytes: number;
  width: number;
  height: number;
}

export interface PhotoRecord {
  attachmentId: string;
  grantKey: string;
  blob: Blob;
}

export interface DraftRecord {
  /** `<grant key>/<assignmentId>`. */
  key: string;
  grantKey: string;
  assignmentId: string;
  draft: EntryDraft;
  note: string;
  attachments: DraftAttachment[];
  /** One more with every save, so a submission names the draft it sealed and a stale tab cannot save over a newer one. */
  revision: number;
  updatedAt: number;
}

/** Where a submission is, as far as this browser knows. */
export type SubmissionState = 'sealed' | 'uploading' | 'queued' | 'received' | 'gone';

export interface DecisionRecord {
  decision: ReviewDecision;
  feedback: string;
  decidedAt: number;
  /** Who decided: the site's owner, or an Editor the owner named. */
  by: 'owner' | 'editor';
}

export interface SubmissionRecord {
  submissionId: string;
  grantKey: string;
  assignmentId: string;
  /** The sealed message as it is sent: its signed envelope, its body's chunks and each photo's. */
  envelope: SubmissionEnvelope;
  body: Uint8Array[];
  attachments: Uint8Array[][];
  /** What the writer sent, to show it again: the title, and the draft as it was. */
  title: string;
  draft: EntryDraft;
  note: string;
  /** The revision of the draft it sealed. */
  revision: number;
  sealedAt: number;
  state: SubmissionState;
  uploadId?: string;
  receipt?: Receipt;
  receivedAt?: number;
  decision?: DecisionRecord;
  /** Why the last attempt to send it stopped, for the writer to read; cleared when one succeeds. */
  problem?: string;
  /** True once the relay refused it for good: it is not tried again. */
  refused?: boolean;
}

export interface MetaRecord {
  key: string;
  value: unknown;
}

type Stores = {
  claims: ClaimRecord;
  grants: GrantRecord;
  drafts: DraftRecord;
  photos: PhotoRecord;
  outbox: SubmissionRecord;
  meta: MetaRecord;
};
export type StoreName = keyof Stores;

let opening: Promise<IDBDatabase> | null = null;

/** The database, opened once per page. */
export function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('claims', { keyPath: 'lookupId' });
      db.createObjectStore('grants', { keyPath: 'key' });
      const drafts = db.createObjectStore('drafts', { keyPath: 'key' });
      drafts.createIndex('grantKey', 'grantKey');
      const photos = db.createObjectStore('photos', { keyPath: 'attachmentId' });
      photos.createIndex('grantKey', 'grantKey');
      const outbox = db.createObjectStore('outbox', { keyPath: 'submissionId' });
      outbox.createIndex('grantKey', 'grantKey');
      db.createObjectStore('meta', { keyPath: 'key' });
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab (a later version of this page) wants to change the database: step aside rather than block it.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error ?? new Error('The browser would not open its storage.'));
    };
    request.onblocked = () => reject(new Error('The writer is open in another tab that is out of date. Close it and try again.'));
  });
  return opening;
}

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('The browser did not save the change.'));
    tx.onerror = () => reject(tx.error ?? new Error('The browser did not save the change.'));
  });
}

export async function get<S extends StoreName>(store: S, key: string): Promise<Stores[S] | undefined> {
  const db = await openDb();
  return done(db.transaction(store).objectStore(store).get(key)) as Promise<Stores[S] | undefined>;
}

export async function all<S extends StoreName>(store: S, index?: { name: string; value: string }): Promise<Stores[S][]> {
  const db = await openDb();
  const s = db.transaction(store).objectStore(store);
  return done(index ? s.index(index.name).getAll(index.value) : s.getAll()) as Promise<Stores[S][]>;
}

export async function put<S extends StoreName>(store: S, value: Stores[S]): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).put(value);
  await finished(tx);
}

export async function remove(store: StoreName, key: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  tx.objectStore(store).delete(key);
  await finished(tx);
}

/**
 * Change one record in a single transaction: `change` gets the record as stored (or undefined) and returns the record
 * to store, or undefined to leave it as it is. What it returns is what was stored.
 */
export async function update<S extends StoreName>(
  store: S,
  key: string,
  change: (current: Stores[S] | undefined) => Stores[S] | undefined
): Promise<Stores[S] | undefined> {
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const s = tx.objectStore(store);
  const current = (await done(s.get(key))) as Stores[S] | undefined;
  const next = change(current);
  if (next !== undefined) s.put(next);
  await finished(tx);
  return next ?? current;
}

/** Store a claimed grant and forget the claim that made it, together. */
export async function completeClaim(grant: GrantRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['grants', 'claims'], 'readwrite');
  tx.objectStore('grants').put(grant);
  tx.objectStore('claims').delete(grant.lookupId);
  await finished(tx);
}

/**
 * Forget a claimed link on this browser: its grant with its device key, every draft and photo written under it, and
 * every submission it sealed. What was already sent stays in the owner's mailbox; this browser can no longer read
 * the replies or send anything under the link.
 */
export async function forgetGrant(grantKey: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['grants', 'drafts', 'photos', 'outbox', 'meta'], 'readwrite');
  tx.objectStore('grants').delete(grantKey);
  for (const name of ['drafts', 'photos', 'outbox'] as const) {
    const index = tx.objectStore(name).index('grantKey');
    const keys = (await done(index.getAllKeys(grantKey))) as IDBValidKey[];
    for (const key of keys) tx.objectStore(name).delete(key);
  }
  tx.objectStore('meta').delete(IDBKeyRange.bound(`${grantKey}/`, `${grantKey}/￿`));
  await finished(tx);
}

/** Ask the browser to keep this origin's storage rather than clear it under pressure. It may say no. */
export async function askToPersist(): Promise<boolean> {
  try {
    return (await navigator.storage?.persisted?.()) || ((await navigator.storage?.persist?.()) ?? false);
  } catch {
    return false;
  }
}
