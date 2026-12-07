import { z } from 'zod';
import { checkRelayUrl } from '../live/relay-url';
import { parseFragment } from './bootstrap';
import { b64Length, digest64, fixedBytes, fromBase64Url, newId, sha256, toBase64Url, transcript } from './bytes';
import { chunksFor } from './frames';
import {
  CHUNK_BYTES,
  EDITORIAL_VERSION,
  GCM_TAG_BYTES,
  MAX_ATTACHMENT_CHUNKS,
  MAX_ATTACHMENTS,
  MAX_GRANTS,
  MAX_STRUCTURED_BYTES
} from './limits';
import { signBytes, signingKeyId, verifySignature, type SigningKeyPair } from './signatures';
import {
  DECISION_ENVELOPE_SCHEMA,
  DEVICE_CHALLENGE_SCHEMA,
  DIGEST_SCHEMA,
  GENERATION_SCHEMA,
  GRANT_REGISTRATION_SCHEMA,
  ID_SCHEMA,
  KEY32_SCHEMA,
  NONCE_SCHEMA,
  P256_KEY_SCHEMA,
  SEALED_INVITE_SCHEMA,
  SIGNATURE_SCHEMA,
  SIGNED_DEVICE_CLAIM_SCHEMA,
  SUBMISSION_ENVELOPE_SCHEMA,
  TIME_SCHEMA,
  VERSION_SCHEMA
} from './wire';

/**
 * The contributor mailbox's HTTP protocol: where a mailbox is, what each of its operations takes and answers, and how
 * its owner and its grants' devices prove who they are. The relay serves it on its own `w.` host (mailboxOrigin), apart
 * from its live sessions' viewer and previews; the owner's Builder and the browser writer speak it with these same
 * schemas. Every operation is a JSON POST to a fixed path under the mailbox, apart from creating it (PUT); nothing a
 * client sends rides in a query string, so no secret-derived ID or proof ever lands in a URL.
 *
 * A mailbox's ID is its owner's two public keys, hashed (mailboxIdForKeys), so the relay can check that whoever
 * creates it holds the keys it names, and no one who learns the ID first can claim it with keys of their own.
 *
 * Each authenticated request is `{ proof, data }`. The proof answers a challenge the relay issued for exactly that
 * request (requestDigest over the mailbox origin, the operation's path and its data): signed by the owner's P-256
 * key, or by the P-256 key a grant's link bound to the writer's device, which also signed the request for the
 * challenge. A challenge is used once, so an answer can neither be replayed nor spent on another operation.
 *
 * A submission with attachments goes up in steps, each its own request: `submissions` sends its envelope and body and
 * opens an upload, which reserves the whole submission's room in the mailbox for an hour; `submissions/chunk` sends
 * one sealed chunk of one attachment at a time, in any order; `submissions/commit` asks the mailbox to check every
 * chunk against the envelope and only then queue the submission for the owner. Its readers fetch the envelope as for
 * any message, and each chunk with `inbox/chunk` or `review/chunk`. Chunks are kept in the relay's private object
 * store, never reached but through these operations.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long a grant's link waits to be claimed before it lapses, whatever the owner's own deadline for it. */
export const UNCLAIMED_LINK_MS = DAY;
/** How long a claimed grant lasts from its claim, whatever the owner's own deadline for it. Activity never extends it. */
export const CLAIMED_GRANT_MS = 30 * DAY;
/** How long the mailbox keeps a message's ciphertext from when it accepted it. */
export const MESSAGE_RETENTION_MS = 30 * DAY;
/** How long the mailbox keeps a message's receipt (its ID and digest, for retries and later decisions about it). */
export const RECEIPT_RETENTION_MS = 35 * DAY;
/**
 * How long an upload (a submission with attachments, its chunks still on their way) may stay open before it is let go
 * and the room it reserved freed, whether or not its chunks arrived. Its commit is refused after.
 */
export const UPLOAD_LIFETIME_MS = HOUR;
/** How long the owner's consumer lease lasts from when it was taken or last renewed. */
export const CONSUMER_LEASE_MS = MINUTE;
/** How many new messages one grant may send in any hour: submissions, and an Editor's decisions. */
export const GRANT_MESSAGES_PER_HOUR = 10;
/** How many new messages a mailbox may take in any hour, from all of its grants and the owner's own decisions together. */
export const MAILBOX_MESSAGES_PER_HOUR = 40;
/** How long a challenge the relay issues stays open. */
export const MAILBOX_CHALLENGE_MS = 2 * MINUTE;
/** How many unused challenges one principal (the owner, or one grant's device, or one link's claimant) has open at once. */
export const MAX_OPEN_CHALLENGES = 8;
/** The most items one page of a listing holds, and how many it holds when the caller does not say. */
export const MAX_PAGE_ITEMS = 100;
export const DEFAULT_PAGE_ITEMS = 25;

/**
 * The largest request body the relay reads, in bytes, for each kind of operation: those that carry a sealed invitation
 * or a message's ciphertext, and every other one.
 */
export const MAX_LARGE_REQUEST_BYTES = 512 * 1024;
export const MAX_SMALL_REQUEST_BYTES = 8 * 1024;

/** Where every mailbox route sits on the mailbox origin. */
export const MAILBOX_API_PATH = '/__siteorigin/editorial/v1';

/** The operations a mailbox answers, each a POST to `mailboxPath(mailboxId, operation)`. */
export const MAILBOX_OPERATIONS = [
  'challenges',
  'grants/register',
  'grants/revoke',
  'grants/status',
  'invites/open',
  'invites/challenge',
  'invites/claim',
  'submissions',
  'submissions/chunk',
  'submissions/commit',
  'submissions/status',
  'decisions',
  'inbox/list',
  'inbox/fetch',
  'inbox/chunk',
  'inbox/ack',
  'review/list',
  'review/fetch',
  'review/chunk',
  'replies/list',
  'replies/fetch',
  'lease/acquire',
  'lease/renew',
  'lease/release'
] as const;
export type MailboxOperation = (typeof MAILBOX_OPERATIONS)[number];

/** The operations whose requests may carry a sealed invitation, a message's ciphertext or an attachment's chunk. */
export const LARGE_OPERATIONS: ReadonlySet<MailboxOperation> = new Set([
  'grants/register',
  'submissions',
  'submissions/chunk',
  'decisions'
]);

/**
 * The owner's wakeup socket (#4341): a WebSocket opened with a GET to `mailboxPath(mailboxId, MAILBOX_WATCH)`, the one
 * route that is not a JSON POST. Its first frame is an authenticated request for this path, `{ proof, data: { lease } }`
 * (WATCH_DATA_SCHEMA), so nothing that proves who is asking ever rides in the URL or a header. The relay holds the
 * socket while the lease it names is the current one, and sends a WakeMessage each time a message joins the owner's
 * inbox, and once as it is accepted: never what the message holds, only its sequence number, so the owner's sync lists
 * the inbox again. A nudge lost or sent twice costs nothing: the sync catches up by listing, never by counting nudges.
 */
export const MAILBOX_WATCH = 'inbox/watch';
/** Every route under a mailbox: its operations and its wakeup socket. */
export type MailboxRoute = MailboxOperation | typeof MAILBOX_WATCH;
/** How long the relay waits for a wakeup socket's first frame before it closes it. */
export const WATCH_HANDSHAKE_MS = 30_000;
/** The most wakeup sockets one mailbox holds open, answered or not. */
export const MAX_WATCH_SOCKETS = 4;
/**
 * The most a mailbox keeps attached of every state, closing ones too (a peer can leave a close unanswered): past it, a
 * new one is refused before it is accepted, and the owner's sync lists the inbox on its own time until there is room.
 */
export const MAX_ATTACHED_WATCH_SOCKETS = 4 * MAX_WATCH_SOCKETS;
/** A wakeup socket's keepalive (shared/live/keepalive.ts): the relay answers the ping without waking the mailbox. */
export const WATCH_PING = '{"type":"wake:ping"}';
export const WATCH_PONG = '{"type":"wake:pong"}';

/** A mailbox's own address (PUT creates it), one of its operations, or its wakeup socket. */
export const mailboxPath = (mailboxId: string, operation?: MailboxRoute): string =>
  `${MAILBOX_API_PATH}/mailboxes/${mailboxId}${operation ? `/${operation}` : ''}`;

/**
 * The relay's contributor mailbox origin: its own host with `w.` in front, on the same scheme and port. Throws for a
 * relay address that cannot have one (an IP address, or a host name with no dot), as roomPreviewOrigin does.
 */
export function mailboxOrigin(relayUrl: string): string {
  const relay = checkRelayUrl(relayUrl);
  if (!relay.ok) throw new Error(relay.message);
  const url = new URL(relay.url);
  if (/^\[|^\d+\.\d+\.\d+\.\d+$/.test(url.hostname))
    throw new Error('A relay on an IP address cannot serve contributor mailboxes. Use a host name, such as relay.localhost.');
  if (!url.hostname.includes('.'))
    throw new Error('A relay needs a host name with a dot, such as relay.localhost, to serve contributor mailboxes.');
  url.hostname = `w.${url.hostname}`;
  return url.origin;
}

/**
 * Where the browser writer's page for one mailbox is on the mailbox origin: `/m/<mailboxId>`. The same page answers
 * for every well-formed ID, so the address says nothing about which mailboxes exist.
 */
export const WRITER_PAGE_PREFIX = '/m/';
export const writerPagePath = (mailboxId: string): string => `${WRITER_PAGE_PREFIX}${mailboxId}`;

/** The mailbox ID a writer's page path names, or null for any other path. */
export function parseWriterPath(pathname: string): string | null {
  if (!pathname.startsWith(WRITER_PAGE_PREFIX)) return null;
  const mailboxId = pathname.slice(WRITER_PAGE_PREFIX.length);
  return fixedBytes(mailboxId, 16) ? mailboxId : null;
}

/**
 * A contributor's link, as the owner hands it to a writer: the writer's page for the mailbox on the relay's mailbox
 * origin, with the link's secret in the fragment (formatFragment), which a browser never sends to the relay.
 */
export function formatWriterLink(relayUrl: string, mailboxId: string, fragment: string): string {
  if (!fixedBytes(mailboxId, 16)) throw new Error('Not a mailbox ID.');
  if (!parseFragment(fragment)) throw new Error('Not a link secret.');
  return `${mailboxOrigin(relayUrl)}${writerPagePath(mailboxId)}#${fragment.startsWith('#') ? fragment.slice(1) : fragment}`;
}

/** The owner's two public keys: its P-256 signing key and its X25519 key, the one submissions are sealed to. */
export const OWNER_KEYS_SCHEMA = z.strictObject({ signingKey: P256_KEY_SCHEMA, encryptionKey: KEY32_SCHEMA });
export type OwnerKeys = z.infer<typeof OWNER_KEYS_SCHEMA>;

/** The mailbox ID for an owner's keys: the first 16 bytes of the SHA-256 of both, as one canonical transcript. */
export async function mailboxIdForKeys(keys: OwnerKeys): Promise<string> {
  const valid = OWNER_KEYS_SCHEMA.parse(keys);
  const hash = await sha256(transcript('mailbox-id', { signingKey: valid.signingKey, encryptionKey: valid.encryptionKey }));
  return toBase64Url(hash.subarray(0, 16));
}

/** Creating a mailbox (PUT): its ID, the owner's keys it is the hash of, and the owner's signature over all of it. */
export const MAILBOX_CREATE_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  signingKey: P256_KEY_SCHEMA,
  encryptionKey: KEY32_SCHEMA,
  signature: SIGNATURE_SCHEMA
});
export type MailboxCreate = z.infer<typeof MAILBOX_CREATE_SCHEMA>;

const createTranscript = (origin: string, c: Omit<MailboxCreate, 'signature'>) =>
  transcript('mailbox-create', {
    v: c.v,
    origin,
    mailboxId: c.mailboxId,
    signingKey: c.signingKey,
    encryptionKey: c.encryptionKey
  });

/** The request that creates the owner's mailbox on the relay at `origin` (its mailbox origin). */
export async function signMailboxCreate(origin: string, owner: SigningKeyPair, encryptionKey: string): Promise<MailboxCreate> {
  const keys = OWNER_KEYS_SCHEMA.parse({ signingKey: owner.publicKey, encryptionKey });
  const unsigned: Omit<MailboxCreate, 'signature'> = { v: EDITORIAL_VERSION, mailboxId: await mailboxIdForKeys(keys), ...keys };
  return MAILBOX_CREATE_SCHEMA.parse({ ...unsigned, signature: await signBytes(owner.privateKey, createTranscript(origin, unsigned)) });
}

/** The creation, when it is well formed, its ID is its keys' and the signing key signed it for `origin`; otherwise null. */
export async function verifyMailboxCreate(origin: string, body: unknown): Promise<MailboxCreate | null> {
  const parsed = MAILBOX_CREATE_SCHEMA.safeParse(body);
  if (!parsed.success) return null;
  const c = parsed.data;
  if ((await mailboxIdForKeys({ signingKey: c.signingKey, encryptionKey: c.encryptionKey })) !== c.mailboxId) return null;
  return (await verifySignature(c.signingKey, createTranscript(origin, c), c.signature)) ? c : null;
}

/**
 * The digest that names one request: the mailbox origin it is sent to, the operation's path and its data as canonical
 * JSON. The client works it out before asking for a challenge, and the relay again from what arrives.
 */
export function requestDigest(origin: string, path: string, data: unknown): Promise<string> {
  return digest64(transcript('mailbox-request', { v: EDITORIAL_VERSION, origin, path, data }));
}

/** The owner proving itself for one request: the relay's challenge for it, signed with the owner's P-256 key. */
export const OWNER_CHALLENGE_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  /** SHA-256 of the owner's raw P-256 public key. */
  signingKeyId: DIGEST_SCHEMA,
  nonce: NONCE_SCHEMA,
  expiresAt: TIME_SCHEMA,
  requestDigest: DIGEST_SCHEMA
});
export type OwnerChallenge = z.infer<typeof OWNER_CHALLENGE_SCHEMA>;

/** The owner's answer to a relay's challenge. */
export async function signOwnerChallenge(owner: SigningKeyPair, challenge: OwnerChallenge): Promise<string> {
  const valid = OWNER_CHALLENGE_SCHEMA.parse(challenge);
  if (valid.signingKeyId !== (await signingKeyId(owner.publicKey))) throw new Error('The challenge names another owner key.');
  return signBytes(owner.privateKey, transcript('owner-challenge', valid));
}

/** Whether `signature` is the owner's key `signingKey` answering exactly this challenge. Never throws. */
export async function verifyOwnerChallenge(signingKey: string, challenge: unknown, signature: string): Promise<boolean> {
  const parsed = OWNER_CHALLENGE_SCHEMA.safeParse(challenge);
  if (!parsed.success) return false;
  try {
    if (parsed.data.signingKeyId !== (await signingKeyId(signingKey))) return false;
  } catch {
    return false;
  }
  return verifySignature(signingKey, transcript('owner-challenge', parsed.data), signature);
}

/** Who asks for a challenge: the owner, or a grant's bound device. */
export const PRINCIPAL_SCHEMA = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner') }),
  z.strictObject({ kind: z.literal('device'), grantId: ID_SCHEMA, generation: GENERATION_SCHEMA, deviceKeyId: DIGEST_SCHEMA })
]);
export type Principal = z.infer<typeof PRINCIPAL_SCHEMA>;

/**
 * `challenges`: a fresh challenge for one request the principal is about to make, asked for with the principal's own
 * key (signChallengeRequest), so only the owner can take the owner's challenges and only a bound device its grant's:
 * no one else who knows the mailbox's ID can use up the few a principal may hold open. It needs no clock of its own.
 * `requestId` is new for each attempt at the request: the same signed request sent again (its answer was lost, or it
 * was replayed) is answered with the challenge it was first given for as long as that challenge lasts, so a replay
 * holds no more, while a second attempt at the same request gets a challenge of its own and never races the first.
 */
export const CHALLENGE_REQUEST_SCHEMA = z.strictObject({
  principal: PRINCIPAL_SCHEMA,
  requestDigest: DIGEST_SCHEMA,
  requestId: ID_SCHEMA,
  signature: SIGNATURE_SCHEMA
});
export type ChallengeRequest = z.infer<typeof CHALLENGE_REQUEST_SCHEMA>;

const challengeRequestTranscript = (origin: string, mailboxId: string, principal: Principal, digest: string, requestId: string) =>
  transcript('challenge-request', { v: EDITORIAL_VERSION, origin, mailboxId, principal, requestDigest: digest, requestId });

/**
 * Ask for a challenge for one attempt at a request: signed by the owner's key, or by the bound device's for a device
 * principal. A retransmission sends the same signed request again; a new attempt signs a new one.
 */
export async function signChallengeRequest(
  origin: string,
  mailboxId: string,
  key: SigningKeyPair,
  principal: Principal,
  digest: string,
  requestId: string = newId()
): Promise<ChallengeRequest> {
  const valid = PRINCIPAL_SCHEMA.parse(principal);
  if (valid.kind === 'device' && valid.deviceKeyId !== (await signingKeyId(key.publicKey)))
    throw new Error('The principal names another device.');
  return {
    principal: valid,
    requestDigest: digest,
    requestId,
    signature: await signBytes(key.privateKey, challengeRequestTranscript(origin, mailboxId, valid, digest, requestId))
  };
}

/** Whether `request` was signed by `signingKey` for this mailbox at `origin`. Never throws. */
export async function verifyChallengeRequest(origin: string, mailboxId: string, signingKey: string, request: unknown): Promise<boolean> {
  const parsed = CHALLENGE_REQUEST_SCHEMA.safeParse(request);
  if (!parsed.success) return false;
  const { principal, requestDigest: digest, requestId, signature } = parsed.data;
  try {
    if (principal.kind === 'device' && principal.deviceKeyId !== (await signingKeyId(signingKey))) return false;
  } catch {
    return false;
  }
  return verifySignature(signingKey, challengeRequestTranscript(origin, mailboxId, principal, digest, requestId), signature);
}
export const CHALLENGE_RESPONSE_SCHEMA = z.union([
  z.strictObject({ kind: z.literal('owner'), challenge: OWNER_CHALLENGE_SCHEMA }),
  z.strictObject({ kind: z.literal('device'), challenge: DEVICE_CHALLENGE_SCHEMA })
]);
export type ChallengeResponse = z.infer<typeof CHALLENGE_RESPONSE_SCHEMA>;

/** An answered challenge, as an authenticated request carries it. */
export const PROOF_SCHEMA = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner'), challenge: OWNER_CHALLENGE_SCHEMA, signature: SIGNATURE_SCHEMA }),
  z.strictObject({ kind: z.literal('device'), challenge: DEVICE_CHALLENGE_SCHEMA, signature: SIGNATURE_SCHEMA })
]);
export type Proof = z.infer<typeof PROOF_SCHEMA>;

/** An authenticated request: the proof and the operation's data, which the proof's challenge names by digest. */
export const authenticated = <T extends z.ZodType>(data: T) => z.strictObject({ proof: PROOF_SCHEMA, data });

/** One sealed chunk of a stream, canonical base64url: at least one byte and its tag, at most a whole chunk and its tag. */
export const FRAME_SCHEMA = z
  .string()
  .min(b64Length(1 + GCM_TAG_BYTES))
  .max(b64Length(CHUNK_BYTES + GCM_TAG_BYTES))
  .refine((s) => fromBase64Url(s) !== null, 'Not canonical base64url.');
/** A message's structured body as its chunks. */
export const BODY_FRAMES_SCHEMA = z.array(FRAME_SCHEMA).min(1).max(chunksFor(MAX_STRUCTURED_BYTES));

// --- Each operation's data ---------------------------------------------------------------------------------------

/** `grants/register` (owner): a new grant, or a grant reissued under a later generation, with its sealed invitation. */
export const REGISTER_DATA_SCHEMA = z.strictObject({ registration: GRANT_REGISTRATION_SCHEMA, sealed: SEALED_INVITE_SCHEMA });
/** `grants/revoke` (owner): end a grant's current generation now. */
export const REVOKE_DATA_SCHEMA = z.strictObject({ grantId: ID_SCHEMA, generation: GENERATION_SCHEMA });
/**
 * `grants/status` (owner, #4344): how the mailbox holds these grants now (GRANT_STATUS_SCHEMA), so the owner sees a
 * link claimed before any work comes from it. Each grant once.
 */
export const GRANT_STATUS_DATA_SCHEMA = z.strictObject({
  grantIds: z
    .array(ID_SCHEMA)
    .min(1)
    .max(MAX_GRANTS)
    .refine((ids) => new Set(ids).size === ids.length, 'A grant is named twice.')
});
/** `invites/open` and `invites/challenge` (anyone holding the link): the lookup ID its secret yields. */
export const LOOKUP_DATA_SCHEMA = z.strictObject({ lookupId: DIGEST_SCHEMA });
/** `invites/claim`: the device's claim, signed with the link's key and its own. */
export const CLAIM_DATA_SCHEMA = SIGNED_DEVICE_CLAIM_SCHEMA;
/**
 * `submissions` (a grant's device): a sealed submission's envelope and body. One with no attachments is queued for the
 * owner at once; one with attachments opens an upload for their chunks (UPLOAD_STATUS_SCHEMA).
 */
export const SUBMISSION_DATA_SCHEMA = z.strictObject({ envelope: SUBMISSION_ENVELOPE_SCHEMA, body: BODY_FRAMES_SCHEMA });
/** An attachment's chunk by its place: the attachment's ID in the envelope and the chunk's index within it. */
const CHUNK_PLACE = {
  attachmentId: ID_SCHEMA,
  index: z
    .number()
    .int()
    .min(0)
    .max(MAX_ATTACHMENT_CHUNKS - 1)
};
/**
 * `submissions/chunk` (the uploading device): one sealed chunk of one attachment of an open upload, named by the
 * upload's ID as well as the submission's, so a request delayed past its upload's end never lands in a later one.
 */
export const CHUNK_UPLOAD_DATA_SCHEMA = z.strictObject({
  submissionId: ID_SCHEMA,
  uploadId: ID_SCHEMA,
  ...CHUNK_PLACE,
  frame: FRAME_SCHEMA
});
/** `submissions/commit` (the uploading device): check every chunk of the upload and queue its submission for the owner. */
export const COMMIT_DATA_SCHEMA = z.strictObject({ submissionId: ID_SCHEMA, uploadId: ID_SCHEMA });
/** The most submissions one `submissions/status` asks after. */
export const MAX_STATUS_ITEMS = 32;
/**
 * `submissions/status` (a grant's device): where each of the submissions it sent is now, by ID: what the browser writer
 * shows its writer (queued, or collected by the owner's Builder). Only submissions sent under the asking grant and
 * generation are answered; any other ID is unknown, as is one whose upload is still open.
 */
export const STATUS_DATA_SCHEMA = z.strictObject({
  submissionIds: z
    .array(ID_SCHEMA)
    .min(1)
    .max(MAX_STATUS_ITEMS)
    .refine((ids) => new Set(ids).size === ids.length, 'A submission is asked after twice.')
});
/** `decisions` (the owner, or an Editor's device): a sealed review decision. */
export const DECISION_DATA_SCHEMA = z.strictObject({ envelope: DECISION_ENVELOPE_SCHEMA, body: BODY_FRAMES_SCHEMA });
/** Every listing: the items after sequence number `after`, oldest first. */
export const LIST_DATA_SCHEMA = z.strictObject({
  after: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  limit: z.number().int().min(1).max(MAX_PAGE_ITEMS).optional()
});
/** Every fetch: one item by its sequence number. */
export const FETCH_DATA_SCHEMA = z.strictObject({ seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
/** `inbox/chunk` (owner) and `review/chunk` (a named Editor): one chunk of one attachment of a submission it may read. */
export const CHUNK_FETCH_DATA_SCHEMA = z.strictObject({ seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), ...CHUNK_PLACE });

/**
 * The owner's consumer lease: who holds it (an ID each running consumer makes for itself) and its fencing generation,
 * one more each time the lease is taken or renewed, so a token from before the latest renewal is never current.
 */
export const LEASE_SCHEMA = z.strictObject({
  holderId: ID_SCHEMA,
  generation: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)
});
export type Lease = z.infer<typeof LEASE_SCHEMA>;
export const LEASE_ACQUIRE_DATA_SCHEMA = z.strictObject({ holderId: ID_SCHEMA });
export const LEASE_DATA_SCHEMA = z.strictObject({ lease: LEASE_SCHEMA });
export const LEASE_RESPONSE_SCHEMA = z.strictObject({ lease: LEASE_SCHEMA, expiresAt: TIME_SCHEMA });

/** The wakeup socket's first frame (MAILBOX_WATCH): the owner, holding the lease, asks to be told of new messages. */
export const WATCH_DATA_SCHEMA = LEASE_DATA_SCHEMA;
/**
 * What the wakeup socket sends: the newest sequence number in the owner's inbox (0 for none), each time one arrives and
 * once as the socket is accepted.
 */
export const WAKE_MESSAGE_SCHEMA = z.strictObject({ seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER) });
export type WakeMessage = z.infer<typeof WAKE_MESSAGE_SCHEMA>;
/** The close codes a wakeup socket ends with, besides the WebSocket's own: refused, superseded or lapsed. */
export const WATCH_CLOSE = { refused: 4401, stale: 4409, replaced: 4410, timeout: 4408, busy: 4429 } as const;

/** `inbox/ack` (owner, holding the lease): the owner has kept a message, so the mailbox may let its ciphertext go. */
export const ACK_DATA_SCHEMA = z.strictObject({
  lease: LEASE_SCHEMA,
  seq: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  messageId: ID_SCHEMA,
  digest: DIGEST_SCHEMA
});

// --- Answers -------------------------------------------------------------------------------------------------------

export const MESSAGE_KINDS = ['submission', 'decision'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];

/** The mailbox's record of a message it accepted. A retry of the same message is answered with the same receipt. */
export const RECEIPT_SCHEMA = z.strictObject({
  kind: z.enum(MESSAGE_KINDS),
  messageId: ID_SCHEMA,
  digest: DIGEST_SCHEMA,
  seq: z.number().int().min(1),
  acceptedAt: TIME_SCHEMA,
  /** When the mailbox lets its ciphertext go, whether or not it was collected. */
  expiresAt: TIME_SCHEMA
});
export type Receipt = z.infer<typeof RECEIPT_SCHEMA>;

/**
 * Where one submission is, answering `submissions/status`: queued for the owner (its receipt); received, once the
 * owner's Builder collected and acknowledged it (when, as the mailbox recorded it); expired, when its ciphertext went
 * after its 30 days without the owner collecting it; or unknown: never sent under this grant, still uploading, or so long
 * ago that the mailbox has forgotten it.
 */
export const SUBMISSION_STATUS_SCHEMA = z.union([
  z.strictObject({ submissionId: ID_SCHEMA, state: z.literal('unknown') }),
  z.strictObject({ submissionId: ID_SCHEMA, state: z.literal('queued'), receipt: RECEIPT_SCHEMA }),
  z.strictObject({ submissionId: ID_SCHEMA, state: z.literal('expired'), receipt: RECEIPT_SCHEMA }),
  z.strictObject({ submissionId: ID_SCHEMA, state: z.literal('received'), receipt: RECEIPT_SCHEMA, receivedAt: TIME_SCHEMA })
]);
export type SubmissionStatus = z.infer<typeof SUBMISSION_STATUS_SCHEMA>;
/** Every submission asked after, in the order asked. */
export const STATUS_RESPONSE_SCHEMA = z.strictObject({ items: z.array(SUBMISSION_STATUS_SCHEMA).max(MAX_STATUS_ITEMS) });

/**
 * An open upload, answering `submissions` (202) and each `submissions/chunk`: its ID, when it lapses, and the chunks
 * the mailbox has yet to receive, by attachment, each attachment's indices in order. None missing means it may be
 * committed. Sending `submissions` again with the same envelope answers it as it stands, so a writer resuming after a
 * lost connection learns what is left to send.
 */
export const UPLOAD_STATUS_SCHEMA = z.strictObject({
  submissionId: ID_SCHEMA,
  uploadId: ID_SCHEMA,
  expiresAt: TIME_SCHEMA,
  missing: z
    .array(z.strictObject({ attachmentId: ID_SCHEMA, indices: z.array(CHUNK_PLACE.index).min(1).max(MAX_ATTACHMENT_CHUNKS) }))
    .max(MAX_ATTACHMENTS)
});
export type UploadStatus = z.infer<typeof UPLOAD_STATUS_SCHEMA>;

/** One fetched chunk of an attachment. */
export const CHUNK_RESPONSE_SCHEMA = z.strictObject({ frame: FRAME_SCHEMA });

/** A page of a listing; `next` is the `after` to ask for the page that follows. */
export const PAGE_SCHEMA = z.strictObject({ items: z.array(RECEIPT_SCHEMA), next: z.number().int().min(0) });
export type Page = z.infer<typeof PAGE_SCHEMA>;

/**
 * A grant's proof of itself as the owner registered it and its link claimed it, for whoever reads a message it signed
 * to check its device (bootstrap.ts, verifyGrantDevice) without taking the relay's word for it.
 */
export const SIGNER_PROOF_SCHEMA = z.strictObject({ registration: GRANT_REGISTRATION_SCHEMA, claim: SIGNED_DEVICE_CLAIM_SCHEMA });
export type SignerProof = z.infer<typeof SIGNER_PROOF_SCHEMA>;

/**
 * A writer's own copy of a sealed submission, as the browser writer downloads it: the signed envelope and every
 * encrypted frame, with the writer's grant proof, for the owner's Builder to check and open as it would the message
 * fetched from the mailbox, should the mailbox let it go before the owner collected it. It opens only for the
 * submission's recipients, and holds no key and nothing of the draft in the clear.
 */
export const SUBMISSION_PACKAGE_FORMAT = 'siteorigin-editorial-submission';
export const SUBMISSION_PACKAGE_SCHEMA = z.strictObject({
  format: z.literal(SUBMISSION_PACKAGE_FORMAT),
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  envelope: SUBMISSION_ENVELOPE_SCHEMA,
  body: BODY_FRAMES_SCHEMA,
  attachments: z.array(z.array(FRAME_SCHEMA).min(1).max(MAX_ATTACHMENT_CHUNKS)).max(MAX_ATTACHMENTS),
  signer: SIGNER_PROOF_SCHEMA
});
export type SubmissionPackage = z.infer<typeof SUBMISSION_PACKAGE_SCHEMA>;

/** One fetched message: its receipt, its envelope and body, and its signer's proof (null when the owner signed it). */
export const MESSAGE_SCHEMA = z.strictObject({
  receipt: RECEIPT_SCHEMA,
  envelope: z.union([SUBMISSION_ENVELOPE_SCHEMA, DECISION_ENVELOPE_SCHEMA]),
  body: BODY_FRAMES_SCHEMA,
  signer: SIGNER_PROOF_SCHEMA.nullable()
});
export type MailboxMessage = z.infer<typeof MESSAGE_SCHEMA>;

export const GRANT_STATES = ['unclaimed', 'claimed', 'revoked', 'expired'] as const;
export type GrantState = (typeof GRANT_STATES)[number];
/** A grant as the mailbox holds it now, answering a registration or a revocation. */
export const GRANT_STATUS_SCHEMA = z.strictObject({
  grantId: ID_SCHEMA,
  generation: GENERATION_SCHEMA,
  state: z.enum(GRANT_STATES),
  expiresAt: TIME_SCHEMA
});
export type GrantStatus = z.infer<typeof GRANT_STATUS_SCHEMA>;
/**
 * A grant as `grants/status` tells its owner: as it stands, and how many messages from its current generation the owner
 * has not taken yet (a reissue waits for none, as the owner's intake refuses a generation it replaced).
 */
export const GRANT_STANDING_SCHEMA = z.strictObject({ ...GRANT_STATUS_SCHEMA.shape, waiting: z.number().int().min(0) });
export type GrantStanding = z.infer<typeof GRANT_STANDING_SCHEMA>;
/** What `grants/status` answers: each grant named that the mailbox holds, as it holds it; one it never saw is left out. */
export const GRANT_STATUSES_SCHEMA = z.strictObject({ grants: z.array(GRANT_STANDING_SCHEMA).max(MAX_GRANTS) });

/** What `invites/open` answers while the link is unclaimed: the owner's registration of its grant and the sealed invitation. */
export const INVITE_RESPONSE_SCHEMA = z.strictObject({ registration: GRANT_REGISTRATION_SCHEMA, sealed: SEALED_INVITE_SCHEMA });

/** What `invites/challenge` answers: everything of the claim but the device's key, which the device adds and signs. */
export const CLAIM_CHALLENGE_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  grantId: ID_SCHEMA,
  generation: GENERATION_SCHEMA,
  lookupId: DIGEST_SCHEMA,
  inviteDigest: DIGEST_SCHEMA,
  nonce: NONCE_SCHEMA,
  challengeExpiresAt: TIME_SCHEMA
});
export type ClaimChallenge = z.infer<typeof CLAIM_CHALLENGE_SCHEMA>;

/** What a claim answers, the first time and on every retry by the device it bound. */
export const CLAIM_RESPONSE_SCHEMA = z.strictObject({
  grantId: ID_SCHEMA,
  generation: GENERATION_SCHEMA,
  deviceKeyId: DIGEST_SCHEMA,
  claimedAt: TIME_SCHEMA,
  expiresAt: TIME_SCHEMA
});
export type ClaimResponse = z.infer<typeof CLAIM_RESPONSE_SCHEMA>;

/** Every refusal: a stable code a client branches on, never the words. */
export const MAILBOX_ERRORS = [
  'bad_request',
  'not_found',
  'method_not_allowed',
  'unsupported_media_type',
  'too_large',
  'forbidden_origin',
  'mailbox_unavailable',
  'no_mailbox',
  'mailbox_exists',
  'unauthenticated',
  'challenges_full',
  'grant_unavailable',
  'generation',
  'claimed',
  'conflict',
  'invalid_message',
  'attachments_unsupported',
  'attachments_not_allowed',
  'upload_incomplete',
  'upload_busy',
  'storage_unavailable',
  'quota_exceeded',
  'rate_limited',
  'lease_held',
  'stale_lease',
  'not_pending'
] as const;
export type MailboxError = (typeof MAILBOX_ERRORS)[number];
/** Which ceiling a refusal passed: one of the mailbox's quotas, or the grant's or the mailbox's hourly allowance. */
/** What a 429 or quota refusal ran into; `address` is new mailboxes from one client address (the relay's guardrail). */
export const MAILBOX_LIMITS = ['ciphertext', 'submissions', 'grants', 'grant', 'mailbox', 'address'] as const;
export type MailboxLimit = (typeof MAILBOX_LIMITS)[number];
export const ERROR_RESPONSE_SCHEMA = z.strictObject({ error: z.enum(MAILBOX_ERRORS), limit: z.enum(MAILBOX_LIMITS).optional() });
export type ErrorResponse = z.infer<typeof ERROR_RESPONSE_SCHEMA>;
