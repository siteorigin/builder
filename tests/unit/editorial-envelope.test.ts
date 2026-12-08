import { describe, expect, it } from 'vitest';
import { createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';
import { concat, fromBase64Url, newId, randomBytes, toBase64Url, transcript, utf8 } from '@shared/editorial/bytes';
import type { SubmissionBody } from '@shared/editorial/briefs';
import {
  checkSubmissionFrames,
  decisionAuthorityProblem,
  newRecipientKey,
  NO_ATTACHMENTS,
  openDecision,
  openSubmission,
  recipientsProblem,
  sealDecision,
  sealSubmission,
  sniffImageType,
  submissionDigest,
  verifySubmissionEnvelope,
  type DecisionAuthority,
  type DecisionInput,
  type SealedSubmission,
  type SubmissionTrust
} from '@shared/editorial/envelope';
import { openStream, sealStream, type StreamRef } from '@shared/editorial/frames';
import { CHUNK_BYTES } from '@shared/editorial/limits';
import { generateSigningKeyPair, signBytes, signingKeyId } from '@shared/editorial/signatures';
import type { GrantScope, SubmissionEnvelope } from '@shared/editorial/wire';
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
): Promise<{ sealed: SealedSubmission; bytes: Uint8Array[]; body: SubmissionBody }> {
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
  return { sealed, bytes: attachments.map((a) => a.data), body };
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
    const { sealed, bytes, body } = await sealWith(world, [
      { kind: 'jpeg', bytes: CHUNK_BYTES },
      { kind: 'png', bytes: CHUNK_BYTES + 1000 },
      { kind: 'webp', bytes: 900 }
    ]);
    expect(sealed.envelope.attachments.map((a) => a.totalChunks)).toEqual([1, 2, 1]);
    expect(sealed.attachments.map((f) => f.length)).toEqual([1, 2, 1]);
    for (const reader of [world.owner.reader, world.editor.reader]) {
      const opened = await openSubmission(sealed, await trustFor(world), reader);
      if (!opened.ok) throw new Error(opened.problem);
      // The whole draft as written, the byline in the writer's order.
      expect(opened.value.body).toEqual(body);
      expect(opened.value.body.target === 'entry' && opened.value.body.draft.credits).toEqual([
        { credit: 'Guest Writer' },
        { authorId: 'jane' }
      ]);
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

  it('seals and opens attached photos only under a grant that takes them (#4344), and text alone under any', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, [{ kind: 'png', bytes: 900 }]);
    const plain = { ...world.writer.scope, allowAttachments: false };
    // The reader's record of the grant says no photos: what came with one is refused, before any key is opened.
    const trust = { ...(await trustFor(world)), grant: plain };
    expect(await openSubmission(sealed, trust, world.owner.reader)).toEqual({ ok: false, problem: NO_ATTACHMENTS });
    // The writer's own invitation, saying the same, never seals one; text alone it seals, and the reader opens.
    const invitation = { ...world.writer.invitation, grant: { ...world.writer.invitation.grant, scope: plain } };
    const plainWorld = { ...world, writer: { ...world.writer, invitation } };
    await expect(sealWith(plainWorld, [{ kind: 'png', bytes: 900 }])).rejects.toThrow(NO_ATTACHMENTS);
    const text = await sealWith(plainWorld, []);
    expect((await openSubmission(text.sealed, trust, world.owner.reader)).ok).toBe(true);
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
  const authorityFor = async (world: World): Promise<DecisionAuthority> => ({
    ownerSigningKeyId: await signingKeyId(world.owner.signing.publicKey),
    ownerKeyId: world.owner.reader.recipient.keyId,
    subjectGrant: world.writer.scope,
    signerGrant: world.editor.scope
  });
  const writerOf = (world: World) => ({ grantId: world.writer.scope.grantId, generation: 1, encryptionKey: world.writer.publicKey });
  const feedback = { v: 1 as const, decision: 'request-changes' as const, feedback: 'Tighten the second paragraph.' };

  async function decide(world: World, subject: SubmissionEnvelope, signer: 'owner' | 'editor', change: Partial<DecisionInput> = {}) {
    return sealDecision({
      mailboxId: world.mailboxId,
      signer:
        signer === 'owner'
          ? { kind: 'owner', key: world.owner.signing }
          : { kind: 'grant', grantId: world.editor.scope.grantId, generation: 1, device: world.editor.device },
      subject: { submissionId: subject.context.submissionId, envelopeDigest: await submissionDigest(subject) },
      ownerKey: world.owner.publicKey,
      writer: writerOf(world),
      body: feedback,
      now: NOW + DAY,
      ...change
    });
  }

  it('reach the writer and the owner from an Editor the owner named, about that exact submission', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, []);
    const decision = await decide(world, sealed.envelope, 'editor');
    const authority = await authorityFor(world);
    const trust = { ...authority, mailboxId: world.mailboxId, signerKey: world.editor.device.publicKey, subject: sealed.envelope };
    for (const reader of [world.writer.reader, world.owner.reader]) {
      const opened = await openDecision(decision, trust, reader);
      if (!opened.ok) throw new Error(opened.problem);
      expect(opened.value.body).toEqual(feedback);
    }
    // The Editor is no recipient of its own decision.
    expect(await openDecision(decision, trust, world.editor.reader)).toEqual({
      ok: false,
      problem: expect.stringContaining('No sealed key')
    });
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, authority)).toBeNull();
    // Not an Editor, a stale generation, or about another submission of the same mailbox and grant.
    const asAuthor = { ...authority, signerGrant: { ...world.editor.scope, role: 'author' as const } };
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, asAuthor)).toMatch(/Only an Editor/);
    const stale = { ...authority, signerGrant: { ...world.editor.scope, generation: 2 } };
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, stale)).toMatch(/not current/);
    const later = (await sealWith(world, [])).sealed;
    expect(await decisionAuthorityProblem(decision.envelope, later.envelope, authority)).toMatch(/another submission/);
    // One thing at a time: the same submission ID with another digest; another mailbox; a writer's grant or an
    // assignment other than the one the subject was made under.
    const otherDigest = await decide(world, sealed.envelope, 'editor', {
      subject: { submissionId: sealed.envelope.context.submissionId, envelopeDigest: toBase64Url(randomBytes(32)) }
    });
    expect(await decisionAuthorityProblem(otherDigest.envelope, sealed.envelope, authority)).toMatch(/another submission/);
    const otherMailbox = await decide(world, sealed.envelope, 'editor', { mailboxId: newId() });
    expect(await decisionAuthorityProblem(otherMailbox.envelope, sealed.envelope, authority)).toMatch(/another mailbox/);
    const otherGrant = { ...authority, subjectGrant: { ...world.writer.scope, grantId: newId() } };
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, otherGrant)).toMatch(/writer’s grant/);
    const otherAssignment = {
      ...authority,
      subjectGrant: { ...world.writer.scope, assignments: [{ ...world.writer.scope.assignments[0], assignmentId: newId() }] }
    };
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, otherAssignment)).toMatch(/assignment/);
    // Checked against any key but the Editor's bound device.
    expect(await openDecision(decision, { ...trust, signerKey: world.writer.device.publicKey }, world.owner.reader)).toEqual({
      ok: false,
      problem: expect.stringContaining('signer signed')
    });
  });

  it('refuse an Editor the writer named for itself, though it is an Editor of the same mailbox and signs well', async () => {
    const world = await makeWorld();
    // A second Editor of this mailbox, one the owner did not name for the assignment.
    const rogueKey = await newRecipientKey();
    const rogue: GrantScope = { ...world.editor.scope, grantId: newId(), keyId: rogueKey.keyId };
    const rogueDevice = await generateSigningKeyPair();
    // The writer seals to it as well, from an invitation it changed itself.
    const invitation = structuredClone(world.writer.invitation);
    invitation.assignments[0].reviewers.push({ grantId: rogue.grantId, generation: 1, encryptionKey: rogueKey.publicKey });
    const chosen = await sealSubmission({
      invitation,
      assignmentId: world.brief.assignmentId,
      device: world.writer.device,
      body: entryBody(world, []),
      attachments: [],
      now: NOW
    });
    expect(chosen.envelope.wraps.some((w) => w.recipient.kind === 'grant' && w.recipient.grantId === rogue.grantId)).toBe(true);
    const asRogue = (subject: SubmissionEnvelope) =>
      decide(world, subject, 'editor', { signer: { kind: 'grant', grantId: rogue.grantId, generation: 1, device: rogueDevice } });
    const authority = { ...(await authorityFor(world)), signerGrant: rogue };
    // Its decision about the submission sealed to it: refused, because the submission is not sealed as the owner said.
    expect(await decisionAuthorityProblem((await asRogue(chosen.envelope)).envelope, chosen.envelope, authority)).toMatch(/recipients/);
    // About one sealed as the owner said: refused, because the owner never named it.
    const honest = (await sealWith(world, [])).sealed;
    expect(await decisionAuthorityProblem((await asRogue(honest.envelope)).envelope, honest.envelope, authority)).toMatch(
      /reviewer the owner named/
    );
  });

  it('are sealed to the owner and, besides, to no one but the writer', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, []);
    const authority = await authorityFor(world);
    const ownerOnly = await decide(world, sealed.envelope, 'editor', { writer: undefined });
    expect(await decisionAuthorityProblem(ownerOnly.envelope, sealed.envelope, authority)).toBeNull();
    const outsider = await newRecipientKey();
    // Feedback sealed to another grant of the mailbox, or to a key that is not the owner's.
    const leaked = await decide(world, sealed.envelope, 'editor', {
      writer: { grantId: newId(), generation: 1, encryptionKey: outsider.publicKey }
    });
    expect(await decisionAuthorityProblem(leaked.envelope, sealed.envelope, authority)).toMatch(/sealed to/);
    const notOwner = await decide(world, sealed.envelope, 'editor', { ownerKey: outsider.publicKey });
    expect(await decisionAuthorityProblem(notOwner.envelope, sealed.envelope, authority)).toMatch(/sealed to/);
    // The writer's grant, but another generation of it, or another key under its name.
    const staleWriter = await decide(world, sealed.envelope, 'editor', { writer: { ...writerOf(world), generation: 2 } });
    expect(await decisionAuthorityProblem(staleWriter.envelope, sealed.envelope, authority)).toMatch(/sealed to/);
    const keyed = await decide(world, sealed.envelope, 'editor', { writer: { ...writerOf(world), encryptionKey: outsider.publicKey } });
    expect(await decisionAuthorityProblem(keyed.envelope, sealed.envelope, authority)).toMatch(/sealed to/);
  });

  it('from the owner, are the owner’s to make about any submission, and verify against its key only', async () => {
    const world = await makeWorld();
    const { sealed } = await sealWith(world, []);
    const decision = await decide(world, sealed.envelope, 'owner', { body: { v: 1, decision: 'accept' } });
    const { signerGrant: _none, ...authority } = await authorityFor(world);
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, authority)).toBeNull();
    const otherOwner = { ...authority, ownerSigningKeyId: await signingKeyId(world.editor.device.publicKey) };
    expect(await decisionAuthorityProblem(decision.envelope, sealed.envelope, otherOwner)).toMatch(/owner’s key/);
    const trust = { ...authority, mailboxId: world.mailboxId, signerKey: world.owner.signing.publicKey, subject: sealed.envelope };
    const opened = await openDecision(decision, trust, world.writer.reader);
    if (!opened.ok) throw new Error(opened.problem);
    expect(opened.value.body).toEqual({ v: 1, decision: 'accept' });
    expect((await openDecision(decision, { ...trust, signerKey: world.editor.device.publicKey }, world.writer.reader)).ok).toBe(false);
    // About a submission the writer's grant, as registered, did not make.
    const reissued = { ...trust, subjectGrant: { ...world.writer.scope, generation: 2 } };
    expect(await openDecision(decision, reissued, world.writer.reader)).toEqual({
      ok: false,
      problem: expect.stringContaining('writer’s grant')
    });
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
