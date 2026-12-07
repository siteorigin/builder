import { canonicalJson } from '../../src/shared/editorial/bytes';
import { decisionSubjectProblem, type DecisionSubject } from '../../src/shared/editorial/envelope';
import { frameBytes } from '../../src/shared/editorial/frames';
import { CHUNK_BYTES, EDITORIAL_VERSION, GCM_TAG_BYTES, MAX_GRANT_LIFETIME_MS } from '../../src/shared/editorial/limits';
import {
  CLAIMED_GRANT_MS,
  CONSUMER_LEASE_MS,
  DEFAULT_PAGE_ITEMS,
  GRANT_MESSAGES_PER_HOUR,
  MAILBOX_CHALLENGE_MS,
  MAILBOX_MESSAGES_PER_HOUR,
  MAX_OPEN_CHALLENGES,
  MESSAGE_RETENTION_MS,
  RECEIPT_RETENTION_MS,
  UNCLAIMED_LINK_MS,
  UPLOAD_LIFETIME_MS,
  type ClaimChallenge,
  type ClaimResponse,
  type GrantState,
  type GrantStanding,
  type GrantStatus,
  type Lease,
  type MailboxError,
  type MailboxLimit,
  type MailboxMessage,
  type MessageKind,
  type OwnerChallenge,
  type Page,
  type Receipt,
  type SignerProof,
  type SubmissionStatus,
  type UploadStatus
} from '../../src/shared/editorial/mailbox';
import { checkChallenge, checkClaim, checkReceipt, type ClaimState } from '../../src/shared/editorial/replay';
import {
  quotaExceeded,
  type AssignmentScope,
  type AttachmentDescriptor,
  type DecisionEnvelope,
  type DeviceChallenge,
  type GrantRegistration,
  type GrantScope,
  type SealedInvite,
  type SignedDeviceClaim,
  type SubmissionEnvelope
} from '../../src/shared/editorial/wire';
import { COMMITTED_PREFIX, STAGING_PREFIX } from './blob-store';

/**
 * One contributor mailbox's state, in its EditorialMailbox object's SQLite database, and every change to it. Each
 * change is one synchronous transaction that rereads whatever it depends on, so the object can verify signatures and
 * ciphertext (which awaits) before it, and a request that raced another while it did can never act on what it saw
 * then. Time is passed in, never read, so tests drive the clock.
 *
 * The mailbox holds no plaintext: the owner's public keys, each grant's public scope, the owner's signed registration
 * of it and its sealed invitation (the brief it carries is encrypted), the claim that bound a device, challenges,
 * sealed messages, and receipts (a message's ID, digest and times, kept after its ciphertext is gone).
 *
 * A submission's attachments are kept in the mailbox's blob store (blob-store.ts), never here: the store keeps only
 * where each chunk is and its size and digest. It reserves a submission's whole room when its upload opens, so no
 * chunk is written beyond what the mailbox can hold, and names every object before it is written (blob_deletions), so
 * an object whose upload or message the mailbox let go of is always deleted, if need be by the alarm, retrying. What
 * writes and reads the objects, and verifies them, is mailbox-attachments.ts.
 *
 * Mutable counts (bytes held, pending submissions, active grants, messages in the last hour) are worked out from the
 * rows each time they are needed, never kept beside them, so they can never drift from what is stored.
 */

export type SqlValue = string | number | null | ArrayBuffer | Uint8Array;
/** What the store needs of a SQL handle: Cloudflare's `ctx.storage.sql`, or node:sqlite in the store's own tests. */
export interface Sql {
  exec(query: string, ...bindings: SqlValue[]): { toArray(): Record<string, SqlValue>[] };
}

/** An answer to one operation: its status and its JSON body, or a refusal with its stable code. */
export type Outcome<T = unknown> =
  { ok: true; status: number; body: T } | { ok: false; status: number; error: MailboxError; limit?: MailboxLimit; retryAfter?: number };

const done = <T>(status: number, body: T): Outcome<T> => ({ ok: true, status, body });
/** A refusal; `limit` names the ceiling a quota or rate refusal passed, `retryAfter` when to try again, in seconds. */
export const refuse = (status: number, error: MailboxError, extra: { limit?: MailboxLimit; retryAfter?: number } = {}): Outcome<never> => ({
  ok: false,
  status,
  error,
  ...extra
});

const HOUR = 60 * 60_000;
const ACTIVE = "('unclaimed', 'claimed')";
/**
 * How long an ended grant's record (its ID and last generation, nothing secret) is kept: as long as any registration
 * of it could still be accepted (MAX_GRANT_LIFETIME_MS), so the owner's client retrying one signed before the grant
 * ended can never bring it back, and at least as long as its messages' receipts.
 */
const RETIRED_GRANT_MS = Math.max(RECEIPT_RETENTION_MS, MAX_GRANT_LIFETIME_MS);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS mailbox (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  mailbox_id TEXT NOT NULL,
  signing_key TEXT NOT NULL,
  signing_key_id TEXT NOT NULL,
  encryption_key TEXT NOT NULL,
  encryption_key_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seq INTEGER NOT NULL DEFAULT 0,
  lease_generation INTEGER NOT NULL DEFAULT 0,
  lease_holder TEXT,
  lease_expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS grants (
  grant_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL,
  scope TEXT NOT NULL,
  registered_at INTEGER NOT NULL,
  claimed_at INTEGER,
  expires_at INTEGER NOT NULL,
  forget_at INTEGER,
  lookup_id TEXT UNIQUE,
  invite TEXT,
  invite_bytes INTEGER NOT NULL DEFAULT 0,
  device_key TEXT,
  device_key_id TEXT
);
CREATE INDEX IF NOT EXISTS grants_by_state ON grants (state, expires_at);
CREATE TABLE IF NOT EXISTS fences (
  grant_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL,
  forget_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS grant_proofs (
  grant_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  registration TEXT NOT NULL,
  claim TEXT,
  PRIMARY KEY (grant_id, generation)
);
CREATE TABLE IF NOT EXISTS challenges (
  nonce TEXT PRIMARY KEY,
  purpose TEXT NOT NULL,
  grant_id TEXT,
  generation INTEGER,
  key_id TEXT,
  request_digest TEXT,
  request_id TEXT,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS challenges_by_principal ON challenges (purpose, grant_id, used, expires_at);
CREATE INDEX IF NOT EXISTS challenges_by_expiry ON challenges (expires_at);
CREATE TABLE IF NOT EXISTS receipts (
  seq INTEGER PRIMARY KEY,
  kind TEXT NOT NULL,
  message_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  sender_grant_id TEXT,
  sender_generation INTEGER,
  counted INTEGER NOT NULL,
  accepted_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  forget_at INTEGER NOT NULL,
  host_acked_at INTEGER,
  subject TEXT,
  upload_id TEXT,
  UNIQUE (kind, message_id)
);
CREATE INDEX IF NOT EXISTS receipts_by_sender ON receipts (counted, sender_grant_id, accepted_at);
CREATE INDEX IF NOT EXISTS receipts_by_forget ON receipts (forget_at);
CREATE TABLE IF NOT EXISTS messages (
  seq INTEGER PRIMARY KEY,
  envelope TEXT NOT NULL,
  body TEXT NOT NULL,
  cipher_bytes INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  host_pending INTEGER NOT NULL,
  reviewers TEXT,
  writer_grant_id TEXT,
  writer_generation INTEGER,
  writer_key_id TEXT,
  blobs TEXT
);
CREATE INDEX IF NOT EXISTS messages_by_pending ON messages (host_pending, seq);
CREATE INDEX IF NOT EXISTS messages_by_writer ON messages (writer_grant_id, writer_generation, seq);
CREATE INDEX IF NOT EXISTS messages_by_expiry ON messages (expires_at);
CREATE TABLE IF NOT EXISTS uploads (
  upload_id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL UNIQUE,
  grant_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  digest TEXT NOT NULL,
  envelope TEXT NOT NULL,
  body TEXT NOT NULL,
  cipher_bytes INTEGER NOT NULL,
  reviewers TEXT NOT NULL,
  subject TEXT NOT NULL,
  began_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS uploads_by_grant ON uploads (grant_id, generation);
CREATE INDEX IF NOT EXISTS uploads_by_expiry ON uploads (expires_at);
CREATE TABLE IF NOT EXISTS upload_admissions (
  grant_id TEXT NOT NULL,
  began_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS upload_admissions_by_grant ON upload_admissions (grant_id, began_at);
CREATE INDEX IF NOT EXISTS upload_admissions_by_began ON upload_admissions (began_at);
CREATE TABLE IF NOT EXISTS upload_chunks (
  upload_id TEXT NOT NULL,
  attachment INTEGER NOT NULL,
  chunk INTEGER NOT NULL,
  key TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  digest TEXT NOT NULL,
  PRIMARY KEY (upload_id, attachment, chunk)
);
CREATE TABLE IF NOT EXISTS blob_deletions (
  key TEXT PRIMARY KEY,
  upload_id TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS blob_deletions_by_upload ON blob_deletions (upload_id);
CREATE INDEX IF NOT EXISTS blob_deletions_by_retry ON blob_deletions (retry_at);
`;

interface MailboxRow {
  mailbox_id: string;
  signing_key: string;
  signing_key_id: string;
  encryption_key: string;
  encryption_key_id: string;
  last_seq: number;
  lease_generation: number;
  lease_holder: string | null;
  lease_expires_at: number | null;
}

interface GrantRow {
  grant_id: string;
  generation: number;
  state: GrantState;
  scope: string;
  registered_at: number;
  claimed_at: number | null;
  expires_at: number;
  forget_at: number | null;
  lookup_id: string | null;
  invite: string | null;
  invite_bytes: number;
  device_key: string | null;
  device_key_id: string | null;
}

interface ChallengeRow {
  nonce: string;
  purpose: 'owner' | 'device' | 'claim';
  grant_id: string | null;
  generation: number | null;
  key_id: string | null;
  request_digest: string | null;
  expires_at: number;
  used: number;
}

interface ReceiptRow {
  seq: number;
  kind: MessageKind;
  message_id: string;
  digest: string;
  sender_grant_id: string | null;
  sender_generation: number | null;
  accepted_at: number;
  expires_at: number;
  host_acked_at: number | null;
  subject: string | null;
  /** The upload whose commit queued it, for a submission with attachments. */
  upload_id: string | null;
}

interface MessageRow extends ReceiptRow {
  envelope: string;
  body: string;
  cipher_bytes: number;
  host_pending: number;
  reviewers: string | null;
  writer_grant_id: string | null;
  writer_generation: number | null;
  writer_key_id: string | null;
  blobs: string | null;
}

/** A submission with attachments while its chunks arrive: what it will be queued as, and the room it holds. */
interface UploadRow {
  upload_id: string;
  submission_id: string;
  grant_id: string;
  generation: number;
  digest: string;
  envelope: string;
  body: string;
  cipher_bytes: number;
  reviewers: string;
  subject: string;
  began_at: number;
  expires_at: number;
}

/** One chunk an upload has received: where it is, and its size and SHA-256 as it arrived. */
interface ChunkRow {
  upload_id: string;
  attachment: number;
  chunk: number;
  key: string;
  bytes: number;
  digest: string;
}

/** What the mailbox keeps of a submission for deciding it later: DecisionSubject, less the mailbox it is in. */
type SubjectFacts = Omit<DecisionSubject, 'mailboxId'>;

/** The owner's keys as the mailbox holds them. */
export interface OwnerRecord {
  mailboxId: string;
  signingKey: string;
  signingKeyId: string;
  encryptionKey: string;
  encryptionKeyId: string;
}

/** A device grant as the mailbox holds it, for checking a request its device signed. */
export interface DeviceGrant {
  grantId: string;
  generation: number;
  state: GrantState;
  scope: GrantScope;
  deviceKey: string | null;
  deviceKeyId: string | null;
  expiresAt: number;
}

/** A submission the object has verified, ready to be stored: its envelope, digest, body frames and ciphertext size. */
export interface VerifiedSubmission {
  envelope: SubmissionEnvelope;
  digest: string;
  body: readonly string[];
  cipherBytes: number;
}

/** A decision the object has verified as signed by its signer: its envelope, digest, body frames and ciphertext size. */
export interface VerifiedDecision {
  envelope: DecisionEnvelope;
  digest: string;
  body: readonly string[];
  cipherBytes: number;
}

/** The proof a request carried, once its signature verified: what is left is the challenge's own record. */
export type CheckedProof = { kind: 'owner'; challenge: OwnerChallenge } | { kind: 'device'; challenge: DeviceChallenge };

/** Which upload a request is about: its submission and the upload's own ID. */
export interface UploadRef {
  submissionId: string;
  uploadId: string;
}

/** One chunk of an attachment, by the attachment's ID and the chunk's index within it. */
export interface ChunkPlace {
  attachmentId: string;
  index: number;
}

/** Where an arriving chunk is to be written, under a key no other write has used. */
export interface ChunkTarget {
  uploadId: string;
  attachment: number;
  chunk: number;
  key: string;
}

/** A chunk an upload received, as its commit reads it back. */
export interface StagedChunk {
  attachment: number;
  chunk: number;
  key: string;
  bytes: number;
  digest: string;
}

/**
 * What a commit has to do: read back each attachment's chunks, in order, check them, and write the attachment as one
 * object at `key`. `acceptedAt` is when the commit began, the time its submission's 30-day deadline counts from.
 */
export interface CommitPlan {
  uploadId: string;
  submissionId: string;
  acceptedAt: number;
  attachments: Array<{ descriptor: AttachmentDescriptor; key: string; chunks: StagedChunk[] }>;
}

/** Where one chunk of a stored attachment is: its object, and the bytes of it the chunk takes. */
export interface ChunkSource {
  key: string;
  offset: number;
  length: number;
  /** The submission's deadline: no chunk of it is served from then on, whatever the bucket still holds. */
  expiresAt: number;
}

/** How long the first retry of a failed deletion waits; each one after waits twice as long, up to RETRY_MAX_MS. */
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 60 * 60_000;
/** How long a device is told to wait, in seconds, when the commit or chunk write it asks for is already under way. */
const BUSY_RETRY_AFTER = 2;

const stagingKey = (scope: string, uploadId: string, attachment: number, chunk: number, attempt: string) =>
  `${STAGING_PREFIX}${scope}/${uploadId}/${attachment}/${chunk}/${attempt}`;
const committedKey = (scope: string, uploadId: string, attempt: string, attachment: number) =>
  `${COMMITTED_PREFIX}${scope}/${uploadId}/${attempt}/${attachment}`;

export class MailboxStore {
  /**
   * Whether the mailbox's tables exist. They are made by its creation, never before: a request for a mailbox no one
   * created reads, finds nothing and refuses, so it leaves no storage behind.
   */
  private ready: boolean;
  /**
   * The newest message queued for the owner since takeQueued() last read it, or null: what the owner's wakeup socket
   * is told of (MAILBOX_WATCH). Set as a message is inserted, and put back as it was when its transaction rolls back.
   */
  private queued: number | null = null;

  /**
   * @param scope What the mailbox's blob keys start with, after their prefix: its object's own ID, which no other
   *   mailbox shares, whatever its origin.
   */
  constructor(
    private readonly sql: Sql,
    private readonly transaction: <T>(fn: () => T) => T,
    private readonly scope = 'mailbox'
  ) {
    this.ready = this.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mailbox'").length > 0;
  }

  /**
   * One operation's transaction, as of `now`: everything due by then expires first (purge), so no grant, lease, quota
   * or allowance is ever judged as it was before it lapsed, whether or not the alarm has run yet.
   */
  private tx<T>(now: number, fn: () => Outcome<T>): Outcome<T> {
    if (!this.ready) return refuse(404, 'no_mailbox');
    const queued = this.queued;
    try {
      return this.transaction(() => {
        this.purge(now);
        return fn();
      });
    } catch (e) {
      this.queued = queued;
      throw e;
    }
  }

  /** Whether the mailbox has been made here. Reads only. */
  exists(): boolean {
    return this.mailbox() !== null;
  }

  private rows<T>(query: string, ...bindings: SqlValue[]): T[] {
    return this.sql.exec(query, ...bindings).toArray() as unknown as T[];
  }

  private row<T>(query: string, ...bindings: SqlValue[]): T | null {
    return this.rows<T>(query, ...bindings)[0] ?? null;
  }

  private count(query: string, ...bindings: SqlValue[]): number {
    return Number(this.row<{ n: number }>(query, ...bindings)?.n ?? 0);
  }

  private mailbox(): MailboxRow | null {
    return this.ready ? this.row<MailboxRow>('SELECT * FROM mailbox WHERE id = 1') : null;
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The mailbox and its owner

  /** The owner's keys, or null before the mailbox is created. */
  owner(): OwnerRecord | null {
    const m = this.mailbox();
    return m
      ? {
          mailboxId: m.mailbox_id,
          signingKey: m.signing_key,
          signingKeyId: m.signing_key_id,
          encryptionKey: m.encryption_key,
          encryptionKeyId: m.encryption_key_id
        }
      : null;
  }

  /** Create the mailbox for these verified keys: 201, or 200 when it already holds exactly them. Never resets anything. */
  create(owner: OwnerRecord, now: number): Outcome<{ mailboxId: string }> {
    const wasReady = this.ready;
    try {
      return this.transaction(() => this.createIn(owner, now));
    } catch (error) {
      // The transaction rolled back, tables and all.
      this.ready = wasReady;
      throw error;
    }
  }

  private createIn(owner: OwnerRecord, now: number): Outcome<{ mailboxId: string }> {
    if (!this.ready) {
      for (const statement of SCHEMA.split(';')
        .map((s) => s.trim())
        .filter(Boolean))
        this.sql.exec(statement);
      this.ready = true;
    }
    const existing = this.owner();
    if (existing) {
      const same =
        existing.mailboxId === owner.mailboxId &&
        existing.signingKey === owner.signingKey &&
        existing.encryptionKey === owner.encryptionKey;
      return same ? done(200, { mailboxId: owner.mailboxId }) : refuse(409, 'mailbox_exists');
    }
    this.sql.exec(
      `INSERT INTO mailbox (id, mailbox_id, signing_key, signing_key_id, encryption_key, encryption_key_id, created_at)
       VALUES (1, ?, ?, ?, ?, ?, ?)`,
      owner.mailboxId,
      owner.signingKey,
      owner.signingKeyId,
      owner.encryptionKey,
      owner.encryptionKeyId,
      now
    );
    return done(201, { mailboxId: owner.mailboxId });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Challenges and proofs

  private openChallenges(purpose: ChallengeRow['purpose'], grantId: string | null, now: number): number {
    return grantId === null
      ? this.count(
          'SELECT COUNT(*) AS n FROM challenges WHERE purpose = ? AND grant_id IS NULL AND used = 0 AND expires_at > ?',
          purpose,
          now
        )
      : this.count(
          'SELECT COUNT(*) AS n FROM challenges WHERE purpose = ? AND grant_id = ? AND used = 0 AND expires_at > ?',
          purpose,
          grantId,
          now
        );
  }

  /** A challenge for the owner's next request, named by its digest. */
  ownerChallenge(requestDigest: string, requestId: string, nonce: string, now: number): Outcome<OwnerChallenge> {
    return this.tx(now, () => {
      const owner = this.owner()!;
      // The same signed request sent again (its answer was lost, or it was replayed) gets the challenge it was given,
      // spent or not, for as long as that lasts: a replay never takes another.
      const open = this.row<ChallengeRow>(
        "SELECT * FROM challenges WHERE purpose = 'owner' AND request_id = ? AND request_digest = ? AND expires_at > ?",
        requestId,
        requestDigest,
        now
      );
      if (open)
        return done<OwnerChallenge>(200, {
          v: EDITORIAL_VERSION,
          mailboxId: owner.mailboxId,
          signingKeyId: owner.signingKeyId,
          nonce: open.nonce,
          expiresAt: open.expires_at,
          requestDigest
        });
      if (this.openChallenges('owner', null, now) >= MAX_OPEN_CHALLENGES)
        return refuse(429, 'challenges_full', { retryAfter: MAILBOX_CHALLENGE_MS / 1000 });
      const expiresAt = now + MAILBOX_CHALLENGE_MS;
      this.sql.exec(
        `INSERT INTO challenges (nonce, purpose, key_id, request_digest, request_id, expires_at) VALUES (?, 'owner', ?, ?, ?, ?)`,
        nonce,
        owner.signingKeyId,
        requestDigest,
        requestId,
        expiresAt
      );
      return done<OwnerChallenge>(200, {
        v: EDITORIAL_VERSION,
        mailboxId: owner.mailboxId,
        signingKeyId: owner.signingKeyId,
        nonce,
        expiresAt,
        requestDigest
      });
    });
  }

  /** A challenge for a bound device's next request, named by its digest. Only for a live, claimed grant and its device. */
  deviceChallenge(
    principal: { grantId: string; generation: number; deviceKeyId: string },
    requestDigest: string,
    requestId: string,
    nonce: string,
    now: number
  ): Outcome<DeviceChallenge> {
    return this.tx(now, () => {
      const owner = this.owner()!;
      const grant = this.grantRow(principal.grantId);
      if (
        !grant ||
        grant.state !== 'claimed' ||
        grant.expires_at <= now ||
        grant.generation !== principal.generation ||
        grant.device_key_id !== principal.deviceKeyId
      )
        return refuse(403, 'grant_unavailable');
      const open = this.row<ChallengeRow>(
        "SELECT * FROM challenges WHERE purpose = 'device' AND grant_id = ? AND generation = ? AND key_id = ? AND request_id = ? AND request_digest = ? AND expires_at > ?",
        grant.grant_id,
        grant.generation,
        principal.deviceKeyId,
        requestId,
        requestDigest,
        now
      );
      const reply = (nonce: string, expiresAt: number) =>
        done<DeviceChallenge>(200, {
          v: EDITORIAL_VERSION,
          mailboxId: owner.mailboxId,
          grantId: grant.grant_id,
          generation: grant.generation,
          deviceKeyId: principal.deviceKeyId,
          nonce,
          expiresAt,
          requestDigest
        });
      if (open) return reply(open.nonce, open.expires_at);
      if (this.openChallenges('device', grant.grant_id, now) >= MAX_OPEN_CHALLENGES)
        return refuse(429, 'challenges_full', { retryAfter: MAILBOX_CHALLENGE_MS / 1000 });
      const expiresAt = now + MAILBOX_CHALLENGE_MS;
      this.sql.exec(
        `INSERT INTO challenges (nonce, purpose, grant_id, generation, key_id, request_digest, request_id, expires_at) VALUES (?, 'device', ?, ?, ?, ?, ?, ?)`,
        nonce,
        grant.grant_id,
        grant.generation,
        principal.deviceKeyId,
        requestDigest,
        requestId,
        expiresAt
      );
      return reply(nonce, expiresAt);
    });
  }

  /**
   * Spend the challenge a verified proof answers, or say why it cannot be spent. Runs inside the operation's own
   * transaction, so the operation sees the grant exactly as the challenge was checked against.
   */
  private spend(proof: CheckedProof, now: number): Outcome<GrantRow | null> {
    const row = this.row<ChallengeRow>('SELECT * FROM challenges WHERE nonce = ?', proof.challenge.nonce);
    if (proof.kind === 'owner') {
      const c = proof.challenge;
      const owner = this.owner();
      if (
        !owner ||
        !row ||
        row.purpose !== 'owner' ||
        row.used ||
        row.expires_at <= now ||
        row.expires_at !== c.expiresAt ||
        row.request_digest !== c.requestDigest ||
        c.signingKeyId !== owner.signingKeyId ||
        c.mailboxId !== owner.mailboxId
      )
        return refuse(401, 'unauthenticated');
      this.sql.exec('UPDATE challenges SET used = 1 WHERE nonce = ?', row.nonce);
      return done(200, null);
    }
    const c = proof.challenge;
    const grant = this.grantRow(c.grantId);
    if (!grant || c.mailboxId !== this.owner()?.mailboxId) return refuse(401, 'unauthenticated');
    const issued =
      row &&
      row.purpose === 'device' &&
      row.grant_id === c.grantId &&
      row.generation === c.generation &&
      row.request_digest === c.requestDigest
        ? { nonce: row.nonce, expiresAt: row.expires_at, used: !!row.used }
        : null;
    const state: ClaimState = {
      generation: grant.generation,
      expiresAt: grant.expires_at,
      revoked: grant.state === 'revoked' || grant.state === 'expired',
      boundDeviceKeyId: grant.device_key_id,
      challenge: issued
    };
    const fresh = checkChallenge(state, c, now);
    if (!fresh.ok)
      return fresh.reason === 'challenge' || fresh.reason === 'device' ? refuse(401, 'unauthenticated') : refuse(403, 'grant_unavailable');
    this.sql.exec('UPDATE challenges SET used = 1 WHERE nonce = ?', c.nonce);
    return done(200, grant);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Grants

  private grantRow(grantId: string): GrantRow | null {
    return this.row<GrantRow>('SELECT * FROM grants WHERE grant_id = ?', grantId);
  }

  private status(grant: GrantRow): GrantStatus {
    return { grantId: grant.grant_id, generation: grant.generation, state: grant.state, expiresAt: grant.expires_at };
  }

  /** A grant's device record, for checking what its device signs. Null for a grant the mailbox does not hold. */
  deviceGrant(grantId: string): DeviceGrant | null {
    const g = this.ready ? this.grantRow(grantId) : null;
    return g
      ? {
          grantId: g.grant_id,
          generation: g.generation,
          state: g.state,
          scope: JSON.parse(g.scope) as GrantScope,
          deviceKey: g.device_key,
          deviceKeyId: g.device_key_id,
          expiresAt: g.expires_at
        }
      : null;
  }

  /**
   * The bytes the mailbox holds now, its pending submissions and its active grants. An open upload counts as the
   * submission it will be, all of its bytes included, from the moment it opens: its room is reserved.
   */
  usage(): { cipherBytes: number; pendingSubmissions: number; grants: number } {
    const u = this.row<{ bytes: number; pending: number; grants: number }>(
      `SELECT
         (SELECT COALESCE(SUM(invite_bytes), 0) FROM grants) + (SELECT COALESCE(SUM(cipher_bytes), 0) FROM messages)
           + (SELECT COALESCE(SUM(cipher_bytes), 0) FROM uploads) AS bytes,
         (SELECT COUNT(*) FROM messages m JOIN receipts r ON r.seq = m.seq WHERE r.kind = 'submission' AND m.host_pending = 1)
           + (SELECT COUNT(*) FROM uploads) AS pending,
         (SELECT COUNT(*) FROM grants WHERE state IN ${ACTIVE}) AS grants`
    )!;
    return { cipherBytes: Number(u.bytes), pendingSubmissions: Number(u.pending), grants: Number(u.grants) };
  }

  /**
   * Register a grant, or reissue it under a later generation, with its sealed invitation (verified by the caller: the
   * owner's signature, this mailbox, and the invitation's digest). The same registration again is a retry and answered
   * as it stands; another registration under the same generation, or an older one, is refused.
   */
  register(
    proof: CheckedProof,
    registration: GrantRegistration,
    sealed: SealedInvite,
    inviteBytes: number,
    now: number
  ): Outcome<GrantStatus> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const scope = registration.header.grant;
      // A revocation that arrived before any registration of this grant ends every generation it named.
      const fence = this.row<{ generation: number }>('SELECT generation FROM fences WHERE grant_id = ?', scope.grantId);
      if (fence && scope.generation <= fence.generation) return refuse(409, 'generation');
      const existing = this.grantRow(scope.grantId);
      if (existing && existing.generation === scope.generation) {
        const stored = this.row<{ registration: string }>(
          'SELECT registration FROM grant_proofs WHERE grant_id = ? AND generation = ?',
          scope.grantId,
          scope.generation
        );
        const same = existing.state !== 'revoked' && stored !== null && stored.registration === canonicalJson(registration);
        return same ? done(200, this.status(existing)) : refuse(409, 'conflict');
      }
      if (existing && existing.generation > scope.generation) return refuse(409, 'generation');
      if (scope.expiresAt <= now || scope.expiresAt > now + MAX_GRANT_LIFETIME_MS) return refuse(400, 'bad_request');
      const holder = this.row<{ grant_id: string }>('SELECT grant_id FROM grants WHERE lookup_id = ?', registration.header.lookupId);
      if (holder && holder.grant_id !== scope.grantId) return refuse(409, 'conflict');
      const usage = this.usage();
      const replacing = existing && (existing.state === 'unclaimed' || existing.state === 'claimed');
      // What retiring the old generation lets go: its sealed invitation, the replies kept only for its writer, and the
      // room its open uploads reserved.
      const freed = existing
        ? existing.invite_bytes +
          this.count(
            'SELECT COALESCE(SUM(cipher_bytes), 0) AS n FROM messages WHERE host_pending = 0 AND writer_grant_id = ? AND writer_generation = ?',
            existing.grant_id,
            existing.generation
          ) +
          this.count(
            'SELECT COALESCE(SUM(cipher_bytes), 0) AS n FROM uploads WHERE grant_id = ? AND generation = ?',
            existing.grant_id,
            existing.generation
          )
        : 0;
      const over = quotaExceeded(
        { ...usage, cipherBytes: usage.cipherBytes - freed, grants: usage.grants - (replacing ? 1 : 0) },
        { cipherBytes: inviteBytes, grants: 1 }
      );
      if (over) return refuse(409, 'quota_exceeded', { limit: over });
      if (existing) this.retire(existing, null, now);
      this.sql.exec('DELETE FROM fences WHERE grant_id = ?', scope.grantId);
      this.sql.exec(
        `INSERT OR REPLACE INTO grants
           (grant_id, generation, state, scope, registered_at, claimed_at, expires_at, forget_at, lookup_id, invite, invite_bytes, device_key, device_key_id)
         VALUES (?, ?, 'unclaimed', ?, ?, NULL, ?, NULL, ?, ?, ?, NULL, NULL)`,
        scope.grantId,
        scope.generation,
        canonicalJson(scope),
        now,
        Math.min(scope.expiresAt, now + UNCLAIMED_LINK_MS),
        registration.header.lookupId,
        canonicalJson(sealed),
        inviteBytes
      );
      this.sql.exec(
        'INSERT OR REPLACE INTO grant_proofs (grant_id, generation, registration, claim) VALUES (?, ?, ?, NULL)',
        scope.grantId,
        scope.generation,
        canonicalJson(registration)
      );
      return done(201, this.status(this.grantRow(scope.grantId)!));
    });
  }

  /**
   * How the mailbox holds each of `grantIds` now (#4344), after whatever was due has lapsed: the owner's view of which
   * links were claimed. A grant it holds no row for (never registered, or forgotten) is left out.
   */
  grantStatuses(proof: CheckedProof, grantIds: readonly string[], now: number): Outcome<{ grants: GrantStanding[] }> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const grants = grantIds.flatMap((id) => {
        const row = this.grantRow(id);
        if (!row) return [];
        // What the link's writer sent that the owner has not taken yet: the sender is on the receipt, not the message.
        const waiting = this.count(
          `SELECT COUNT(*) AS n FROM messages m JOIN receipts r ON r.seq = m.seq
           WHERE r.kind = 'submission' AND m.host_pending = 1 AND m.expires_at > ? AND r.sender_grant_id = ? AND r.sender_generation = ?`,
          now,
          row.grant_id,
          row.generation
        );
        return [{ ...this.status(row), waiting }];
      });
      return done(200, { grants });
    });
  }

  /**
   * End a grant now, through `generation`: its current generation, or a later one the owner has issued but the mailbox
   * has not seen yet (a reissue still on its way), which can then never be registered. The owner names the latest
   * generation it issued, so a delayed reissue cannot bring back a grant it revoked. A grant the mailbox has never seen
   * (its first registration still on its way) is fenced off the same way. Revoking again, under that generation or an
   * earlier one, answers with the grant as it stands; an earlier generation of a grant still live names one already
   * replaced, and is refused.
   */
  revoke(proof: CheckedProof, grantId: string, generation: number, now: number): Outcome<GrantStatus> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const grant = this.grantRow(grantId);
      if (!grant) {
        // Its registration has not arrived (it may still be on its way): fence it off, so it never can.
        this.sql.exec(
          `INSERT INTO fences (grant_id, generation, forget_at) VALUES (?, ?, ?)
           ON CONFLICT (grant_id) DO UPDATE SET generation = excluded.generation, forget_at = excluded.forget_at
           WHERE excluded.generation > fences.generation`,
          grantId,
          generation,
          now + RETIRED_GRANT_MS
        );
        const fence = this.row<{ generation: number; forget_at: number }>('SELECT * FROM fences WHERE grant_id = ?', grantId)!;
        return done<GrantStatus>(200, {
          grantId,
          generation: fence.generation,
          state: 'revoked',
          expiresAt: fence.forget_at - RETIRED_GRANT_MS
        });
      }
      const live = grant.state === 'unclaimed' || grant.state === 'claimed';
      if (generation < grant.generation) return live ? refuse(409, 'generation') : done(200, this.status(grant));
      if (grant.state !== 'revoked' || generation > grant.generation) this.retire(grant, 'revoked', now);
      if (generation > grant.generation) this.sql.exec('UPDATE grants SET generation = ? WHERE grant_id = ?', generation, grantId);
      return done(200, this.status(this.grantRow(grantId)!));
    });
  }

  /**
   * Take a grant's generation out of use: its link and sealed invitation go, its open challenges go, its open uploads
   * go (their room freed, their chunks deleted), and the replies kept only for its writer go, as nothing can fetch them
   * now. Messages it sent stay for the owner. `state` is what the grant is now (revoked or expired), or null when a
   * reissue is about to replace the row.
   */
  private retire(grant: GrantRow, state: 'revoked' | 'expired' | null, now: number): void {
    this.sql.exec('DELETE FROM challenges WHERE grant_id = ?', grant.grant_id);
    for (const upload of this.rows<UploadRow>(
      'SELECT * FROM uploads WHERE grant_id = ? AND generation = ?',
      grant.grant_id,
      grant.generation
    ))
      this.dropUpload(upload, now);
    this.dropMessages('host_pending = 0 AND writer_grant_id = ? AND writer_generation = ?', now, grant.grant_id, grant.generation);
    if (state)
      this.sql.exec(
        `UPDATE grants SET state = ?, lookup_id = NULL, invite = NULL, invite_bytes = 0, forget_at = ? WHERE grant_id = ?`,
        state,
        now + RETIRED_GRANT_MS,
        grant.grant_id
      );
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Links: opening and claiming

  /** The grant a link's lookup ID names, while its link may still be claimed or a claim retried. */
  private linkGrant(lookupId: string, now: number): GrantRow | null {
    const g = this.row<GrantRow>(`SELECT * FROM grants WHERE lookup_id = ? AND state IN ${ACTIVE}`, lookupId);
    return g && g.expires_at > now ? g : null;
  }

  /** The registration a link's current generation was registered with, for verifying a claim against it. */
  linkRegistration(lookupId: string, now: number): GrantRegistration | null {
    const g = this.ready ? this.linkGrant(lookupId, now) : null;
    if (!g) return null;
    const proof = this.row<{ registration: string }>(
      'SELECT registration FROM grant_proofs WHERE grant_id = ? AND generation = ?',
      g.grant_id,
      g.generation
    );
    return proof ? (JSON.parse(proof.registration) as GrantRegistration) : null;
  }

  /** What an unclaimed link opens: the owner's registration of its grant and its sealed invitation. Nothing once claimed. */
  openInvite(lookupId: string, now: number): Outcome<{ registration: GrantRegistration; sealed: SealedInvite }> {
    if (!this.ready) return refuse(404, 'no_mailbox');
    const g = this.linkGrant(lookupId, now);
    if (!g || g.state !== 'unclaimed' || !g.invite) return refuse(404, 'not_found');
    const registration = this.linkRegistration(lookupId, now);
    if (!registration) return refuse(404, 'not_found');
    return done(200, { registration, sealed: JSON.parse(g.invite) as SealedInvite });
  }

  /** A challenge for claiming a link, or for its bound device to retry a claim whose answer it lost. */
  claimChallenge(lookupId: string, nonce: string, now: number): Outcome<ClaimChallenge> {
    return this.tx(now, () => {
      const g = this.linkGrant(lookupId, now);
      const registration = g && this.linkRegistration(lookupId, now);
      if (!g || !registration) return refuse(404, 'not_found');
      if (this.openChallenges('claim', g.grant_id, now) >= MAX_OPEN_CHALLENGES)
        return refuse(429, 'challenges_full', { retryAfter: MAILBOX_CHALLENGE_MS / 1000 });
      const challengeExpiresAt = Math.min(now + MAILBOX_CHALLENGE_MS, g.expires_at);
      this.sql.exec(
        `INSERT INTO challenges (nonce, purpose, grant_id, generation, expires_at) VALUES (?, 'claim', ?, ?, ?)`,
        nonce,
        g.grant_id,
        g.generation,
        challengeExpiresAt
      );
      return done<ClaimChallenge>(200, {
        v: EDITORIAL_VERSION,
        mailboxId: registration.header.mailboxId,
        grantId: g.grant_id,
        generation: g.generation,
        lookupId,
        inviteDigest: registration.inviteDigest,
        nonce,
        challengeExpiresAt
      });
    });
  }

  /**
   * Bind a link's grant to the device whose claim the caller verified against the link's registration. The first claim
   * on an open challenge wins; the bound device claiming again is answered as it was the first time; any other device
   * is refused. The sealed invitation is let go once claimed: the device keeps what it opened.
   */
  claim(signed: SignedDeviceClaim, deviceKeyId: string, now: number): Outcome<ClaimResponse> {
    return this.tx(now, () => {
      const { claim } = signed;
      const g = this.linkGrant(claim.lookupId, now);
      if (!g || g.grant_id !== claim.grantId) {
        const known = this.grantRow(claim.grantId);
        return known && (known.state === 'revoked' || known.state === 'expired')
          ? refuse(403, 'grant_unavailable')
          : refuse(404, 'not_found');
      }
      const row = this.row<ChallengeRow>(
        "SELECT * FROM challenges WHERE nonce = ? AND purpose = 'claim' AND grant_id = ? AND generation = ?",
        claim.nonce,
        g.grant_id,
        g.generation
      );
      const state: ClaimState = {
        generation: g.generation,
        expiresAt: g.expires_at,
        revoked: false,
        boundDeviceKeyId: g.device_key_id,
        challenge: row ? { nonce: row.nonce, expiresAt: row.expires_at, used: !!row.used } : null
      };
      const fresh = checkClaim(state, claim, deviceKeyId, now);
      if (!fresh.ok) {
        if (fresh.reason === 'claimed') return refuse(409, 'claimed');
        if (fresh.reason === 'generation') return refuse(409, 'generation');
        return fresh.reason === 'challenge' ? refuse(401, 'unauthenticated') : refuse(403, 'grant_unavailable');
      }
      this.sql.exec('UPDATE challenges SET used = 1 WHERE nonce = ?', claim.nonce);
      if (!fresh.retry) {
        const scope = JSON.parse(g.scope) as GrantScope;
        this.sql.exec(
          `UPDATE grants SET state = 'claimed', claimed_at = ?, expires_at = ?, invite = NULL, invite_bytes = 0, device_key = ?, device_key_id = ?
           WHERE grant_id = ?`,
          now,
          Math.min(scope.expiresAt, now + CLAIMED_GRANT_MS),
          claim.deviceKey,
          deviceKeyId,
          g.grant_id
        );
        this.sql.exec(
          'UPDATE grant_proofs SET claim = ? WHERE grant_id = ? AND generation = ?',
          canonicalJson(signed),
          g.grant_id,
          g.generation
        );
      }
      const bound = this.grantRow(g.grant_id)!;
      return done(fresh.retry ? 200 : 201, {
        grantId: bound.grant_id,
        generation: bound.generation,
        deviceKeyId: bound.device_key_id!,
        claimedAt: bound.claimed_at!,
        expiresAt: bound.expires_at
      });
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Messages

  private receiptOf(r: ReceiptRow): Receipt {
    return { kind: r.kind, messageId: r.message_id, digest: r.digest, seq: r.seq, acceptedAt: r.accepted_at, expiresAt: r.expires_at };
  }

  private receiptRow(kind: MessageKind, messageId: string): ReceiptRow | null {
    return this.row<ReceiptRow>('SELECT * FROM receipts WHERE kind = ? AND message_id = ?', kind, messageId);
  }

  /**
   * Why a new message may not be taken now: its grant's own hourly allowance (none for the owner's), or the mailbox's,
   * each counted over the hour before `now` from the messages accepted in it and the uploads opened in it. An upload
   * is counted from when it opened, once (its commit's receipt is not counted again), and stays counted for the hour
   * however it ends: a grant that expires or is revoked with uploads open frees no allowance. A refusal says when the
   * oldest of those leaves the hour.
   */
  private rateProblem(grantId: string | null, now: number): Outcome<never> | null {
    const since = now - HOUR;
    const windows: [MailboxLimit, number, string, string, SqlValue[]][] = [['mailbox', MAILBOX_MESSAGES_PER_HOUR, '', '', []]];
    if (grantId !== null) windows.unshift(['grant', GRANT_MESSAGES_PER_HOUR, 'AND sender_grant_id = ?', 'AND grant_id = ?', [grantId]]);
    for (const [limit, max, receiptsWhere, uploadsWhere, bindings] of windows) {
      const accepted = this.row<{ n: number; oldest: number | null }>(
        `SELECT COUNT(*) AS n, MIN(accepted_at) AS oldest FROM receipts WHERE counted = 1 AND accepted_at > ? ${receiptsWhere}`,
        since,
        ...bindings
      )!;
      const opened = this.row<{ n: number; oldest: number | null }>(
        `SELECT COUNT(*) AS n, MIN(began_at) AS oldest FROM upload_admissions WHERE began_at > ? ${uploadsWhere}`,
        since,
        ...bindings
      )!;
      if (Number(accepted.n) + Number(opened.n) >= max) {
        const oldest = Math.min(...[accepted.oldest, opened.oldest].filter((at) => at !== null).map(Number));
        return refuse(429, 'rate_limited', { limit, retryAfter: Math.max(1, Math.ceil((oldest + HOUR - now) / 1000)) });
      }
    }
    return null;
  }

  private insertMessage(
    receipt: Omit<ReceiptRow, 'seq' | 'host_acked_at' | 'expires_at' | 'upload_id'> & { counted: boolean; upload_id?: string },
    message: Pick<
      MessageRow,
      'envelope' | 'body' | 'cipher_bytes' | 'reviewers' | 'writer_grant_id' | 'writer_generation' | 'writer_key_id' | 'blobs'
    >
  ): Receipt {
    const seq = this.mailbox()!.last_seq + 1;
    const expiresAt = receipt.accepted_at + MESSAGE_RETENTION_MS;
    this.sql.exec('UPDATE mailbox SET last_seq = ? WHERE id = 1', seq);
    this.queued = seq;
    this.sql.exec(
      `INSERT INTO receipts (seq, kind, message_id, digest, sender_grant_id, sender_generation, counted, accepted_at, expires_at, forget_at, subject, upload_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      seq,
      receipt.kind,
      receipt.message_id,
      receipt.digest,
      receipt.sender_grant_id,
      receipt.sender_generation,
      receipt.counted ? 1 : 0,
      receipt.accepted_at,
      expiresAt,
      receipt.accepted_at + RECEIPT_RETENTION_MS,
      receipt.subject,
      receipt.upload_id ?? null
    );
    this.sql.exec(
      `INSERT INTO messages (seq, envelope, body, cipher_bytes, expires_at, host_pending, reviewers, writer_grant_id, writer_generation, writer_key_id, blobs)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
      seq,
      message.envelope,
      message.body,
      message.cipher_bytes,
      expiresAt,
      message.reviewers,
      message.writer_grant_id,
      message.writer_generation,
      message.writer_key_id,
      message.blobs
    );
    return this.receiptOf(this.row<ReceiptRow>('SELECT * FROM receipts WHERE seq = ?', seq)!);
  }

  /**
   * Queue a submission with no attachments that its grant's bound device signed, sealed to exactly the owner and the
   * reviewers its assignment names, with body frames matching its envelope (all checked by the caller). The same
   * submission again is answered with its first receipt and counted once; the same ID with other content is refused.
   */
  submit(proof: CheckedProof, submission: VerifiedSubmission, now: number): Outcome<Receipt> {
    return this.admit(proof, submission, now, null) as Outcome<Receipt>;
  }

  /**
   * A submission with attachments, checked as submit() checks one without: it is not queued yet, but opens an upload
   * under `uploadId` (202), holding its room in the mailbox and its place in the hour while its chunks arrive and until
   * its commit queues it (commitPlan). The same submission again is answered with its upload as it stands, or its
   * receipt once it is queued; the same ID with other content is refused.
   */
  openUpload(proof: CheckedProof, submission: VerifiedSubmission, uploadId: string, now: number): Outcome<Receipt | UploadStatus> {
    return this.admit(proof, submission, now, uploadId);
  }

  private admit(
    proof: CheckedProof,
    submission: VerifiedSubmission,
    now: number,
    uploadId: string | null
  ): Outcome<Receipt | UploadStatus> {
    return this.tx<Receipt | UploadStatus>(now, () => {
      if ((uploadId !== null) !== submission.envelope.attachments.length > 0)
        throw new Error('A submission with attachments opens an upload, and only one with attachments does.');
      if (proof.kind !== 'device') return refuse(401, 'unauthenticated');
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const grant = spent.body!;
      const { context } = submission.envelope;
      if (context.grantId !== grant.grant_id || context.generation !== grant.generation || context.deviceKeyId !== grant.device_key_id)
        return refuse(400, 'bad_request');
      const seen = this.receiptRow('submission', context.submissionId);
      const replay = checkReceipt(new Map(seen ? [[seen.message_id, seen.digest]] : []), context.submissionId, submission.digest);
      if (!replay.ok) return refuse(409, 'conflict');
      if (replay.retry) return done(200, this.receiptOf(seen!));
      // An open upload holds its submission's ID as a receipt does: only the same submission is answered with it.
      const open = this.row<UploadRow>('SELECT * FROM uploads WHERE submission_id = ?', context.submissionId);
      if (open) return uploadId && open.digest === submission.digest ? done(202, this.uploadStatus(open)) : refuse(409, 'conflict');
      const scope = JSON.parse(grant.scope) as GrantScope;
      const assignment = scope.assignments.find((a) => a.assignmentId === context.assignmentId);
      if (!assignment) return refuse(422, 'invalid_message');
      // A grant the owner gave no attached pictures (#4344) never opens an upload, so it takes no room for one.
      if (uploadId && !scope.allowAttachments) return refuse(422, 'attachments_not_allowed');
      const limited = this.rateProblem(grant.grant_id, now);
      if (limited) return limited;
      const over = quotaExceeded(this.usage(), { cipherBytes: submission.cipherBytes, pendingSubmissions: 1 });
      if (over) return refuse(409, 'quota_exceeded', { limit: over });
      const subject: SubjectFacts = {
        submissionId: context.submissionId,
        envelopeDigest: submission.digest,
        writer: { grantId: grant.grant_id, generation: grant.generation, keyId: scope.keyId },
        assignment
      };
      if (uploadId) {
        this.sql.exec(
          `INSERT INTO uploads (upload_id, submission_id, grant_id, generation, digest, envelope, body, cipher_bytes, reviewers, subject, began_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          uploadId,
          context.submissionId,
          grant.grant_id,
          grant.generation,
          submission.digest,
          canonicalJson(submission.envelope),
          canonicalJson(submission.body),
          submission.cipherBytes,
          canonicalJson(assignment.reviewers),
          canonicalJson(subject),
          now,
          now + UPLOAD_LIFETIME_MS
        );
        this.sql.exec('INSERT INTO upload_admissions (grant_id, began_at) VALUES (?, ?)', grant.grant_id, now);
        return done(202, this.uploadStatus(this.row<UploadRow>('SELECT * FROM uploads WHERE upload_id = ?', uploadId)!));
      }
      return done(
        201,
        this.insertMessage(
          {
            kind: 'submission',
            message_id: context.submissionId,
            digest: submission.digest,
            sender_grant_id: grant.grant_id,
            sender_generation: grant.generation,
            counted: true,
            accepted_at: now,
            subject: canonicalJson(subject)
          },
          {
            envelope: canonicalJson(submission.envelope),
            body: canonicalJson(submission.body),
            cipher_bytes: submission.cipherBytes,
            reviewers: canonicalJson(assignment.reviewers),
            writer_grant_id: null,
            writer_generation: null,
            writer_key_id: null,
            blobs: null
          }
        )
      );
    });
  }

  /**
   * Queue a review decision, signed by the owner or by an Editor grant's bound device (checked by the caller), about a
   * submission this mailbox accepted. Whether its signer may decide it, and whom it is sealed to, is checked against
   * what the mailbox kept of the submission, so a decision can come after the owner has collected it.
   */
  decide(proof: CheckedProof, decision: VerifiedDecision, now: number): Outcome<Receipt> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const owner = this.owner()!;
      const { context } = decision.envelope;
      const signer = context.signer;
      const grant = spent.body;
      // A device answers only for the generation and key its grant holds now, retries included.
      if (
        proof.kind === 'owner'
          ? signer.kind !== 'owner'
          : signer.kind !== 'grant' ||
            signer.grantId !== grant?.grant_id ||
            signer.generation !== grant.generation ||
            signer.deviceKeyId !== grant.device_key_id
      )
        return refuse(400, 'bad_request');
      const seen = this.receiptRow('decision', context.decisionId);
      const replay = checkReceipt(new Map(seen ? [[seen.message_id, seen.digest]] : []), context.decisionId, decision.digest);
      if (!replay.ok) return refuse(409, 'conflict');
      if (replay.retry) return done(200, this.receiptOf(seen!));
      const subjectRow = this.receiptRow('submission', context.subject.submissionId);
      if (!subjectRow?.subject) return refuse(422, 'invalid_message');
      const facts = JSON.parse(subjectRow.subject) as SubjectFacts;
      const signerGrant = grant && grant.state === 'claimed' ? (JSON.parse(grant.scope) as GrantScope) : undefined;
      const problem = decisionSubjectProblem(
        decision.envelope,
        { mailboxId: owner.mailboxId, ...facts },
        { ownerSigningKeyId: owner.signingKeyId, ownerKeyId: owner.encryptionKeyId, signerGrant }
      );
      if (problem) return refuse(422, 'invalid_message');
      const limited = this.rateProblem(grant?.grant_id ?? null, now);
      if (limited) return limited;
      const over = quotaExceeded(this.usage(), { cipherBytes: decision.cipherBytes });
      if (over) return refuse(409, 'quota_exceeded', { limit: over });
      const writer = facts.writer;
      const forWriter = decision.envelope.wraps.some(
        (w) =>
          w.recipient.kind === 'grant' &&
          w.recipient.grantId === writer.grantId &&
          w.recipient.generation === writer.generation &&
          w.recipient.keyId === writer.keyId
      );
      return done(
        201,
        this.insertMessage(
          {
            kind: 'decision',
            message_id: context.decisionId,
            digest: decision.digest,
            sender_grant_id: grant?.grant_id ?? null,
            sender_generation: grant?.generation ?? null,
            counted: true,
            accepted_at: now,
            subject: null
          },
          {
            envelope: canonicalJson(decision.envelope),
            body: canonicalJson(decision.body),
            cipher_bytes: decision.cipherBytes,
            reviewers: null,
            writer_grant_id: forWriter ? writer.grantId : null,
            writer_generation: forWriter ? writer.generation : null,
            writer_key_id: forWriter ? writer.keyId : null,
            blobs: null
          }
        )
      );
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Uploads: a submission's attachments, chunk by chunk, until its commit queues it

  private uploadRow(uploadId: string): UploadRow | null {
    return this.row<UploadRow>('SELECT * FROM uploads WHERE upload_id = ?', uploadId);
  }

  /** The upload a device's request names, while it is open and the device's grant generation's own. */
  private uploadFor(ref: UploadRef, grant: GrantRow): UploadRow | null {
    const u = this.uploadRow(ref.uploadId);
    return u && u.submission_id === ref.submissionId && u.grant_id === grant.grant_id && u.generation === grant.generation ? u : null;
  }

  private uploadStatus(u: UploadRow): UploadStatus {
    const envelope = JSON.parse(u.envelope) as SubmissionEnvelope;
    const held = new Set(
      this.rows<ChunkRow>('SELECT attachment, chunk FROM upload_chunks WHERE upload_id = ?', u.upload_id).map(
        (c) => `${c.attachment}/${c.chunk}`
      )
    );
    const missing = envelope.attachments
      .map((a, i) => ({
        attachmentId: a.attachmentId,
        indices: Array.from({ length: a.totalChunks }, (_, c) => c).filter((c) => !held.has(`${i}/${c}`))
      }))
      .filter((m) => m.indices.length > 0);
    return { submissionId: u.submission_id, uploadId: u.upload_id, expiresAt: u.expires_at, missing };
  }

  /**
   * Where one chunk of an open upload is to be written, for its device's request (the proof is spent here). The chunk
   * must be one the envelope describes, exactly its size. A chunk already received is answered as stored when it has
   * the same digest, and refused when it has another: a received chunk is replaced only after a commit found it bad.
   * The key is new for every write, and journalled before it is written, so a write that never finishes, or finishes
   * after its upload ended, never leaves an object the mailbox does not know of. While another write of the same
   * chunk is under way (`busy`), the request is refused, to try again, once its proof is spent and its upload checked.
   */
  chunkTarget(
    proof: CheckedProof,
    ref: UploadRef & ChunkPlace,
    frame: { bytes: number; digest: string },
    attempt: string,
    now: number,
    busy = false
  ): Outcome<{ stored: UploadStatus } | { target: ChunkTarget }> {
    return this.tx<{ stored: UploadStatus } | { target: ChunkTarget }>(now, () => {
      if (proof.kind !== 'device') return refuse(401, 'unauthenticated');
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const u = this.uploadFor(ref, spent.body!);
      if (!u) return refuse(404, 'not_found');
      const envelope = JSON.parse(u.envelope) as SubmissionEnvelope;
      const attachment = envelope.attachments.findIndex((a) => a.attachmentId === ref.attachmentId);
      if (attachment < 0 || frameBytes(envelope.attachments[attachment].plainBytes, ref.index) !== frame.bytes)
        return refuse(422, 'invalid_message');
      const held = this.row<ChunkRow>(
        'SELECT * FROM upload_chunks WHERE upload_id = ? AND attachment = ? AND chunk = ?',
        u.upload_id,
        attachment,
        ref.index
      );
      if (held) return held.digest === frame.digest ? done(200, { stored: this.uploadStatus(u) }) : refuse(409, 'conflict');
      if (busy) return refuse(409, 'upload_busy', { retryAfter: BUSY_RETRY_AFTER });
      const key = stagingKey(this.scope, u.upload_id, attachment, ref.index, attempt);
      this.journal([key], u.upload_id, u.expires_at);
      return done(200, { target: { uploadId: u.upload_id, attachment, chunk: ref.index, key } });
    });
  }

  /**
   * A chunk written to its target: received, if its upload is still open and nothing took its place meanwhile. If its
   * upload ended, or the same chunk arrived first by another request, its object is queued for deletion.
   */
  adoptChunk(target: ChunkTarget, frame: { bytes: number; digest: string }, now: number): Outcome<UploadStatus> {
    return this.tx<UploadStatus>(now, () => {
      const u = this.uploadRow(target.uploadId);
      const journalled = this.row('SELECT key FROM blob_deletions WHERE key = ? AND upload_id = ?', target.key, target.uploadId);
      if (!u || !journalled) {
        this.due([target.key], now);
        return refuse(404, 'not_found');
      }
      const held = this.row<ChunkRow>(
        'SELECT * FROM upload_chunks WHERE upload_id = ? AND attachment = ? AND chunk = ?',
        u.upload_id,
        target.attachment,
        target.chunk
      );
      if (held) {
        this.due([target.key], now);
        return held.digest === frame.digest ? done(200, this.uploadStatus(u)) : refuse(409, 'conflict');
      }
      this.sql.exec(
        'INSERT INTO upload_chunks (upload_id, attachment, chunk, key, bytes, digest) VALUES (?, ?, ?, ?, ?, ?)',
        u.upload_id,
        target.attachment,
        target.chunk,
        target.key,
        frame.bytes,
        frame.digest
      );
      this.sql.exec('DELETE FROM blob_deletions WHERE key = ?', target.key);
      return done(200, this.uploadStatus(u));
    });
  }

  /** Objects a write or a commit gave up on, whether or not they were written: queued for deletion now. */
  abandon(keys: readonly string[], now: number): void {
    if (keys.length && this.ready) this.transaction(() => this.due(keys, now));
  }

  /**
   * Begin committing an upload, for its device's request (the proof is spent here): every chunk the envelope describes
   * must have arrived. Answers what the commit has to read back and write, each attachment's object under a key of its
   * own for this attempt (journalled, as a chunk's are), or the receipt when the submission is already queued. While
   * another commit of the upload is under way (`busy`), the request is refused, to try again, once its proof is spent
   * and its upload checked.
   */
  commitPlan(
    proof: CheckedProof,
    ref: UploadRef,
    attempt: string,
    now: number,
    busy = false
  ): Outcome<{ receipt: Receipt } | { plan: CommitPlan }> {
    return this.tx<{ receipt: Receipt } | { plan: CommitPlan }>(now, () => {
      if (proof.kind !== 'device') return refuse(401, 'unauthenticated');
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const grant = spent.body!;
      const queued = this.committedReceipt(ref, grant.grant_id, grant.generation);
      if (queued) return done(200, { receipt: queued });
      const u = this.uploadFor(ref, grant);
      if (!u) return refuse(404, 'not_found');
      if (busy) return refuse(409, 'upload_busy', { retryAfter: BUSY_RETRY_AFTER });
      if (this.uploadStatus(u).missing.length > 0) return refuse(409, 'upload_incomplete');
      const envelope = JSON.parse(u.envelope) as SubmissionEnvelope;
      const chunks = this.rows<ChunkRow>('SELECT * FROM upload_chunks WHERE upload_id = ? ORDER BY attachment, chunk', u.upload_id);
      const attachments = envelope.attachments.map((descriptor, i) => ({
        descriptor,
        key: committedKey(this.scope, u.upload_id, attempt, i),
        chunks: chunks
          .filter((c) => c.attachment === i)
          .map((c) => ({ attachment: c.attachment, chunk: c.chunk, key: c.key, bytes: c.bytes, digest: c.digest }))
      }));
      this.journal(
        attachments.map((a) => a.key),
        u.upload_id,
        u.expires_at
      );
      return done(200, { plan: { uploadId: u.upload_id, submissionId: u.submission_id, acceptedAt: now, attachments } });
    });
  }

  /**
   * The receipt of a submission this upload's commit queued (or did), when this grant generation sent it: never one
   * that another upload, or no upload, queued under the same submission ID.
   */
  private committedReceipt(ref: UploadRef, grantId: string, generation: number): Receipt | null {
    const r = this.receiptRow('submission', ref.submissionId);
    return r && r.upload_id === ref.uploadId && r.sender_grant_id === grantId && r.sender_generation === generation
      ? this.receiptOf(r)
      : null;
  }

  /**
   * A commit found chunks missing from the store, or not what arrived, or an attachment whose chunks are each what
   * arrived but together not what its envelope signed: those chunks are let go, to be sent again, and the objects the
   * commit wrote are queued for deletion. Only the chunks it read are let go, by key, so a chunk sent again since then
   * stays. Answers the refusal, or the receipt when another commit queued the submission meanwhile.
   */
  invalidate(plan: CommitPlan, bad: readonly StagedChunk[], written: readonly string[], now: number): Outcome<Receipt> {
    return this.tx<Receipt>(now, () => {
      this.due(written, now);
      for (const c of bad)
        this.sql.exec(
          'DELETE FROM upload_chunks WHERE upload_id = ? AND attachment = ? AND chunk = ? AND key = ?',
          plan.uploadId,
          c.attachment,
          c.chunk,
          c.key
        );
      this.due(
        bad.map((c) => c.key),
        now
      );
      return this.unfinished(plan);
    });
  }

  /**
   * Why a commit that cannot finish is answered as it is: incomplete while its upload is open, the receipt if another
   * commit of the same upload queued it, or not found when the upload ended without one.
   */
  private unfinished(plan: CommitPlan): Outcome<Receipt> {
    const u = this.uploadRow(plan.uploadId);
    if (u) return refuse(409, 'upload_incomplete');
    const r = this.receiptRow('submission', plan.submissionId);
    return r?.upload_id === plan.uploadId ? done(200, this.receiptOf(r)) : refuse(404, 'not_found');
  }

  /**
   * Whether a commit may write its next object: only while its upload is still open, so no object is written after
   * the upload let its keys go for deletion, where a deletion already on its way could land before the write.
   */
  commitOpen(plan: CommitPlan, now: number): boolean {
    const open = this.tx<boolean>(now, () => done(200, this.uploadRow(plan.uploadId) !== null));
    return open.ok && open.body;
  }

  /**
   * A commit that stops before it finishes, because the blob store failed it or its upload ended: whatever it wrote or
   * meant to write is queued for deletion, and it is answered as unfinished() says.
   */
  dropCommit(plan: CommitPlan, now: number): Outcome<Receipt> {
    return this.tx<Receipt>(now, () => {
      this.due(
        plan.attachments.map((a) => a.key),
        now
      );
      return this.unfinished(plan);
    });
  }

  /**
   * Finish a commit whose attachments were all checked and written to `plan`'s keys: if the upload is still open, its
   * submission is queued for the owner in the room the upload held, its deadline counted from when the commit began,
   * and its staged chunks are queued for deletion. If it is not (it lapsed, its grant ended, or another commit
   * finished first), this commit's objects are queued for deletion, and the receipt, if any, is the answer.
   */
  finishCommit(plan: CommitPlan, now: number): Outcome<Receipt> {
    return this.tx<Receipt>(now, () => {
      const keys = plan.attachments.map((a) => a.key);
      const u = this.uploadRow(plan.uploadId);
      if (!u) {
        this.due(keys, now);
        return this.unfinished(plan);
      }
      // The commit's objects are the message's now: out of the journal before the upload's leftovers are let go.
      for (const key of keys) this.sql.exec('DELETE FROM blob_deletions WHERE key = ?', key);
      const receipt = this.insertMessage(
        {
          kind: 'submission',
          message_id: u.submission_id,
          digest: u.digest,
          sender_grant_id: u.grant_id,
          sender_generation: u.generation,
          // Counted against the hour when its upload opened (upload_admissions), never again.
          counted: false,
          accepted_at: plan.acceptedAt,
          subject: u.subject,
          upload_id: u.upload_id
        },
        {
          envelope: u.envelope,
          body: u.body,
          cipher_bytes: u.cipher_bytes,
          reviewers: u.reviewers,
          writer_grant_id: null,
          writer_generation: null,
          writer_key_id: null,
          blobs: canonicalJson(keys)
        }
      );
      this.dropUpload(u, now);
      return done(201, receipt);
    });
  }

  /**
   * Let an upload go: its room is freed, and every object it received or journalled (chunks, and whatever an
   * unfinished commit wrote) is queued for deletion.
   */
  private dropUpload(u: UploadRow, now: number): void {
    this.due(
      this.rows<{ key: string }>('SELECT key FROM upload_chunks WHERE upload_id = ?', u.upload_id).map((c) => c.key),
      now
    );
    this.sql.exec('UPDATE blob_deletions SET upload_id = NULL, retry_at = MIN(retry_at, ?) WHERE upload_id = ?', now, u.upload_id);
    this.sql.exec('DELETE FROM upload_chunks WHERE upload_id = ?', u.upload_id);
    this.sql.exec('DELETE FROM uploads WHERE upload_id = ?', u.upload_id);
  }

  /** Delete the messages `where` names, their attachments' objects queued for deletion. */
  private dropMessages(where: string, now: number, ...bindings: SqlValue[]): void {
    for (const m of this.rows<{ blobs: string }>(`SELECT blobs FROM messages WHERE blobs IS NOT NULL AND ${where}`, ...bindings))
      this.due(JSON.parse(m.blobs) as string[], now);
    this.sql.exec(`DELETE FROM messages WHERE ${where}`, ...bindings);
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Reading: the owner's inbox, an Editor's review queue and a writer's replies

  private signerProof(r: ReceiptRow): SignerProof | null {
    if (r.sender_grant_id === null) return null;
    const p = this.row<{ registration: string; claim: string | null }>(
      'SELECT registration, claim FROM grant_proofs WHERE grant_id = ? AND generation = ?',
      r.sender_grant_id,
      r.sender_generation
    );
    return p?.claim ? { registration: JSON.parse(p.registration), claim: JSON.parse(p.claim) } : null;
  }

  private messageOf(m: MessageRow): MailboxMessage {
    return {
      receipt: this.receiptOf(m),
      envelope: JSON.parse(m.envelope),
      body: JSON.parse(m.body),
      signer: this.signerProof(m)
    };
  }

  /**
   * Which messages one reader may see, as SQL over `messages m JOIN receipts r`: the owner its inbox, an Editor the
   * submissions still waiting that it was named to review, a writer the replies sealed to it. Spends the request's
   * challenge.
   */
  private readable(
    proof: CheckedProof,
    queue: 'inbox' | 'review' | 'replies',
    now: number
  ): Outcome<{ where: string; bindings: SqlValue[] }> {
    const spent = this.spend(proof, now);
    if (!spent.ok) return spent;
    if (queue === 'inbox')
      return proof.kind === 'owner' ? done(200, { where: 'm.host_pending = 1', bindings: [] }) : refuse(401, 'unauthenticated');
    const grant = spent.body;
    if (!grant) return refuse(401, 'unauthenticated');
    const scope = JSON.parse(grant.scope) as GrantScope;
    if (queue === 'review') {
      if (scope.role !== 'editor') return refuse(403, 'grant_unavailable');
      return done(200, {
        where: `m.host_pending = 1 AND r.kind = 'submission' AND EXISTS (
                  SELECT 1 FROM json_each(m.reviewers) j
                  WHERE json_extract(j.value, '$.grantId') = ? AND json_extract(j.value, '$.generation') = ? AND json_extract(j.value, '$.keyId') = ?)`,
        bindings: [grant.grant_id, grant.generation, scope.keyId]
      });
    }
    return done(200, {
      where: 'm.writer_grant_id = ? AND m.writer_generation = ? AND m.writer_key_id = ?',
      bindings: [grant.grant_id, grant.generation, scope.keyId]
    });
  }

  /** A page of the receipts a reader may see after `after`, oldest first. Reads no ciphertext. */
  list(proof: CheckedProof, queue: 'inbox' | 'review' | 'replies', after: number, limit: number | undefined, now: number): Outcome<Page> {
    return this.tx(now, () => {
      const scope = this.readable(proof, queue, now);
      if (!scope.ok) return scope;
      const rows = this.rows<ReceiptRow>(
        `SELECT r.* FROM messages m JOIN receipts r ON r.seq = m.seq
         WHERE m.expires_at > ? AND m.seq > ? AND ${scope.body.where} ORDER BY m.seq LIMIT ?`,
        now,
        after,
        ...scope.body.bindings,
        limit ?? DEFAULT_PAGE_ITEMS
      );
      return done(200, { items: rows.map((r) => this.receiptOf(r)), next: rows.length ? rows[rows.length - 1].seq : after });
    });
  }

  /** One message a reader may see, with its ciphertext and the proof of the device that sent it. */
  fetch(proof: CheckedProof, queue: 'inbox' | 'review' | 'replies', seq: number, now: number): Outcome<MailboxMessage> {
    return this.tx(now, () => {
      const scope = this.readable(proof, queue, now);
      if (!scope.ok) return scope;
      const m = this.row<MessageRow>(
        `SELECT r.*, m.envelope, m.body FROM messages m JOIN receipts r ON r.seq = m.seq
         WHERE m.expires_at > ? AND m.seq = ? AND ${scope.body.where}`,
        now,
        seq,
        ...scope.body.bindings
      );
      return m ? done(200, this.messageOf(m)) : refuse(404, 'not_found');
    });
  }

  /**
   * Where each of a writer's own submissions is now, for the browser writer to tell its writer the truth: queued for
   * the owner, received (the owner's Builder acknowledged it, `host_acked_at`), or expired uncollected. Only receipts
   * of submissions sent under the asking device's grant and generation are read, by the proof's own identity; any
   * other ID, an upload not yet committed and a receipt already forgotten all answer `unknown` alike, so a device
   * learns nothing of submissions that are not its own. Spends the request's challenge; reads no ciphertext.
   */
  submissionStatus(proof: CheckedProof, submissionIds: readonly string[], now: number): Outcome<{ items: SubmissionStatus[] }> {
    return this.tx(now, () => {
      if (proof.kind !== 'device') return refuse(401, 'unauthenticated');
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const grant = spent.body!;
      const items = submissionIds.map((submissionId): SubmissionStatus => {
        const r = this.row<ReceiptRow>(
          `SELECT * FROM receipts WHERE kind = 'submission' AND message_id = ? AND sender_grant_id = ? AND sender_generation = ?`,
          submissionId,
          grant.grant_id,
          grant.generation
        );
        if (!r) return { submissionId, state: 'unknown' };
        const receipt = this.receiptOf(r);
        if (r.host_acked_at !== null) return { submissionId, state: 'received', receipt, receivedAt: r.host_acked_at };
        return { submissionId, state: r.expires_at > now ? 'queued' : 'expired', receipt };
      });
      return done(200, { items });
    });
  }

  /**
   * Where one chunk of one of a submission's attachments is, for a reader who may see the submission (the owner, or an
   * Editor it names while it waits for the owner). Nothing of a submission past its deadline is served, whatever the
   * blob store still holds: its lifecycle rule may lag, the mailbox never does.
   */
  chunkSource(proof: CheckedProof, queue: 'inbox' | 'review', seq: number, place: ChunkPlace, now: number): Outcome<ChunkSource> {
    return this.tx<ChunkSource>(now, () => {
      const scope = this.readable(proof, queue, now);
      if (!scope.ok) return scope;
      const m = this.row<MessageRow>(
        `SELECT r.*, m.envelope, m.blobs FROM messages m JOIN receipts r ON r.seq = m.seq
         WHERE m.expires_at > ? AND m.seq = ? AND r.kind = 'submission' AND m.blobs IS NOT NULL AND ${scope.body.where}`,
        now,
        seq,
        ...scope.body.bindings
      );
      if (!m) return refuse(404, 'not_found');
      const attachments = (JSON.parse(m.envelope) as SubmissionEnvelope).attachments;
      const attachment = attachments.findIndex((a) => a.attachmentId === place.attachmentId);
      const length = attachment < 0 ? -1 : frameBytes(attachments[attachment].plainBytes, place.index);
      if (length < 0) return refuse(404, 'not_found');
      return done(200, {
        key: (JSON.parse(m.blobs!) as string[])[attachment],
        offset: place.index * (CHUNK_BYTES + GCM_TAG_BYTES),
        length,
        expiresAt: m.expires_at
      });
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // The owner's consumer lease and acknowledgements

  private liveLease(m: MailboxRow, now: number): Lease | null {
    return m.lease_holder !== null && m.lease_expires_at !== null && now < m.lease_expires_at
      ? { holderId: m.lease_holder, generation: m.lease_generation }
      : null;
  }

  private isCurrent(lease: Lease, now: number): boolean {
    const live = this.liveLease(this.mailbox()!, now);
    return !!live && live.holderId === lease.holderId && live.generation === lease.generation;
  }

  private leaseOut(): { lease: Lease; expiresAt: number } {
    const m = this.mailbox()!;
    return { lease: { holderId: m.lease_holder!, generation: m.lease_generation }, expiresAt: m.lease_expires_at! };
  }

  /**
   * Take the lease when no one holds it (or its holder let it lapse), under a new fencing generation. The holder asking
   * again while it holds it is answered with the lease it has, unchanged; anyone else is refused.
   */
  acquireLease(proof: CheckedProof, holderId: string, now: number): Outcome<{ lease: Lease; expiresAt: number }> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      const live = this.liveLease(this.mailbox()!, now);
      if (live) return live.holderId === holderId ? done(200, this.leaseOut()) : refuse(409, 'lease_held');
      this.sql.exec(
        'UPDATE mailbox SET lease_generation = lease_generation + 1, lease_holder = ?, lease_expires_at = ? WHERE id = 1',
        holderId,
        now + CONSUMER_LEASE_MS
      );
      return done(200, this.leaseOut());
    });
  }

  /** Renew the current lease for another full term under the next generation; the token it replaces is stale at once. */
  renewLease(proof: CheckedProof, lease: Lease, now: number): Outcome<{ lease: Lease; expiresAt: number }> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      if (!this.isCurrent(lease, now)) return refuse(409, 'stale_lease');
      this.sql.exec(
        'UPDATE mailbox SET lease_generation = lease_generation + 1, lease_expires_at = ? WHERE id = 1',
        now + CONSUMER_LEASE_MS
      );
      return done(200, this.leaseOut());
    });
  }

  /** Give the current lease up, so another consumer may take it at once. The fencing generation is kept. */
  releaseLease(proof: CheckedProof, lease: Lease, now: number): Outcome<null> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      if (!this.isCurrent(lease, now)) return refuse(409, 'stale_lease');
      this.sql.exec('UPDATE mailbox SET lease_holder = NULL, lease_expires_at = NULL WHERE id = 1');
      return done(204, null);
    });
  }

  /**
   * The owner's wakeup socket asking to be held (MAILBOX_WATCH): only under the current lease, whose holder it is then
   * held for. Answers with the newest sequence number in the owner's inbox, so the owner catches up at once.
   */
  watch(proof: CheckedProof, lease: Lease, now: number): Outcome<{ holderId: string; seq: number }> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      if (proof.kind !== 'owner') return refuse(401, 'unauthenticated');
      if (!this.isCurrent(lease, now)) return refuse(409, 'stale_lease');
      return done(200, { holderId: lease.holderId, seq: this.newestPending(now) });
    });
  }

  /** The holder of the owner's lease as of `now`, or null when no one holds it. Reads only. */
  leaseHolder(now: number): string | null {
    const m = this.mailbox();
    return m ? (this.liveLease(m, now)?.holderId ?? null) : null;
  }

  /** The newest sequence number still waiting in the owner's inbox, or 0. */
  private newestPending(now: number): number {
    return this.count('SELECT COALESCE(MAX(seq), 0) AS n FROM messages WHERE host_pending = 1 AND expires_at > ?', now);
  }

  /** The newest message queued since the last call, or null: read once, then forgotten. */
  takeQueued(): number | null {
    const seq = this.queued;
    this.queued = null;
    return seq;
  }

  /**
   * The owner has kept a message: let its ciphertext go. Only under the current lease, so a consumer that lost it can
   * never acknowledge what another is now collecting. A submission goes at once. A decision goes too, unless it is
   * also its writer's to read and the writer's grant is still live, when it stays for the writer until it expires.
   * Acknowledging a message again, under the current lease, is answered as the first time.
   */
  ack(proof: CheckedProof, lease: Lease, seq: number, messageId: string, digest: string, now: number): Outcome<null> {
    return this.tx(now, () => {
      const spent = this.spend(proof, now);
      if (!spent.ok) return spent;
      if (!this.isCurrent(lease, now)) return refuse(409, 'stale_lease');
      const r = this.row<ReceiptRow>('SELECT * FROM receipts WHERE seq = ?', seq);
      if (!r) return refuse(404, 'not_found');
      if (r.message_id !== messageId || r.digest !== digest) return refuse(409, 'conflict');
      if (r.host_acked_at !== null) return done(204, null);
      const m = this.row<MessageRow>('SELECT * FROM messages WHERE seq = ? AND host_pending = 1 AND expires_at > ?', seq, now);
      if (!m) return refuse(404, 'not_pending');
      this.sql.exec('UPDATE receipts SET host_acked_at = ? WHERE seq = ?', now, seq);
      const writer = m.writer_grant_id ? this.grantRow(m.writer_grant_id) : null;
      const keepForWriter =
        r.kind === 'decision' &&
        !!writer &&
        writer.state === 'claimed' &&
        writer.generation === m.writer_generation &&
        writer.expires_at > now;
      if (keepForWriter) this.sql.exec('UPDATE messages SET host_pending = 0 WHERE seq = ?', seq);
      else this.dropMessages('seq = ?', now, seq);
      return done(204, null);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Deleting objects

  /**
   * Name objects an upload is about to write, before they are written. They are deleted at the upload's end unless
   * the upload takes them first (adoptChunk, finishCommit), so an object is never written that the mailbox could lose
   * track of.
   */
  private journal(keys: readonly string[], uploadId: string, until: number): void {
    for (const key of keys)
      this.sql.exec('INSERT INTO blob_deletions (key, upload_id, attempts, retry_at) VALUES (?, ?, 0, ?)', key, uploadId, until);
  }

  /** Queue objects for deletion now: the record that keeps trying until the blob store has deleted them. */
  private due(keys: readonly string[], now: number): void {
    for (const key of keys)
      this.sql.exec(
        `INSERT INTO blob_deletions (key, upload_id, attempts, retry_at) VALUES (?, NULL, 0, ?)
         ON CONFLICT (key) DO UPDATE SET upload_id = NULL, retry_at = MIN(blob_deletions.retry_at, excluded.retry_at)`,
        key,
        now
      );
  }

  /**
   * Objects due for deletion, at most `limit`, each claimed by putting its next try off first (30 seconds, doubling, to
   * an hour), so a deletion that never reports back is tried again. Report the ones deleted with deleted().
   */
  claimDeletions(now: number, limit: number): string[] {
    if (!this.ready) return [];
    return this.transaction(() => {
      const due = this.rows<{ key: string; attempts: number }>(
        'SELECT key, attempts FROM blob_deletions WHERE upload_id IS NULL AND retry_at <= ? ORDER BY retry_at, key LIMIT ?',
        now,
        limit
      );
      for (const { key, attempts } of due)
        this.sql.exec(
          'UPDATE blob_deletions SET attempts = ?, retry_at = ? WHERE key = ?',
          attempts + 1,
          now + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(attempts, 16)),
          key
        );
      return due.map((d) => d.key);
    });
  }

  /** Objects the blob store has deleted: no longer anything to do for them. */
  deleted(keys: readonly string[]): void {
    if (!keys.length || !this.ready) return;
    this.transaction(() => {
      for (const key of keys) this.sql.exec('DELETE FROM blob_deletions WHERE key = ? AND upload_id IS NULL', key);
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Time

  /**
   * Everything due by `now`: lapsed grants retire, uploads past their hour go and free their room, retired grants and
   * spent challenges are forgotten, messages past their retention lose their ciphertext, receipts past theirs go, a
   * lapsed lease is cleared, and a grant's proofs go once neither its current generation nor any kept message needs
   * them. The objects of whatever went are queued for deletion (claimDeletions), never deleted here. Running it twice changes nothing more. Every
   * operation does the same first, as of its own time (tx); the alarm does it for a mailbox no one is using.
   */
  expireDue(now: number): void {
    if (this.ready) this.transaction(() => this.purge(now));
  }

  private purge(now: number): void {
    for (const grant of this.rows<GrantRow>(`SELECT * FROM grants WHERE state IN ${ACTIVE} AND expires_at <= ?`, now))
      this.retire(grant, 'expired', now);
    for (const upload of this.rows<UploadRow>('SELECT * FROM uploads WHERE expires_at <= ?', now)) this.dropUpload(upload, now);
    this.sql.exec(`DELETE FROM grants WHERE state NOT IN ${ACTIVE} AND forget_at <= ?`, now);
    this.sql.exec('DELETE FROM fences WHERE forget_at <= ?', now);
    this.sql.exec('DELETE FROM challenges WHERE expires_at <= ?', now);
    this.sql.exec('DELETE FROM upload_admissions WHERE began_at <= ?', now - HOUR);
    this.dropMessages('expires_at <= ?', now, now);
    this.sql.exec('DELETE FROM receipts WHERE forget_at <= ?', now);
    this.sql.exec('UPDATE mailbox SET lease_holder = NULL, lease_expires_at = NULL WHERE lease_expires_at <= ?', now);
    this.sql.exec(
      `DELETE FROM grant_proofs WHERE
         NOT EXISTS (SELECT 1 FROM grants g WHERE g.grant_id = grant_proofs.grant_id AND g.generation = grant_proofs.generation AND g.state IN ${ACTIVE})
         AND NOT EXISTS (SELECT 1 FROM messages m JOIN receipts r ON r.seq = m.seq
                         WHERE r.sender_grant_id = grant_proofs.grant_id AND r.sender_generation = grant_proofs.generation)`
    );
  }

  /** When the next thing falls due (expireDue), or null when nothing will. */
  nextDeadline(): number | null {
    if (!this.ready) return null;
    // One query each: Cloudflare's SQLite allows few terms in a compound SELECT.
    const times = [
      `SELECT MIN(expires_at) AS at FROM grants WHERE state IN ${ACTIVE}`,
      `SELECT MIN(forget_at) AS at FROM grants WHERE state NOT IN ${ACTIVE}`,
      'SELECT MIN(forget_at) AS at FROM fences',
      'SELECT MIN(expires_at) AS at FROM challenges',
      'SELECT MIN(expires_at) AS at FROM messages',
      'SELECT MIN(forget_at) AS at FROM receipts',
      'SELECT lease_expires_at AS at FROM mailbox WHERE lease_holder IS NOT NULL',
      'SELECT MIN(expires_at) AS at FROM uploads',
      'SELECT MIN(retry_at) AS at FROM blob_deletions'
    ]
      .map((query) => this.row<{ at: number | null }>(query)?.at)
      .filter((at): at is number => at !== null && at !== undefined)
      .map(Number);
    return times.length ? Math.min(...times) : null;
  }
}
