import type { InvitationPayload, SubmissionBody } from '../../src/shared/editorial/briefs';
import type { WriterDraft } from './drafts';
import type { ClaimResponse, Receipt } from '../../src/shared/editorial/mailbox';
import type { SigningKeyPair } from '../../src/shared/editorial/signatures';
import type { AttachmentMediaType, GrantRole, ReviewDecision } from '../../src/shared/editorial/limits';
import type { DecisionEnvelope, GrantRegistration, SignedDeviceClaim, SubmissionEnvelope } from '../../src/shared/editorial/wire';
import type { StatusInput } from './status';

export type { WriterDraft } from './drafts';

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
 * - `outbox`: each sealed submission (its envelope, and what was sent in the writer's words), with what the mailbox
 *   and the reviewers have said of it since.
 * - `sealed`: each sealed submission's encrypted chunks, written with its `outbox` record before any of it is sent,
 *   so a closed tab or a lost connection resumes the upload with the same bytes, and the writer can keep a copy of
 *   the ciphertext.
 * - `reviews`: for an Editor's link, each submission it opened to review (review.ts), by `<grant key>/<submission
 *   ID>`: what the writer sent, in the clear, once its signature, its writer's grant and its brief all checked out, so
 *   it can still be read and compared with a later revision after the owner's Builder has collected it from the
 *   mailbox; and the Editor's sealed decision about it, kept before it is sent so a retry sends the same decision.
 * - `reviewPhotos`: each of those submissions' photos, by `<review key>/<attachment ID>`, apart from the review so
 *   listing the queue never loads every photo.
 * - `meta`: small records, such as how far the replies have been read.
 */

const DB_NAME = 'siteorigin-writer';
const DB_VERSION = 2;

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

export interface DraftRecord<D extends WriterDraft = WriterDraft> {
  /** `<grant key>/<assignmentId>`. */
  key: string;
  grantKey: string;
  assignmentId: string;
  draft: D;
  note: string;
  attachments: DraftAttachment[];
  /** One more with every save, so a submission names the draft it sealed and a stale tab cannot save over a newer one. */
  revision: number;
  updatedAt: number;
}

/**
 * A sealed submission as this browser follows it: what the writer sent and what the mailbox and reviewers have said
 * of it since. Its ciphertext is kept apart, in `sealed`, so listing what was sent never loads every photo.
 */
export interface SubmissionRecord extends StatusInput {
  grantKey: string;
  assignmentId: string;
  /** The signed envelope, which a decision names and the mailbox's receipt digests. */
  envelope: SubmissionEnvelope;
  /** What the writer sent, to show it again: the draft as it was. */
  draft: WriterDraft;
  note: string;
  /** The revision of the draft it sealed. */
  revision: number;
  uploadId?: string;
}

/** A sealed submission's encrypted frames, as they are sent: its body's chunks and each photo's. */
export interface SealedRecord {
  submissionId: string;
  grantKey: string;
  body: Uint8Array[];
  attachments: Uint8Array[][];
}

/** A photo of a submission under review, as the review names it; its file is in `reviewPhotos`. */
export interface ReviewPhoto {
  attachmentId: string;
  name: string;
  mediaType: AttachmentMediaType;
  bytes: number;
  /** What the photo is: SHA-256 of its file, so the same file is told apart from another under the same ID. */
  key: string;
}

/** An Editor's decision about a submission: what it decided, and the sealed message saying so, kept before it is sent. */
export interface ReviewDecisionRecord {
  decisionId: string;
  decision: ReviewDecision;
  feedback: string;
  decidedAt: number;
  envelope: DecisionEnvelope;
  body: Uint8Array[];
  /** The mailbox's receipt for it: only then has it reached the owner and the writer. */
  receipt?: Receipt;
  /** Why the last attempt to send it stopped; cleared when one succeeds. */
  problem?: string;
  /** True once the mailbox refused it for good. */
  refused?: boolean;
}

/** A submission an Editor opened to review, with the facts it was checked against. */
export interface ReviewRecord {
  /** `<grant key>/<submissionId>`. */
  key: string;
  /** The Editor's grant. */
  grantKey: string;
  submissionId: string;
  assignmentId: string;
  /** The mailbox's receipt for the submission: its place in the mailbox orders the revisions. */
  receipt: Receipt;
  envelope: SubmissionEnvelope;
  /** The envelope's digest, which a decision about exactly this revision names. */
  digest: string;
  body: SubmissionBody;
  /** The writer's grant, as the owner registered it: whom a decision is also sealed to. */
  writer: { grantId: string; generation: number; keyId: string; encryptionKey: string; role: GrantRole };
  photos: ReviewPhoto[];
  openedAt: number;
  decision?: ReviewDecisionRecord;
}

export interface ReviewPhotoRecord {
  /** `<review key>/<attachmentId>`. */
  key: string;
  grantKey: string;
  blob: Blob;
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
  sealed: SealedRecord;
  reviews: ReviewRecord;
  reviewPhotos: ReviewPhotoRecord;
  meta: MetaRecord;
};
export type StoreName = keyof Stores;

let opening: Promise<IDBDatabase> | null = null;

/** The database, opened once per page. */
export function openDb(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      // What a browser that opened an earlier version of the writer holds stays: only the stores it lacks are made.
      if (event.oldVersion < 1) {
        db.createObjectStore('claims', { keyPath: 'lookupId' });
        db.createObjectStore('grants', { keyPath: 'key' });
        const drafts = db.createObjectStore('drafts', { keyPath: 'key' });
        drafts.createIndex('grantKey', 'grantKey');
        const photos = db.createObjectStore('photos', { keyPath: 'attachmentId' });
        photos.createIndex('grantKey', 'grantKey');
        const outbox = db.createObjectStore('outbox', { keyPath: 'submissionId' });
        outbox.createIndex('grantKey', 'grantKey');
        const sealed = db.createObjectStore('sealed', { keyPath: 'submissionId' });
        sealed.createIndex('grantKey', 'grantKey');
        db.createObjectStore('meta', { keyPath: 'key' });
      }
      if (event.oldVersion < 2) {
        const reviews = db.createObjectStore('reviews', { keyPath: 'key' });
        reviews.createIndex('grantKey', 'grantKey');
        const reviewPhotos = db.createObjectStore('reviewPhotos', { keyPath: 'key' });
        reviewPhotos.createIndex('grantKey', 'grantKey');
      }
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

/** Whether the claim stored for a link is the one with this device key, rather than one another tab began since. */
const sameClaim = (stored: ClaimRecord | undefined, device: DeviceKey) => stored?.device.publicKey === device.publicKey;

/**
 * Store a claimed grant and forget the claim that made it, together, only while that very claim (the same device key)
 * is still stored: false when it is not (another tab finished it first, it was removed from this browser, or another
 * claim took its place), so a grant removed meanwhile is never stored again.
 */
export async function completeClaim(grant: GrantRecord): Promise<boolean> {
  const db = await openDb();
  const tx = db.transaction(['grants', 'claims'], 'readwrite');
  const pending = (await done(tx.objectStore('claims').get(grant.lookupId))) as ClaimRecord | undefined;
  if (!sameClaim(pending, grant.device)) {
    tx.abort();
    await finished(tx).catch(() => {});
    return false;
  }
  tx.objectStore('grants').put(grant);
  tx.objectStore('claims').delete(grant.lookupId);
  await finished(tx);
  return true;
}

/** Forget a claim, only if the one stored for its link is still this one. */
export async function forgetClaim(claim: ClaimRecord): Promise<void> {
  const db = await openDb();
  const tx = db.transaction('claims', 'readwrite');
  const s = tx.objectStore('claims');
  if (sameClaim((await done(s.get(claim.lookupId))) as ClaimRecord | undefined, claim.device)) s.delete(claim.lookupId);
  await finished(tx);
}

/** What this browser holds for a link's lookup ID, read together: its grant once claimed, or the claim under way. */
export async function claimState(lookupId: string): Promise<{ grant?: GrantRecord; claim?: ClaimRecord }> {
  const db = await openDb();
  const tx = db.transaction(['grants', 'claims']);
  const grants = (await done(tx.objectStore('grants').getAll())) as GrantRecord[];
  const claim = (await done(tx.objectStore('claims').get(lookupId))) as ClaimRecord | undefined;
  const grant = grants.find((g) => g.lookupId === lookupId);
  return { ...(grant ? { grant } : {}), ...(claim ? { claim } : {}) };
}

/**
 * Store a claim this browser is beginning, unless this browser already holds the link (another tab began or finished
 * claiming it first): the claim that is stored, which every tab then finishes with the same device key, or the grant.
 */
export async function insertClaim(claim: ClaimRecord): Promise<{ claim: ClaimRecord } | { grant: GrantRecord }> {
  const db = await openDb();
  const tx = db.transaction(['grants', 'claims'], 'readwrite');
  const grants = (await done(tx.objectStore('grants').getAll())) as GrantRecord[];
  const held = (await done(tx.objectStore('claims').get(claim.lookupId))) as ClaimRecord | undefined;
  const grant = grants.find((g) => g.lookupId === claim.lookupId);
  if (!grant && !held) tx.objectStore('claims').add(claim);
  await finished(tx);
  return grant ? { grant } : { claim: held ?? claim };
}

/**
 * Write records that belong to a grant, in one transaction with the check that this browser still holds the grant:
 * nothing is written for a link removed from the browser meanwhile, in this tab or another. False when it was removed.
 */
async function withGrant(grantKey: string, stores: StoreName[], write: (tx: IDBTransaction) => void): Promise<boolean> {
  const db = await openDb();
  const tx = db.transaction(['grants', ...stores], 'readwrite');
  const held = await done(tx.objectStore('grants').getKey(grantKey));
  if (held === undefined) {
    tx.abort();
    await finished(tx).catch(() => {});
    return false;
  }
  write(tx);
  await finished(tx);
  return true;
}

/** Keep a photo for a grant's draft; false when the grant was removed from this browser. */
export const keepPhoto = (photo: PhotoRecord): Promise<boolean> =>
  withGrant(photo.grantKey, ['photos'], (tx) => tx.objectStore('photos').put(photo));

/** Keep a sealed submission and its ciphertext together; false when the grant was removed from this browser. */
export const keepSealed = (record: SubmissionRecord, sealed: SealedRecord): Promise<boolean> =>
  withGrant(record.grantKey, ['outbox', 'sealed'], (tx) => {
    tx.objectStore('outbox').put(record);
    tx.objectStore('sealed').put(sealed);
  });

/**
 * Save a draft as revision `next.revision`, only over the revision this tab read (`next.revision - 1`), and let go of
 * the photos it no longer names, in the same transaction: a stale tab can neither save over a newer draft nor delete
 * a photo the newer one still holds.
 */
export async function saveDraft(next: DraftRecord, dropPhotos: readonly string[] = []): Promise<'saved' | 'conflict' | 'gone'> {
  let outcome: 'saved' | 'conflict' = 'saved';
  const held = await withGrant(next.grantKey, ['drafts', 'photos'], (tx) => {
    const drafts = tx.objectStore('drafts');
    const request = drafts.get(next.key);
    request.onsuccess = () => {
      const current = request.result as DraftRecord | undefined;
      if ((current?.revision ?? 0) !== next.revision - 1) {
        outcome = 'conflict';
        return;
      }
      drafts.put(next);
      for (const id of dropPhotos) tx.objectStore('photos').delete(id);
    };
  });
  return held ? outcome : 'gone';
}

/**
 * Keep a submission opened for review with its photos, unless this browser already holds it (another tab opened it
 * first, and may have decided on it since) or the Editor's grant was removed meanwhile. Whether it is held now.
 */
export async function keepReview(record: ReviewRecord, photos: readonly ReviewPhotoRecord[]): Promise<boolean> {
  return withGrant(record.grantKey, ['reviews', 'reviewPhotos'], (tx) => {
    const reviews = tx.objectStore('reviews');
    const request = reviews.getKey(record.key);
    request.onsuccess = () => {
      if (request.result !== undefined) return;
      reviews.put(record);
      for (const photo of photos) tx.objectStore('reviewPhotos').put(photo);
    };
  });
}

/**
 * Store an Editor's decision about a review, only while the review is held and has none yet, and `allowed` (given
 * every review of the grant, as stored now) does not stop it: so two tabs deciding at once store one decision, and
 * a revision that another tab learnt was superseded is not decided. What is stored now, and whether this one was.
 */
export async function installDecision(
  grantKey: string,
  key: string,
  decision: ReviewDecisionRecord,
  allowed: (review: ReviewRecord, all: readonly ReviewRecord[]) => boolean
): Promise<{ installed: boolean; review: ReviewRecord | undefined }> {
  let review: ReviewRecord | undefined;
  let installed = false;
  const held = await withGrant(grantKey, ['reviews'], (tx) => {
    const reviews = tx.objectStore('reviews');
    const request = reviews.index('grantKey').getAll(grantKey);
    request.onsuccess = () => {
      const stored = request.result as ReviewRecord[];
      review = stored.find((r) => r.key === key);
      if (!review || review.decision || !allowed(review, stored)) return;
      review = { ...review, decision };
      reviews.put(review);
      installed = true;
    };
  });
  return held ? { installed, review } : { installed: false, review: undefined };
}

/**
 * Forget a claimed link on this browser: its grant with its device key, every draft and photo written under it,
 * every submission it sealed, and every submission it opened to review with its photos. What was already sent stays
 * in the owner's mailbox; this browser can no longer read the replies or send anything under the link.
 */
export async function forgetGrant(grantKey: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['grants', 'drafts', 'photos', 'outbox', 'sealed', 'reviews', 'reviewPhotos', 'meta'], 'readwrite');
  tx.objectStore('grants').delete(grantKey);
  for (const name of ['drafts', 'photos', 'outbox', 'sealed', 'reviews', 'reviewPhotos'] as const) {
    const index = tx.objectStore(name).index('grantKey');
    const keys = (await done(index.getAllKeys(grantKey))) as IDBValidKey[];
    for (const key of keys) tx.objectStore(name).delete(key);
  }
  tx.objectStore('meta').delete(IDBKeyRange.bound(`${grantKey}/`, `${grantKey}/\uffff`));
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
