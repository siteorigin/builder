import { describe, expect, it } from 'vitest';
import { createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { concat, fromBase64Url, newId, randomBytes, toBase64Url, transcript, utf8 } from '@shared/editorial/bytes';
import {
  checkSubmissionFrames,
  decisionAuthorityProblem,
  openDecision,
  openSubmission,
  recipientsProblem,
  sealDecision,
  sealSubmission,
  sniffImageType,
  submissionDigest,
  verifySubmissionEnvelope,
  type SealedSubmission,
  type SubmissionTrust
} from '@shared/editorial/envelope';
import { openStream, sealStream, type StreamRef } from '@shared/editorial/frames';
import { CHUNK_BYTES } from '@shared/editorial/limits';
import { signBytes, signingKeyId } from '@shared/editorial/signatures';
import { DAY, entryBody, makeWorld, NOW, picture, type World } from './editorial-fixtures';

const trustFor = async (world: World): Promise<SubmissionTrust> => ({
  mailboxId: world.mailboxId,
  grant: world.writer.scope,
  deviceKey: world.writer.device.publicKey,
  ownerKeyId: world.owner.reader.recipient.keyId,
  brief: world.brief
});

async function sealWith(
  world: World,
  photos: Array<{ kind: 'png' | 'jpeg' | 'webp'; bytes: number }>
): Promise<{ sealed: SealedSubmission; bytes: Uint8Array[] }> {
  const attachments = photos.map((p, i) => ({
    attachmentId: newId(),
    kind: p.kind,
    bytes: p.bytes,
    data: picture(p.kind, p.bytes, i + 1)
  }));
  const body = entryBody(world, attachments);
  const sealed = await sealSubmission({
    invitation: world.writer.invitation,
    assignmentId: world.brief.assignmentId,
    device: world.writer.device,
    body,
    attachments: attachments.map((a) => ({ attachmentId: a.attachmentId, bytes: a.data })),
    now: NOW
  });
  return { sealed, bytes: attachments.map((a) => a.data) };
}

/** The envelope with `change` made to a copy of it, signed again by the writer's device so only the change differs. */
async function resigned(world: World, sealed: SealedSubmission, change: (e: Record<string, any>) => void): Promise<SealedSubmission> {
  const envelope = structuredClone(sealed.envelope) as Record<string, any>;
  change(envelope);
  const { signature: _drop, ...unsigned } = envelope;
  envelope.signature = await signBytes(world.writer.device.privateKey, transcript('submission-envelope', unsigned));
  return { ...sealed, envelope: envelope as SealedSubmission['envelope'] };
}

describe('sealed submissions', () => {
  it('open for the owner and for the Editor the owner named, with the draft and every picture intact', async () => {
    const world = await makeWorld();
    // An exact chunk, a picture over two chunks, and a small one.
    const { sealed, bytes } = await sealWith(world, [
      { kind: 'jpeg', bytes: CHUNK_BYTES },
      { kind: 'png', bytes: CHUNK_BYTES + 1000 },
      { kind: 'webp', bytes: 900 }
    ]);
    expect(sealed.envelope.attachments.map((a) => a.totalChunks)).toEqual([1, 2, 1]);
    expect(sealed.attachments.map((f) => f.length)).toEqual([1, 2, 1]);
    for (const reader of [world.owner.reader, world.editor.reader]) {
      const opened = await openSubmission(sealed, await trustFor(world), reader);
      if (!opened.ok) throw new Error(opened.problem);
      expect(opened.value.body.draft).toMatchObject({
        title: 'Spring open day',
        credits: [{ credit: 'Guest Writer' }, { authorId: 'jane' }]
      });
      expect(opened.value.attachments.map((a) => a.mediaType)).toEqual(['image/jpeg', 'image/png', 'image/webp']);
      opened.value.attachments.forEach((a, i) => expect(Buffer.from(a.bytes).equals(Buffer.from(bytes[i]))).toBe(true));
      expect(opened.value.digest).toBe(await submissionDigest(sealed.envelope));
    }
  });

  it('carries nothing a writer wrote, nor any file name or kind, outside the sealed streams', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, [{ kind: 'png', bytes: 500 }]);
    const outer = JSON.stringify(sealed.envelope);
    for (const secret of ['Spring', 'Guest Writer', 'jane', 'photo-0', 'image/png', 'posts', 'Hello', 'Photos are mine'])
      expect(outer).not.toContain(secret);
  });

  it('opens for no one else: not the writer, not an Editor the owner did not name', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, []);
    const outsider = await makeWorld();
    for (const reader of [world.writer.reader, { ...outsider.editor.reader, recipient: world.editor.reader.recipient }]) {
      const opened = await openSubmission(sealed, await trustFor(world), reader);
      expect(opened.ok).toBe(false);
    }
  });

  it('refuses a writer that names a reviewer of its own choosing, or leaves the named one out', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, []);
    const assignment = world.writer.scope.assignments[0];
    expect(recipientsProblem(sealed.envelope, world.owner.reader.recipient.keyId, assignment)).toBeNull();
    const swapped = { ...assignment, reviewers: [{ ...assignment.reviewers[0], grantId: newId() }] };
    expect(recipientsProblem(sealed.envelope, world.owner.reader.recipient.keyId, swapped)).not.toBeNull();
    expect(recipientsProblem(sealed.envelope, world.owner.reader.recipient.keyId, { ...assignment, reviewers: [] })).not.toBeNull();
    // The writer re-seals with the reviewer's wrap dropped: its signature is good, its recipients are not.
    const dropped = await resigned(world, sealed, (e) => (e.wraps = e.wraps.filter((w: any) => w.recipient.kind === 'owner')));
    expect(await verifySubmissionEnvelope(dropped.envelope, world.writer.device.publicKey)).not.toBeNull();
    const opened = await openSubmission(dropped, await trustFor(world), world.owner.reader);
    expect(opened).toEqual({ ok: false, problem: expect.stringContaining('recipients') });
  });

  it('refuses every field of the context, manifest and wraps changed, even signed again by the writer', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, [{ kind: 'png', bytes: CHUNK_BYTES + 10 }]);
    const trust = await trustFor(world);
    const otherDigest = toBase64Url(randomBytes(32));
    const ownerWrap = (e: Record<string, any>) => e.wraps.find((w: any) => w.recipient.kind === 'owner');
    const changes: Array<[string, (e: Record<string, any>) => void]> = [
      ['mailbox', (e) => (e.context.mailboxId = newId())],
      ['generation', (e) => (e.context.generation = 2)],
      ['submission ID', (e) => (e.context.submissionId = newId())],
      ['base digest', (e) => (e.context.baseDigest = otherDigest)],
      ['created at', (e) => (e.context.createdAt += 1)],
      ['body digest', (e) => (e.body.cipherDigest = otherDigest)],
      ['attachment ID', (e) => (e.attachments[0].attachmentId = newId())],
      ['attachment digest', (e) => (e.attachments[0].cipherDigest = otherDigest)],
      ['owner wrap enc', (e) => (ownerWrap(e).enc = toBase64Url(randomBytes(32)))],
      ['owner wrap key', (e) => (ownerWrap(e).key = toBase64Url(randomBytes(48)))],
      ['wrap recipient', (e) => (e.wraps.find((w: any) => w.recipient.kind === 'grant').recipient.generation = 2)]
    ];
    for (const [what, change] of changes) {
      const tampered = await resigned(world, sealed, change);
      // Signed again, so what refuses it is what the change breaks, not the signature.
      expect(await verifySubmissionEnvelope(tampered.envelope, world.writer.device.publicKey), what).not.toBeNull();
      const opened = await openSubmission(tampered, trust, world.owner.reader);
      expect(opened.ok, what).toBe(false);
    }
    // And unsigned again, the signature alone refuses it.
    const unsigned = { ...sealed, envelope: { ...sealed.envelope, context: { ...sealed.envelope.context, createdAt: NOW + 1 } } };
    expect(await verifySubmissionEnvelope(unsigned.envelope, world.writer.device.publicKey)).toBeNull();
    expect(await verifySubmissionEnvelope(sealed.envelope, world.editor.device.publicKey)).toBeNull();
  });

  it('refuses frames dropped, repeated, reordered, truncated, appended or spliced from another picture', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, [
      { kind: 'png', bytes: 2 * CHUNK_BYTES + 5 },
      { kind: 'jpeg', bytes: 2 * CHUNK_BYTES + 5 }
    ]);
    const trust = await trustFor(world);
    const [a, b] = sealed.attachments;
    const variants: Array<[string, Uint8Array[][]]> = [
      ['dropped', [a.slice(0, 2), b]],
      ['repeated', [[a[0], a[0], a[2]], b]],
      ['reordered', [[a[1], a[0], a[2]], b]],
      ['truncated', [[a[0], a[1], a[2].subarray(0, 10)], b]],
      ['appended', [[...a, a[2]], b]],
      ['spliced', [[b[0], a[1], a[2]], b]],
      ['swapped', [b, a]]
    ];
    for (const [what, attachments] of variants) {
      expect(await checkSubmissionFrames(sealed.envelope, sealed.body, attachments), what).toBe(false);
      expect((await openSubmission({ ...sealed, attachments }, trust, world.owner.reader)).ok, what).toBe(false);
    }
    expect(await checkSubmissionFrames(sealed.envelope, sealed.body, sealed.attachments)).toBe(true);
  });

  it('seals an edited retry as a new message under a new key, so neither’s frames open in the other', async () => {
    const world = await makeWorld();
    const id = newId();
    const seal = (seed: number) =>
      sealSubmission({
        invitation: world.writer.invitation,
        assignmentId: world.brief.assignmentId,
        device: world.writer.device,
        body: entryBody(world, [{ attachmentId: id, kind: 'png', bytes: 4000 }]),
        attachments: [{ attachmentId: id, bytes: picture('png', 4000, seed) }],
        now: NOW
      });
    const first = await seal(1);
    const second = await seal(2);
    expect(first.envelope.context.submissionId).not.toBe(second.envelope.context.submissionId);
    expect(first.attachments[0][0]).not.toEqual(second.attachments[0][0]);
    // Same size, same attachment ID, same chunk index: still nothing in common.
    const spliced = { ...first, attachments: [[second.attachments[0][0]]] };
    expect((await openSubmission(spliced, await trustFor(world), world.owner.reader)).ok).toBe(false);
    // An unchanged retry is the sealed bytes sent again, which open as before.
    expect((await openSubmission(structuredClone(first), await trustFor(world), world.owner.reader)).ok).toBe(true);
  });

  it('refuses to seal what does not answer the brief, or pictures that are not what the body says', async () => {
    const world = await makeWorld();
    const id = newId();
    const base = {
      invitation: world.writer.invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      now: NOW
    };
    const body = entryBody(world, [{ attachmentId: id, kind: 'png', bytes: 100 }]);
    await expect(sealSubmission({ ...base, body, attachments: [{ attachmentId: id, bytes: picture('jpeg', 100) }] })).rejects.toThrow(
      /kind of picture/
    );
    await expect(sealSubmission({ ...base, body, attachments: [] })).rejects.toThrow(/attachments/);
    const offTerm = structuredClone(body);
    if (offTerm.target === 'entry') offTerm.draft.terms = { categories: ['spring'] };
    await expect(
      sealSubmission({ ...base, body: offTerm, attachments: [{ attachmentId: id, bytes: picture('png', 100) }] })
    ).rejects.toThrow(/term/);
    await expect(sealSubmission({ ...base, assignmentId: newId(), body, attachments: [] })).rejects.toThrow(/assignment/);
  });

  it('opens nothing under a grant whose generation the reader holds as newer', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, []);
    const trust = { ...(await trustFor(world)), grant: { ...world.writer.scope, generation: 2 } };
    expect(await openSubmission(sealed, trust, world.owner.reader)).toEqual({ ok: false, problem: expect.stringContaining('generation') });
  });
});

describe('frames between Web Crypto and node:crypto', () => {
  const context = { v: 1, kind: 'submission', submissionId: 'x' };
  const stream: StreamRef = { kind: 'attachment', attachmentId: 'AAAAAAAAAAAAAAAAAAAAAA' };

  /** The stream key and each chunk's nonce and AAD, worked out with node:crypto's own HKDF. */
  function nodeFraming(contentKey: Uint8Array, plainBytes: number) {
    const key = Buffer.from(
      hkdfSync('sha256', contentKey, utf8('siteorigin-editorial/v1/streams'), transcript('stream-key', { context, stream }), 32)
    );
    const total = Math.ceil(plainBytes / CHUNK_BYTES);
    return Array.from({ length: total }, (_, i) => {
      const nonce = Buffer.alloc(12);
      nonce.writeUInt32BE(i, 8);
      return {
        key,
        nonce,
        aad: transcript('frame', { context, stream, index: i, totalChunks: total, final: i === total - 1, plainBytes })
      };
    });
  }

  it('decrypts in node:crypto every chunk Web Crypto sealed', async () => {
    const contentKey = randomBytes(32);
    const plain = picture('png', CHUNK_BYTES * 2 + 77);
    const { frames } = await sealStream(contentKey, context, stream, plain);
    const out = nodeFraming(contentKey, plain.length).map(({ key, nonce, aad }, i) => {
      const d = createDecipheriv('aes-256-gcm', key, nonce);
      d.setAAD(aad);
      d.setAuthTag(frames[i].subarray(frames[i].length - 16));
      return concat(d.update(frames[i].subarray(0, frames[i].length - 16)), d.final());
    });
    expect(Buffer.from(concat(...out)).equals(Buffer.from(plain))).toBe(true);
  });

  it('opens in Web Crypto chunks node:crypto sealed', async () => {
    const contentKey = randomBytes(32);
    const plain = picture('jpeg', CHUNK_BYTES + 3);
    const frames = nodeFraming(contentKey, plain.length).map(({ key, nonce, aad }, i) => {
      const c = createCipheriv('aes-256-gcm', key, nonce);
      c.setAAD(aad);
      return concat(c.update(plain.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES)), c.final(), c.getAuthTag());
    });
    const { descriptor } = await sealStream(contentKey, context, stream, plain);
    const opened = await openStream(contentKey, context, stream, descriptor, frames);
    expect(Buffer.from(opened!).equals(Buffer.from(plain))).toBe(true);
  });
});

describe('decisions', () => {
  async function decided(world: World, signer: 'owner' | 'editor', decision: 'accept' | 'request-changes' = 'request-changes') {
    const { sealed } = await sealWith(world, []);
    const subject = { submissionId: sealed.envelope.context.submissionId, envelopeDigest: await submissionDigest(sealed.envelope) };
    const writerRecipient = { recipient: world.writer.reader.recipient, publicKey: world.writer.publicKey };
    const ownerRecipient = { recipient: world.owner.reader.recipient, publicKey: world.owner.publicKey };
    const decisionSealed = await sealDecision({
      mailboxId: world.mailboxId,
      signer:
        signer === 'owner'
          ? { kind: 'owner', key: world.owner.signing }
          : { kind: 'grant', grantId: world.editor.scope.grantId, generation: 1, device: world.editor.device },
      subject,
      recipients: [ownerRecipient, writerRecipient],
      body: { v: 1, decision, feedback: 'Tighten the second paragraph.' },
      now: NOW + DAY
    });
    return { sealed, subject, decision: decisionSealed };
  }

  it('reach the writer and the owner from an Editor the submission was sealed to, about that exact submission', async () => {
    const world = await makeWorld();
    const { sealed, subject, decision } = await decided(world, 'editor');
    for (const reader of [world.writer.reader, world.owner.reader]) {
      const opened = await openDecision(
        decision,
        { mailboxId: world.mailboxId, signerKey: world.editor.device.publicKey, subject },
        reader
      );
      if (!opened.ok) throw new Error(opened.problem);
      expect(opened.value.body).toEqual({ v: 1, decision: 'request-changes', feedback: 'Tighten the second paragraph.' });
    }
    const authority = { ownerSigningKeyId: await signingKeyId(world.owner.signing.publicKey), signerGrant: world.editor.scope };
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, authority)).toBeNull();
    // Not an Editor, a stale generation, or not one the submission was sealed to.
    expect(
      await decisionAuthorityProblem(decision.envelope, sealed.envelope, {
        ...authority,
        signerGrant: { ...world.editor.scope, role: 'author' }
      })
    ).not.toBeNull();
    expect(
      await decisionAuthorityProblem(decision.envelope, sealed.envelope, {
        ...authority,
        signerGrant: { ...world.editor.scope, generation: 2 }
      })
    ).not.toBeNull();
    const other = await makeWorld();
    const otherSubmission = (await sealWith(other, [])).sealed;
    expect(await decisionAuthorityProblem(decision.envelope, otherSubmission.envelope, authority)).not.toBeNull();
  });

  it('from the owner, are the owner’s to make about any submission, and verify against its key only', async () => {
    const world = await makeWorld();
    const { sealed, subject, decision } = await decided(world, 'owner', 'accept');
    const ownerSigningKeyId = await signingKeyId(world.owner.signing.publicKey);
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, { ownerSigningKeyId })).toBeNull();
    expect(
      await decisionAuthorityProblem(decision.envelope, sealed.envelope, {
        ownerSigningKeyId: await signingKeyId(world.editor.device.publicKey)
      })
    ).not.toBeNull();
    const asEditor = await openDecision(
      decision,
      { mailboxId: world.mailboxId, signerKey: world.editor.device.publicKey, subject },
      world.writer.reader
    );
    expect(asEditor.ok).toBe(false);
    const wrongSubject = { ...subject, envelopeDigest: toBase64Url(randomBytes(32)) };
    expect(
      (
        await openDecision(
          decision,
          { mailboxId: world.mailboxId, signerKey: world.owner.signing.publicKey, subject: wrongSubject },
          world.writer.reader
        )
      ).ok
    ).toBe(false);
    // The Editor was not a recipient of the decision.
    expect(
      (await openDecision(decision, { mailboxId: world.mailboxId, signerKey: world.owner.signing.publicKey, subject }, world.editor.reader))
        .ok
    ).toBe(false);
  });
});

describe('sniffImageType', () => {
  it('knows the three kinds a writer attaches by their first bytes, and nothing else', () => {
    expect(sniffImageType(picture('png', 20))).toBe('image/png');
    expect(sniffImageType(picture('jpeg', 20))).toBe('image/jpeg');
    expect(sniffImageType(picture('webp', 20))).toBe('image/webp');
    expect(sniffImageType(utf8('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffImageType(new Uint8Array([0xff, 0xd8]))).toBeNull();
    expect(fromBase64Url('')).toEqual(new Uint8Array(0));
  });
});
