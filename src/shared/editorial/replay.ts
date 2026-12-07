import { MAX_CHALLENGE_LIFETIME_MS } from './limits';
import type { DeviceClaim } from './wire';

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

/**
 * Whether a verified claim may bind its device now: its grant is current, live and not yet claimed by another
 * device, and it answers the mailbox's own open challenge, which it uses up. A second claim by the device already
 * bound (its first answer was lost) is a retry; a claim by any other device once the link is claimed is refused, so
 * the link binds one device only.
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
  const c = state.challenge;
  if (
    !c ||
    c.used ||
    c.nonce !== claim.nonce ||
    c.expiresAt !== claim.challengeExpiresAt ||
    now >= c.expiresAt ||
    c.expiresAt - now > MAX_CHALLENGE_LIFETIME_MS
  )
    return { ok: false, reason: 'challenge' };
  if (state.boundDeviceKeyId !== null)
    return state.boundDeviceKeyId === deviceKeyId ? { ok: true, retry: true } : { ok: false, reason: 'claimed' };
  return { ok: true, retry: false };
}

/** A grant as the mailbox or the owner holds it when a signed message arrives under it. */
export interface MessageState {
  generation: number;
  expiresAt: number;
  revoked: boolean;
  /** The device the grant's claim bound; null while it is unclaimed. Owner-signed messages have no grant and skip it. */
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
  const seen = state.receipts.get(message.messageId);
  if (seen === undefined) return { ok: true, retry: false };
  return seen === message.digest ? { ok: true, retry: true } : { ok: false, reason: 'conflict' };
}
