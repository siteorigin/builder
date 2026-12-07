import {
  deriveBootstrapKeys,
  inviteDigest,
  openInvitation,
  parseFragment,
  signDeviceClaim,
  verifyRegistration
} from '../../src/shared/editorial/bootstrap';
import { generateHpkeKeyPair } from '../../src/shared/editorial/hpke';
import {
  CLAIM_CHALLENGE_SCHEMA,
  CLAIM_RESPONSE_SCHEMA,
  INVITE_RESPONSE_SCHEMA,
  mailboxIdForKeys
} from '../../src/shared/editorial/mailbox';
import { ed25519FromSeed, generateSigningKeyPair, signingKeyId } from '../../src/shared/editorial/signatures';
import type { Failure, MailboxClient } from './api';
import { all, claimState, completeClaim, get, insertClaim, put, remove, type ClaimRecord, type GrantRecord } from './db';

/**
 * Claiming a contributor link on this device. The link's fragment yields its lookup ID and keys (bootstrap.ts); the
 * mailbox gives the sealed invitation to whoever asks by that ID while the link is unclaimed, the invitation opens
 * only under the fragment, and the first device to sign a fresh claim challenge with the link's key and its own new
 * P-256 key is bound to the grant for good.
 *
 * Nothing is claimed until this browser has shown it can do everything the writer needs (claimSupport) and has stored
 * the device key, the link's claim key and the opened invitation (`claims`): the mailbox lets the sealed invitation go
 * once the link is claimed, so a tab closed or a connection lost mid-claim must leave enough here to finish it with
 * the same key, which the mailbox answers as it answered the claim itself.
 */

export type ClaimFailure =
  'bad-link' | 'closed' | 'used' | 'ended' | 'unknown' | 'tampered' | 'offline' | 'busy' | 'unavailable' | 'browser' | 'storage';
export type ClaimOutcome = { ok: true; grant: GrantRecord } | { ok: false; reason: ClaimFailure };

/**
 * A claim that stopped for one of these cannot finish: the link was claimed by another browser, withdrawn or ended,
 * or the mailbox no longer knows it. Any other stop (offline, a busy mailbox, an answer that did not check out) may
 * have come after the mailbox bound this browser's key, so the claim is kept to finish with that key.
 */
export const CLAIM_ENDS: ReadonlySet<ClaimFailure> = new Set(['used', 'ended', 'unknown']);

/** The grant this browser already holds for a link's lookup ID, if it claimed it before. */
async function heldGrant(lookupId: string): Promise<GrantRecord | undefined> {
  return (await all('grants')).find((g) => g.lookupId === lookupId);
}

function reasonFor(failure: Failure): ClaimFailure {
  switch (failure.error) {
    case 'offline':
      return 'offline';
    case 'challenges_full':
    case 'rate_limited':
    // A challenge used after it lapsed: a fresh one is asked for next time.
    case 'unauthenticated':
      return 'busy';
    case 'mailbox_unavailable':
    case 'storage_unavailable':
      return 'unavailable';
    case 'claimed':
      return 'used';
    case 'grant_unavailable':
    case 'generation':
      return 'ended';
    case 'no_mailbox':
    case 'not_found':
      return 'unknown';
    default:
      return failure.status >= 500 ? 'unavailable' : 'tampered';
  }
}

/**
 * Whether this browser can claim a link and write under it: Web Crypto's X25519 (for replies), Ed25519 from a seed
 * (the link's claim key) and non-extractable P-256 (the device's key), and IndexedDB that keeps a key. Checked before
 * the link is used, so a browser that cannot leaves the link for one that can.
 */
export async function claimSupport(): Promise<boolean> {
  try {
    await generateHpkeKeyPair(false);
    const claim = await ed25519FromSeed(crypto.getRandomValues(new Uint8Array(32)));
    const device = await generateSigningKeyPair(false);
    await put('meta', { key: 'probe', value: [claim.privateKey, device.privateKey] });
    await remove('meta', 'probe');
    return true;
  } catch {
    return false;
  }
}

/** Claim the link whose fragment is `fragment` for the mailbox `client` speaks to, or find this browser's earlier claim. */
export async function claimLink(client: MailboxClient, fragment: string): Promise<ClaimOutcome> {
  const secret = parseFragment(fragment);
  if (!secret) return { ok: false, reason: 'bad-link' };
  const keys = await deriveBootstrapKeys(secret, client.mailboxId);
  const held = await heldGrant(keys.lookupId);
  if (held) return { ok: true, grant: held };

  // A claim this browser began and did not finish keeps everything it needs; otherwise open the invitation now.
  let pending = await get('claims', keys.lookupId);
  if (!pending) {
    if (!(await claimSupport())) return { ok: false, reason: 'browser' };
    const opened = await client.call('invites/open', { lookupId: keys.lookupId }, INVITE_RESPONSE_SCHEMA);
    if (!opened.ok) {
      // Another tab of this browser may have claimed it meanwhile.
      const state = await claimState(keys.lookupId);
      if (state.grant) return { ok: true, grant: state.grant };
      if (state.claim) return finishClaim(client, state.claim);
      // A link already claimed opens nothing, nor one that has ended: the mailbox does not say which.
      return { ok: false, reason: opened.error === 'not_found' ? 'closed' : reasonFor(opened) };
    }
    const { registration: offered, sealed } = opened.body;
    const invitation = await openInvitation(fragment, offered.header, sealed);
    if (!invitation || invitation.header.mailboxId !== client.mailboxId) return { ok: false, reason: 'tampered' };
    // The registration is the owner's word on the grant (its key and scope), checked with the owner's key the sealed
    // invitation names rather than taken from the relay, for exactly the invitation that opened, in the mailbox whose
    // ID is that owner's keys.
    const registration = await verifyRegistration(invitation.payload.owner.signingKey, offered);
    if (
      !registration ||
      registration.inviteDigest !== (await inviteDigest(sealed)) ||
      (await mailboxIdForKeys(invitation.payload.owner)) !== client.mailboxId
    )
      return { ok: false, reason: 'tampered' };
    const begun: ClaimRecord = {
      lookupId: keys.lookupId,
      mailboxId: client.mailboxId,
      device: await generateSigningKeyPair(false),
      claimKey: keys.claimKey,
      invitation: invitation.payload,
      registration,
      startedAt: Date.now()
    };
    try {
      // Two tabs opening the link at once both get here: the first claim stored is the one both finish.
      const stored = await insertClaim(begun);
      if ('grant' in stored) return { ok: true, grant: stored.grant };
      pending = stored.claim;
    } catch {
      // Nothing is claimed: the link is still good in a browser that can keep it.
      return { ok: false, reason: 'storage' };
    }
  }
  return finishClaim(client, pending);
}

/**
 * Finish a claim this browser began: a fresh challenge, signed with the link's claim key and the device's own. A claim
 * that cannot finish (the link was claimed by another browser, withdrawn or ended) is forgotten, with the invitation
 * and keys it kept; any other stop (offline, a busy mailbox) keeps it, to try again with the same key.
 */
export async function finishClaim(client: MailboxClient, pending: ClaimRecord): Promise<ClaimOutcome> {
  const outcome = await attemptClaim(client, pending);
  if (!outcome.ok && CLAIM_ENDS.has(outcome.reason)) await remove('claims', pending.lookupId);
  return outcome;
}

async function attemptClaim(client: MailboxClient, pending: ClaimRecord): Promise<ClaimOutcome> {
  const grantScope = pending.registration.header.grant;
  const challenge = await client.call('invites/challenge', { lookupId: pending.lookupId }, CLAIM_CHALLENGE_SCHEMA);
  if (!challenge.ok) return { ok: false, reason: reasonFor(challenge) };
  const c = challenge.body;
  if (
    c.mailboxId !== client.mailboxId ||
    c.lookupId !== pending.lookupId ||
    c.grantId !== grantScope.grantId ||
    c.generation !== grantScope.generation ||
    c.inviteDigest !== pending.registration.inviteDigest
  )
    return { ok: false, reason: 'tampered' };
  const signed = await signDeviceClaim({ claimKey: pending.claimKey }, pending.device, { ...c, deviceKey: pending.device.publicKey });
  const claimed = await client.call('invites/claim', signed, CLAIM_RESPONSE_SCHEMA);
  if (!claimed.ok) return { ok: false, reason: reasonFor(claimed) };
  const bound = claimed.body;
  if (
    bound.deviceKeyId !== (await signingKeyId(pending.device.publicKey)) ||
    bound.grantId !== grantScope.grantId ||
    bound.generation !== grantScope.generation
  )
    return { ok: false, reason: 'tampered' };

  const grant: GrantRecord = {
    key: `${client.mailboxId}/${bound.grantId}/${bound.generation}`,
    mailboxId: client.mailboxId,
    grantId: bound.grantId,
    generation: bound.generation,
    lookupId: pending.lookupId,
    invitation: pending.invitation,
    registration: pending.registration,
    signedClaim: signed,
    claim: bound,
    device: pending.device
  };
  if (await completeClaim(grant)) return { ok: true, grant };
  // Finished by another tab first, or removed from this browser meanwhile: whichever it was, this browser's state says.
  const state = await claimState(pending.lookupId);
  return state.grant ? { ok: true, grant: state.grant } : { ok: false, reason: 'closed' };
}

/** The claims this browser began for a mailbox and has not finished. */
export async function pendingClaims(mailboxId: string): Promise<ClaimRecord[]> {
  return (await all('claims')).filter((c) => c.mailboxId === mailboxId);
}
