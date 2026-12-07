import {
  DECISION_BODY_SCHEMA,
  INVITATION_PAYLOAD_SCHEMA,
  SUBMISSION_BODY_SCHEMA,
  submissionProblem,
  type Brief,
  type DecisionBody,
  type InvitationPayload,
  type SubmissionBody
} from './briefs';
import {
  canonicalBytes,
  canonicalJson,
  digest64,
  fromBase64Url,
  newId,
  randomBytes,
  readCanonicalJson,
  toBase64Url,
  transcript,
  type Bytes
} from './bytes';
import { checkStreamFrames, openStream, sealStream, type StreamDescriptor } from './frames';
import { exportHpkePrivateKey, generateHpkeKeyPair, openBase, sealBase, type HpkeKeyPair } from './hpke';
import { EDITORIAL_VERSION, MAX_STRUCTURED_BYTES, type AttachmentMediaType } from './limits';
import { signBytes, signingKeyId, verifySignature, type SigningKeyPair } from './signatures';
import {
  DECISION_ENVELOPE_SCHEMA,
  SUBMISSION_ENVELOPE_SCHEMA,
  type AssignmentScope,
  type AttachmentDescriptor,
  type DecisionContext,
  type DecisionEnvelope,
  type GrantScope,
  type Recipient,
  type SubmissionContext,
  type SubmissionEnvelope,
  type Wrap
} from './wire';

/**
 * Sealing and opening whole messages: a writer's submission (its draft and its pictures) and a reviewer's decision.
 * Each seal makes a fresh content key, encrypts every stream under keys derived from it (frames.ts), seals the content
 * key to each recipient with HPKE, binding the message's context, the recipient and every stream's descriptor, and
 * signs the lot with the sender's P-256 key. A caller never chooses a key, a nonce or a message ID, so an edited draft
 * sent again is always a new message under a new key, and a retry sends the sealed bytes it already has.
 */

export type Result<T> = { ok: true; value: T } | { ok: false; problem: string };
const fail = (problem: string): { ok: false; problem: string } => ({ ok: false, problem });

/** A fresh X25519 key for the owner or a grant: its private scalar and public key as base64url, and its ID. */
export async function newRecipientKey(): Promise<{ privateKey: string; publicKey: string; keyId: string }> {
  const pair = await generateHpkeKeyPair(true);
  return {
    privateKey: toBase64Url(await exportHpkePrivateKey(pair)),
    publicKey: toBase64Url(pair.publicKey),
    keyId: await digest64(pair.publicKey)
  };
}

/** An X25519 public key's ID: SHA-256 of its raw bytes, base64url. */
export function recipientKeyId(publicKey: string): Promise<string> {
  const raw = fromBase64Url(publicKey);
  if (!raw || raw.length !== 32) throw new Error('Not an X25519 public key.');
  return digest64(raw);
}

/** The kind of picture `bytes` are, by their first bytes, or null when they are none of the three a writer attaches. */
export function sniffImageType(bytes: Uint8Array): AttachmentMediaType | null {
  const at = (i: number, ...expected: number[]) => expected.every((b, j) => bytes[i + j] === b);
  if (bytes.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (bytes.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  if (bytes.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'image/webp';
  return null;
}

const wrapInfo = (context: unknown, recipient: Recipient) => transcript('wrap-info', { context, recipient });
const wrapAad = (context: unknown, recipient: Recipient, body: StreamDescriptor, attachments: readonly AttachmentDescriptor[]) =>
  transcript('wrap-aad', { context, recipient, body, attachments });

/** The one identity of a recipient, for comparing sets of them. */
const recipientKey = (r: Recipient) => canonicalJson(r);

/** A recipient and the X25519 public key its wrap is sealed to. */
export interface RecipientKey {
  recipient: Recipient;
  publicKey: string;
}

async function sealWraps(
  contentKey: Bytes,
  context: unknown,
  recipients: readonly RecipientKey[],
  body: StreamDescriptor,
  attachments: readonly AttachmentDescriptor[]
): Promise<Wrap[]> {
  const wraps: Wrap[] = [];
  for (const { recipient, publicKey } of recipients) {
    if ((await recipientKeyId(publicKey)) !== recipient.keyId) throw new Error('A recipient’s key is not the one its ID names.');
    const sealed = await sealBase(
      fromBase64Url(publicKey)!,
      wrapInfo(context, recipient),
      wrapAad(context, recipient, body, attachments),
      contentKey
    );
    wraps.push({ recipient, enc: toBase64Url(sealed.enc), key: toBase64Url(sealed.ciphertext) });
  }
  return wraps.sort((a, b) => (a.recipient.keyId < b.recipient.keyId ? -1 : 1));
}

/** The content key a reader's wrap holds, or null when it has none or it does not open. */
async function openWrap(
  wraps: readonly Wrap[],
  context: unknown,
  reader: ReaderKey,
  body: StreamDescriptor,
  attachments: readonly AttachmentDescriptor[]
): Promise<Bytes | null> {
  const wrap = wraps.find((w) => recipientKey(w.recipient) === recipientKey(reader.recipient));
  if (!wrap || (await digest64(reader.keyPair.publicKey)) !== reader.recipient.keyId) return null;
  const key = await openBase(
    fromBase64Url(wrap.enc)!,
    reader.keyPair,
    wrapInfo(context, reader.recipient),
    wrapAad(context, reader.recipient, body, attachments),
    fromBase64Url(wrap.key)!
  );
  return key && key.length === 32 ? key : null;
}

/** Who is reading a message: the recipient its wrap names, and that recipient's key pair. */
export interface ReaderKey {
  recipient: Recipient;
  keyPair: HpkeKeyPair;
}

/** A sealed submission: its signed envelope, its body's chunks and each attachment's chunks, in the envelope's order. */
export interface SealedSubmission {
  envelope: SubmissionEnvelope;
  body: Bytes[];
  attachments: Bytes[][];
}

const unsignedSubmission = (e: Omit<SubmissionEnvelope, 'signature'>) => ({
  context: e.context,
  body: e.body,
  attachments: e.attachments,
  wraps: e.wraps
});
const submissionTranscript = (e: Omit<SubmissionEnvelope, 'signature'>) => transcript('submission-envelope', unsignedSubmission(e));

/** A submission's identity for replay and for decisions: SHA-256 of what its signature covers. */
export const submissionDigest = (e: SubmissionEnvelope): Promise<string> => digest64(submissionTranscript(e));

export interface SubmissionInput {
  /** The writer's own invitation, as its link opened it. */
  invitation: InvitationPayload;
  assignmentId: string;
  /** The device key the grant was claimed with. */
  device: SigningKeyPair;
  body: SubmissionBody;
  /** Each attached picture's bytes, in the body's order. */
  attachments: ReadonlyArray<{ attachmentId: string; bytes: Uint8Array }>;
  now?: number;
}

/** Why a submission under a grant that takes no attached pictures (GrantScope.allowAttachments) is refused. */
export const NO_ATTACHMENTS = 'This link does not take attached pictures.';

/**
 * Seal a writer's submission for the owner and the reviewers the owner named for its assignment. Refuses a body that
 * does not answer the assignment's brief, or attachments that are not the body's in order, size and kind.
 */
export async function sealSubmission(input: SubmissionInput): Promise<SealedSubmission> {
  // As kept by the writer's page between visits, the invitation is checked again before anything is sealed under it.
  const invitation = INVITATION_PAYLOAD_SCHEMA.parse(input.invitation);
  const { device } = input;
  const index = invitation.assignments.findIndex((a) => a.brief.assignmentId === input.assignmentId);
  if (index < 0) throw new Error('The invitation has no such assignment.');
  const { brief, reviewers } = invitation.assignments[index];
  const body = SUBMISSION_BODY_SCHEMA.parse(input.body);
  if (body.attachments.length && !invitation.grant.scope.allowAttachments) throw new Error(NO_ATTACHMENTS);
  if (input.attachments.length !== body.attachments.length) throw new Error('The attachments are not the body’s.');
  for (const [i, a] of input.attachments.entries()) {
    const meta = body.attachments[i];
    if (a.attachmentId !== meta.attachmentId || a.bytes.length !== meta.bytes) throw new Error('The attachments are not the body’s.');
    if (sniffImageType(a.bytes) !== meta.mediaType) throw new Error('An attachment is not the kind of picture it says.');
  }
  const planned = body.attachments.map((a) => ({ attachmentId: a.attachmentId, plainBytes: a.bytes }) as AttachmentDescriptor);
  const problem = submissionProblem(brief, body, planned);
  if (problem) throw new Error(problem);
  const plain = canonicalBytes(body);
  if (plain.length > MAX_STRUCTURED_BYTES) throw new Error('The submission is too large.');

  const scope = invitation.grant.scope;
  const context: SubmissionContext = {
    v: EDITORIAL_VERSION,
    kind: 'submission',
    mailboxId: invitation.mailboxId,
    grantId: scope.grantId,
    generation: scope.generation,
    deviceKeyId: await signingKeyId(device.publicKey),
    submissionId: newId(),
    assignmentId: input.assignmentId,
    baseDigest: brief.baseDigest,
    createdAt: input.now ?? Date.now()
  };
  const contentKey = randomBytes(32);
  try {
    const sealedBody = await sealStream(contentKey, context, { kind: 'body' }, plain);
    const descriptors: AttachmentDescriptor[] = [];
    const frames: Bytes[][] = [];
    for (const a of input.attachments) {
      const s = await sealStream(contentKey, context, { kind: 'attachment', attachmentId: a.attachmentId }, a.bytes);
      descriptors.push({ attachmentId: a.attachmentId, ...s.descriptor });
      frames.push(s.frames);
    }
    const recipients: RecipientKey[] = [
      {
        recipient: { kind: 'owner', keyId: await recipientKeyId(invitation.owner.encryptionKey) },
        publicKey: invitation.owner.encryptionKey
      },
      ...(await Promise.all(
        reviewers.map(async (r) => ({
          recipient: { kind: 'grant' as const, grantId: r.grantId, generation: r.generation, keyId: await recipientKeyId(r.encryptionKey) },
          publicKey: r.encryptionKey
        }))
      ))
    ];
    const wraps = await sealWraps(contentKey, context, recipients, sealedBody.descriptor, descriptors);
    const unsigned = { context, body: sealedBody.descriptor, attachments: descriptors, wraps };
    const signature = await signBytes(device.privateKey, submissionTranscript(unsigned));
    return { envelope: SUBMISSION_ENVELOPE_SCHEMA.parse({ ...unsigned, signature }), body: sealedBody.frames, attachments: frames };
  } finally {
    contentKey.fill(0);
  }
}

/**
 * The envelope, when it is well formed and signed by `deviceKey`, the device bound to the grant it names; otherwise
 * null. What a relay checks of a submission before it stores it, beside its frames (checkSubmissionFrames), the
 * recipients (recipientsProblem) and its freshness (replay.ts).
 */
export async function verifySubmissionEnvelope(envelope: unknown, deviceKey: string): Promise<SubmissionEnvelope | null> {
  const parsed = SUBMISSION_ENVELOPE_SCHEMA.safeParse(envelope);
  if (!parsed.success) return null;
  try {
    if (parsed.data.context.deviceKeyId !== (await signingKeyId(deviceKey))) return null;
  } catch {
    return null;
  }
  return (await verifySignature(deviceKey, submissionTranscript(parsed.data), parsed.data.signature)) ? parsed.data : null;
}

/** Whether a submission's frames are exactly the ones its envelope describes, stream by stream, without any key. */
export async function checkSubmissionFrames(
  envelope: SubmissionEnvelope,
  body: readonly Uint8Array[],
  attachments: readonly (readonly Uint8Array[])[]
): Promise<boolean> {
  if (!(await checkStreamFrames(envelope.body, body)) || attachments.length !== envelope.attachments.length) return false;
  for (const [i, d] of envelope.attachments.entries()) if (!(await checkStreamFrames(d, attachments[i]))) return false;
  return true;
}

/**
 * Why a submission's sealed keys are not exactly for the owner and the reviewers the owner named for its assignment,
 * or null when they are. A writer can neither leave a named reviewer out nor add one of its own choosing.
 */
export function recipientsProblem(
  envelope: Pick<SubmissionEnvelope, 'wraps'>,
  ownerKeyId: string,
  assignment: AssignmentScope
): string | null {
  const expected = [{ kind: 'owner' as const, keyId: ownerKeyId }, ...assignment.reviewers].map(recipientKey).sort();
  const actual = envelope.wraps.map((w) => recipientKey(w.recipient)).sort();
  return canonicalJson(expected) === canonicalJson(actual)
    ? null
    : 'The submission is not sealed to exactly the recipients its assignment names.';
}

/** What a reader trusts about a submission before opening it, from its own records rather than the relay's word. */
export interface SubmissionTrust {
  mailboxId: string;
  /** The writer's grant as the reader holds it. */
  grant: GrantScope;
  /** The writer's bound device's P-256 public key. */
  deviceKey: string;
  /** The ID of the owner's X25519 key. */
  ownerKeyId: string;
  /** The brief of the assignment it answers. */
  brief: Brief;
}

export interface OpenedSubmission {
  envelope: SubmissionEnvelope;
  digest: string;
  body: SubmissionBody;
  attachments: Array<{ attachmentId: string; mediaType: AttachmentMediaType; name: string; bytes: Bytes }>;
}

/**
 * Open a sealed submission as one of its recipients: verify its signature against the writer's trusted device key, its
 * grant, generation, assignment and recipients against the reader's records, every frame of every stream, and the
 * draft against its brief. Any difference is a problem, and nothing of the draft is returned.
 */
export async function openSubmission(
  sealed: { envelope: unknown; body: readonly Uint8Array[]; attachments: readonly (readonly Uint8Array[])[] },
  trust: SubmissionTrust,
  reader: ReaderKey
): Promise<Result<OpenedSubmission>> {
  const envelope = await verifySubmissionEnvelope(sealed.envelope, trust.deviceKey);
  if (!envelope) return fail('The envelope is not one the writer’s device signed.');
  const { context } = envelope;
  if (context.mailboxId !== trust.mailboxId || context.grantId !== trust.grant.grantId)
    return fail('The submission is for another mailbox or grant.');
  if (context.generation !== trust.grant.generation) return fail('The submission was made under another generation of its grant.');
  const assignment = trust.grant.assignments.find((a) => a.assignmentId === context.assignmentId);
  if (!assignment || trust.brief.assignmentId !== context.assignmentId)
    return fail('The submission answers an assignment its grant does not hold.');
  if (context.baseDigest !== trust.brief.baseDigest) return fail('The submission starts from another base.');
  if (envelope.attachments.length && !trust.grant.allowAttachments) return fail(NO_ATTACHMENTS);
  const recipients = recipientsProblem(envelope, trust.ownerKeyId, assignment);
  if (recipients) return fail(recipients);
  if (!(await checkSubmissionFrames(envelope, sealed.body, sealed.attachments)))
    return fail('The frames are not the ones the envelope describes.');
  const contentKey = await openWrap(envelope.wraps, context, reader, envelope.body, envelope.attachments);
  if (!contentKey) return fail('No sealed key opens for this reader.');
  try {
    const plain = await openStream(contentKey, context, { kind: 'body' }, envelope.body, sealed.body);
    const body = plain && SUBMISSION_BODY_SCHEMA.safeParse(readCanonicalJson(plain, MAX_STRUCTURED_BYTES));
    if (!body || !body.success) return fail('The body does not open as a submission.');
    const problem = submissionProblem(trust.brief, body.data, envelope.attachments);
    if (problem) return fail(problem);
    const attachments: OpenedSubmission['attachments'] = [];
    for (const [i, d] of envelope.attachments.entries()) {
      const bytes = await openStream(contentKey, context, { kind: 'attachment', attachmentId: d.attachmentId }, d, sealed.attachments[i]);
      const meta = body.data.attachments[i];
      if (!bytes) return fail('An attachment does not open.');
      if (sniffImageType(bytes) !== meta.mediaType) return fail('An attachment is not the kind of picture it says.');
      attachments.push({ attachmentId: d.attachmentId, mediaType: meta.mediaType, name: meta.name, bytes });
    }
    return { ok: true, value: { envelope, digest: await submissionDigest(envelope), body: body.data, attachments } };
  } finally {
    contentKey.fill(0);
  }
}

/** A sealed decision: its signed envelope and its body's chunks. */
export interface SealedDecision {
  envelope: DecisionEnvelope;
  body: Bytes[];
}

const unsignedDecision = (e: Omit<DecisionEnvelope, 'signature'>) => ({ context: e.context, body: e.body, wraps: e.wraps });
const decisionTranscript = (e: Omit<DecisionEnvelope, 'signature'>) => transcript('decision-envelope', unsignedDecision(e));
export const decisionDigest = (e: DecisionEnvelope): Promise<string> => digest64(decisionTranscript(e));

export interface DecisionInput {
  mailboxId: string;
  /** The owner with its signing key, or an Editor grant with its bound device. */
  signer: { kind: 'owner'; key: SigningKeyPair } | { kind: 'grant'; grantId: string; generation: number; device: SigningKeyPair };
  /** The submission decided, by ID and envelope digest. */
  subject: { submissionId: string; envelopeDigest: string };
  /** The owner's X25519 public key: the owner always reads a decision. */
  ownerKey: string;
  /** The writer's grant and its X25519 public key (from the owner's registration of it), when the writer reads it too. */
  writer?: { grantId: string; generation: number; encryptionKey: string };
  body: DecisionBody;
  now?: number;
}

/** Seal a review decision about one exact submission, signed by its reviewer, for the owner and perhaps its writer. */
export async function sealDecision(input: DecisionInput): Promise<SealedDecision> {
  const body = DECISION_BODY_SCHEMA.parse(input.body);
  const recipients: RecipientKey[] = [
    { recipient: { kind: 'owner', keyId: await recipientKeyId(input.ownerKey) }, publicKey: input.ownerKey }
  ];
  if (input.writer) {
    const { grantId, generation, encryptionKey } = input.writer;
    recipients.push({
      recipient: { kind: 'grant', grantId, generation, keyId: await recipientKeyId(encryptionKey) },
      publicKey: encryptionKey
    });
  }
  const plain = canonicalBytes(body);
  if (plain.length > MAX_STRUCTURED_BYTES) throw new Error('The decision is too large.');
  const signerKey = input.signer.kind === 'owner' ? input.signer.key : input.signer.device;
  const context: DecisionContext = {
    v: EDITORIAL_VERSION,
    kind: 'decision',
    mailboxId: input.mailboxId,
    signer:
      input.signer.kind === 'owner'
        ? { kind: 'owner', keyId: await signingKeyId(signerKey.publicKey) }
        : {
            kind: 'grant',
            grantId: input.signer.grantId,
            generation: input.signer.generation,
            deviceKeyId: await signingKeyId(signerKey.publicKey)
          },
    decisionId: newId(),
    subject: input.subject,
    createdAt: input.now ?? Date.now()
  };
  const contentKey = randomBytes(32);
  try {
    const sealedBody = await sealStream(contentKey, context, { kind: 'body' }, plain);
    const wraps = await sealWraps(contentKey, context, recipients, sealedBody.descriptor, []);
    const unsigned = { context, body: sealedBody.descriptor, wraps };
    const signature = await signBytes(signerKey.privateKey, decisionTranscript(unsigned));
    return { envelope: DECISION_ENVELOPE_SCHEMA.parse({ ...unsigned, signature }), body: sealedBody.frames };
  } finally {
    contentKey.fill(0);
  }
}

/** The decision's envelope, when it is well formed and signed by `signerKey`, the key its signer names; otherwise null. */
export async function verifyDecisionEnvelope(envelope: unknown, signerKey: string): Promise<DecisionEnvelope | null> {
  const parsed = DECISION_ENVELOPE_SCHEMA.safeParse(envelope);
  if (!parsed.success) return null;
  const signer = parsed.data.context.signer;
  try {
    if ((signer.kind === 'owner' ? signer.keyId : signer.deviceKeyId) !== (await signingKeyId(signerKey))) return null;
  } catch {
    return null;
  }
  return (await verifySignature(signerKey, decisionTranscript(parsed.data), parsed.data.signature)) ? parsed.data : null;
}

/** What a reader or the relay trusts about who may decide a submission, from the owner's word rather than the relay's. */
export interface DecisionAuthority {
  /** The ID of the owner's P-256 signing key. */
  ownerSigningKeyId: string;
  /** The ID of the owner's X25519 key. */
  ownerKeyId: string;
  /** The writer's grant the submission was made under, as the owner registered it (verifyRegistration). */
  subjectGrant: GrantScope;
  /** For an Editor's decision, the Editor's grant as the owner registered it. */
  signerGrant?: GrantScope;
}

/**
 * What a decision's authority rests on about the submission it decides, once that submission has been checked: its
 * mailbox, ID and envelope digest, the writer's grant it was made under (with the grant's X25519 key ID), and the
 * assignment it answers with the reviewers the owner named for it. A relay keeps exactly this after the submission's
 * ciphertext is gone, so it can still check a later decision about it.
 */
export interface DecisionSubject {
  mailboxId: string;
  submissionId: string;
  envelopeDigest: string;
  writer: { grantId: string; generation: number; keyId: string };
  assignment: AssignmentScope;
}

/**
 * Why a verified decision may not stand against its subject's facts, or null when it may: it is about exactly that
 * submission, sealed to the owner and to no one but the submission's writer besides, and signed by the owner or by a
 * current Editor grant the owner named as a reviewer of the subject's assignment. decisionAuthorityProblem checks the
 * subject envelope itself first and then this; a relay holding only the subject's facts checks this alone.
 */
export function decisionSubjectProblem(
  decision: DecisionEnvelope,
  subject: DecisionSubject,
  signers: Pick<DecisionAuthority, 'ownerSigningKeyId' | 'ownerKeyId' | 'signerGrant'>
): string | null {
  const { context } = decision;
  if (context.mailboxId !== subject.mailboxId) return 'The decision is for another mailbox.';
  if (context.subject.submissionId !== subject.submissionId || context.subject.envelopeDigest !== subject.envelopeDigest)
    return 'The decision is about another submission, or another version of it.';
  const owner = recipientKey({ kind: 'owner', keyId: signers.ownerKeyId });
  const { writer } = subject;
  const audience = new Set([
    owner,
    recipientKey({ kind: 'grant', grantId: writer.grantId, generation: writer.generation, keyId: writer.keyId })
  ]);
  const readers = decision.wraps.map((w) => recipientKey(w.recipient));
  if (!readers.includes(owner) || readers.some((r) => !audience.has(r)))
    return 'The decision is not sealed to the owner and, besides, to no one but the writer.';
  const signer = context.signer;
  if (signer.kind === 'owner') return signer.keyId === signers.ownerSigningKeyId ? null : 'The decision is not signed by the owner’s key.';
  const grant = signers.signerGrant;
  if (!grant || grant.grantId !== signer.grantId || grant.generation !== signer.generation) return 'The decision’s grant is not current.';
  if (grant.role !== 'editor') return 'Only an Editor decides on a submission.';
  const named = subject.assignment.reviewers.some(
    (r) => r.grantId === grant.grantId && r.generation === grant.generation && r.keyId === grant.keyId
  );
  return named ? null : 'The Editor is not a reviewer the owner named for this assignment.';
}

/**
 * Why a verified decision may not stand, or null when it may. It must be about the exact submission it names (by ID
 * and envelope digest), a submission made under the writer's registered grant for one of its assignments and sealed
 * to exactly the owner and the reviewers the owner named for it; it must be sealed to the owner and to no one but the
 * submission's writer besides; and its signer must be the owner, or a current Editor grant the owner named as a
 * reviewer of that assignment. The subject is the envelope as its reader verified it (verifySubmissionEnvelope).
 */
export async function decisionAuthorityProblem(
  decision: DecisionEnvelope,
  subject: SubmissionEnvelope,
  authority: DecisionAuthority
): Promise<string | null> {
  const { context } = decision;
  if (context.mailboxId !== subject.context.mailboxId) return 'The decision is for another mailbox.';
  const envelopeDigest = await submissionDigest(subject);
  if (context.subject.submissionId !== subject.context.submissionId || context.subject.envelopeDigest !== envelopeDigest)
    return 'The decision is about another submission, or another version of it.';
  const writer = authority.subjectGrant;
  if (subject.context.grantId !== writer.grantId || subject.context.generation !== writer.generation)
    return 'The submission was not made under the writer’s grant as the owner registered it.';
  const assignment = writer.assignments.find((a) => a.assignmentId === subject.context.assignmentId);
  if (!assignment) return 'The submission answers an assignment its grant does not hold.';
  const recipients = recipientsProblem(subject, authority.ownerKeyId, assignment);
  if (recipients) return recipients;
  return decisionSubjectProblem(
    decision,
    {
      mailboxId: subject.context.mailboxId,
      submissionId: subject.context.submissionId,
      envelopeDigest,
      writer: { grantId: writer.grantId, generation: writer.generation, keyId: writer.keyId },
      assignment
    },
    authority
  );
}

/** What a reader trusts before opening a decision: its signer's key, the authority to decide, and the subject. */
export interface DecisionTrust extends DecisionAuthority {
  mailboxId: string;
  /** The owner's signing key, or the Editor's bound device's key (verifyGrantDevice). */
  signerKey: string;
  /** The submission decided, as the reader verified it. */
  subject: SubmissionEnvelope;
}

/**
 * Open a sealed decision as one of its recipients: verify its signature against the signer's trusted key, that the
 * signer may decide the subject and sealed it to whom it may (decisionAuthorityProblem), its frames and its body.
 */
export async function openDecision(
  sealed: { envelope: unknown; body: readonly Uint8Array[] },
  trust: DecisionTrust,
  reader: ReaderKey
): Promise<Result<{ envelope: DecisionEnvelope; digest: string; body: DecisionBody }>> {
  const envelope = await verifyDecisionEnvelope(sealed.envelope, trust.signerKey);
  if (!envelope) return fail('The envelope is not one the signer signed.');
  if (envelope.context.mailboxId !== trust.mailboxId) return fail('The decision is for another mailbox.');
  const authority = await decisionAuthorityProblem(envelope, trust.subject, trust);
  if (authority) return fail(authority);
  if (!(await checkStreamFrames(envelope.body, sealed.body))) return fail('The frames are not the ones the envelope describes.');
  const contentKey = await openWrap(envelope.wraps, envelope.context, reader, envelope.body, []);
  if (!contentKey) return fail('No sealed key opens for this reader.');
  try {
    const plain = await openStream(contentKey, envelope.context, { kind: 'body' }, envelope.body, sealed.body);
    const body = plain && DECISION_BODY_SCHEMA.safeParse(readCanonicalJson(plain, MAX_STRUCTURED_BYTES));
    if (!body || !body.success) return fail('The body does not open as a decision.');
    return { ok: true, value: { envelope, digest: await decisionDigest(envelope), body: body.data } };
  } finally {
    contentKey.fill(0);
  }
}
