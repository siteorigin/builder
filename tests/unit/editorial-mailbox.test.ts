import { describe, expect, it } from 'vitest';
import { newId, randomBytes, toBase64Url } from '../../src/shared/editorial/bytes';
import { newRecipientKey } from '../../src/shared/editorial/envelope';
import { formatFragment } from '../../src/shared/editorial/bootstrap';
import {
  formatWriterLink,
  mailboxIdForKeys,
  mailboxOrigin,
  mailboxPath,
  MAILBOX_OPERATIONS,
  parseWriterPath,
  STATUS_DATA_SCHEMA,
  requestDigest,
  UPLOAD_STATUS_SCHEMA,
  signChallengeRequest,
  signMailboxCreate,
  signOwnerChallenge,
  verifyChallengeRequest,
  verifyMailboxCreate,
  verifyOwnerChallenge,
  type OwnerChallenge
} from '../../src/shared/editorial/mailbox';
import { generateSigningKeyPair, signingKeyId } from '../../src/shared/editorial/signatures';
import { MAX_ATTACHMENT_CHUNKS, MAX_ATTACHMENTS } from '../../src/shared/editorial/limits';

/**
 * The contributor mailbox's protocol (src/shared/editorial/mailbox.ts): its origin, self-certifying IDs, the owner's
 * signed creation, and the request-bound challenges that authenticate every other request.
 */

const ORIGIN = 'https://w.relay.example';

describe('the mailbox origin', () => {
  it('is the relay’s host under `w.`, on the relay’s scheme and port', () => {
    expect(mailboxOrigin('https://relay.siteorigin.com')).toBe('https://w.relay.siteorigin.com');
    expect(mailboxOrigin('https://relay.siteorigin.com/')).toBe('https://w.relay.siteorigin.com');
    expect(mailboxOrigin('http://relay.localhost:8787')).toBe('http://w.relay.localhost:8787');
  });

  it('needs a host name a browser can put a subdomain under', () => {
    expect(() => mailboxOrigin('http://127.0.0.1:8787')).toThrow(/IP address/);
    expect(() => mailboxOrigin('http://[::1]:8787')).toThrow(/IP address/);
    expect(() => mailboxOrigin('http://localhost:8787')).toThrow(/dot/);
  });

  it('bounds an upload’s status to what an envelope can describe', () => {
    const entry = (indices: number[]) => ({ attachmentId: newId(), indices });
    const status = (missing: ReturnType<typeof entry>[]) => ({ submissionId: newId(), uploadId: newId(), expiresAt: 1, missing });
    expect(UPLOAD_STATUS_SCHEMA.safeParse(status([entry([0, MAX_ATTACHMENT_CHUNKS - 1])])).success).toBe(true);
    expect(UPLOAD_STATUS_SCHEMA.safeParse(status(Array.from({ length: MAX_ATTACHMENTS }, () => entry([0])))).success).toBe(true);
    expect(UPLOAD_STATUS_SCHEMA.safeParse(status([entry([MAX_ATTACHMENT_CHUNKS])])).success).toBe(false);
    expect(UPLOAD_STATUS_SCHEMA.safeParse(status([entry([])])).success).toBe(false);
    const tooMany = Array.from({ length: MAX_ATTACHMENT_CHUNKS + 1 }, (_, i) => i % MAX_ATTACHMENT_CHUNKS);
    expect(UPLOAD_STATUS_SCHEMA.safeParse(status([entry(tooMany)])).success).toBe(false);
    expect(UPLOAD_STATUS_SCHEMA.safeParse(status(Array.from({ length: MAX_ATTACHMENTS + 1 }, () => entry([0])))).success).toBe(false);
  });

  it('names each operation under one mailbox’s path, and the mailbox itself without one', () => {
    const id = newId();
    expect(mailboxPath(id)).toBe(`/__siteorigin/editorial/v1/mailboxes/${id}`);
    for (const operation of MAILBOX_OPERATIONS)
      expect(mailboxPath(id, operation)).toBe(`/__siteorigin/editorial/v1/mailboxes/${id}/${operation}`);
    expect([...MAILBOX_OPERATIONS].sort()).toEqual(
      [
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
      ].sort()
    );
  });
});

describe('the writer’s page', () => {
  it('is the mailbox origin’s /m/<mailbox ID>, with the link’s secret in the fragment', () => {
    const id = newId();
    const fragment = formatFragment(randomBytes(32));
    expect(formatWriterLink('https://relay.siteorigin.com', id, fragment)).toBe(`https://w.relay.siteorigin.com/m/${id}#${fragment}`);
    expect(formatWriterLink('http://relay.localhost:8787/', id, `#${fragment}`)).toBe(`http://w.relay.localhost:8787/m/${id}#${fragment}`);
    expect(() => formatWriterLink('https://relay.siteorigin.com', 'not-an-id', fragment)).toThrow(/mailbox ID/);
    expect(() => formatWriterLink('https://relay.siteorigin.com', id, 'v1.short')).toThrow(/secret/);
  });

  it('reads its mailbox ID from the path, and nothing else', () => {
    const id = newId();
    expect(parseWriterPath(`/m/${id}`)).toBe(id);
    expect(parseWriterPath(`/m/${id}/`)).toBeNull();
    expect(parseWriterPath(`/m/${id}x`)).toBeNull();
    expect(parseWriterPath(`/x/${id}`)).toBeNull();
    expect(parseWriterPath('/m/')).toBeNull();
  });

  it('asks where at most 32 distinct submissions are at once', () => {
    const ids = (n: number) => Array.from({ length: n }, () => newId());
    expect(STATUS_DATA_SCHEMA.safeParse({ submissionIds: ids(32) }).success).toBe(true);
    expect(STATUS_DATA_SCHEMA.safeParse({ submissionIds: ids(33) }).success).toBe(false);
    expect(STATUS_DATA_SCHEMA.safeParse({ submissionIds: [] }).success).toBe(false);
    const id = newId();
    expect(STATUS_DATA_SCHEMA.safeParse({ submissionIds: [id, id] }).success).toBe(false);
  });
});

async function owner() {
  const signing = await generateSigningKeyPair();
  const encryption = await newRecipientKey();
  return { signing, encryptionKey: encryption.publicKey };
}

describe('creating a mailbox', () => {
  it('names it after its owner’s two keys, so no one else can claim its ID', async () => {
    const a = await owner();
    const b = await owner();
    const keys = { signingKey: a.signing.publicKey, encryptionKey: a.encryptionKey };
    const id = await mailboxIdForKeys(keys);
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(await mailboxIdForKeys({ ...keys })).toBe(id);
    expect(await mailboxIdForKeys({ ...keys, encryptionKey: b.encryptionKey })).not.toBe(id);
    expect(await mailboxIdForKeys({ ...keys, signingKey: b.signing.publicKey })).not.toBe(id);
  });

  it('is signed by the owner for one relay’s origin, and verified only there', async () => {
    const a = await owner();
    const create = await signMailboxCreate(ORIGIN, a.signing, a.encryptionKey);
    expect(create.mailboxId).toBe(await mailboxIdForKeys({ signingKey: a.signing.publicKey, encryptionKey: a.encryptionKey }));
    expect(await verifyMailboxCreate(ORIGIN, create)).toEqual(create);
    // Replayed to another relay, or with either key swapped, it is no creation.
    expect(await verifyMailboxCreate('https://w.other.example', create)).toBeNull();
    const b = await owner();
    expect(await verifyMailboxCreate(ORIGIN, { ...create, encryptionKey: b.encryptionKey })).toBeNull();
    const theirs = await signMailboxCreate(ORIGIN, b.signing, b.encryptionKey);
    expect(await verifyMailboxCreate(ORIGIN, { ...theirs, mailboxId: create.mailboxId })).toBeNull();
    expect(await verifyMailboxCreate(ORIGIN, { ...create, extra: true })).toBeNull();
  });
});

describe('request digests', () => {
  it('bind a challenge to one origin, path and body, whatever order the body’s keys are in', async () => {
    const path = mailboxPath(newId(), 'inbox/list');
    const digest = await requestDigest(ORIGIN, path, { after: 3, limit: 10 });
    expect(await requestDigest(ORIGIN, path, { limit: 10, after: 3 })).toBe(digest);
    expect(await requestDigest(ORIGIN, path, { after: 4, limit: 10 })).not.toBe(digest);
    expect(await requestDigest('https://w.other.example', path, { after: 3, limit: 10 })).not.toBe(digest);
    expect(await requestDigest(ORIGIN, path.replace('inbox/list', 'review/list'), { after: 3, limit: 10 })).not.toBe(digest);
  });
});

describe('owner challenges', () => {
  it('are answered only by the owner’s signing key, for exactly the challenge issued', async () => {
    const a = await owner();
    const challenge: OwnerChallenge = {
      v: 1,
      mailboxId: newId(),
      signingKeyId: await signingKeyId(a.signing.publicKey),
      nonce: toBase64Url(randomBytes(32)),
      expiresAt: Date.now() + 60_000,
      requestDigest: toBase64Url(randomBytes(32))
    };
    const signature = await signOwnerChallenge(a.signing, challenge);
    expect(await verifyOwnerChallenge(a.signing.publicKey, challenge, signature)).toBe(true);
    for (const changed of [
      { ...challenge, requestDigest: toBase64Url(randomBytes(32)) },
      { ...challenge, nonce: toBase64Url(randomBytes(32)) },
      { ...challenge, mailboxId: newId() },
      { ...challenge, expiresAt: challenge.expiresAt + 1 }
    ])
      expect(await verifyOwnerChallenge(a.signing.publicKey, changed, signature)).toBe(false);
    const b = await owner();
    expect(await verifyOwnerChallenge(b.signing.publicKey, challenge, signature)).toBe(false);
    await expect(signOwnerChallenge(b.signing, challenge)).rejects.toThrow();
    expect(await verifyOwnerChallenge('not a key', challenge, signature)).toBe(false);
  });
});

describe('challenge requests', () => {
  it('are signed by the principal’s own key, for one mailbox at one origin', async () => {
    const a = await owner();
    const device = await generateSigningKeyPair();
    const mailboxId = newId();
    const asked = toBase64Url(randomBytes(32));
    const request = await signChallengeRequest(ORIGIN, mailboxId, a.signing, { kind: 'owner' }, asked);
    expect(await verifyChallengeRequest(ORIGIN, mailboxId, a.signing.publicKey, request)).toBe(true);
    // Another key, origin, mailbox, request or principal is no request.
    expect(await verifyChallengeRequest(ORIGIN, mailboxId, device.publicKey, request)).toBe(false);
    expect(await verifyChallengeRequest('https://w.other.example', mailboxId, a.signing.publicKey, request)).toBe(false);
    expect(await verifyChallengeRequest(ORIGIN, newId(), a.signing.publicKey, request)).toBe(false);
    expect(
      await verifyChallengeRequest(ORIGIN, mailboxId, a.signing.publicKey, { ...request, requestDigest: toBase64Url(randomBytes(32)) })
    ).toBe(false);
    expect(await verifyChallengeRequest(ORIGIN, mailboxId, a.signing.publicKey, { ...request, requestId: newId() })).toBe(false);
    const principal = { kind: 'device' as const, grantId: newId(), generation: 1, deviceKeyId: await signingKeyId(device.publicKey) };
    expect(await verifyChallengeRequest(ORIGIN, mailboxId, a.signing.publicKey, { ...request, principal })).toBe(false);
    // A device signs for itself only, and its key must be the one the principal names.
    const own = await signChallengeRequest(ORIGIN, mailboxId, device, principal, asked);
    expect(await verifyChallengeRequest(ORIGIN, mailboxId, device.publicKey, own)).toBe(true);
    expect(await verifyChallengeRequest(ORIGIN, mailboxId, device.publicKey, { ...own, requestId: newId() })).toBe(false);
    await expect(signChallengeRequest(ORIGIN, mailboxId, a.signing, principal, asked)).rejects.toThrow();
    const stranger = await generateSigningKeyPair();
    const forged = { ...(await signChallengeRequest(ORIGIN, mailboxId, stranger, { kind: 'owner' }, asked)), principal };
    expect(await verifyChallengeRequest(ORIGIN, mailboxId, stranger.publicKey, forged)).toBe(false);
  });
});
