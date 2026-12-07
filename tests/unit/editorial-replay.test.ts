import { describe, expect, it } from 'vitest';
import { newId, randomBytes, toBase64Url } from '@shared/editorial/bytes';
import { sealSubmission, submissionDigest, verifySubmissionEnvelope } from '@shared/editorial/envelope';
import { checkChallenge, checkClaim, checkMessage, checkReceipt, type ClaimState, type MessageState } from '@shared/editorial/replay';
import { signingKeyId } from '@shared/editorial/signatures';
import { DAY, entryBody, makeWorld, NOW } from './editorial-fixtures';

const nonce = () => toBase64Url(randomBytes(32));

describe('checkClaim', () => {
  const open = (challenge: ClaimState['challenge']): ClaimState => ({
    generation: 1,
    expiresAt: NOW + DAY,
    revoked: false,
    boundDeviceKeyId: null,
    challenge
  });

  it('binds the first device to answer the open challenge, and only that device after it', () => {
    const n = nonce();
    const state = open({ nonce: n, expiresAt: NOW + 60_000, used: false });
    const claim = { generation: 1, nonce: n, challengeExpiresAt: NOW + 60_000 };
    expect(checkClaim(state, claim, 'device-a', NOW)).toEqual({ ok: true, retry: false });
    // The mailbox commits the first: the device is bound and the challenge used up.
    const committed: ClaimState = { ...state, boundDeviceKeyId: 'device-a', challenge: { ...state.challenge!, used: true } };
    // Another device racing on the same challenge finds the link claimed; the bound device sending its very claim
    // again (its answer was lost) is a retry, until the challenge it used expires.
    expect(checkClaim(committed, claim, 'device-b', NOW)).toEqual({ ok: false, reason: 'claimed' });
    expect(checkClaim(committed, claim, 'device-a', NOW + 1000)).toEqual({ ok: true, retry: true });
    expect(checkClaim(committed, claim, 'device-a', NOW + 60_000)).toEqual({ ok: false, reason: 'challenge' });
    // A used challenge never binds a first device.
    expect(checkClaim({ ...state, challenge: { ...state.challenge!, used: true } }, claim, 'device-a', NOW)).toEqual({
      ok: false,
      reason: 'challenge'
    });
    // On a fresh challenge, the bound device's lost answer is a retry, and any other device is refused.
    const n2 = nonce();
    const again: ClaimState = { ...committed, challenge: { nonce: n2, expiresAt: NOW + 60_000, used: false } };
    const claim2 = { generation: 1, nonce: n2, challengeExpiresAt: NOW + 60_000 };
    expect(checkClaim(again, claim2, 'device-a', NOW)).toEqual({ ok: true, retry: true });
    expect(checkClaim(again, claim2, 'device-b', NOW)).toEqual({ ok: false, reason: 'claimed' });
  });

  it('refuses a challenge it did not issue, one expired or too long-lived, a revoked or lapsed grant, and another generation', () => {
    const n = nonce();
    const state = open({ nonce: n, expiresAt: NOW + 60_000, used: false });
    const claim = { generation: 1, nonce: n, challengeExpiresAt: NOW + 60_000 };
    expect(checkClaim(state, { ...claim, nonce: nonce() }, 'd', NOW).ok).toBe(false);
    expect(checkClaim(state, { ...claim, challengeExpiresAt: NOW + 60_001 }, 'd', NOW).ok).toBe(false);
    expect(checkClaim(state, claim, 'd', NOW + 60_000)).toEqual({ ok: false, reason: 'challenge' });
    expect(
      checkClaim(open({ nonce: n, expiresAt: NOW + 6 * 60_000, used: false }), { ...claim, challengeExpiresAt: NOW + 6 * 60_000 }, 'd', NOW)
        .ok
    ).toBe(false);
    expect(checkClaim(open(null), claim, 'd', NOW)).toEqual({ ok: false, reason: 'challenge' });
    expect(checkClaim({ ...state, revoked: true }, claim, 'd', NOW)).toEqual({ ok: false, reason: 'revoked' });
    expect(checkClaim({ ...state, expiresAt: NOW }, claim, 'd', NOW)).toEqual({ ok: false, reason: 'expired' });
    expect(checkClaim({ ...state, generation: 2 }, claim, 'd', NOW)).toEqual({ ok: false, reason: 'generation' });
  });
});

describe('checkChallenge', () => {
  it('takes the bound device’s answer to the open challenge once, and nothing else', () => {
    const n = nonce();
    const state: ClaimState = {
      generation: 2,
      expiresAt: NOW + DAY,
      revoked: false,
      boundDeviceKeyId: 'device',
      challenge: { nonce: n, expiresAt: NOW + 60_000, used: false }
    };
    const answer = { generation: 2, deviceKeyId: 'device', nonce: n, expiresAt: NOW + 60_000 };
    expect(checkChallenge(state, answer, NOW)).toEqual({ ok: true, retry: false });
    // A captured answer replayed after the mailbox used it up, or after it expired.
    expect(checkChallenge({ ...state, challenge: { ...state.challenge!, used: true } }, answer, NOW)).toEqual({
      ok: false,
      reason: 'challenge'
    });
    expect(checkChallenge(state, answer, NOW + 60_000)).toEqual({ ok: false, reason: 'challenge' });
    expect(checkChallenge(state, { ...answer, nonce: nonce() }, NOW)).toEqual({ ok: false, reason: 'challenge' });
    expect(checkChallenge(state, { ...answer, deviceKeyId: 'other' }, NOW)).toEqual({ ok: false, reason: 'device' });
    expect(checkChallenge({ ...state, boundDeviceKeyId: null }, answer, NOW)).toEqual({ ok: false, reason: 'device' });
    expect(checkChallenge(state, { ...answer, generation: 1 }, NOW)).toEqual({ ok: false, reason: 'generation' });
    expect(checkChallenge({ ...state, revoked: true }, answer, NOW)).toEqual({ ok: false, reason: 'revoked' });
    // The challenge still open, the grant lapsed.
    expect(checkChallenge({ ...state, expiresAt: NOW }, answer, NOW)).toEqual({ ok: false, reason: 'expired' });
    expect(checkChallenge({ ...state, expiresAt: NOW - 1 }, answer, NOW)).toEqual({ ok: false, reason: 'expired' });
  });
});

describe('checkReceipt', () => {
  it('tells a new message from an exact retry and from another under the same ID, with no grant to check', () => {
    const receipts = new Map([['m1', 'd1']]);
    expect(checkReceipt(receipts, 'm2', 'd2')).toEqual({ ok: true, retry: false });
    expect(checkReceipt(receipts, 'm1', 'd1')).toEqual({ ok: true, retry: true });
    expect(checkReceipt(receipts, 'm1', 'd2')).toEqual({ ok: false, reason: 'conflict' });
  });
});

describe('checkMessage', () => {
  it('accepts drafts written offline in any order, an exact retry again, and refuses a replay that differs', async () => {
    const world = await makeWorld();
    const seal = (now: number) =>
      sealSubmission({
        invitation: world.writer.invitation,
        assignmentId: world.brief.assignmentId,
        device: world.writer.device,
        body: entryBody(world, []),
        attachments: [],
        now
      });
    // Written an hour apart while offline.
    const first = await seal(NOW);
    const second = await seal(NOW + 3_600_000);
    expect(first.envelope.context.createdAt).toBeLessThan(second.envelope.context.createdAt);
    const deviceKeyId = await signingKeyId(world.writer.device.publicKey);
    const receipts = new Map<string, string>();
    const state = (): MessageState => ({ generation: 1, expiresAt: NOW + DAY, revoked: false, deviceKeyId, receipts });
    const asMessage = async (sealed: typeof first) => {
      const envelope = (await verifySubmissionEnvelope(sealed.envelope, world.writer.device.publicKey))!;
      return {
        messageId: envelope.context.submissionId,
        generation: envelope.context.generation,
        deviceKeyId: envelope.context.deviceKeyId,
        digest: await submissionDigest(envelope)
      };
    };
    // The second written arrives first.
    for (const sealed of [second, first]) {
      const message = await asMessage(sealed);
      expect(checkMessage(state(), message, NOW)).toEqual({ ok: true, retry: false });
      receipts.set(message.messageId, message.digest);
    }
    // Sent again after its answer was lost (and after the owner took it from the queue): accepted, not stored twice.
    expect(checkMessage(state(), await asMessage(first), NOW + 1000)).toEqual({ ok: true, retry: true });
    // The same ID with other contents: refused.
    expect(checkMessage(state(), { ...(await asMessage(first)), digest: toBase64Url(randomBytes(32)) }, NOW)).toEqual({
      ok: false,
      reason: 'conflict'
    });
    expect(receipts.size).toBe(2);
  });

  it('refuses a message from a revoked, lapsed or reissued grant, or from any device but the bound one', () => {
    const base: MessageState = { generation: 2, expiresAt: NOW + DAY, revoked: false, deviceKeyId: 'device', receipts: new Map() };
    const message = { messageId: newId(), generation: 2, deviceKeyId: 'device', digest: 'd' };
    expect(checkMessage(base, message, NOW).ok).toBe(true);
    expect(checkMessage({ ...base, revoked: true }, message, NOW)).toEqual({ ok: false, reason: 'revoked' });
    expect(checkMessage(base, message, NOW + DAY)).toEqual({ ok: false, reason: 'expired' });
    // An envelope from before the grant was reissued, and one claiming a generation not yet issued.
    expect(checkMessage(base, { ...message, generation: 1 }, NOW)).toEqual({ ok: false, reason: 'generation' });
    expect(checkMessage(base, { ...message, generation: 3 }, NOW)).toEqual({ ok: false, reason: 'generation' });
    expect(checkMessage(base, { ...message, deviceKeyId: 'other' }, NOW)).toEqual({ ok: false, reason: 'device' });
    expect(checkMessage({ ...base, deviceKeyId: null }, message, NOW)).toEqual({ ok: false, reason: 'device' });
  });
});
