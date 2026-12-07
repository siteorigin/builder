import { z } from 'zod';
import { b64Length, fixedBytes, fromBase64Url, ID_BYTES } from './bytes';
import { descriptorConsistent } from './frames';
import {
  EDITORIAL_VERSION,
  GCM_TAG_BYTES,
  GRANT_ROLES,
  MAX_ASSIGNMENTS_PER_GRANT,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_TOTAL_BYTES,
  MAX_ATTACHMENTS,
  MAX_GRANTS,
  MAX_MAILBOX_CIPHERTEXT_BYTES,
  MAX_PENDING_SUBMISSIONS,
  MAX_REVIEWERS_PER_ASSIGNMENT,
  MAX_STRUCTURED_BYTES
} from './limits';
import { isSigningPublicKey, P256_PUBLIC_KEY_BYTES, SIGNATURE_BYTES } from './signatures';

/**
 * What the relay's mailbox sees of the editorial protocol, as strict schemas: opaque IDs, roles, times, public keys,
 * sizes, digests and signatures, and nothing a writer wrote or an owner asked for. Every object refuses a member it
 * does not name, and every binary value has the one canonical spelling of its exact length.
 */

/** Canonical base64url of exactly `bytes` bytes. */
const b64 = (bytes: number) =>
  z
    .string()
    .length(b64Length(bytes))
    .refine((s) => fixedBytes(s, bytes) !== null, 'Not canonical base64url of the expected length.');

/** An opaque protocol ID: 16 random bytes as 22 characters of base64url. */
export const ID_SCHEMA = b64(ID_BYTES);
/** A SHA-256 digest or key ID, base64url. */
export const DIGEST_SCHEMA = b64(32);
/** A raw X25519 or Ed25519 public key, base64url. */
export const KEY32_SCHEMA = b64(32);
/** A raw uncompressed P-256 public key, base64url. */
export const P256_KEY_SCHEMA = b64(P256_PUBLIC_KEY_BYTES).refine(isSigningPublicKey, 'Not an uncompressed P-256 point.');
export const SIGNATURE_SCHEMA = b64(SIGNATURE_BYTES);
/** A relay's challenge nonce: 32 random bytes. */
export const NONCE_SCHEMA = b64(32);
/** A grant's generation: 1 when first issued, one more each time the owner reissues or revokes it. */
export const GENERATION_SCHEMA = z
  .number()
  .int()
  .min(1)
  .max(2 ** 31 - 1);
/** A time in Unix milliseconds. */
export const TIME_SCHEMA = z.number().int().min(0).max(8.64e15);
export const VERSION_SCHEMA = z.literal(EDITORIAL_VERSION);

const unique = <T>(values: readonly T[]) => new Set(values).size === values.length;

/** A grant as a key holder: what a submission's key is sealed to, beside the owner. */
export const GRANT_RECIPIENT_SCHEMA = z.strictObject({
  kind: z.literal('grant'),
  grantId: ID_SCHEMA,
  generation: GENERATION_SCHEMA,
  /** SHA-256 of the grant's raw X25519 public key. */
  keyId: DIGEST_SCHEMA
});
export type GrantRecipient = z.infer<typeof GRANT_RECIPIENT_SCHEMA>;
/** Who a sealed key is for: the owner, or a grant's holder. */
export const RECIPIENT_SCHEMA = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner'), keyId: DIGEST_SCHEMA }),
  GRANT_RECIPIENT_SCHEMA
]);
export type Recipient = z.infer<typeof RECIPIENT_SCHEMA>;

/**
 * One brief a grant may answer, as the relay knows it: an opaque ID, and exactly which Editor grants the owner named
 * to review its submissions. A submission sealed to any other set of recipients is refused, so a writer can never pick
 * its own reviewer.
 */
export const ASSIGNMENT_SCOPE_SCHEMA = z
  .strictObject({
    assignmentId: ID_SCHEMA,
    reviewers: z.array(GRANT_RECIPIENT_SCHEMA).max(MAX_REVIEWERS_PER_ASSIGNMENT)
  })
  .refine((a) => unique(a.reviewers.map((r) => r.grantId)) && unique(a.reviewers.map((r) => r.keyId)), 'A reviewer is named twice.');
export type AssignmentScope = z.infer<typeof ASSIGNMENT_SCOPE_SCHEMA>;

/**
 * A grant as the relay knows it: whose it is by opaque ID only, its generation, its role, when it lapses and the
 * briefs it may answer. It never names the public author it may credit (`authorId` is the owner's and the writer's
 * alone), nor what any brief asks for.
 */
export const GRANT_SCOPE_SCHEMA = z
  .strictObject({
    grantId: ID_SCHEMA,
    generation: GENERATION_SCHEMA,
    role: z.enum(GRANT_ROLES),
    /** SHA-256 of the grant's own raw X25519 public key: what reviews it makes and decisions about its work are sealed to. */
    keyId: DIGEST_SCHEMA,
    expiresAt: TIME_SCHEMA,
    /**
     * Whether its submissions may carry pictures the writer attaches (#4344). Signed, so the relay refuses an upload
     * the owner never allowed before it takes any room, and the owner's intake refuses one all the same. Library
     * pictures a brief shows are not attachments: a writer without this keeps them, and never adds others.
     */
    allowAttachments: z.boolean(),
    assignments: z.array(ASSIGNMENT_SCOPE_SCHEMA).max(MAX_ASSIGNMENTS_PER_GRANT)
  })
  .refine((g) => unique(g.assignments.map((a) => a.assignmentId)), 'An assignment is named twice.')
  .refine(
    (g) => g.assignments.every((a) => a.reviewers.every((r) => r.grantId !== g.grantId)),
    'A grant never reviews its own submissions.'
  );
export type GrantScope = z.infer<typeof GRANT_SCOPE_SCHEMA>;

/**
 * What the owner registers with the mailbox for a new link: the ID the link's secret looks it up by, the Ed25519 key
 * that verifies a claim made with that secret (never the secret), and the grant's scope. The sealed invitation goes
 * with it, bound to every field of this header.
 */
export const INVITE_HEADER_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  lookupId: DIGEST_SCHEMA,
  claimVerifier: KEY32_SCHEMA,
  grant: GRANT_SCOPE_SCHEMA
});
export type InviteHeader = z.infer<typeof INVITE_HEADER_SCHEMA>;

/** An invitation sealed under its link's key: AES-256-GCM, a random 12-byte IV, the ciphertext with its tag. */
export const SEALED_INVITE_SCHEMA = z.strictObject({
  iv: b64(12),
  ciphertext: z
    .string()
    .min(b64Length(GCM_TAG_BYTES + 1))
    .max(b64Length(MAX_STRUCTURED_BYTES + GCM_TAG_BYTES))
    .refine((s) => fromBase64Url(s) !== null, 'Not canonical base64url.')
});
export type SealedInvite = z.infer<typeof SEALED_INVITE_SCHEMA>;

/**
 * The owner's word for one grant, which any other party checks against the owner's signing key: the header its link
 * was registered with, the digest of its sealed invitation, and the grant's X25519 public key (the one its scope's
 * `keyId` names). An Editor learns a writer's grant from it, and with the writer's claim the writer's device; a writer
 * learns an Editor's the same way. The relay keeps and serves it, but cannot make or change one.
 */
export const GRANT_REGISTRATION_SCHEMA = z.strictObject({
  header: INVITE_HEADER_SCHEMA,
  inviteDigest: DIGEST_SCHEMA,
  encryptionKey: KEY32_SCHEMA,
  signature: SIGNATURE_SCHEMA
});
export type GrantRegistration = z.infer<typeof GRANT_REGISTRATION_SCHEMA>;

/**
 * A writer's device claiming its grant: the relay's challenge, the grant and generation it claims, which invitation it
 * opened (by digest), and the P-256 key the device will sign with from then on. Signed twice: with the Ed25519 key the
 * link's secret yields, and with the device's own key.
 */
export const DEVICE_CLAIM_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  grantId: ID_SCHEMA,
  generation: GENERATION_SCHEMA,
  lookupId: DIGEST_SCHEMA,
  inviteDigest: DIGEST_SCHEMA,
  nonce: NONCE_SCHEMA,
  challengeExpiresAt: TIME_SCHEMA,
  deviceKey: P256_KEY_SCHEMA
});
export type DeviceClaim = z.infer<typeof DEVICE_CLAIM_SCHEMA>;
export const SIGNED_DEVICE_CLAIM_SCHEMA = z.strictObject({
  claim: DEVICE_CLAIM_SCHEMA,
  bootstrapSignature: SIGNATURE_SCHEMA,
  deviceSignature: SIGNATURE_SCHEMA
});
export type SignedDeviceClaim = z.infer<typeof SIGNED_DEVICE_CLAIM_SCHEMA>;

/**
 * A claimed device proving it is still the one bound to its grant: the relay's fresh challenge, signed by the device.
 * It names the one request it authorizes, by the digest of its origin, path and data (mailbox.ts, requestDigest), so a
 * signed answer can never be spent on any other operation.
 */
export const DEVICE_CHALLENGE_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  mailboxId: ID_SCHEMA,
  grantId: ID_SCHEMA,
  generation: GENERATION_SCHEMA,
  deviceKeyId: DIGEST_SCHEMA,
  nonce: NONCE_SCHEMA,
  expiresAt: TIME_SCHEMA,
  requestDigest: DIGEST_SCHEMA
});
export type DeviceChallenge = z.infer<typeof DEVICE_CHALLENGE_SCHEMA>;

const descriptorShape = {
  plainBytes: z.number().int().min(1).max(MAX_ATTACHMENT_BYTES),
  totalChunks: z.number().int().min(1),
  cipherBytes: z.number().int().min(1),
  cipherDigest: DIGEST_SCHEMA
};
/** A message's structured body: one stream of at most MAX_STRUCTURED_BYTES. */
export const BODY_DESCRIPTOR_SCHEMA = z
  .strictObject(descriptorShape)
  .refine((d) => d.plainBytes <= MAX_STRUCTURED_BYTES && descriptorConsistent(d), 'The body’s sizes do not agree.');
/** One attached picture's stream. Its file name and kind are sealed in the body, never here. */
export const ATTACHMENT_DESCRIPTOR_SCHEMA = z
  .strictObject({ attachmentId: ID_SCHEMA, ...descriptorShape })
  .refine((d) => descriptorConsistent(d), 'The attachment’s sizes do not agree.');
export type AttachmentDescriptor = z.infer<typeof ATTACHMENT_DESCRIPTOR_SCHEMA>;

/** The content key sealed to one recipient with HPKE: `enc`, and the 32-byte key's ciphertext with its tag. */
export const WRAP_SCHEMA = z.strictObject({ recipient: RECIPIENT_SCHEMA, enc: KEY32_SCHEMA, key: b64(32 + GCM_TAG_BYTES) });
export type Wrap = z.infer<typeof WRAP_SCHEMA>;

/** What a submission's signature, its streams and its sealed keys are all bound to. */
export const SUBMISSION_CONTEXT_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  kind: z.literal('submission'),
  mailboxId: ID_SCHEMA,
  grantId: ID_SCHEMA,
  generation: GENERATION_SCHEMA,
  /** SHA-256 of the signing device's raw P-256 public key. */
  deviceKeyId: DIGEST_SCHEMA,
  submissionId: ID_SCHEMA,
  assignmentId: ID_SCHEMA,
  /** The brief's base digest: what the writer started from (briefs.ts). */
  baseDigest: DIGEST_SCHEMA,
  createdAt: TIME_SCHEMA
});
export type SubmissionContext = z.infer<typeof SUBMISSION_CONTEXT_SCHEMA>;

/** Who signed a decision: the owner, by its signing key's ID, or an Editor grant's bound device. */
export const DECISION_SIGNER_SCHEMA = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('owner'), keyId: DIGEST_SCHEMA }),
  z.strictObject({ kind: z.literal('grant'), grantId: ID_SCHEMA, generation: GENERATION_SCHEMA, deviceKeyId: DIGEST_SCHEMA })
]);
export type DecisionSigner = z.infer<typeof DECISION_SIGNER_SCHEMA>;

/** What a review decision is bound to: its signer, and the exact submission it decides, by ID and envelope digest. */
export const DECISION_CONTEXT_SCHEMA = z.strictObject({
  v: VERSION_SCHEMA,
  kind: z.literal('decision'),
  mailboxId: ID_SCHEMA,
  signer: DECISION_SIGNER_SCHEMA,
  decisionId: ID_SCHEMA,
  subject: z.strictObject({ submissionId: ID_SCHEMA, envelopeDigest: DIGEST_SCHEMA }),
  createdAt: TIME_SCHEMA
});
export type DecisionContext = z.infer<typeof DECISION_CONTEXT_SCHEMA>;

/** Wraps in their one order, by recipient key ID, each key ID once, with exactly one for the owner. */
const wrapsCanonical = (wraps: readonly Wrap[]) =>
  wraps.filter((w) => w.recipient.kind === 'owner').length === 1 &&
  wraps.every((w, i) => i === 0 || wraps[i - 1].recipient.keyId < w.recipient.keyId);

/**
 * A sealed submission's envelope: its context, its body's and attachments' descriptors (in the writer's order), the
 * content key sealed to each recipient, and the writer's device's signature over all of it (envelope.ts).
 */
export const SUBMISSION_ENVELOPE_SCHEMA = z
  .strictObject({
    context: SUBMISSION_CONTEXT_SCHEMA,
    body: BODY_DESCRIPTOR_SCHEMA,
    attachments: z.array(ATTACHMENT_DESCRIPTOR_SCHEMA).max(MAX_ATTACHMENTS),
    wraps: z
      .array(WRAP_SCHEMA)
      .min(1)
      .max(1 + MAX_REVIEWERS_PER_ASSIGNMENT),
    signature: SIGNATURE_SCHEMA
  })
  .refine((e) => unique(e.attachments.map((a) => a.attachmentId)), 'An attachment is named twice.')
  .refine(
    (e) => e.attachments.reduce((n, a) => n + a.plainBytes, 0) <= MAX_ATTACHMENT_TOTAL_BYTES,
    'The attachments are too large together.'
  )
  .refine((e) => wrapsCanonical(e.wraps), 'The sealed keys are not in their one order with one for the owner.');
export type SubmissionEnvelope = z.infer<typeof SUBMISSION_ENVELOPE_SCHEMA>;

/** A sealed review decision's envelope: like a submission's, with no attachments. */
export const DECISION_ENVELOPE_SCHEMA = z
  .strictObject({
    context: DECISION_CONTEXT_SCHEMA,
    body: BODY_DESCRIPTOR_SCHEMA,
    wraps: z
      .array(WRAP_SCHEMA)
      .min(1)
      .max(2 + MAX_REVIEWERS_PER_ASSIGNMENT),
    signature: SIGNATURE_SCHEMA
  })
  .refine((e) => wrapsCanonical(e.wraps), 'The sealed keys are not in their one order with one for the owner.');
export type DecisionEnvelope = z.infer<typeof DECISION_ENVELOPE_SCHEMA>;

/** The ciphertext a sealed submission keeps in a mailbox: its streams and its sealed keys. */
export function submissionCipherBytes(envelope: Pick<SubmissionEnvelope, 'body' | 'attachments' | 'wraps'>): number {
  return (
    envelope.body.cipherBytes +
    envelope.attachments.reduce((n, a) => n + a.cipherBytes, 0) +
    envelope.wraps.length * (32 + 32 + GCM_TAG_BYTES)
  );
}

/** What one mailbox holds now. */
export interface MailboxUsage {
  cipherBytes: number;
  pendingSubmissions: number;
  grants: number;
}

/** Which of a mailbox's ceilings adding `add` to `usage` would pass, or null when it fits within all of them. */
export function quotaExceeded(usage: MailboxUsage, add: Partial<MailboxUsage>): 'ciphertext' | 'submissions' | 'grants' | null {
  if (usage.cipherBytes + (add.cipherBytes ?? 0) > MAX_MAILBOX_CIPHERTEXT_BYTES) return 'ciphertext';
  if (usage.pendingSubmissions + (add.pendingSubmissions ?? 0) > MAX_PENDING_SUBMISSIONS) return 'submissions';
  if (usage.grants + (add.grants ?? 0) > MAX_GRANTS) return 'grants';
  return null;
}
