import { describe, expect, it } from 'vitest';
import { createPrivateKey, createPublicKey, generateKeyPairSync, hkdfSync, sign as nodeSign, verify as nodeVerify } from 'node:crypto';
import {
  createInvitation,
  deriveBootstrapKeys,
  formatFragment,
  inviteDigest,
  invitationProblem,
  newBootstrapSecret,
  openInvitation,
  parseFragment,
  signDeviceChallenge,
  signDeviceClaim,
  verifyDeviceChallenge,
  verifyDeviceClaim,
  verifyGrantDevice,
  verifyRegistration
} from '@shared/editorial/bootstrap';
import { concat, fromBase64Url, fromHex, newId, randomBytes, toBase64Url, transcript, utf8 } from '@shared/editorial/bytes';
import {
  ed25519FromSeed,
  generateSigningKeyPair,
  signBytes,
  signEd25519,
  signingKeyId,
  verifySignature
} from '@shared/editorial/signatures';
import type { DeviceClaim, GrantRegistration } from '@shared/editorial/wire';
import { makeWorld, NOW } from './editorial-fixtures';

const ED25519_PKCS8_PREFIX = fromHex('302e020100300506032b657004220420')!;
const ED25519_SPKI_PREFIX = fromHex('302a300506032b6570032100')!;
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

const nodeEd25519Public = (raw: Uint8Array) =>
  createPublicKey({ key: Buffer.from(concat(ED25519_SPKI_PREFIX, raw)), format: 'der', type: 'spki' });
const nodeP256Public = (raw: Uint8Array) =>
  createPublicKey({
    key: { kty: 'EC', crv: 'P-256', x: toBase64Url(raw.subarray(1, 33)), y: toBase64Url(raw.subarray(33)) },
    format: 'jwk'
  });

describe('link fragments', () => {
  it('write the secret one way only, after a version prefix', () => {
    const secret = newBootstrapSecret();
    const fragment = formatFragment(secret);
    expect(fragment).toMatch(/^v1\.[A-Za-z0-9_-]{43}$/);
    expect(parseFragment(fragment)).toEqual(secret);
    expect(parseFragment(`#${fragment}`)).toEqual(secret);
    for (const bad of [
      fragment.slice(3),
      `v2.${fragment.slice(3)}`,
      `${fragment}=`,
      `${fragment}A`,
      fragment.slice(0, -1),
      `${fragment}&x=1`,
      `##${fragment}`,
      7
    ])
      expect(parseFragment(bad)).toBeNull();
    // The last character carries four spare bits, which must be zero.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    expect(parseFragment(fragment.slice(0, -1) + alphabet[alphabet.indexOf(fragment.at(-1)!) | 1])).toBeNull();
  });

  it('derive the lookup ID and the claim verifier as node:crypto’s own HKDF and Ed25519 make them', async () => {
    const secret = randomBytes(32);
    const mailboxId = newId();
    const keys = await deriveBootstrapKeys(secret, mailboxId);
    const nodeDerive = (label: string) =>
      new Uint8Array(hkdfSync('sha256', secret, utf8('siteorigin-editorial/v1/bootstrap'), transcript(label, { v: 1, mailboxId }), 32));
    expect(keys.lookupId).toBe(toBase64Url(nodeDerive('bootstrap-lookup')));
    const seed = nodeDerive('bootstrap-claim-seed');
    const nodeKey = createPrivateKey({ key: Buffer.from(concat(ED25519_PKCS8_PREFIX, seed)), format: 'der', type: 'pkcs8' });
    const spki = new Uint8Array(createPublicKey(nodeKey).export({ format: 'der', type: 'spki' }));
    expect(keys.claimVerifier).toBe(toBase64Url(spki.subarray(ED25519_SPKI_PREFIX.length)));
    // Another mailbox or secret yields other keys.
    expect((await deriveBootstrapKeys(secret, newId())).lookupId).not.toBe(keys.lookupId);
    expect((await deriveBootstrapKeys(randomBytes(32), mailboxId)).claimVerifier).not.toBe(keys.claimVerifier);
  });
});

describe('invitations', () => {
  it('open with their link into exactly the payload sealed, and with nothing else', async () => {
    const world = await makeWorld();
    const { fragment, header, sealed } = await createInvitation(world.writer.invitation, world.owner.signing);
    const opened = await openInvitation(fragment, header, sealed);
    expect(opened?.payload).toEqual(world.writer.invitation);
    // The registered header holds no brief, name or author.
    const visible = JSON.stringify(header);
    for (const secret of ['Sam', 'jane', 'Spring', 'posts']) expect(visible).not.toContain(secret);
    expect(await openInvitation(formatFragment(randomBytes(32)), header, sealed)).toBeNull();
    const flipped = fromBase64Url(sealed.ciphertext)!;
    flipped[5] ^= 1;
    expect(await openInvitation(fragment, header, { ...sealed, ciphertext: toBase64Url(flipped) })).toBeNull();
    // The relay changes the scope it was given: the invitation no longer opens.
    const widened = structuredClone(header);
    widened.grant.role = 'editor';
    expect(await openInvitation(fragment, widened, sealed)).toBeNull();
    const longer = structuredClone(header);
    longer.grant.expiresAt += 1;
    expect(await openInvitation(fragment, longer, sealed)).toBeNull();
    expect(await openInvitation(fragment, { ...header, mailboxId: newId() }, sealed)).toBeNull();
  });

  it('refuse to be made from a payload that does not belong together', async () => {
    const world = await makeWorld();
    const p = world.writer.invitation;
    const owner = world.owner.signing;
    await expect(createInvitation({ ...p, grantKey: world.editor.invitation.grantKey }, owner)).rejects.toThrow(/grant key/);
    const wrongReviewer = structuredClone(p);
    wrongReviewer.assignments[0].reviewers[0].encryptionKey = world.writer.publicKey;
    await expect(createInvitation(wrongReviewer, owner)).rejects.toThrow(/reviewers/);
    const staleBrief = structuredClone(p);
    staleBrief.assignments[0].brief.instructions = 'changed, which the base does not cover';
    expect(await createInvitation(staleBrief, owner)).toBeTruthy();
    const staleBase = structuredClone(p);
    if (staleBase.assignments[0].brief.target === 'entry') staleBase.assignments[0].brief.snapshot.title = 'Changed after issue';
    await expect(createInvitation(staleBase, owner)).rejects.toThrow(/base digest/);
    const reviewing = { ...p, reviewing: [world.brief] };
    await expect(createInvitation(reviewing, owner)).rejects.toThrow(/Editor/);
    // Nor names the writers an Editor reviews: those are an Editor's alone.
    const sam = { grantId: world.writer.scope.grantId, generation: 1, name: 'Sam' };
    const naming = { ...p, writers: [sam] };
    await expect(createInvitation(naming, owner)).rejects.toThrow(/Editor/);
    // An Editor's names one writer once a generation: a reissued link may be someone else's.
    const editorNaming = { ...world.editor.invitation, writers: [sam, { ...sam, generation: 2, name: 'Lee' }] };
    expect(await createInvitation(editorNaming, owner)).toBeTruthy();
    const twice = { ...editorNaming, writers: [sam, { ...sam, name: 'Sam again' }] };
    await expect(createInvitation(twice, owner)).rejects.toThrow(/named twice/);
    await expect(createInvitation({ ...editorNaming, writers: [{ ...sam, name: '' }] }, owner)).rejects.toThrow();
    // Only the owner the invitation names registers it.
    await expect(createInvitation(p, world.editor.device)).rejects.toThrow(/owner/);
    const { header } = await createInvitation(world.editor.invitation, world.owner.signing);
    expect(await invitationProblem(header, world.editor.invitation)).toBeNull();
  });
});

describe('device claims', () => {
  async function claimed() {
    const world = await makeWorld();
    const { fragment, header, sealed, registration } = await createInvitation(world.writer.invitation, world.owner.signing);
    const { keys } = (await openInvitation(fragment, header, sealed))!;
    const claim: DeviceClaim = {
      v: 1,
      mailboxId: world.mailboxId,
      grantId: world.writer.scope.grantId,
      generation: 1,
      lookupId: keys.lookupId,
      inviteDigest: await inviteDigest(sealed),
      nonce: toBase64Url(randomBytes(32)),
      challengeExpiresAt: NOW + 60_000,
      deviceKey: world.writer.device.publicKey
    };
    return { world, header, keys, claim, registration, signed: await signDeviceClaim(keys, world.writer.device, claim) };
  }

  it('verify against the registered verifier and the device key they bind, in Web Crypto and in node:crypto', async () => {
    const { header, claim, signed, registration } = await claimed();
    expect(await verifyDeviceClaim(registration, signed)).toEqual(signed);
    const ed = nodeVerify(
      null,
      transcript('bootstrap-claim', claim),
      nodeEd25519Public(fromBase64Url(header.claimVerifier)!),
      fromBase64Url(signed.bootstrapSignature)!
    );
    expect(ed).toBe(true);
    const device = nodeVerify(
      'sha256',
      transcript('device-claim', claim),
      { key: nodeP256Public(fromBase64Url(claim.deviceKey)!), dsaEncoding: 'ieee-p1363' },
      fromBase64Url(signed.deviceSignature)!
    );
    expect(device).toBe(true);
  });

  it('refuse every field changed, either signature swapped, and another link’s verifier', async () => {
    const { world, claim, signed, registration } = await claimed();
    const other = await generateSigningKeyPair();
    const changed: Array<[keyof DeviceClaim, unknown]> = [
      ['mailboxId', newId()],
      ['grantId', newId()],
      ['generation', 2],
      ['lookupId', toBase64Url(randomBytes(32))],
      ['inviteDigest', toBase64Url(randomBytes(32))],
      ['nonce', toBase64Url(randomBytes(32))],
      ['challengeExpiresAt', claim.challengeExpiresAt + 1],
      ['deviceKey', other.publicKey]
    ];
    for (const [field, value] of changed)
      expect(await verifyDeviceClaim(registration, { ...signed, claim: { ...claim, [field]: value } }), field).toBeNull();
    expect(await verifyDeviceClaim(registration, { ...signed, bootstrapSignature: signed.deviceSignature })).toBeNull();
    // A device key swapped in with its own good signature still lacks the link's.
    const swapped = { ...claim, deviceKey: other.publicKey };
    const resigned = {
      claim: swapped,
      bootstrapSignature: signed.bootstrapSignature,
      deviceSignature: await signBytes(other.privateKey, transcript('device-claim', swapped))
    };
    expect(await verifyDeviceClaim(registration, resigned)).toBeNull();
    const elsewhere = await createInvitation(world.editor.invitation, world.owner.signing);
    expect(await verifyDeviceClaim(elsewhere.registration, signed)).toBeNull();
    expect(await verifyDeviceClaim(registration, { ...signed, extra: 1 })).toBeNull();
  });

  it('refuse a claim, however well signed, that names anything but the link registered', async () => {
    const { world, keys, claim, registration } = await claimed();
    // Both signatures good, over a claim naming another mailbox, grant, generation, link or invitation.
    const changed: Array<[keyof DeviceClaim, unknown]> = [
      ['mailboxId', newId()],
      ['grantId', newId()],
      ['generation', 2],
      ['lookupId', toBase64Url(randomBytes(32))],
      ['inviteDigest', toBase64Url(randomBytes(32))]
    ];
    for (const [field, value] of changed) {
      const other = { ...claim, [field]: value } as DeviceClaim;
      const signed = await signDeviceClaim(keys, world.writer.device, other);
      expect(await verifyDeviceClaim(registration, signed), field).toBeNull();
    }
    // And each signature alone: the link's good over a changed claim with the device's over the first, and the reverse.
    const nonce = { ...claim, nonce: toBase64Url(randomBytes(32)) };
    const good = await signDeviceClaim(keys, world.writer.device, claim);
    const linkOnly = {
      claim: nonce,
      bootstrapSignature: await signEd25519(keys.claimKey, transcript('bootstrap-claim', nonce)),
      deviceSignature: good.deviceSignature
    };
    const deviceOnly = {
      claim: nonce,
      bootstrapSignature: good.bootstrapSignature,
      deviceSignature: await signBytes(world.writer.device.privateKey, transcript('device-claim', nonce))
    };
    expect(await verifyDeviceClaim(registration, linkOnly)).toBeNull();
    expect(await verifyDeviceClaim(registration, deviceOnly)).toBeNull();
    expect(await verifyDeviceClaim(registration, await signDeviceClaim(keys, world.writer.device, nonce))).not.toBeNull();
    // Signed with another link's key for this very claim.
    const stranger = await ed25519FromSeed(randomBytes(32));
    expect(
      await verifyDeviceClaim(registration, {
        ...good,
        bootstrapSignature: await signEd25519(stranger.privateKey, transcript('bootstrap-claim', claim))
      })
    ).toBeNull();
  });

  it('a stored verifier alone cannot make one: it signs nothing', async () => {
    const { header } = await claimed();
    await expect(crypto.subtle.importKey('raw', fromBase64Url(header.claimVerifier)!, 'Ed25519', false, ['sign'])).rejects.toThrow();
  });

  it('later challenges verify only for the bound device and the exact challenge', async () => {
    const { world, claim } = await claimed();
    const challenge = {
      v: 1 as const,
      mailboxId: claim.mailboxId,
      grantId: claim.grantId,
      generation: 1,
      deviceKeyId: await signingKeyId(world.writer.device.publicKey),
      nonce: toBase64Url(randomBytes(32)),
      expiresAt: NOW + 60_000,
      requestDigest: toBase64Url(randomBytes(32))
    };
    const signature = await signDeviceChallenge(world.writer.device, challenge);
    expect(await verifyDeviceChallenge(world.writer.device.publicKey, challenge, signature)).toBe(true);
    expect(
      await verifyDeviceChallenge(world.writer.device.publicKey, { ...challenge, nonce: toBase64Url(randomBytes(32)) }, signature)
    ).toBe(false);
    // The answer authorizes one request only: the same signature over another request's digest is no answer.
    expect(
      await verifyDeviceChallenge(world.writer.device.publicKey, { ...challenge, requestDigest: toBase64Url(randomBytes(32)) }, signature)
    ).toBe(false);
    expect(await verifyDeviceChallenge(world.editor.device.publicKey, challenge, signature)).toBe(false);
    await expect(signDeviceChallenge(world.editor.device, challenge)).rejects.toThrow(/another device/);
  });
});

describe('grant registrations', () => {
  it('give another party a grant’s scope, key and claimed device on the owner’s word alone', async () => {
    const world = await makeWorld();
    const { fragment, header, sealed, registration } = await createInvitation(world.writer.invitation, world.owner.signing);
    const { keys } = (await openInvitation(fragment, header, sealed))!;
    const signed = await signDeviceClaim(keys, world.writer.device, {
      v: 1,
      mailboxId: world.mailboxId,
      grantId: world.writer.scope.grantId,
      generation: 1,
      lookupId: keys.lookupId,
      inviteDigest: await inviteDigest(sealed),
      nonce: toBase64Url(randomBytes(32)),
      challengeExpiresAt: NOW + 60_000,
      deviceKey: world.writer.device.publicKey
    });
    const owner = world.owner.signing.publicKey;
    expect(await verifyGrantDevice(owner, world.mailboxId, registration, signed)).toEqual({
      scope: world.writer.scope,
      encryptionKey: world.writer.publicKey,
      deviceKey: world.writer.device.publicKey
    });
    // Signed by anyone but the owner, or changed after: refused.
    expect(await verifyRegistration(world.editor.device.publicKey, registration)).toBeNull();
    const resign = async (r: Omit<GrantRegistration, 'signature'>, key = world.owner.signing) => ({
      ...r,
      signature: await signBytes(key.privateKey, transcript('grant-registration', r))
    });
    const { signature: _drop, ...unsigned } = registration;
    expect(await verifyRegistration(owner, await resign(unsigned))).not.toBeNull();
    const widened = structuredClone(registration);
    widened.header.grant.role = 'editor';
    expect(await verifyRegistration(owner, widened)).toBeNull();
    expect(await verifyRegistration(owner, await resign(unsigned, world.editor.device))).toBeNull();
    // Even the owner's own signature never pairs a scope with a key other than the one it names.
    expect(await verifyRegistration(owner, await resign({ ...unsigned, encryptionKey: world.editor.publicKey }))).toBeNull();
    // Another grant's claim, or one for another sealed invitation, is not this grant's device.
    const editorInvite = await createInvitation(world.editor.invitation, world.owner.signing);
    expect(await verifyGrantDevice(owner, world.mailboxId, editorInvite.registration, signed)).toBeNull();
    // A registration the owner did sign, of another sealed invitation for this grant.
    const otherInvite = await resign({ ...unsigned, inviteDigest: editorInvite.registration.inviteDigest });
    expect(await verifyRegistration(owner, otherInvite)).not.toBeNull();
    expect(await verifyGrantDevice(owner, world.mailboxId, otherInvite, signed)).toBeNull();
    // Everything matching but the key it is checked against, or the mailbox it is looked up for.
    expect(await verifyGrantDevice(world.editor.device.publicKey, world.mailboxId, registration, signed)).toBeNull();
    expect(await verifyGrantDevice(owner, newId(), registration, signed)).toBeNull();
  });
});

describe('P-256 signatures', () => {
  const s = (sig: Uint8Array) => sig.subarray(32).reduce((n, b) => (n << 8n) | BigInt(b), 0n);
  const twin = (sig: Uint8Array) => {
    let v = P256_N - s(sig);
    const out = sig.slice();
    for (let i = 63; i >= 32; i--) {
      out[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    return out;
  };

  it('are always the low-s form, which node:crypto verifies, and refuse the high-s twin of the same signature', async () => {
    const key = await generateSigningKeyPair();
    const message = utf8('a transcript');
    for (let i = 0; i < 8; i++) {
      const sig = fromBase64Url(await signBytes(key.privateKey, message))!;
      expect(s(sig) <= P256_N >> 1n).toBe(true);
      expect(nodeVerify('sha256', message, { key: nodeP256Public(fromBase64Url(key.publicKey)!), dsaEncoding: 'ieee-p1363' }, sig)).toBe(
        true
      );
      expect(await verifySignature(key.publicKey, message, toBase64Url(sig))).toBe(true);
      expect(await verifySignature(key.publicKey, message, toBase64Url(twin(sig)))).toBe(false);
    }
  });

  it('verify what node:crypto signed, once in low-s form', async () => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const jwk = pair.publicKey.export({ format: 'jwk' });
    const raw = concat(Uint8Array.of(4), fromBase64Url(jwk.x!)!, fromBase64Url(jwk.y!)!);
    const message = utf8('signed in node');
    for (let i = 0; i < 8; i++) {
      const sig = new Uint8Array(nodeSign('sha256', message, { key: pair.privateKey, dsaEncoding: 'ieee-p1363' }));
      const low = s(sig) > P256_N >> 1n ? twin(sig) : sig;
      expect(await verifySignature(toBase64Url(raw), message, toBase64Url(low))).toBe(true);
      expect(await verifySignature(toBase64Url(raw), utf8('another message'), toBase64Url(low))).toBe(false);
    }
  });

  it('refuse a malformed key, a DER signature, and r or s out of range', async () => {
    const key = await generateSigningKeyPair();
    const message = utf8('m');
    const sig = await signBytes(key.privateKey, message);
    const der = new Uint8Array(nodeSign('sha256', message, generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey));
    expect(await verifySignature(key.publicKey, message, toBase64Url(der))).toBe(false);
    expect(await verifySignature(key.publicKey, message, toBase64Url(new Uint8Array(64)))).toBe(false);
    const offCurve = fromBase64Url(key.publicKey)!;
    offCurve[40] ^= 1;
    expect(await verifySignature(toBase64Url(offCurve), message, sig)).toBe(false);
    expect(await verifySignature(key.publicKey.slice(1), message, sig)).toBe(false);
    expect(await verifySignature(`${key.publicKey}=`, message, sig)).toBe(false);
  });
});
