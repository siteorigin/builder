import { checkBriefDigest, INVITATION_PAYLOAD_SCHEMA, type InvitationPayload } from './briefs';
import {
  canonicalBytes,
  canonicalJson,
  concat,
  digest64,
  fixedBytes,
  fromBase64Url,
  hkdfExpand,
  hkdfExtract,
  randomBytes,
  readCanonicalJson,
  toBase64Url,
  transcript,
  utf8,
  type Bytes,
  type EditorialCryptoKey
} from './bytes';
import { importHpkePrivateKey } from './hpke';
import { EDITORIAL_VERSION, GCM_TAG_BYTES, MAX_STRUCTURED_BYTES } from './limits';
import { ed25519FromSeed, signBytes, signEd25519, signingKeyId, verifyEd25519, verifySignature, type SigningKeyPair } from './signatures';
import {
  DEVICE_CHALLENGE_SCHEMA,
  GRANT_REGISTRATION_SCHEMA,
  INVITE_HEADER_SCHEMA,
  SEALED_INVITE_SCHEMA,
  SIGNED_DEVICE_CLAIM_SCHEMA,
  type DeviceChallenge,
  type DeviceClaim,
  type GrantRegistration,
  type GrantScope,
  type InviteHeader,
  type SealedInvite,
  type SignedDeviceClaim
} from './wire';

/**
 * A contributor's link and the claim it makes. The link's fragment (after `#`, so a browser never sends it to the
 * relay) holds a 256-bit secret. HKDF-SHA256 of it, bound to the mailbox, yields three things: the ID the relay files
 * the invitation under, an Ed25519 key whose public half the owner registers as the claim's verifier, and the AES-256
 * key the invitation is sealed with. So the relay can tell a real claim from a guess and stores what the link opens,
 * but never holds the secret, cannot read the invitation, and cannot claim the grant itself: a claim is signed with the
 * link's key and with the device's own new P-256 key, binding that device to the grant. The relay lets a grant be
 * claimed once (replay.ts), and the device signs from then on. The owner also signs a registration of each grant, so
 * every other party (an Editor reviewing a writer, a writer reading an Editor's decision) can learn that grant's scope,
 * key and claimed device from the relay without taking the relay's word for any of it.
 */

/** The fragment's version prefix: what follows is the secret, base64url. */
export const FRAGMENT_PREFIX = 'v1.';
export const BOOTSTRAP_SECRET_BYTES = 32;
const BOOTSTRAP_SALT = utf8('siteorigin-editorial/v1/bootstrap');
const INVITE_IV_BYTES = 12;

/** A fresh link secret. */
export const newBootstrapSecret = (): Bytes => randomBytes(BOOTSTRAP_SECRET_BYTES);

/** The link's fragment for a secret, without its `#`. */
export function formatFragment(secret: Uint8Array): string {
  if (!(secret instanceof Uint8Array) || secret.length !== BOOTSTRAP_SECRET_BYTES) throw new Error('A link secret is 32 bytes.');
  return FRAGMENT_PREFIX + toBase64Url(secret);
}

/** The secret a fragment holds (with or without its `#`), or null unless it is exactly one this version writes. */
export function parseFragment(fragment: unknown): Bytes | null {
  if (typeof fragment !== 'string') return null;
  const text = fragment.startsWith('#') ? fragment.slice(1) : fragment;
  return text.startsWith(FRAGMENT_PREFIX) ? fixedBytes(text.slice(FRAGMENT_PREFIX.length), BOOTSTRAP_SECRET_BYTES) : null;
}

/** What one link's secret yields for one mailbox. */
export interface BootstrapKeys {
  /** The ID the relay files the invitation under: safe to send. */
  lookupId: string;
  /** The Ed25519 public key that verifies a claim made with the link: what the owner registers. */
  claimVerifier: string;
  /** Signs a claim. Never extractable. */
  claimKey: EditorialCryptoKey;
  /** Seals and opens the invitation. Never extractable. */
  inviteKey: EditorialCryptoKey;
}

/** The keys a link's secret yields for `mailboxId`, each from HKDF-SHA256 under a label of its own. */
export async function deriveBootstrapKeys(secret: Uint8Array, mailboxId: string): Promise<BootstrapKeys> {
  if (!(secret instanceof Uint8Array) || secret.length !== BOOTSTRAP_SECRET_BYTES) throw new Error('A link secret is 32 bytes.');
  if (!fixedBytes(mailboxId, 16)) throw new Error('Not a mailbox ID.');
  const prk = await hkdfExtract(BOOTSTRAP_SALT, secret);
  const derive = (label: string) => hkdfExpand(prk, transcript(label, { v: EDITORIAL_VERSION, mailboxId }), 32);
  const claim = await ed25519FromSeed(await derive('bootstrap-claim-seed'));
  return {
    lookupId: toBase64Url(await derive('bootstrap-lookup')),
    claimVerifier: claim.publicKey,
    claimKey: claim.privateKey,
    inviteKey: await crypto.subtle.importKey('raw', await derive('bootstrap-invite-key'), 'AES-GCM', false, ['encrypt', 'decrypt'])
  };
}

/** The digest a claim names its invitation by: SHA-256 of its IV and ciphertext. */
export function inviteDigest(sealed: SealedInvite): Promise<string> {
  return digest64(concat(fromBase64Url(sealed.iv)!, fromBase64Url(sealed.ciphertext)!));
}

/** A grant key's raw X25519 public key, base64url, from its private scalar. */
export async function grantPublicKey(grantKey: string): Promise<string> {
  const pair = await importHpkePrivateKey(fromBase64Url(grantKey)!);
  return toBase64Url(pair.publicKey);
}

/**
 * Why an invitation's payload does not belong with its header, or null when it does: the same mailbox, exactly the
 * grant scope the relay holds, the grant key the scope names, each assignment's brief in the scope's order with the
 * reviewers it names and their keys, base digests that match their briefs, and briefs to review (and the names of
 * the writers who answer them) only for an Editor.
 */
export async function invitationProblem(header: InviteHeader, payload: InvitationPayload): Promise<string | null> {
  if (payload.mailboxId !== header.mailboxId) return 'The invitation is for another mailbox.';
  const scope = payload.grant.scope;
  if (canonicalJson(scope) !== canonicalJson(header.grant)) return 'The invitation’s grant is not the one registered.';
  if ((await digest64(fromBase64Url(await grantPublicKey(payload.grantKey))!)) !== scope.keyId)
    return 'The grant key is not the one its scope names.';
  if (payload.assignments.length !== scope.assignments.length) return 'The invitation’s briefs are not its assignments.';
  for (const [i, { brief, reviewers }] of payload.assignments.entries()) {
    const expected = scope.assignments[i];
    if (brief.assignmentId !== expected.assignmentId) return 'The invitation’s briefs are not its assignments.';
    if (reviewers.length !== expected.reviewers.length) return 'The reviewers are not the ones registered.';
    for (const [j, r] of reviewers.entries()) {
      const e = expected.reviewers[j];
      if (r.grantId !== e.grantId || r.generation !== e.generation || (await digest64(fromBase64Url(r.encryptionKey)!)) !== e.keyId)
        return 'The reviewers are not the ones registered.';
    }
    if (!(await checkBriefDigest(brief))) return 'A brief’s base digest is not its own.';
  }
  if ((payload.reviewing.length || payload.writers?.length) && scope.role !== 'editor') return 'Only an Editor reviews.';
  for (const brief of payload.reviewing) if (!(await checkBriefDigest(brief))) return 'A brief’s base digest is not its own.';
  return null;
}

/** AAD binding an invitation to every field of its header, so the relay can change none of them unnoticed. */
const inviteAad = (header: InviteHeader) => transcript('invite', header);

const registrationTranscript = (r: Omit<GrantRegistration, 'signature'>) =>
  transcript('grant-registration', { header: r.header, inviteDigest: r.inviteDigest, encryptionKey: r.encryptionKey });

/**
 * A new link for an invitation: its fragment (the secret, for the owner to hand the writer and never send anywhere
 * else), the header to register with the relay, the sealed invitation to store beside it, and the owner's signed
 * registration of the grant for other parties to check. `owner` is the signing key the invitation names.
 */
export async function createInvitation(
  payload: InvitationPayload,
  owner: SigningKeyPair
): Promise<{ fragment: string; header: InviteHeader; sealed: SealedInvite; registration: GrantRegistration }> {
  const valid = INVITATION_PAYLOAD_SCHEMA.parse(payload);
  if (owner.publicKey !== valid.owner.signingKey) throw new Error('The invitation names another owner signing key.');
  const secret = newBootstrapSecret();
  const keys = await deriveBootstrapKeys(secret, valid.mailboxId);
  const header = INVITE_HEADER_SCHEMA.parse({
    v: EDITORIAL_VERSION,
    mailboxId: valid.mailboxId,
    lookupId: keys.lookupId,
    claimVerifier: keys.claimVerifier,
    grant: valid.grant.scope
  });
  const problem = await invitationProblem(header, valid);
  if (problem) throw new Error(problem);
  const plain = canonicalBytes(valid);
  if (plain.length > MAX_STRUCTURED_BYTES) throw new Error('The invitation is too large.');
  const iv = randomBytes(INVITE_IV_BYTES);
  const params = { name: 'AES-GCM', iv, additionalData: inviteAad(header), tagLength: 8 * GCM_TAG_BYTES };
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(params, keys.inviteKey, plain));
  const sealed = { iv: toBase64Url(iv), ciphertext: toBase64Url(ciphertext) };
  const unsigned = { header, inviteDigest: await inviteDigest(sealed), encryptionKey: await grantPublicKey(valid.grantKey) };
  const registration = GRANT_REGISTRATION_SCHEMA.parse({
    ...unsigned,
    signature: await signBytes(owner.privateKey, registrationTranscript(unsigned))
  });
  return { fragment: formatFragment(secret), header, sealed, registration };
}

/**
 * The registration, when it is well formed, signed by the owner's key `ownerSigningKey`, and its encryption key is the
 * one its grant's scope names; otherwise null. Never throws.
 */
export async function verifyRegistration(ownerSigningKey: string, registration: unknown): Promise<GrantRegistration | null> {
  const parsed = GRANT_REGISTRATION_SCHEMA.safeParse(registration);
  if (!parsed.success) return null;
  const r = parsed.data;
  if ((await digest64(fromBase64Url(r.encryptionKey)!)) !== r.header.grant.keyId) return null;
  return (await verifySignature(ownerSigningKey, registrationTranscript(r), r.signature)) ? r : null;
}

/**
 * What a link opens: the invitation's payload and the link's keys, or null unless the fragment is the one this header
 * was registered for, the invitation opens under it unchanged, and its payload belongs with the header.
 */
export async function openInvitation(
  fragment: string,
  header: unknown,
  sealed: unknown
): Promise<{ payload: InvitationPayload; header: InviteHeader; keys: BootstrapKeys } | null> {
  const secret = parseFragment(fragment);
  const h = INVITE_HEADER_SCHEMA.safeParse(header);
  const s = SEALED_INVITE_SCHEMA.safeParse(sealed);
  if (!secret || !h.success || !s.success) return null;
  const keys = await deriveBootstrapKeys(secret, h.data.mailboxId);
  if (keys.lookupId !== h.data.lookupId || keys.claimVerifier !== h.data.claimVerifier) return null;
  const iv = fromBase64Url(s.data.iv)!;
  const ciphertext = fromBase64Url(s.data.ciphertext);
  if (!ciphertext) return null;
  let plain: Bytes;
  try {
    const params = { name: 'AES-GCM', iv, additionalData: inviteAad(h.data), tagLength: 8 * GCM_TAG_BYTES };
    plain = new Uint8Array(await crypto.subtle.decrypt(params, keys.inviteKey, ciphertext));
  } catch {
    return null;
  }
  const parsed = INVITATION_PAYLOAD_SCHEMA.safeParse(readCanonicalJson(plain, MAX_STRUCTURED_BYTES));
  if (!parsed.success || (await invitationProblem(h.data, parsed.data))) return null;
  return { payload: parsed.data, header: h.data, keys };
}

/**
 * Sign a claim twice: with the link's key, proving the claimant holds the link, and with the device's own key. Only
 * the link's claim key is needed, so a writer's page that kept it (non-extractable) can finish a claim it began
 * without the link's secret.
 */
export async function signDeviceClaim(
  keys: Pick<BootstrapKeys, 'claimKey'>,
  device: SigningKeyPair,
  claim: DeviceClaim
): Promise<SignedDeviceClaim> {
  if (claim.deviceKey !== device.publicKey) throw new Error('The claim names another device key.');
  const signed = {
    claim,
    bootstrapSignature: await signEd25519(keys.claimKey, transcript('bootstrap-claim', claim)),
    deviceSignature: await signBytes(device.privateKey, transcript('device-claim', claim))
  };
  return SIGNED_DEVICE_CLAIM_SCHEMA.parse(signed);
}

/**
 * The claim, when it is well formed, claims exactly the registered link (its mailbox, grant, generation, lookup ID and
 * sealed invitation), is signed with that link's key, and is signed by the device key it binds; otherwise null. The
 * relay passes the header and the digest of the sealed invitation it holds; another party passes a registration it
 * verified. Whether its challenge is the open one and the grant still unclaimed is replay.ts's to check.
 */
export async function verifyDeviceClaim(
  registered: { header: InviteHeader; inviteDigest: string },
  signed: unknown
): Promise<SignedDeviceClaim | null> {
  const parsed = SIGNED_DEVICE_CLAIM_SCHEMA.safeParse(signed);
  if (!parsed.success) return null;
  const { claim, bootstrapSignature, deviceSignature } = parsed.data;
  const { header } = registered;
  if (
    claim.mailboxId !== header.mailboxId ||
    claim.grantId !== header.grant.grantId ||
    claim.generation !== header.grant.generation ||
    claim.lookupId !== header.lookupId ||
    claim.inviteDigest !== registered.inviteDigest
  )
    return null;
  if (!(await verifyEd25519(header.claimVerifier, transcript('bootstrap-claim', claim), bootstrapSignature))) return null;
  if (!(await verifySignature(claim.deviceKey, transcript('device-claim', claim), deviceSignature))) return null;
  return parsed.data;
}

/**
 * Another grant of `mailboxId` as the owner registered it and its link claimed it: its scope, its X25519 public key and
 * its bound device's P-256 key, or null unless the owner's key signed the registration for this mailbox and the claim
 * verifies against it. How an Editor learns the writer whose submission it opens, and a writer the Editor whose
 * decision it reads, from what the relay serves. Which device a link bound first, and the grant's live state (revoked,
 * reissued), are still the mailbox's record: the owner's desktop takes them from it too.
 */
export async function verifyGrantDevice(
  ownerSigningKey: string,
  mailboxId: string,
  registration: unknown,
  claim: unknown
): Promise<{ scope: GrantScope; encryptionKey: string; deviceKey: string } | null> {
  const r = await verifyRegistration(ownerSigningKey, registration);
  if (!r || r.header.mailboxId !== mailboxId) return null;
  const c = await verifyDeviceClaim(r, claim);
  return c ? { scope: r.header.grant, encryptionKey: r.encryptionKey, deviceKey: c.claim.deviceKey } : null;
}

/** A bound device's answer to a relay's challenge. */
export async function signDeviceChallenge(device: SigningKeyPair, challenge: DeviceChallenge): Promise<string> {
  const valid = DEVICE_CHALLENGE_SCHEMA.parse(challenge);
  if (valid.deviceKeyId !== (await signingKeyId(device.publicKey))) throw new Error('The challenge names another device.');
  return signBytes(device.privateKey, transcript('device-challenge', valid));
}

/**
 * Whether `signature` is the device `deviceKey` answering exactly this challenge. Never throws. That the challenge is
 * the open one the mailbox issued, unused and unexpired, is checkChallenge's (replay.ts).
 */
export async function verifyDeviceChallenge(deviceKey: string, challenge: unknown, signature: string): Promise<boolean> {
  const parsed = DEVICE_CHALLENGE_SCHEMA.safeParse(challenge);
  if (!parsed.success) return false;
  try {
    if (parsed.data.deviceKeyId !== (await signingKeyId(deviceKey))) return false;
  } catch {
    return false;
  }
  return verifySignature(deviceKey, transcript('device-challenge', parsed.data), signature);
}
