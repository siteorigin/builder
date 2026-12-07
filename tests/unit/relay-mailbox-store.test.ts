import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromBase64Url, newId, randomBytes, toBase64Url, type Bytes } from '../../src/shared/editorial/bytes';
import {
  decisionDigest,
  openSubmission,
  recipientKeyId,
  submissionDigest,
  type SealedSubmission
} from '../../src/shared/editorial/envelope';
import { CHUNK_BYTES, MAX_MAILBOX_CIPHERTEXT_BYTES } from '../../src/shared/editorial/limits';
import { CONSUMER_LEASE_MS, MAILBOX_CHALLENGE_MS, type Lease, type Receipt, type UploadStatus } from '../../src/shared/editorial/mailbox';
import { signingKeyId } from '../../src/shared/editorial/signatures';
import { submissionCipherBytes, type GrantRegistration, type SealedInvite } from '../../src/shared/editorial/wire';
import {
  MailboxStore,
  type CheckedProof,
  type Outcome,
  type Sql,
  type SqlValue,
  type VerifiedDecision,
  type VerifiedSubmission
} from '../../relay/src/mailbox-store';
import { MemoryBlobStore } from '../../relay/src/blob-store';
import { MailboxAttachments } from '../../relay/src/mailbox-attachments';
import { DAY, makeWorld, NOW, type World } from './editorial-fixtures';
import { claimFor, decisionAbout, frames64, lookupIdOf, newLink, photoSubmission, writerSubmission } from './mailbox-fixtures';

/**
 * The contributor mailbox's state machine (relay/src/mailbox-store.ts) on an in-memory SQLite database, with the clock
 * in the test's hands: claims, expiry, revocation, quotas, hourly allowances, retries, the owner's fenced lease and
 * decisions. The store takes what the mailbox's object has verified (signatures, frames, digests), so the messages
 * here are sealed for real, and changed only where a test needs many distinct ones.
 */

const HOUR = 60 * 60_000;
const T0 = NOW;
/** How long a link waits to be claimed: the issue's own number, not the constant that implements it. */
const LINK_DAY = 24 * HOUR;

/** The store over node:sqlite, its transactions rolled back when they throw, as Cloudflare's are. */
function memoryStore(db = new DatabaseSync(':memory:')): MailboxStore {
  // Each statement runs when it is executed, as Cloudflare's does, whether or not its rows are read.
  const sql: Sql = {
    exec: (query: string, ...bindings: SqlValue[]) => {
      const rows = db.prepare(query).all(...(bindings as never[])) as Record<string, SqlValue>[];
      return { toArray: () => rows };
    }
  };
  return new MailboxStore(sql, (fn) => {
    db.exec('BEGIN');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  });
}

const nonce = () => toBase64Url(randomBytes(32));
const digest = () => toBase64Url(randomBytes(32));

function body<T>(outcome: Outcome<T>): T {
  if (!outcome.ok) throw new Error(`Expected success, got ${outcome.status} ${outcome.error}`);
  return outcome.body;
}

interface Mailbox {
  world: World;
  store: MailboxStore;
}

async function mailbox(): Promise<Mailbox> {
  const world = await makeWorld();
  const store = memoryStore();
  const created = store.create(
    {
      mailboxId: world.mailboxId,
      signingKey: world.owner.signing.publicKey,
      signingKeyId: await signingKeyId(world.owner.signing.publicKey),
      encryptionKey: world.owner.publicKey,
      encryptionKeyId: await recipientKeyId(world.owner.publicKey)
    },
    T0
  );
  expect(created).toMatchObject({ ok: true, status: 201 });
  return { world, store };
}

/** The owner's proof for one request, from a fresh challenge. */
const owner = (store: MailboxStore, at: number): CheckedProof => ({
  kind: 'owner',
  challenge: body(store.ownerChallenge(digest(), newId(), nonce(), at))
});

/** A bound device's proof for one request, from a fresh challenge. */
async function device(store: MailboxStore, grant: { grantId: string; generation: number }, key: string, at: number): Promise<CheckedProof> {
  const issued = body(store.deviceChallenge({ ...grant, deviceKeyId: await signingKeyId(key) }, digest(), newId(), nonce(), at));
  return { kind: 'device', challenge: issued };
}

const inviteBytes = (sealed: SealedInvite) => fromBase64Url(sealed.iv)!.length + fromBase64Url(sealed.ciphertext)!.length;

/** Register the world's writer (or Editor) link at `at`, and claim it with its device. */
async function enrol(m: Mailbox, who: 'writer' | 'editor', at = T0, claimAt = at) {
  const party = m.world[who];
  const link = await newLink(m.world, party.invitation);
  expect(body(m.store.register(owner(m.store, at), link.registration, link.sealed, inviteBytes(link.sealed), at)).state).toBe('unclaimed');
  const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
  const challenge = body(m.store.claimChallenge(lookupId, nonce(), claimAt));
  const signed = await claimFor(link.fragment, challenge, party.device);
  const claimed = m.store.claim(signed, await signingKeyId(party.device.publicKey), claimAt);
  expect(claimed).toMatchObject({ ok: true, status: 201 });
  return { link, lookupId, signed, claimed: body(claimed) };
}

async function verified(sealed: SealedSubmission): Promise<VerifiedSubmission> {
  return {
    envelope: sealed.envelope,
    digest: await submissionDigest(sealed.envelope),
    body: frames64(sealed.body),
    cipherBytes: submissionCipherBytes(sealed.envelope)
  };
}

/** Another submission like `base`, under a new ID and digest: the store trusts the object's verification of both. */
function another(base: VerifiedSubmission, cipherBytes = base.cipherBytes): VerifiedSubmission {
  return {
    ...base,
    envelope: { ...base.envelope, context: { ...base.envelope.context, submissionId: newId() } },
    digest: digest(),
    cipherBytes
  };
}

async function submit(m: Mailbox, s: VerifiedSubmission, at: number) {
  return m.store.submit(await device(m.store, m.world.writer.scope, m.world.writer.device.publicKey, at), s, at);
}

/** Another grant registration like `base`: a new grant ID and link, the same owner signature (the store trusts it). */
function anotherGrant(base: GrantRegistration, expiresAt = base.header.grant.expiresAt): GrantRegistration {
  return {
    ...base,
    header: { ...base.header, lookupId: digest(), grant: { ...base.header.grant, grantId: newId(), expiresAt } }
  };
}

describe('claiming a link', () => {
  let m: Mailbox;
  beforeEach(async () => {
    m = await mailbox();
  });

  it('binds its grant to the first device, answers that device’s retries as before, and refuses every other device', async () => {
    const link = await newLink(m.world, m.world.writer.invitation);
    body(m.store.register(owner(m.store, T0), link.registration, link.sealed, inviteBytes(link.sealed), T0));
    const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
    expect(body(m.store.openInvite(lookupId, T0))).toEqual({ registration: link.registration, sealed: link.sealed });
    expect(m.store.usage().cipherBytes).toBe(inviteBytes(link.sealed));

    const challenge = body(m.store.claimChallenge(lookupId, nonce(), T0 + 1000));
    const signed = await claimFor(link.fragment, challenge, m.world.writer.device);
    const keyId = await signingKeyId(m.world.writer.device.publicKey);
    const first = m.store.claim(signed, keyId, T0 + 1000);
    expect(first).toEqual({
      ok: true,
      status: 201,
      body: {
        grantId: m.world.writer.scope.grantId,
        generation: 1,
        deviceKeyId: keyId,
        claimedAt: T0 + 1000,
        expiresAt: m.world.writer.scope.expiresAt
      }
    });
    // The link is spent: what it opens is no longer served, and its ciphertext no longer held.
    expect(m.store.openInvite(lookupId, T0 + 2000)).toMatchObject({ ok: false, status: 404 });
    expect(m.store.usage().cipherBytes).toBe(0);

    // The same claim again (its answer was lost) and a fresh one by the same device are answered as the first was.
    expect(m.store.claim(signed, keyId, T0 + 2000)).toEqual({ ...first, status: 200 });
    const again = await claimFor(link.fragment, body(m.store.claimChallenge(lookupId, nonce(), T0 + 3000)), m.world.writer.device);
    expect(m.store.claim(again, keyId, T0 + 3000)).toEqual({ ...first, status: 200 });

    // Anyone else holding the link is refused, however fresh its challenge.
    const thief = await claimFor(link.fragment, body(m.store.claimChallenge(lookupId, nonce(), T0 + 4000)), m.world.editor.device);
    expect(m.store.claim(thief, await signingKeyId(m.world.editor.device.publicKey), T0 + 4000)).toMatchObject({
      ok: false,
      status: 409,
      error: 'claimed'
    });
  });

  it('refuses a claim on a challenge it did not issue, or one that expired', async () => {
    const link = await newLink(m.world, m.world.writer.invitation);
    body(m.store.register(owner(m.store, T0), link.registration, link.sealed, inviteBytes(link.sealed), T0));
    const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
    const challenge = body(m.store.claimChallenge(lookupId, nonce(), T0));
    const forged = await claimFor(link.fragment, { ...challenge, nonce: nonce() }, m.world.writer.device);
    expect(m.store.claim(forged, await signingKeyId(m.world.writer.device.publicKey), T0)).toMatchObject({ error: 'unauthenticated' });
    const late = await claimFor(link.fragment, challenge, m.world.writer.device);
    expect(m.store.claim(late, await signingKeyId(m.world.writer.device.publicKey), challenge.challengeExpiresAt)).toMatchObject({
      error: 'unauthenticated'
    });
  });

  it('lapses 24 hours after it was registered when no one claims it, whatever the owner’s own deadline', async () => {
    const link = await newLink(m.world, m.world.writer.invitation);
    expect(body(m.store.register(owner(m.store, T0), link.registration, link.sealed, inviteBytes(link.sealed), T0)).expiresAt).toBe(
      T0 + LINK_DAY
    );
    const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
    const challenge = body(m.store.claimChallenge(lookupId, nonce(), T0 + LINK_DAY - 60_000));
    const signed = await claimFor(link.fragment, challenge, m.world.writer.device);
    m.store.expireDue(T0 + LINK_DAY);
    expect(m.store.openInvite(lookupId, T0 + LINK_DAY)).toMatchObject({ status: 404 });
    expect(m.store.claim(signed, await signingKeyId(m.world.writer.device.publicKey), T0 + LINK_DAY)).toMatchObject({
      ok: false,
      status: 403,
      error: 'grant_unavailable'
    });
    expect(m.store.usage()).toEqual({ cipherBytes: 0, pendingSubmissions: 0, grants: 0 });
  });

  it('lasts 30 days from its claim once claimed, however long the owner gave it, and its device is refused after', async () => {
    const long = anotherGrant((await newLink(m.world, m.world.writer.invitation)).registration, T0 + 300 * DAY);
    const sealed = { iv: toBase64Url(randomBytes(12)), ciphertext: toBase64Url(randomBytes(64)) };
    body(m.store.register(owner(m.store, T0), long, sealed, 76, T0));
    const grantId = long.header.grant.grantId;
    // The claim's own signatures are the object's to check; the store binds the device a verified claim names.
    const challenge = body(m.store.claimChallenge(long.header.lookupId, nonce(), T0 + HOUR));
    const claim = { ...challenge, deviceKey: m.world.writer.device.publicKey };
    const claimed = body(
      m.store.claim({ claim, bootstrapSignature: '', deviceSignature: '' }, await signingKeyId(claim.deviceKey), T0 + HOUR)
    );
    expect(claimed.expiresAt).toBe(T0 + HOUR + 30 * DAY);
    const deviceKeyId = await signingKeyId(m.world.writer.device.publicKey);
    expect(m.store.deviceChallenge({ grantId, generation: 1, deviceKeyId }, digest(), newId(), nonce(), claimed.expiresAt - 1).ok).toBe(
      true
    );
    m.store.expireDue(claimed.expiresAt);
    expect(m.store.deviceChallenge({ grantId, generation: 1, deviceKeyId }, digest(), newId(), nonce(), claimed.expiresAt)).toMatchObject({
      status: 403,
      error: 'grant_unavailable'
    });
  });

  it('ends at once when revoked: open proofs are refused, queued work stays for the owner, and revoking again changes nothing', async () => {
    const { claimed } = await enrol(m, 'writer');
    const queued = body(await submit(m, await verified(await writerSubmission(m.world, T0)), T0 + 1000));
    const pending = await device(m.store, m.world.writer.scope, m.world.writer.device.publicKey, T0 + 2000);
    const revoked = m.store.revoke(owner(m.store, T0 + 3000), claimed.grantId, 1, T0 + 3000);
    expect(revoked).toMatchObject({ ok: true, status: 200, body: { state: 'revoked', generation: 1 } });
    expect(m.store.submit(pending, another(await verified(await writerSubmission(m.world, T0))), T0 + 3000)).toMatchObject({ ok: false });
    expect(
      m.store.deviceChallenge(
        { grantId: claimed.grantId, generation: 1, deviceKeyId: claimed.deviceKeyId },
        digest(),
        newId(),
        nonce(),
        T0 + 4000
      )
    ).toMatchObject({ status: 403, error: 'grant_unavailable' });
    expect(body(m.store.list(owner(m.store, T0 + 4000), 'inbox', 0, undefined, T0 + 4000)).items).toEqual([queued]);
    expect(m.store.revoke(owner(m.store, T0 + 5000), claimed.grantId, 1, T0 + 5000)).toEqual({ ...revoked });
    expect(m.store.usage().grants).toBe(0);
  });

  it('is replaced by a reissue under a later generation; an older generation or another registration under the same is refused', async () => {
    const first = await enrol(m, 'writer');
    // The same registration again is a retry, answered with the grant as it stands; another under its generation is not.
    const again = m.store.register(
      owner(m.store, T0 + 1),
      first.link.registration,
      first.link.sealed,
      inviteBytes(first.link.sealed),
      T0 + 1
    );
    expect(again).toMatchObject({ ok: true, status: 200, body: { generation: 1, state: 'claimed' } });
    const other = { ...first.link.registration, header: { ...first.link.registration.header, lookupId: digest() } };
    expect(m.store.register(owner(m.store, T0 + 1), other, first.link.sealed, 100, T0 + 1)).toMatchObject({
      status: 409,
      error: 'conflict'
    });
    const reissued = {
      ...first.link.registration,
      header: { ...first.link.registration.header, lookupId: digest(), grant: { ...first.link.registration.header.grant, generation: 2 } }
    };
    expect(body(m.store.register(owner(m.store, T0 + 2), reissued, first.link.sealed, 100, T0 + 2))).toMatchObject({
      generation: 2,
      state: 'unclaimed'
    });
    // The old generation's device and link are done with; the old registration cannot bring it back.
    expect(
      m.store.deviceChallenge(
        { grantId: first.claimed.grantId, generation: 1, deviceKeyId: first.claimed.deviceKeyId },
        digest(),
        newId(),
        nonce(),
        T0 + 3
      )
    ).toMatchObject({ error: 'grant_unavailable' });
    expect(m.store.openInvite(first.lookupId, T0 + 3)).toMatchObject({ status: 404 });
    expect(
      m.store.register(owner(m.store, T0 + 4), first.link.registration, first.link.sealed, inviteBytes(first.link.sealed), T0 + 4)
    ).toMatchObject({ status: 409, error: 'generation' });
    // The same registration again is a retry.
    expect(m.store.register(owner(m.store, T0 + 5), reissued, first.link.sealed, 100, T0 + 5)).toMatchObject({ ok: true, status: 200 });
    expect(m.store.usage()).toEqual({ cipherBytes: 100, pendingSubmissions: 0, grants: 1 });
  });
});

describe('submissions', () => {
  let m: Mailbox;
  let base: VerifiedSubmission;
  let writer: Awaited<ReturnType<typeof enrol>>;
  beforeEach(async () => {
    m = await mailbox();
    writer = await enrol(m, 'writer');
    base = await verified(await writerSubmission(m.world, T0));
  });

  it('answers a retry with its first receipt, stored and counted once, and refuses the same ID with other content', async () => {
    const first = m.store.submit(await device(m.store, m.world.writer.scope, m.world.writer.device.publicKey, T0), base, T0);
    expect(first).toMatchObject({
      ok: true,
      status: 201,
      body: { kind: 'submission', seq: 1, acceptedAt: T0, expiresAt: T0 + 30 * DAY }
    });
    expect(await submit(m, base, T0 + 5000)).toEqual({ ...first, status: 200 });
    expect(m.store.usage().pendingSubmissions).toBe(1);
    expect(await submit(m, { ...base, digest: digest() }, T0 + 6000)).toMatchObject({ ok: false, status: 409, error: 'conflict' });
    // Retries are never counted against the hour.
    for (let i = 0; i < 20; i++) expect((await submit(m, base, T0 + 7000 + i)).status).toBe(200);
    expect((await submit(m, another(base), T0 + 8000)).status).toBe(201);
  });

  it('lets one grant send 10 new messages in any hour, and says when it may send the next', async () => {
    for (let i = 0; i < 10; i++) expect((await submit(m, another(base), T0 + i * 60_000)).status).toBe(201);
    expect(await submit(m, another(base), T0 + 30 * 60_000)).toEqual({
      ok: false,
      status: 429,
      error: 'rate_limited',
      limit: 'grant',
      retryAfter: 1800
    });
    expect((await submit(m, another(base), T0 + HOUR - 1)).status).toBe(429);
    expect((await submit(m, another(base), T0 + HOUR)).status).toBe(201);
  });

  it('lets all of a mailbox’s grants together send 40 new messages in any hour', async () => {
    const writers = [m.world.writer];
    for (let i = 0; i < 4; i++) {
      const world = await makeWorld();
      // Each further writer is the world's writer's grant under another ID, claimed by its own device.
      const scope = { ...m.world.writer.scope, grantId: newId() };
      const link = await newLink(m.world, { ...m.world.writer.invitation, grant: { ...m.world.writer.invitation.grant, scope } });
      body(m.store.register(owner(m.store, T0), link.registration, link.sealed, inviteBytes(link.sealed), T0));
      const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
      const signed = await claimFor(link.fragment, body(m.store.claimChallenge(lookupId, nonce(), T0)), world.writer.device);
      body(m.store.claim(signed, await signingKeyId(world.writer.device.publicKey), T0));
      writers.push({ ...m.world.writer, scope, device: world.writer.device });
    }
    let sent = 0;
    for (const writer of writers.slice(0, 4))
      for (let i = 0; i < 10; i++) {
        const s = another(base);
        s.envelope = {
          ...s.envelope,
          context: { ...s.envelope.context, grantId: writer.scope.grantId, deviceKeyId: await signingKeyId(writer.device.publicKey) }
        };
        expect(m.store.submit(await device(m.store, writer.scope, writer.device.publicKey, T0 + sent), s, T0 + sent).status).toBe(201);
        sent++;
      }
    const fifth = writers[4];
    const s = another(base);
    s.envelope = {
      ...s.envelope,
      context: { ...s.envelope.context, grantId: fifth.scope.grantId, deviceKeyId: await signingKeyId(fifth.device.publicKey) }
    };
    expect(m.store.submit(await device(m.store, fifth.scope, fifth.device.publicKey, T0 + 100), s, T0 + 100)).toMatchObject({
      status: 429,
      limit: 'mailbox'
    });
  });

  it('holds at most 100 submissions waiting for the owner, and takes more once the owner collects some', async () => {
    const lease = body(m.store.acquireLease(owner(m.store, T0), newId(), T0)).lease;
    let at = T0;
    for (let i = 0; i < 100; i++) {
      if (i % 10 === 0) at += HOUR;
      expect((await submit(m, another(base), at)).status).toBe(201);
    }
    at += HOUR;
    expect(await submit(m, another(base), at)).toMatchObject({ ok: false, status: 409, error: 'quota_exceeded', limit: 'submissions' });
    const renewed = body(m.store.acquireLease(owner(m.store, at), lease.holderId, at)).lease;
    const oldest = body(m.store.list(owner(m.store, at), 'inbox', 0, 1, at)).items[0];
    expect(m.store.ack(owner(m.store, at), renewed, oldest.seq, oldest.messageId, oldest.digest, at)).toMatchObject({
      ok: true,
      status: 204
    });
    expect((await submit(m, another(base), at)).status).toBe(201);
  });

  it('holds at most 128 MiB of ciphertext, sealed invitations and messages together', async () => {
    const editor = await newLink(m.world, m.world.editor.invitation);
    const half = MAX_MAILBOX_CIPHERTEXT_BYTES / 2;
    body(m.store.register(owner(m.store, T0), editor.registration, editor.sealed, half, T0));
    expect((await submit(m, another(base, half - 1000), T0)).status).toBe(201);
    expect(await submit(m, another(base, 1001), T0)).toMatchObject({ status: 409, error: 'quota_exceeded', limit: 'ciphertext' });
    expect((await submit(m, another(base, 1000), T0)).status).toBe(201);
    expect(m.store.usage().cipherBytes).toBe(MAX_MAILBOX_CIPHERTEXT_BYTES);
  });

  it('holds at most 32 active grants; a revoked one makes room', async () => {
    const template = (await newLink(m.world, m.world.editor.invitation)).registration;
    const sealed = { iv: toBase64Url(randomBytes(12)), ciphertext: toBase64Url(randomBytes(32)) };
    const registered: GrantRegistration[] = [];
    for (let i = 1; i < 32; i++) {
      const r = anotherGrant(template);
      expect(m.store.register(owner(m.store, T0), r, sealed, 44, T0).status).toBe(201);
      registered.push(r);
    }
    expect(m.store.usage().grants).toBe(32);
    expect(m.store.register(owner(m.store, T0), anotherGrant(template), sealed, 44, T0)).toMatchObject({
      status: 409,
      error: 'quota_exceeded',
      limit: 'grants'
    });
    body(m.store.revoke(owner(m.store, T0), registered[0].header.grant.grantId, 1, T0));
    expect(m.store.register(owner(m.store, T0), anotherGrant(template), sealed, 44, T0).status).toBe(201);
  });

  it('gives the owner back exactly the envelope and frames it stored, with the proof of the device that signed them', async () => {
    const receipt = body(await submit(m, base, T0));
    const message = body(m.store.fetch(owner(m.store, T0), 'inbox', receipt.seq, T0));
    expect(message).toEqual({
      receipt,
      envelope: base.envelope,
      body: base.body,
      signer: { registration: writer.link.registration, claim: writer.signed }
    });
  });
});

describe('the owner’s consumer lease', () => {
  let m: Mailbox;
  beforeEach(async () => {
    m = await mailbox();
    await enrol(m, 'writer');
  });

  it('is held by one consumer at a time, renewed under a new generation, and taken over only once it lapses or is released', async () => {
    const a = newId();
    const b = newId();
    const first = body(m.store.acquireLease(owner(m.store, T0), a, T0));
    expect(first).toEqual({ lease: { holderId: a, generation: 1 }, expiresAt: T0 + 60_000 });
    // The holder asking again (its answer was lost) gets the same lease, not a longer one.
    expect(body(m.store.acquireLease(owner(m.store, T0 + 10), a, T0 + 10))).toEqual(first);
    expect(m.store.acquireLease(owner(m.store, T0 + 10), b, T0 + 10)).toMatchObject({ status: 409, error: 'lease_held' });
    const renewed = body(m.store.renewLease(owner(m.store, T0 + 30_000), first.lease, T0 + 30_000));
    expect(renewed).toEqual({ lease: { holderId: a, generation: 2 }, expiresAt: T0 + 30_000 + CONSUMER_LEASE_MS });
    expect(m.store.renewLease(owner(m.store, T0 + 30_001), first.lease, T0 + 30_001)).toMatchObject({ status: 409, error: 'stale_lease' });
    expect(m.store.acquireLease(owner(m.store, renewed.expiresAt - 1), b, renewed.expiresAt - 1)).toMatchObject({ error: 'lease_held' });
    const taken = body(m.store.acquireLease(owner(m.store, renewed.expiresAt), b, renewed.expiresAt));
    expect(taken.lease).toEqual({ holderId: b, generation: 3 });
    expect(m.store.renewLease(owner(m.store, renewed.expiresAt), renewed.lease, renewed.expiresAt)).toMatchObject({ error: 'stale_lease' });
    expect(m.store.releaseLease(owner(m.store, renewed.expiresAt + 1), taken.lease, renewed.expiresAt + 1)).toMatchObject({ status: 204 });
    expect(body(m.store.acquireLease(owner(m.store, renewed.expiresAt + 2), a, renewed.expiresAt + 2)).lease).toEqual({
      holderId: a,
      generation: 4
    });
  });

  it('fences acknowledgements: a consumer that lost the lease cannot acknowledge, and the message stays for the one that took it', async () => {
    const sub = await verified(await writerSubmission(m.world, T0));
    const receipt = body(await submit(m, sub, T0));
    const a = body(m.store.acquireLease(owner(m.store, T0), newId(), T0)).lease;
    // A fetches the message, then lapses; B takes the lease. A's late acknowledgement is refused.
    expect(body(m.store.fetch(owner(m.store, T0 + 1), 'inbox', receipt.seq, T0 + 1)).receipt).toEqual(receipt);
    // At the very moment it lapses, A's lease is already no lease.
    expect(m.store.ack(owner(m.store, T0 + 60_000), a, receipt.seq, receipt.messageId, receipt.digest, T0 + 60_000)).toMatchObject({
      error: 'stale_lease'
    });
    const later = T0 + CONSUMER_LEASE_MS + 5;
    m.store.expireDue(later);
    const b = body(m.store.acquireLease(owner(m.store, later), newId(), later)).lease;
    // Nor can one that names B's generation without being B.
    expect(
      m.store.ack(owner(m.store, later), { ...b, holderId: newId() }, receipt.seq, receipt.messageId, receipt.digest, later)
    ).toMatchObject({
      status: 409,
      error: 'stale_lease'
    });
    expect(m.store.ack(owner(m.store, later), a, receipt.seq, receipt.messageId, receipt.digest, later)).toMatchObject({
      status: 409,
      error: 'stale_lease'
    });
    expect(body(m.store.fetch(owner(m.store, later), 'inbox', receipt.seq, later)).receipt).toEqual(receipt);
    // B acknowledges it: it leaves the inbox, and acknowledging it again is answered the same; A still cannot.
    expect(m.store.ack(owner(m.store, later), b, receipt.seq, receipt.messageId, digest(), later)).toMatchObject({
      status: 409,
      error: 'conflict'
    });
    expect(m.store.ack(owner(m.store, later), b, receipt.seq, receipt.messageId, receipt.digest, later)).toMatchObject({
      ok: true,
      status: 204
    });
    expect(m.store.ack(owner(m.store, later), b, receipt.seq, receipt.messageId, receipt.digest, later)).toMatchObject({
      ok: true,
      status: 204
    });
    expect(m.store.ack(owner(m.store, later), a, receipt.seq, receipt.messageId, receipt.digest, later)).toMatchObject({
      error: 'stale_lease'
    });
    expect(body(m.store.list(owner(m.store, later), 'inbox', 0, undefined, later)).items).toEqual([]);
    expect(m.store.usage()).toMatchObject({ cipherBytes: 0, pendingSubmissions: 0 });
    // The writer retrying it afterwards gets its first receipt back, with nothing stored or counted again.
    expect(await submit(m, sub, later)).toEqual({ ok: true, status: 200, body: receipt });
    expect(body(m.store.list(owner(m.store, later), 'inbox', 0, undefined, later)).items).toEqual([]);
  });

  it('lists the inbox in pages by sequence number', async () => {
    const base = await verified(await writerSubmission(m.world, T0));
    const receipts = [];
    for (let i = 0; i < 5; i++) receipts.push(body(await submit(m, another(base), T0 + i)));
    const first = body(m.store.list(owner(m.store, T0 + 10), 'inbox', 0, 2, T0 + 10));
    expect(first).toEqual({ items: receipts.slice(0, 2), next: receipts[1].seq });
    const rest = body(m.store.list(owner(m.store, T0 + 10), 'inbox', first.next, 100, T0 + 10));
    expect(rest).toEqual({ items: receipts.slice(2), next: receipts[4].seq });
    expect(body(m.store.list(owner(m.store, T0 + 10), 'inbox', rest.next, 100, T0 + 10))).toEqual({ items: [], next: rest.next });
  });
});

describe('decisions and replies', () => {
  let m: Mailbox;
  let sealed: SealedSubmission;
  let receipt: { seq: number; messageId: string; digest: string };
  let lease: Lease;
  beforeEach(async () => {
    m = await mailbox();
    await enrol(m, 'writer');
    await enrol(m, 'editor');
    sealed = await writerSubmission(m.world, T0);
    receipt = body(await submit(m, await verified(sealed), T0));
    lease = body(m.store.acquireLease(owner(m.store, T0), newId(), T0)).lease;
  });

  const decision = async (signer: 'owner' | 'editor', at: number, writer = true): Promise<VerifiedDecision> => {
    const d = await decisionAbout(m.world, sealed.envelope, signer, at, writer);
    return {
      envelope: d.envelope,
      digest: await decisionDigest(d.envelope),
      body: frames64(d.body),
      cipherBytes: submissionCipherBytes({ body: d.envelope.body, attachments: [], wraps: d.envelope.wraps })
    };
  };
  const editor = (at: number) => device(m.store, m.world.editor.scope, m.world.editor.device.publicKey, at);
  const writer = (at: number) => device(m.store, m.world.writer.scope, m.world.writer.device.publicKey, at);

  it('shows an Editor only the submissions it was named to review, while they wait for the owner', async () => {
    expect(body(m.store.list(await editor(T0), 'review', 0, undefined, T0)).items).toEqual([receipt]);
    const fetched = body(m.store.fetch(await editor(T0), 'review', receipt.seq, T0));
    expect(fetched.envelope).toEqual(sealed.envelope);
    expect(m.store.list(await writer(T0), 'review', 0, undefined, T0)).toMatchObject({ status: 403 });
    m.store.ack(owner(m.store, T0), lease, receipt.seq, receipt.messageId, receipt.digest, T0);
    expect(body(m.store.list(await editor(T0), 'review', 0, undefined, T0)).items).toEqual([]);
  });

  it('takes the owner’s decision after the owner collected the submission, and keeps it for the writer after the owner collects it too', async () => {
    m.store.ack(owner(m.store, T0), lease, receipt.seq, receipt.messageId, receipt.digest, T0);
    const d = await decision('owner', T0 + DAY);
    const reply = body(m.store.decide(owner(m.store, T0 + DAY), d, T0 + DAY));
    expect(reply).toMatchObject({ kind: 'decision', messageId: d.envelope.context.decisionId });
    expect(m.store.decide(owner(m.store, T0 + DAY), d, T0 + DAY)).toEqual({ ok: true, status: 200, body: reply });
    expect(body(m.store.list(await writer(T0 + DAY), 'replies', 0, undefined, T0 + DAY)).items).toEqual([reply]);
    const renewed = body(m.store.acquireLease(owner(m.store, T0 + DAY), newId(), T0 + DAY)).lease;
    body(m.store.ack(owner(m.store, T0 + DAY), renewed, reply.seq, reply.messageId, reply.digest, T0 + DAY));
    expect(body(m.store.list(owner(m.store, T0 + DAY), 'inbox', 0, undefined, T0 + DAY)).items).toEqual([]);
    const kept = body(m.store.fetch(await writer(T0 + DAY), 'replies', reply.seq, T0 + DAY));
    expect(kept).toMatchObject({ receipt: reply, envelope: d.envelope, body: d.body, signer: null });
    // Once the writer's grant ends, nothing can fetch the reply, so it goes.
    body(m.store.revoke(owner(m.store, T0 + DAY), m.world.writer.scope.grantId, 1, T0 + DAY));
    expect(m.store.usage().cipherBytes).toBe(0);
  });

  it('takes a named Editor’s decision with its signer’s proof, counted against its hour, and refuses one about another version', async () => {
    const d = await decision('editor', T0 + 1000);
    const reply = body(m.store.decide(await editor(T0 + 1000), d, T0 + 1000));
    const fetched = body(m.store.fetch(owner(m.store, T0 + 1000), 'inbox', reply.seq, T0 + 1000));
    expect(fetched.signer?.claim.claim.deviceKey).toBe(m.world.editor.device.publicKey);
    const other = await decision('editor', T0 + 2000);
    const tampered = {
      ...other,
      envelope: {
        ...other.envelope,
        context: { ...other.envelope.context, subject: { ...other.envelope.context.subject, envelopeDigest: digest() } }
      }
    };
    expect(m.store.decide(await editor(T0 + 2000), tampered, T0 + 2000)).toMatchObject({ status: 422, error: 'invalid_message' });
    // An Editor's proof cannot carry the owner's decision, nor the owner's an Editor's.
    expect(m.store.decide(await editor(T0 + 3000), await decision('owner', T0 + 3000), T0 + 3000)).toMatchObject({ status: 400 });
    expect(m.store.decide(owner(m.store, T0 + 3000), await decision('editor', T0 + 3000), T0 + 3000)).toMatchObject({ status: 400 });
  });

  it('refuses a decision by an Editor whose grant has ended', async () => {
    const d = await decision('editor', T0 + 1000);
    const proof = await editor(T0 + 1000);
    body(m.store.revoke(owner(m.store, T0 + 1000), m.world.editor.scope.grantId, 1, T0 + 1000));
    expect(m.store.decide(proof, d, T0 + 1000)).toMatchObject({ ok: false, status: 403, error: 'grant_unavailable' });
  });
});

describe('where a writer’s submissions are', () => {
  let m: Mailbox;
  let lease: Lease;
  beforeEach(async () => {
    m = await mailbox();
    await enrol(m, 'writer');
    await enrol(m, 'editor');
    lease = body(m.store.acquireLease(owner(m.store, T0), newId(), T0)).lease;
  });
  const writer = (at: number) => device(m.store, m.world.writer.scope, m.world.writer.device.publicKey, at);
  const status = async (ids: string[], at: number) => body(m.store.submissionStatus(await writer(at), ids, at)).items;

  it('says queued until the owner acknowledges it, received after, and unknown for anything this grant did not send', async () => {
    const receipt = body(await submit(m, await verified(await writerSubmission(m.world, T0)), T0));
    const never = newId();
    expect(await status([receipt.messageId, never], T0 + 1000)).toEqual([
      { submissionId: receipt.messageId, state: 'queued', receipt },
      { submissionId: never, state: 'unknown' }
    ]);
    // Fetched is not received: the owner's Builder may yet fail to take it.
    body(m.store.fetch(owner(m.store, T0 + 2000), 'inbox', receipt.seq, T0 + 2000));
    expect((await status([receipt.messageId], T0 + 2000))[0].state).toBe('queued');
    body(m.store.ack(owner(m.store, T0 + 3000), lease, receipt.seq, receipt.messageId, receipt.digest, T0 + 3000));
    expect(await status([receipt.messageId], T0 + 4000)).toEqual([
      { submissionId: receipt.messageId, state: 'received', receipt, receivedAt: T0 + 3000 }
    ]);
    // Another grant's device learns nothing of it, and the owner is not a device.
    const editor = await device(m.store, m.world.editor.scope, m.world.editor.device.publicKey, T0 + 5000);
    expect(body(m.store.submissionStatus(editor, [receipt.messageId], T0 + 5000)).items).toEqual([
      { submissionId: receipt.messageId, state: 'unknown' }
    ]);
    expect(m.store.submissionStatus(owner(m.store, T0 + 5000), [receipt.messageId], T0 + 5000)).toMatchObject({
      ok: false,
      status: 401,
      error: 'unauthenticated'
    });
  });

  it('knows nothing of an upload still open: only a receipt queues a submission', async () => {
    const { sealed } = await photoSubmission(m.world, T0, [2000]);
    const opened = m.store.openUpload(await writer(T0), await verified(sealed), newId(), T0);
    expect(opened).toMatchObject({ ok: true, status: 202 });
    expect(await status([sealed.envelope.context.submissionId], T0 + 1000)).toEqual([
      { submissionId: sealed.envelope.context.submissionId, state: 'unknown' }
    ]);
  });
});

describe('time', () => {
  it('lets a message’s ciphertext go after 30 days and its receipt after 35, and always knows the next deadline', async () => {
    const m = await mailbox();
    const { claimed } = await enrol(m, 'writer');
    const sub = await verified(await writerSubmission(m.world, T0));
    const receipt = body(await submit(m, sub, T0 + 1000));
    // The earliest thing due is the claim challenge the claim left behind, then the writer's own proof's.
    expect(m.store.nextDeadline()).toBeLessThan(T0 + DAY);
    m.store.expireDue(T0 + DAY);
    expect(m.store.nextDeadline()).toBe(Math.min(claimed.expiresAt, receipt.expiresAt));
    m.store.expireDue(receipt.expiresAt);
    expect(m.store.usage()).toEqual({ cipherBytes: 0, pendingSubmissions: 0, grants: 0 });
    expect(m.store.fetch(owner(m.store, receipt.expiresAt), 'inbox', receipt.seq, receipt.expiresAt)).toMatchObject({ status: 404 });
    // Once the owner's challenge for that fetch has run out, the receipt is next: it goes 35 days after it was accepted.
    expect(receipt.expiresAt).toBe(receipt.acceptedAt + 30 * DAY);
    expect(m.store.nextDeadline()).toBe(receipt.expiresAt + MAILBOX_CHALLENGE_MS);
    m.store.expireDue(receipt.expiresAt + MAILBOX_CHALLENGE_MS);
    expect(m.store.nextDeadline()).toBe(receipt.acceptedAt + 35 * DAY);
    m.store.expireDue(receipt.acceptedAt + 35 * DAY);
    // Running the purge twice changes nothing more. The lapsed grant's record (its ID and last generation) is kept as
    // long as a registration of it could still be accepted: 366 days from the purge that retired it.
    m.store.expireDue(receipt.acceptedAt + 35 * DAY);
    expect(claimed.expiresAt).toBeLessThan(receipt.expiresAt);
    expect(m.store.nextDeadline()).toBe(receipt.expiresAt + 366 * DAY);
    m.store.expireDue(receipt.expiresAt + 366 * DAY);
    expect(m.store.nextDeadline()).toBeNull();
  });
});

describe('a mailbox no one created', () => {
  it('makes no tables, and answers every request as for no mailbox', () => {
    const db = new DatabaseSync(':memory:');
    const store = memoryStore(db);
    expect(store.owner()).toBeNull();
    expect(store.ownerChallenge(digest(), newId(), nonce(), T0)).toMatchObject({ ok: false, status: 404, error: 'no_mailbox' });
    expect(store.openInvite(digest(), T0)).toMatchObject({ ok: false, status: 404 });
    expect(store.claimChallenge(digest(), nonce(), T0)).toMatchObject({ ok: false, status: 404, error: 'no_mailbox' });
    expect(store.linkRegistration(digest(), T0)).toBeNull();
    expect(store.deviceGrant(newId())).toBeNull();
    // Every other request is refused before it reads anything it was given.
    const anything = {} as never;
    for (const refused of [
      store.deviceChallenge(anything, digest(), newId(), nonce(), T0),
      store.register(anything, anything, anything, 0, T0),
      store.revoke(anything, newId(), 1, T0),
      store.claim(anything, digest(), T0),
      store.submit(anything, anything, T0),
      store.decide(anything, anything, T0),
      store.list(anything, 'inbox', 0, undefined, T0),
      store.fetch(anything, 'review', 1, T0),
      store.acquireLease(anything, newId(), T0),
      store.renewLease(anything, anything, T0),
      store.releaseLease(anything, anything, T0),
      store.ack(anything, anything, 1, newId(), digest(), T0)
    ])
      expect(refused).toMatchObject({ ok: false, status: 404, error: 'no_mailbox' });
    store.expireDue(T0);
    expect(store.nextDeadline()).toBeNull();
    expect(db.prepare('SELECT name FROM sqlite_master').all()).toEqual([]);
  });
});

describe('challenges', () => {
  it('answer the same attempt again with its challenge, spent or not, and hold at most 8 open for the owner', async () => {
    const m = await mailbox();
    const asked = digest();
    const attempt = newId();
    const first = body(m.store.ownerChallenge(asked, attempt, nonce(), T0));
    expect(body(m.store.ownerChallenge(asked, attempt, nonce(), T0 + 1000))).toEqual(first);
    // A second attempt at the same request gets its own challenge, so the two never race for one.
    const second = body(m.store.ownerChallenge(asked, newId(), nonce(), T0));
    expect(second.nonce).not.toBe(first.nonce);
    // An attempt ID names one request: under another request it is a new attempt.
    expect(body(m.store.ownerChallenge(digest(), attempt, nonce(), T0)).nonce).not.toBe(first.nonce);
    for (let i = 3; i < 8; i++) body(m.store.ownerChallenge(digest(), newId(), nonce(), T0));
    expect(m.store.ownerChallenge(digest(), newId(), nonce(), T0)).toEqual({
      ok: false,
      status: 429,
      error: 'challenges_full',
      retryAfter: 120
    });
    // The open one is still answered; once spent it is still the one answered, so a replay never takes a slot.
    expect(body(m.store.ownerChallenge(asked, attempt, nonce(), T0 + 2000))).toEqual(first);
    body(m.store.acquireLease({ kind: 'owner', challenge: first }, newId(), T0 + 2000));
    expect(body(m.store.ownerChallenge(asked, attempt, nonce(), T0 + 3000))).toEqual(first);
    expect(m.store.acquireLease({ kind: 'owner', challenge: first }, newId(), T0 + 3000)).toMatchObject({ status: 401 });
    // The slots come back as challenges run out (two minutes).
    expect(m.store.ownerChallenge(digest(), newId(), nonce(), T0 + 2 * 60_000).ok).toBe(true);
  });

  it('answer a device’s same attempt again with its challenge, and a new attempt with a new one', async () => {
    const m = await mailbox();
    const { claimed } = await enrol(m, 'writer');
    const principal = { grantId: claimed.grantId, generation: 1, deviceKeyId: claimed.deviceKeyId };
    const asked = digest();
    const attempt = newId();
    const first = body(m.store.deviceChallenge(principal, asked, attempt, nonce(), T0));
    expect(body(m.store.deviceChallenge(principal, asked, attempt, nonce(), T0 + 1000))).toEqual(first);
    expect(body(m.store.deviceChallenge(principal, asked, newId(), nonce(), T0 + 1000)).nonce).not.toBe(first.nonce);
    // Spent, it is still the one answered.
    body(m.store.list({ kind: 'device', challenge: first }, 'replies', 0, undefined, T0 + 2000));
    expect(body(m.store.deviceChallenge(principal, asked, attempt, nonce(), T0 + 3000))).toEqual(first);
  });
});

describe('ending a grant', () => {
  let m: Mailbox;
  beforeEach(async () => {
    m = await mailbox();
  });

  it('through a later generation refuses that generation’s registration when it arrives late', async () => {
    const first = await enrol(m, 'writer');
    const grant = first.link.registration.header.grant;
    const late = {
      ...first.link.registration,
      header: { ...first.link.registration.header, lookupId: digest(), grant: { ...grant, generation: 2 } }
    };
    expect(m.store.revoke(owner(m.store, T0 + 1), grant.grantId, 2, T0 + 1)).toMatchObject({
      ok: true,
      body: { state: 'revoked', generation: 2 }
    });
    expect(m.store.register(owner(m.store, T0 + 2), late, first.link.sealed, 100, T0 + 2)).toMatchObject({
      status: 409,
      error: 'conflict'
    });
    expect(
      m.store.deviceChallenge(
        { grantId: grant.grantId, generation: 1, deviceKeyId: first.claimed.deviceKeyId },
        digest(),
        newId(),
        nonce(),
        T0 + 2
      )
    ).toMatchObject({
      error: 'grant_unavailable'
    });
    // Revoking again, under the generation it ended or an earlier one, answers with the grant as it stands.
    expect(m.store.revoke(owner(m.store, T0 + 3), grant.grantId, 1, T0 + 3)).toMatchObject({
      ok: true,
      body: { state: 'revoked', generation: 2 }
    });
    // A later reissue is the owner's to make; then an earlier generation names one already replaced.
    const reissued = { ...late, header: { ...late.header, lookupId: digest(), grant: { ...grant, generation: 3 } } };
    expect(m.store.register(owner(m.store, T0 + 4), reissued, first.link.sealed, 100, T0 + 4)).toMatchObject({ status: 201 });
    expect(m.store.revoke(owner(m.store, T0 + 5), grant.grantId, 2, T0 + 5)).toMatchObject({ status: 409, error: 'generation' });
  });

  it('before its registration arrives fences it off, so the registration never can', async () => {
    const link = await newLink(m.world, m.world.writer.invitation);
    const grantId = link.registration.header.grant.grantId;
    expect(m.store.revoke(owner(m.store, T0), grantId, 1, T0)).toEqual({
      ok: true,
      status: 200,
      body: { grantId, generation: 1, state: 'revoked', expiresAt: T0 }
    });
    // Once the owner's challenges have run out, the fence's year is all the mailbox has left to keep.
    const t = T0 + 2 * 60_000;
    m.store.expireDue(t);
    expect(m.store.nextDeadline()).toBe(T0 + 366 * DAY);
    const sealedBytes = inviteBytes(link.sealed);
    expect(m.store.register(owner(m.store, t + 1), link.registration, link.sealed, sealedBytes, t + 1)).toMatchObject({
      status: 409,
      error: 'generation'
    });
    expect(m.store.openInvite(await lookupIdOf(link.fragment, m.world.mailboxId), t + 1)).toMatchObject({ status: 404 });
    // Revoking again never lowers the fence; a later generation the owner issues is registered, and ends the fence.
    expect(body(m.store.revoke(owner(m.store, t + 2), grantId, 3, t + 2))).toMatchObject({ generation: 3, expiresAt: t + 2 });
    expect(body(m.store.revoke(owner(m.store, t + 3), grantId, 2, t + 3))).toMatchObject({ generation: 3, expiresAt: t + 2 });
    const at = (generation: number) => ({
      ...link.registration,
      header: { ...link.registration.header, lookupId: digest(), grant: { ...link.registration.header.grant, generation } }
    });
    expect(m.store.register(owner(m.store, t + 4), at(3), link.sealed, sealedBytes, t + 4)).toMatchObject({ status: 409 });
    expect(m.store.register(owner(m.store, t + 5), at(4), link.sealed, sealedBytes, t + 5)).toMatchObject({ status: 201 });
    m.store.expireDue(t + 5 + 2 * 60_000);
    expect(m.store.nextDeadline()).toBe(t + 5 + 24 * HOUR);
    // An unknown grant's fence is forgotten after the year a registration of it could still be accepted.
    const stray = newId();
    const then = t + 6 + 366 * DAY;
    body(m.store.revoke(owner(m.store, t + 6), stray, 2, t + 6));
    m.store.expireDue(then);
    expect(body(m.store.revoke(owner(m.store, then), stray, 1, then))).toMatchObject({ generation: 1, expiresAt: then });
  });

  it('is remembered as long as a registration of it could be accepted, so a stale retry can never revive it', async () => {
    const long = anotherGrant((await newLink(m.world, m.world.writer.invitation)).registration, T0 + 366 * DAY);
    const sealed = { iv: toBase64Url(randomBytes(12)), ciphertext: toBase64Url(randomBytes(64)) };
    body(m.store.register(owner(m.store, T0), long, sealed, 76, T0));
    body(m.store.revoke(owner(m.store, T0 + 1), long.header.grant.grantId, 1, T0 + 1));
    // Long after every receipt has gone, the owner's client retrying the first registration is refused.
    const later = T0 + 365 * DAY;
    m.store.expireDue(later);
    expect(m.store.register(owner(m.store, later), long, sealed, 76, later)).toMatchObject({ status: 409, error: 'conflict' });
    // The record goes only once no registration of it could be accepted: this one's own deadline has passed.
    const forgotten = T0 + 1 + 366 * DAY;
    m.store.expireDue(forgotten);
    expect(m.store.register(owner(m.store, forgotten), long, sealed, 76, forgotten)).toMatchObject({ status: 400, error: 'bad_request' });
  });
});

describe('decisions, counted and checked', () => {
  let m: Mailbox;
  let sealed: SealedSubmission;
  let lease: Lease;
  beforeEach(async () => {
    m = await mailbox();
    await enrol(m, 'writer');
    await enrol(m, 'editor');
    sealed = await writerSubmission(m.world, T0);
    body(await submit(m, await verified(sealed), T0));
    lease = body(m.store.acquireLease(owner(m.store, T0), newId(), T0)).lease;
  });

  const decision = async (signer: 'owner' | 'editor', at: number): Promise<VerifiedDecision> => {
    const d = await decisionAbout(m.world, sealed.envelope, signer, at);
    return {
      envelope: d.envelope,
      digest: await decisionDigest(d.envelope),
      body: frames64(d.body),
      cipherBytes: submissionCipherBytes({ body: d.envelope.body, attachments: [], wraps: d.envelope.wraps })
    };
  };
  /** Another decision like `base`, under a new ID and digest: the store trusts the object's verification of both. */
  const again = (base: VerifiedDecision, cipherBytes = base.cipherBytes): VerifiedDecision => ({
    ...base,
    envelope: { ...base.envelope, context: { ...base.envelope.context, decisionId: newId() } },
    digest: digest(),
    cipherBytes
  });

  it('counts the owner’s decisions with every other new message against the mailbox’s hour', async () => {
    const d = await decision('owner', T0 + 1000);
    // The writer's submission is the hour's first; 39 decisions make 40.
    const accepted = again(d);
    const receipt = body(m.store.decide(owner(m.store, T0 + 1000), accepted, T0 + 1000));
    for (let i = 1; i < 39; i++) expect(m.store.decide(owner(m.store, T0 + 1000), again(d), T0 + 1000).status).toBe(201);
    expect(m.store.decide(owner(m.store, T0 + 2000), again(d), T0 + 2000)).toMatchObject({ status: 429, limit: 'mailbox' });
    // A retry is answered with its receipt, however full the hour.
    expect(m.store.decide(owner(m.store, T0 + 2000), accepted, T0 + 2000)).toEqual({ ok: true, status: 200, body: receipt });
    expect((await submit(m, another(await verified(sealed)), T0 + 2000)).status).toBe(429);
    expect(m.store.decide(owner(m.store, T0 + HOUR), again(d), T0 + HOUR).status).toBe(201);
  });

  it('shows an Editor it did not name nothing to review, and refuses its decision', async () => {
    const other = await makeWorld();
    const scope = { ...m.world.editor.scope, grantId: newId() };
    const link = await newLink(m.world, { ...m.world.editor.invitation, grant: { ...m.world.editor.invitation.grant, scope } });
    body(m.store.register(owner(m.store, T0), link.registration, link.sealed, inviteBytes(link.sealed), T0));
    const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
    const signed = await claimFor(link.fragment, body(m.store.claimChallenge(lookupId, nonce(), T0)), other.editor.device);
    const deviceKeyId = await signingKeyId(other.editor.device.publicKey);
    body(m.store.claim(signed, deviceKeyId, T0));
    const unnamed = () => device(m.store, scope, other.editor.device.publicKey, T0);
    expect(body(m.store.list(await unnamed(), 'review', 0, undefined, T0)).items).toEqual([]);
    expect(m.store.fetch(await unnamed(), 'review', 1, T0)).toMatchObject({ status: 404 });
    // The named Editor sees it.
    expect(
      body(m.store.list(await device(m.store, m.world.editor.scope, m.world.editor.device.publicKey, T0), 'review', 0, undefined, T0)).items
    ).toHaveLength(1);
    const named = await decision('editor', T0);
    const theirs = {
      ...named,
      envelope: {
        ...named.envelope,
        context: { ...named.envelope.context, signer: { kind: 'grant' as const, grantId: scope.grantId, generation: 1, deviceKeyId } }
      }
    };
    expect(m.store.decide(await unnamed(), theirs, T0)).toMatchObject({ status: 422, error: 'invalid_message' });
  });

  it('answers a device’s retry only for the generation its grant holds now', async () => {
    const d = await decision('editor', T0 + 1000);
    body(m.store.decide(await device(m.store, m.world.editor.scope, m.world.editor.device.publicKey, T0 + 1000), d, T0 + 1000));
    // The Editor's grant is reissued and claimed again by the same device.
    const scope = { ...m.world.editor.scope, generation: 2 };
    const link = await newLink(m.world, { ...m.world.editor.invitation, grant: { ...m.world.editor.invitation.grant, scope } });
    body(m.store.register(owner(m.store, T0 + 2000), link.registration, link.sealed, inviteBytes(link.sealed), T0 + 2000));
    const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
    const signed = await claimFor(link.fragment, body(m.store.claimChallenge(lookupId, nonce(), T0 + 2000)), m.world.editor.device);
    body(m.store.claim(signed, await signingKeyId(m.world.editor.device.publicKey), T0 + 2000));
    const proof = await device(m.store, scope, m.world.editor.device.publicKey, T0 + 3000);
    expect(m.store.decide(proof, d, T0 + 3000)).toMatchObject({ ok: false, status: 400 });
    // The submission named the Editor's first generation to review it, not this one.
    const reviewer = await device(m.store, scope, m.world.editor.device.publicKey, T0 + 3000);
    expect(body(m.store.list(reviewer, 'review', 0, undefined, T0 + 3000)).items).toEqual([]);
  });

  it('lets a reissue through when what it lets go makes room for it', async () => {
    m.store.ack(owner(m.store, T0), lease, 1, sealed.envelope.context.submissionId, await submissionDigest(sealed.envelope), T0);
    // A decision kept for the writer after the owner collected it.
    const kept = body(m.store.decide(owner(m.store, T0), again(await decision('owner', T0), 10_000), T0));
    body(m.store.ack(owner(m.store, T0), lease, kept.seq, kept.messageId, kept.digest, T0));
    expect(m.store.usage().cipherBytes).toBe(10_000);
    // Another link fills the mailbox to within 100 bytes.
    const filler = anotherGrant((await newLink(m.world, m.world.editor.invitation)).registration);
    const sealedInvite = { iv: toBase64Url(randomBytes(12)), ciphertext: toBase64Url(randomBytes(32)) };
    body(m.store.register(owner(m.store, T0), filler, sealedInvite, MAX_MAILBOX_CIPHERTEXT_BYTES - 10_100, T0));
    // Reissuing the writer's grant lets the kept reply go, so a 5,000-byte link fits.
    const reissue = await newLink(m.world, {
      ...m.world.writer.invitation,
      grant: { ...m.world.writer.invitation.grant, scope: { ...m.world.writer.scope, generation: 2 } }
    });
    expect(m.store.register(owner(m.store, T0 + 1), reissue.registration, reissue.sealed, 5000, T0 + 1)).toMatchObject({ status: 201 });
    expect(m.store.usage().cipherBytes).toBe(MAX_MAILBOX_CIPHERTEXT_BYTES - 10_100 + 5000);
  });
});

/**
 * A blob store in memory whose next read or writes a test can hold back until it lets them go, and whose writes it can
 * make fail after a number of them, so the mailbox's interleavings with the bucket can be driven exactly.
 */
class SteppedBlobStore extends MemoryBlobStore {
  private putGate: { wait: Promise<void>; open: () => void } | null = null;
  private getGate: { wait: Promise<void>; open: () => void } | null = null;
  /** The read gate last set, kept to be opened after a read took it. */
  private heldGate: { wait: Promise<void>; open: () => void } | null = null;
  /** Writes held back right now, and reads. */
  heldPuts = 0;
  heldGets = 0;
  /** Calls let through before the gate holds them. */
  private putsBeforeHold = 0;
  private getsBeforeHold = 0;
  /** Writes that succeed before every later one fails, or null for no limit. */
  putsLeft: number | null = null;

  private gate() {
    let open = () => {};
    const wait = new Promise<void>((resolve) => (open = resolve));
    return { wait, open };
  }

  /** Hold every write after the next `skip` until release() is called. */
  holdPuts(skip = 0): void {
    this.putGate = this.gate();
    this.putsBeforeHold = skip;
  }

  /** Hold one read, the one after the next `skip`, until release() is called. */
  holdNextGet(skip = 0): void {
    this.getGate = this.gate();
    this.heldGate = this.getGate;
    this.getsBeforeHold = skip;
  }

  release(): void {
    this.putGate?.open();
    this.heldGate?.open();
    this.putGate = null;
    this.getGate = null;
    this.heldGate = null;
  }

  override async put(key: string, bytes: Uint8Array): Promise<void> {
    if (this.putGate && this.putsBeforeHold-- <= 0) {
      this.heldPuts++;
      await this.putGate.wait;
      this.heldPuts--;
    }
    if (this.putsLeft !== null && this.putsLeft-- <= 0) throw new Error('The blob store is unavailable.');
    return super.put(key, bytes);
  }

  override async get(key: string, range?: { offset: number; length: number }): Promise<Uint8Array | null> {
    const gate = this.getGate;
    if (gate && this.getsBeforeHold-- <= 0) {
      // A bucket reads the object when the call reaches it, however late the answer comes back.
      this.getGate = null;
      const bytes = await super.get(key, range);
      this.heldGets++;
      await gate.wait;
      this.heldGets--;
      return bytes;
    }
    return super.get(key, range);
  }
}

describe('attachments', () => {
  let m: Mailbox;
  let blobs: SteppedBlobStore;
  let clock: number;
  let attachments: MailboxAttachments;
  beforeEach(async () => {
    m = await mailbox();
    await enrol(m, 'writer');
    await enrol(m, 'editor');
    blobs = new SteppedBlobStore();
    clock = T0;
    attachments = new MailboxAttachments(m.store, blobs, () => clock);
  });

  const writer = () => device(m.store, m.world.writer.scope, m.world.writer.device.publicKey, clock);
  const editor = () => device(m.store, m.world.editor.scope, m.world.editor.device.publicKey, clock);

  type Upload = Awaited<ReturnType<typeof open>>;

  /** Open an upload for PNG photos of these sizes: by default one of two chunks and one of one. */
  async function open(sizes: readonly number[] = [CHUNK_BYTES + 1000, 2000]) {
    const { sealed, photos } = await photoSubmission(m.world, clock, sizes);
    const submission = await verified(sealed);
    const opened = m.store.openUpload(await writer(), submission, newId(), clock);
    expect(opened).toMatchObject({ ok: true, status: 202 });
    const status = body(opened) as UploadStatus;
    return { sealed, photos, submission, status, ref: { submissionId: status.submissionId, uploadId: status.uploadId } };
  }

  const attachmentId = (u: Upload, attachment: number) => u.sealed.envelope.attachments[attachment].attachmentId;

  async function send(u: Upload, attachment: number, index: number, frame: Bytes = u.sealed.attachments[attachment][index]) {
    return attachments.putChunk(await writer(), { ...u.ref, attachmentId: attachmentId(u, attachment), index }, frame);
  }

  async function sendAll(u: Upload) {
    for (const [a, frames] of u.sealed.attachments.entries())
      for (let i = 0; i < frames.length; i++) expect((await send(u, a, i)).status).toBe(200);
  }

  const commit = async (u: Upload) => attachments.commit(await writer(), u.ref);

  /** Every chunk of every attachment of the submission at `seq`, as the owner reads them. */
  async function readAll(seq: number, envelope: SealedSubmission['envelope']): Promise<Bytes[][]> {
    const out: Bytes[][] = [];
    for (const a of envelope.attachments) {
      const frames: Bytes[] = [];
      for (let index = 0; index < a.totalChunks; index++) {
        const read = await attachments.readChunk(owner(m.store, clock), 'inbox', seq, { attachmentId: a.attachmentId, index });
        frames.push(fromBase64Url(body(read).frame)!);
      }
      out.push(frames);
    }
    return out;
  }

  it('opens an upload for a submission with attachments, its whole room reserved before any chunk is written', async () => {
    const u = await open();
    expect(u.status).toEqual({
      submissionId: u.sealed.envelope.context.submissionId,
      uploadId: expect.any(String),
      expiresAt: T0 + HOUR,
      missing: [
        { attachmentId: attachmentId(u, 0), indices: [0, 1] },
        { attachmentId: attachmentId(u, 1), indices: [0] }
      ]
    });
    expect(m.store.usage()).toEqual({ cipherBytes: u.submission.cipherBytes, pendingSubmissions: 1, grants: 2 });
    // Nothing is written yet, and nothing reaches the owner or an Editor until the upload is committed.
    expect(blobs.keys()).toEqual([]);
    expect(body(m.store.list(owner(m.store, clock), 'inbox', 0, undefined, clock)).items).toEqual([]);
    expect(body(m.store.list(await editor(), 'review', 0, undefined, clock)).items).toEqual([]);
    // The same submission again is answered with its upload as it stands; another under its ID is refused.
    expect(m.store.openUpload(await writer(), u.submission, newId(), clock)).toEqual({ ok: true, status: 202, body: u.status });
    expect(m.store.openUpload(await writer(), { ...u.submission, digest: digest() }, newId(), clock)).toMatchObject({
      status: 409,
      error: 'conflict'
    });
    // So is one with no attachments under the same ID: the open upload holds it.
    const plain = await verified(await writerSubmission(m.world, clock));
    const sameId = { ...plain, envelope: { ...plain.envelope, context: { ...plain.envelope.context, submissionId: u.ref.submissionId } } };
    expect(m.store.submit(await writer(), sameId, clock)).toMatchObject({ status: 409, error: 'conflict' });
    // One that does not fit beside it is refused whole, before any of it is sent.
    const big = another(u.submission, MAX_MAILBOX_CIPHERTEXT_BYTES - u.submission.cipherBytes + 1);
    expect(m.store.openUpload(await writer(), big, newId(), clock)).toMatchObject({
      status: 409,
      error: 'quota_exceeded',
      limit: 'ciphertext'
    });
  });

  it('writes each chunk under staging/ under a key of its own, checked against the envelope, and never replaces one', async () => {
    const u = await open();
    expect(await send(u, 0, 0)).toMatchObject({
      ok: true,
      status: 200,
      body: {
        missing: [
          { attachmentId: attachmentId(u, 0), indices: [1] },
          { attachmentId: attachmentId(u, 1), indices: [0] }
        ]
      }
    });
    expect(blobs.keys()).toEqual([expect.stringMatching(new RegExp(`^staging/mailbox/${u.ref.uploadId}/0/0/[A-Za-z0-9_-]{22}$`))]);
    // The same chunk again is answered as stored; other bytes in its place are refused. Neither is written.
    expect((await send(u, 0, 0)).status).toBe(200);
    // The same chunk sent again while its first write is still on its way is refused, to try again, and writes nothing.
    const [p1, p2] = [await writer(), await writer()];
    const place = { ...u.ref, attachmentId: attachmentId(u, 1), index: 0 };
    blobs.holdPuts();
    const first = attachments.putChunk(p1, place, u.sealed.attachments[1][0]);
    await vi.waitFor(() => expect(blobs.heldPuts).toBe(1));
    expect(await attachments.putChunk(p2, place, u.sealed.attachments[1][0])).toEqual({
      ok: false,
      status: 409,
      error: 'upload_busy',
      retryAfter: 2
    });
    expect(blobs.heldPuts).toBe(1);
    blobs.release();
    expect((await first).status).toBe(200);
    expect((await send(u, 1, 0)).status).toBe(200);
    expect(blobs.keys(`staging/mailbox/${u.ref.uploadId}/1/`)).toHaveLength(1);
    blobs.objects.delete(blobs.keys(`staging/mailbox/${u.ref.uploadId}/1/`)[0]);
    const other = Uint8Array.from(u.sealed.attachments[0][0]);
    other[5] ^= 1;
    expect(await send(u, 0, 0, other)).toMatchObject({ status: 409, error: 'conflict' });
    expect(blobs.keys()).toHaveLength(1);
    // A chunk the envelope does not describe, or not its size, is refused, as is a request for another upload.
    expect(await send(u, 0, 2, u.sealed.attachments[0][0])).toMatchObject({ status: 422, error: 'invalid_message' });
    expect(await send(u, 0, 1, u.sealed.attachments[0][0])).toMatchObject({ status: 422, error: 'invalid_message' });
    expect(await send(u, 1, 0, u.sealed.attachments[0][1])).toMatchObject({ status: 422, error: 'invalid_message' });
    const unknown = { ...u.ref, attachmentId: newId(), index: 0 };
    expect(await attachments.putChunk(await writer(), unknown, u.sealed.attachments[1][0])).toMatchObject({
      status: 422,
      error: 'invalid_message'
    });
    const elsewhere = { ...u.ref, uploadId: newId(), attachmentId: attachmentId(u, 0), index: 1 };
    expect(await attachments.putChunk(await writer(), elsewhere, u.sealed.attachments[0][1])).toMatchObject({ status: 404 });
    // An Editor's device cannot send its chunks.
    const asEditor = { ...u.ref, attachmentId: attachmentId(u, 0), index: 1 };
    expect(await attachments.putChunk(await editor(), asEditor, u.sealed.attachments[0][1])).toMatchObject({ status: 404 });
    expect(blobs.keys()).toHaveLength(1);
  });

  it('commits once every chunk is in, each attachment as one object, and only then queues the submission for its readers', async () => {
    const u = await open();
    await send(u, 0, 0);
    expect(await commit(u)).toMatchObject({ status: 409, error: 'upload_incomplete' });
    await sendAll(u);
    clock += 1000;
    const committed = await commit(u);
    expect(committed).toMatchObject({
      ok: true,
      status: 201,
      body: { kind: 'submission', messageId: u.ref.submissionId, acceptedAt: T0 + 1000, expiresAt: T0 + 1000 + 30 * DAY }
    });
    const receipt = body(committed);
    expect(await commit(u)).toEqual({ ok: true, status: 200, body: receipt });
    expect(m.store.openUpload(await writer(), u.submission, newId(), clock)).toEqual({ ok: true, status: 200, body: receipt });
    // The upload's room is the submission's now, and its chunks are deleted.
    expect(m.store.usage()).toEqual({ cipherBytes: u.submission.cipherBytes, pendingSubmissions: 1, grants: 2 });
    await attachments.drain();
    expect(blobs.keys('staging/')).toEqual([]);
    expect(blobs.keys('committed/')).toEqual(
      [0, 1].map((i) => expect.stringMatching(new RegExp(`^committed/mailbox/${u.ref.uploadId}/[A-Za-z0-9_-]{22}/${i}$`)))
    );
    expect(body(m.store.list(owner(m.store, clock), 'inbox', 0, undefined, clock)).items).toEqual([receipt]);

    // The owner reads every chunk back and opens the photos the writer attached.
    const message = body(m.store.fetch(owner(m.store, clock), 'inbox', receipt.seq, clock));
    const frames = await readAll(receipt.seq, u.sealed.envelope);
    expect(frames).toEqual(u.sealed.attachments);
    const opened = await openSubmission(
      { envelope: message.envelope, body: message.body.map((f) => fromBase64Url(f)!), attachments: frames },
      {
        mailboxId: m.world.mailboxId,
        grant: m.world.writer.scope,
        deviceKey: m.world.writer.device.publicKey,
        ownerKeyId: (m.world.owner.reader.recipient as { keyId: string }).keyId,
        brief: m.world.brief
      },
      m.world.owner.reader
    );
    if (!opened.ok) throw new Error(opened.problem);
    expect(opened.value.attachments.map((a) => a.bytes)).toEqual(u.photos.map((p) => p.bytes));
    // The Editor it names reads them too, while it waits for the owner; the writer does not.
    const place = { attachmentId: attachmentId(u, 1), index: 0 };
    expect(body(await attachments.readChunk(await editor(), 'review', receipt.seq, place)).frame).toBe(
      toBase64Url(u.sealed.attachments[1][0])
    );
    expect(await attachments.readChunk(await writer(), 'review', receipt.seq, place)).toMatchObject({ status: 403 });
    expect(await attachments.readChunk(owner(m.store, clock), 'inbox', receipt.seq, { ...place, index: 1 })).toMatchObject({
      status: 404
    });
  });

  it('lets go of chunks that are not what arrived, or together not what the writer signed, for the writer to send again', async () => {
    const u = await open();
    await sendAll(u);
    // One chunk of the first attachment is changed in the bucket, and the second attachment's only chunk is lost. Only
    // those two are asked for again: the first attachment's other chunk is still what arrived.
    const staged = blobs.keys('staging/');
    blobs.objects.get(staged[1])![3] ^= 1;
    blobs.objects.delete(staged[2]);
    expect(await commit(u)).toMatchObject({ status: 409, error: 'upload_incomplete' });
    expect(m.store.openUpload(await writer(), u.submission, newId(), clock)).toMatchObject({
      status: 202,
      body: {
        missing: [
          { attachmentId: attachmentId(u, 0), indices: [1] },
          { attachmentId: attachmentId(u, 1), indices: [0] }
        ]
      }
    });
    await send(u, 0, 1);
    await send(u, 1, 0);
    expect((await commit(u)).status).toBe(201);

    // Chunks each stored as they arrived, but in each other's places: the envelope cannot say which is wrong, so the
    // whole attachment is sent again.
    const v = await open([2 * CHUNK_BYTES + 10]);
    const [first, second, third] = v.sealed.attachments[0];
    await send(v, 0, 0, second);
    await send(v, 0, 1, first);
    await send(v, 0, 2, third);
    expect(await commit(v)).toMatchObject({ status: 409, error: 'upload_incomplete' });
    expect(m.store.openUpload(await writer(), v.submission, newId(), clock)).toMatchObject({
      body: { missing: [{ attachmentId: attachmentId(v, 0), indices: [0, 1, 2] }] }
    });
    await sendAll(v);
    expect((await commit(v)).status).toBe(201);
    await attachments.drain();
    expect(blobs.keys('staging/')).toEqual([]);
    expect(blobs.keys('committed/')).toHaveLength(3);
  });

  it('leaves the upload as it was when a commit is cut short, and deletes whatever that commit wrote', async () => {
    const u = await open();
    await sendAll(u);
    // The bucket takes the first attachment and fails on the second.
    blobs.putsLeft = 1;
    expect(await commit(u)).toEqual({ ok: false, status: 503, error: 'storage_unavailable', retryAfter: 5 });
    expect(blobs.keys('committed/')).toHaveLength(1);
    expect(body(m.store.list(owner(m.store, clock), 'inbox', 0, undefined, clock)).items).toEqual([]);
    await attachments.drain();
    expect(blobs.keys('committed/')).toEqual([]);
    expect(blobs.keys('staging/')).toHaveLength(3);
    blobs.putsLeft = null;
    // Or the bucket cannot be read: nothing is written, and the upload still has every chunk.
    blobs.failing.get = true;
    expect(await commit(u)).toEqual({ ok: false, status: 503, error: 'storage_unavailable', retryAfter: 5 });
    blobs.failing.get = false;
    expect(blobs.keys('committed/')).toEqual([]);
    expect(m.store.openUpload(await writer(), u.submission, newId(), clock)).toMatchObject({ status: 202, body: { missing: [] } });
    const committed = await commit(u);
    expect(committed.status).toBe(201);
    await attachments.drain();
    expect(blobs.keys('committed/')).toHaveLength(2);
    expect(blobs.keys('staging/')).toEqual([]);
  });

  it('commits an upload one request at a time: another while one is under way is refused, to try again', async () => {
    const u = await open();
    await sendAll(u);
    const [pa, pb] = [await writer(), await writer()];
    blobs.holdNextGet();
    const a = attachments.commit(pa, u.ref);
    await vi.waitFor(() => expect(blobs.heldGets).toBe(1));
    expect(await attachments.commit(pb, u.ref)).toEqual({ ok: false, status: 409, error: 'upload_busy', retryAfter: 2 });
    // Its proof was spent and its upload checked first: another device is told there is no such upload, and the same
    // proof again is refused.
    expect(await attachments.commit(await editor(), u.ref)).toMatchObject({ status: 404, error: 'not_found' });
    expect(await attachments.commit(pb, u.ref)).toMatchObject({ status: 401 });
    blobs.release();
    const receipt = body(await a);
    expect(await commit(u)).toEqual({ ok: true, status: 200, body: receipt });
    // One set of objects was ever written.
    expect(blobs.keys('committed/')).toHaveLength(2);
    await attachments.drain();
    expect(blobs.keys('committed/')).toHaveLength(2);
    expect(blobs.keys('staging/')).toEqual([]);
    // A commit naming another upload under the same submission ID is not answered with its receipt.
    expect(await attachments.commit(await writer(), { ...u.ref, uploadId: newId() })).toMatchObject({ status: 404, error: 'not_found' });
    // Nor is one naming a submission sent with no attachments.
    const plain = body(await submit(m, await verified(await writerSubmission(m.world, clock)), clock));
    expect(await attachments.commit(await writer(), { submissionId: plain.messageId, uploadId: newId() })).toMatchObject({ status: 404 });
  });

  it('answers a commit that outlived its upload as gone, though a new upload has since queued the same submission', async () => {
    const u = await open();
    await sendAll(u);
    blobs.holdNextGet(2);
    const late = commit(u);
    await vi.waitFor(() => expect(blobs.heldGets).toBe(1));
    clock = T0 + HOUR;
    // The writer sends the submission again: a new upload, which commits.
    const again = body(m.store.openUpload(await writer(), u.submission, newId(), clock)) as UploadStatus;
    const v = { ...u, status: again, ref: { submissionId: again.submissionId, uploadId: again.uploadId } };
    await sendAll(v);
    const receipt = body(await commit(v));
    blobs.release();
    // The receipt is the new upload's, not the late commit's.
    expect(await late).toMatchObject({ status: 404, error: 'not_found' });
    expect(await commit(v)).toEqual({ ok: true, status: 200, body: receipt });
    await attachments.drain();
    expect(blobs.keys('committed/')).toHaveLength(2);
    expect(blobs.keys('committed/').every((key) => key.includes(v.ref.uploadId))).toBe(true);
  });

  it('answers a commit the bucket failed after its upload ended as gone, not as a fault to try again', async () => {
    const u = await open();
    await sendAll(u);
    blobs.holdPuts(1);
    blobs.putsLeft = 1;
    const late = commit(u);
    await vi.waitFor(() => expect(blobs.heldPuts).toBe(1));
    clock = T0 + HOUR;
    m.store.expireDue(clock);
    await attachments.drain();
    blobs.release();
    expect(await late).toMatchObject({ status: 404, error: 'not_found' });
    await attachments.drain();
    expect(blobs.keys()).toEqual([]);
  });

  it('writes nothing for an upload that ended while its commit was reading, and answers that it is gone', async () => {
    const u = await open();
    await sendAll(u);
    // The commit has written the first attachment and is reading the second's chunk when the upload's hour is up.
    blobs.holdNextGet(2);
    const late = commit(u);
    await vi.waitFor(() => expect(blobs.heldGets).toBe(1));
    expect(blobs.keys('committed/')).toHaveLength(1);
    clock = T0 + HOUR;
    m.store.expireDue(clock);
    await attachments.drain();
    expect(blobs.keys()).toEqual([]);
    // Its read comes back with the chunk, but the second attachment is not written: a deletion of its key may
    // already be on its way, and could land before the write.
    blobs.release();
    expect(await late).toMatchObject({ status: 404, error: 'not_found' });
    expect(blobs.keys()).toEqual([]);
    expect(body(m.store.list(owner(m.store, clock), 'inbox', 0, undefined, clock)).items).toEqual([]);
  });

  it('queues nothing for an upload that ended while its commit was writing, and deletes what that commit wrote', async () => {
    const u = await open();
    await sendAll(u);
    // The commit has read every chunk and is writing the second attachment when the upload's hour is up.
    blobs.holdPuts(1);
    const late = commit(u);
    await vi.waitFor(() => expect(blobs.heldPuts).toBe(1));
    clock = T0 + HOUR;
    m.store.expireDue(clock);
    // The object still being written is left for later; everything else the upload held goes now.
    await attachments.drain();
    expect(blobs.keys()).toEqual([]);
    blobs.release();
    expect(await late).toMatchObject({ status: 404, error: 'not_found' });
    expect(blobs.keys('committed/')).toHaveLength(1);
    expect(body(m.store.list(owner(m.store, clock), 'inbox', 0, undefined, clock)).items).toEqual([]);
    expect(m.store.usage()).toMatchObject({ cipherBytes: 0, pendingSubmissions: 0 });
    await attachments.drain();
    expect(blobs.keys()).toEqual([]);
  });

  it('lets an upload go an hour after it opened: its room is freed, its chunks deleted, and its commit refused', async () => {
    const u = await open();
    await send(u, 0, 0);
    clock = T0 + HOUR - 1;
    m.store.expireDue(clock);
    expect(m.store.usage().pendingSubmissions).toBe(1);
    expect(m.store.nextDeadline()).toBe(T0 + HOUR);
    // At its hour, before the alarm has run, the upload is already gone to every request.
    clock = T0 + HOUR;
    expect(await commit(u)).toMatchObject({ status: 404, error: 'not_found' });
    expect(await send(u, 0, 1)).toMatchObject({ status: 404, error: 'not_found' });
    expect(m.store.usage()).toEqual({ cipherBytes: 0, pendingSubmissions: 0, grants: 2 });
    await attachments.drain();
    expect(blobs.keys()).toEqual([]);
  });

  it('counts an upload in its grant’s hour once however it ends, so a reissue frees no allowance', async () => {
    // One upload is committed: its submission is not counted again, so nine more fit in the hour.
    const committed = await open();
    await sendAll(committed);
    expect((await commit(committed)).status).toBe(201);
    const u = await open();
    await send(u, 0, 0);
    for (let i = 2; i < 10; i++) expect(m.store.openUpload(await writer(), another(u.submission), newId(), clock).status).toBe(202);
    expect(m.store.usage().pendingSubmissions).toBe(10);
    expect(m.store.openUpload(await writer(), another(u.submission), newId(), clock)).toMatchObject({ status: 429, limit: 'grant' });
    // The owner reissues the writer's grant: its open uploads go, and their room with them.
    clock += 1000;
    const scope = { ...m.world.writer.scope, generation: 2 };
    const link = await newLink(m.world, { ...m.world.writer.invitation, grant: { ...m.world.writer.invitation.grant, scope } });
    body(m.store.register(owner(m.store, clock), link.registration, link.sealed, inviteBytes(link.sealed), clock));
    expect(m.store.usage()).toMatchObject({
      cipherBytes: inviteBytes(link.sealed) + committed.submission.cipherBytes,
      pendingSubmissions: 1
    });
    const lookupId = await lookupIdOf(link.fragment, m.world.mailboxId);
    const signed = await claimFor(link.fragment, body(m.store.claimChallenge(lookupId, nonce(), clock)), m.world.writer.device);
    body(m.store.claim(signed, await signingKeyId(m.world.writer.device.publicKey), clock));
    // The grant's next message, under its new generation, is still the hour's eleventh.
    const next = another(u.submission);
    next.envelope = { ...next.envelope, context: { ...next.envelope.context, generation: 2 } };
    const proof = await device(m.store, { grantId: scope.grantId, generation: 2 }, m.world.writer.device.publicKey, clock);
    expect(m.store.openUpload(proof, next, newId(), clock)).toMatchObject({ status: 429, error: 'rate_limited', limit: 'grant' });
    await attachments.drain();
    expect(blobs.keys('staging/')).toEqual([]);
    expect(blobs.keys('committed/')).toHaveLength(2);
  });

  it('deletes what the owner acknowledges at once, and keeps retrying a deletion the bucket failed until it succeeds', async () => {
    const u = await open();
    await sendAll(u);
    const receipt = body(await commit(u)) as Receipt;
    await attachments.drain();
    const lease = body(m.store.acquireLease(owner(m.store, clock), newId(), clock)).lease;
    const ack = () => m.store.ack(owner(m.store, clock), lease, receipt.seq, receipt.messageId, receipt.digest, clock);
    blobs.failing.delete = true;
    expect(ack()).toMatchObject({ ok: true, status: 204 });
    await attachments.drain();
    expect(blobs.deleted).toEqual(expect.arrayContaining(JSON.parse(JSON.stringify(blobs.keys('committed/')))));
    expect(blobs.keys('committed/')).toHaveLength(2);
    // Acknowledging again is answered as the first time; the deletion waits for its next try.
    expect(ack()).toMatchObject({ ok: true, status: 204 });
    expect(m.store.nextDeadline()).toBe(clock + 30_000);
    blobs.failing.delete = false;
    // The mailbox's object may be evicted meanwhile: the record is in its database, not its memory.
    const revived = new MailboxAttachments(m.store, blobs, () => clock);
    await revived.drain();
    expect(blobs.keys('committed/')).toHaveLength(2);
    clock += 30_000;
    await revived.drain();
    expect(blobs.keys()).toEqual([]);
    expect(m.store.nextDeadline()).not.toBe(clock);
    expect(
      await attachments.readChunk(owner(m.store, clock), 'inbox', receipt.seq, { attachmentId: attachmentId(u, 1), index: 0 })
    ).toMatchObject({
      status: 404
    });
  });

  it('serves no chunk once its submission’s 30 days are up, whatever the bucket still holds', async () => {
    const u = await open();
    await sendAll(u);
    const receipt = body(await commit(u)) as Receipt;
    await attachments.drain();
    const place = { attachmentId: attachmentId(u, 0), index: 1 };
    clock = receipt.expiresAt - 1;
    expect((await attachments.readChunk(owner(m.store, clock), 'inbox', receipt.seq, place)).status).toBe(200);
    // A read that set out before the deadline and returns after it is refused too.
    blobs.holdNextGet();
    const late = attachments.readChunk(owner(m.store, clock), 'inbox', receipt.seq, place);
    await vi.waitFor(() => expect(blobs.heldGets).toBe(1));
    clock = receipt.expiresAt;
    blobs.release();
    expect(await late).toMatchObject({ status: 404, error: 'not_found' });
    expect(await attachments.readChunk(owner(m.store, clock), 'inbox', receipt.seq, place)).toMatchObject({ status: 404 });
    // The bucket's own rule may not have run yet: the mailbox deletes them itself.
    expect(blobs.keys('committed/')).toHaveLength(2);
    expect(m.store.usage()).toMatchObject({ cipherBytes: 0, pendingSubmissions: 0 });
    await attachments.drain();
    expect(blobs.keys()).toEqual([]);
  });

  it('deletes a chunk whose write lands after its upload ended', async () => {
    const u = await open();
    blobs.holdPuts();
    const pending = send(u, 0, 0);
    await vi.waitFor(() => expect(blobs.heldPuts).toBe(1));
    clock = T0 + HOUR;
    m.store.expireDue(clock);
    // The key still being written is left alone, so the write cannot land after its deletion.
    await attachments.drain();
    expect(blobs.deleted).toEqual([]);
    blobs.release();
    expect(await pending).toMatchObject({ status: 404, error: 'not_found' });
    expect(blobs.keys()).toHaveLength(1);
    await attachments.drain();
    expect(blobs.keys()).toEqual([]);
  });
});
