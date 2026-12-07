import { MAX_CHALLENGE_LIFETIME_MS } from './limits';
import type { DeviceChallenge, DeviceClaim } from './wire';

/**
 * Whether an authenticated message is fresh, as pure checks against state the caller trusts and keeps: the relay's
 * mailbox, and the owner's Builder when it imports what the mailbox holds. A signature proves who sent a message, not
 * that it was not sent before, so each check here says what is new, what is an exact retry, and what must be refused.
 * The caller commits what a check accepts atomically with storing the message, so two racing claims or two copies of
 * one submission never both pass.
 */

export type Freshness<T extends string> = { ok: true; retry: boolean } | { ok: false; reason: T };

/** A grant's link as the mailbox holds it, and the one challenge it last issued for claiming it. */
export interface ClaimState {
  /** The grant's current generation; a claim for any other is refused. */
  generation: number;
  expiresAt: number;
  revoked: boolean;
  /** The signing key ID of the device a claim already bound, or null while the link is unclaimed. */
  boundDeviceKeyId: string | null;
  /** The challenge issued for a claim, until it is used or expires. */
  challenge: { nonce: string; expiresAt: number; used: boolean } | null;
}

export type ClaimRefusal = 'revoked' | 'expired' | 'generation' | 'claimed' | 'challenge';

/** Whether a nonce and expiry answer the open challenge, before it expires: used up or not. */
const answers = (state: ClaimState, nonce: string, expiresAt: number, now: number) => {
  const c = state.challenge;
  return !!c && c.nonce === nonce && c.expiresAt === expiresAt && now < c.expiresAt && c.expiresAt - now <= MAX_CHALLENGE_LIFETIME_MS;
};

/**
 * Whether a verified claim may bind its device now: its grant is current, live and not yet claimed by another
 * device, and it answers the mailbox's own open challenge, which it uses up. The device already bound claiming again
 * is a retry, both with the very claim whose answer was lost (on the challenge it used, while that is unexpired) and
 * with a fresh one; a retry is answered as the first claim was, never with a second credential. A claim by any other
 * device once the link is claimed is refused, so the link binds one device only.
 */
export function checkClaim(
  state: ClaimState,
  claim: Pick<DeviceClaim, 'generation' | 'nonce' | 'challengeExpiresAt'>,
  deviceKeyId: string,
  now: number
): Freshness<ClaimRefusal> {
  if (state.revoked) return { ok: false, reason: 'revoked' };
  if (now >= state.expiresAt) return { ok: false, reason: 'expired' };
  if (claim.generation !== state.generation) return { ok: false, reason: 'generation' };
  if (!answers(state, claim.nonce, claim.challengeExpiresAt, now)) return { ok: false, reason: 'challenge' };
  if (state.boundDeviceKeyId !== null)
    return state.boundDeviceKeyId === deviceKeyId ? { ok: true, retry: true } : { ok: false, reason: 'claimed' };
  return state.challenge!.used ? { ok: false, reason: 'challenge' } : { ok: true, retry: false };
}

export type ChallengeRefusal = 'revoked' | 'expired' | 'generation' | 'device' | 'challenge';

/**
 * Whether a bound device's verified answer (verifyDeviceChallenge) answers the open challenge the mailbox issued for
 * its grant, which it uses up: the grant current and live, the device the one bound, and the challenge unused and
 * unexpired. The caller looks the state up by the challenge's mailbox and grant.
 */
export function checkChallenge(
  state: ClaimState,
  challenge: Pick<DeviceChallenge, 'generation' | 'deviceKeyId' | 'nonce' | 'expiresAt'>,
  now: number
): Freshness<ChallengeRefusal> {
  if (state.revoked) return { ok: false, reason: 'revoked' };
  if (now >= state.expiresAt) return { ok: false, reason: 'expired' };
  if (challenge.generation !== state.generation) return { ok: false, reason: 'generation' };
  if (state.boundDeviceKeyId === null || challenge.deviceKeyId !== state.boundDeviceKeyId) return { ok: false, reason: 'device' };
  if (!answers(state, challenge.nonce, challenge.expiresAt, now) || state.challenge!.used) return { ok: false, reason: 'challenge' };
  return { ok: true, retry: false };
}

/**
 * Whether a message ID is new to a mailbox: never accepted, an exact retry of one accepted (the same digest, accepted
 * again without being stored or counted twice), or a conflict (the same ID with another digest). checkMessage uses it
 * for a grant's messages; a decision the owner signs, which has no grant or bound device, uses it alone.
 */
export function checkReceipt(receipts: ReadonlyMap<string, string>, messageId: string, digest: string): Freshness<'conflict'> {
  const seen = receipts.get(messageId);
  if (seen === undefined) return { ok: true, retry: false };
  return seen === digest ? { ok: true, retry: true } : { ok: false, reason: 'conflict' };
}

/** A grant as the mailbox or the owner holds it when a signed message arrives under it. */
export interface MessageState {
  generation: number;
  expiresAt: number;
  revoked: boolean;
  /** The device the grant's claim bound; null while it is unclaimed. An owner-signed decision has neither: see checkReceipt. */
  deviceKeyId: string | null;
  /** Each message this mailbox accepted, by message ID, with its envelope digest: kept after the message leaves the queue. */
  receipts: ReadonlyMap<string, string>;
}

export type MessageRefusal = 'revoked' | 'expired' | 'generation' | 'device' | 'conflict';

/**
 * Whether a verified message (a submission or a decision) is new: its grant current and live, signed by the device
 * the grant bound, and its ID never accepted before. The same ID with the same digest is an exact retry, accepted
 * again without being stored or counted twice; the same ID with another digest is refused. Messages carry no sequence
 * number, so drafts written offline arrive in any order.
 */
export function checkMessage(
  state: MessageState,
  message: { messageId: string; generation: number; deviceKeyId: string; digest: string },
  now: number
): Freshness<MessageRefusal> {
  if (state.revoked) return { ok: false, reason: 'revoked' };
  if (now >= state.expiresAt) return { ok: false, reason: 'expired' };
  if (message.generation !== state.generation) return { ok: false, reason: 'generation' };
  if (state.deviceKeyId === null || message.deviceKeyId !== state.deviceKeyId) return { ok: false, reason: 'device' };
  return checkReceipt(state.receipts, message.messageId, message.digest);
}
