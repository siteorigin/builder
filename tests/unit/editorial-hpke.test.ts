import { describe, expect, it } from 'vitest';
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync
} from 'node:crypto';
import { concat, fromHex, toHex, utf8 } from '@shared/editorial/bytes';
import {
  contextExport,
  contextOpen,
  contextSeal,
  deriveHpkeKeyPair,
  exportHpkePrivateKey,
  generateHpkeKeyPair,
  importHpkePrivateKey,
  openBase,
  sealBase,
  setupBaseRecipient,
  setupBaseSender
} from '@shared/editorial/hpke';

const hex = (text: string) => fromHex(text.replace(/\s+/g, ''))!;

/** RFC 9180 appendix A.1.1: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256, AES-128-GCM, base mode. */
const A11 = {
  info: hex('4f6465206f6e2061204772656369616e2055726e'),
  ikmE: hex('7268600d403fce431561aef583ee1613527cff655c1343f29812e66706df3234'),
  pkEm: '37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431',
  skEm: '52c4a758a802cd8b936eceea314432798d5baf2d7e9235dc084ab1b9cfa2f736',
  ikmR: hex('6db9df30aa07dd42ee5e8181afdb977e538f5e1fec8a06223f33f7013e525037'),
  pkRm: '3948cfe0ad1ddb695d780e59077195da6c56506b027329794ab02bca80815c4d',
  skRm: '4612c550263fc8ad58375df3f557aac531d26850903e55a9f23f21d8534e8ac8',
  enc: '37fda3567bdbd628e88668c3c8d7e97d1d1253b6d4ea6d44c150f741f1bf4431',
  key: '4531685d41d65f03dc48f6b8302c05b0',
  baseNonce: '56d890e5accaaf011cff4b7d',
  exporterSecret: '45ff1c2e220db587171952c0592d5f5ebe103f1561a2614e38f2ffd47e99e3f8',
  pt: hex('4265617574792069732074727574682c20747275746820626561757479'),
  encryptions: [
    { seq: 0, aad: '436f756e742d30', ct: 'f938558b5d72f1a23810b4be2ab4f84331acc02fc97babc53a52ae8218a355a96d8770ac83d07bea87e13c512a' },
    { seq: 1, aad: '436f756e742d31', ct: 'af2d7e9ac9ae7e270f46ba1f975be53c09f8d875bdc8535458c2494e8a6eab251c03d0c22a56b8ca42c2063b84' },
    { seq: 2, aad: '436f756e742d32', ct: '498dfcabd92e8acedc281e85af1cb4e3e31c7dc394a1ca20e173cb72516491588d96a19ad4a683518973dcc180' },
    { seq: 4, aad: '436f756e742d34', ct: '583bd32bc67a5994bb8ceaca813d369bca7b2a42408cddef5e22f880b631215a09fc0012bc69fccaa251c0246d' },
    {
      seq: 255,
      aad: '436f756e742d323535',
      ct: '7175db9717964058640a3a11fb9007941a5d1757fda1a6935c805c21af32505bf106deefec4a49ac38d71c9e0a'
    },
    {
      seq: 256,
      aad: '436f756e742d323536',
      ct: '957f9800542b0b8891badb026d79cc54597cb2d225b54c00c5238c25d05c30e3fbeda97d2e0e1aba483a2df9f2'
    }
  ],
  exports: [
    { context: '', value: '3853fe2b4035195a573ffc53856e77058e15d9ea064de3e59f4961d0095250ee' },
    { context: '00', value: '2e8f0b54673c7029649d4eb9d5e33bf1872cf76d623ff164ac185da9e88c21a5' },
    { context: '54657374436f6e74657874', value: 'e9e43065102c3836401bed8c3c3c75ae46be1639869391d62c61f1ec7af54931' }
  ]
};

describe('HPKE against RFC 9180 appendix A.1.1', () => {
  it('derives both key pairs from their input keying material', async () => {
    const e = await deriveHpkeKeyPair(A11.ikmE, true);
    const r = await deriveHpkeKeyPair(A11.ikmR, true);
    expect(toHex(e.publicKey)).toBe(A11.pkEm);
    expect(toHex(await exportHpkePrivateKey(e))).toBe(A11.skEm);
    expect(toHex(r.publicKey)).toBe(A11.pkRm);
    expect(toHex(await exportHpkePrivateKey(r))).toBe(A11.skRm);
  });

  it('sets up the same context on both sides, and seals every listed message to the vector', async () => {
    const e = await deriveHpkeKeyPair(A11.ikmE);
    const r = await importHpkePrivateKey(hex(A11.skRm));
    const { enc, context } = await setupBaseSender(r.publicKey, A11.info, e);
    expect(toHex(enc)).toBe(A11.enc);
    expect(toHex(context.key)).toBe(A11.key);
    expect(toHex(context.baseNonce)).toBe(A11.baseNonce);
    expect(toHex(context.exporterSecret)).toBe(A11.exporterSecret);
    const opened = await setupBaseRecipient(enc, r, A11.info);
    for (const { seq, aad, ct } of A11.encryptions) {
      expect(toHex(await contextSeal(context, seq, hex(aad), A11.pt))).toBe(ct);
      expect(toHex((await contextOpen(opened, seq, hex(aad), hex(ct)))!)).toBe(toHex(A11.pt));
    }
    for (const { context: ctx, value } of A11.exports) expect(toHex(await contextExport(opened, hex(ctx), 32))).toBe(value);
  });

  it('single-shot opens the vector’s first message', async () => {
    const r = await deriveHpkeKeyPair(A11.ikmR);
    const { ct, aad } = A11.encryptions[0];
    expect(toHex((await openBase(hex(A11.enc), r, A11.info, hex(aad), hex(ct)))!)).toBe(toHex(A11.pt));
  });
});

const X25519_SPKI_PREFIX = hex('302a300506032b656e032100');
const X25519_PKCS8_PREFIX = hex('302e020100300506032b656e04220420');

/**
 * An independent HPKE base-mode Seal and Open written on node:crypto (OpenSSL's X25519, HMAC and AES-GCM), so a round
 * trip through it proves the Web Crypto code interoperates and does not merely agree with itself.
 */
const node = (() => {
  const kemSuite = concat(utf8('KEM'), hex('0020'));
  const hpkeSuite = concat(utf8('HPKE'), hex('002000010001'));
  const hmac = (key: Uint8Array, data: Uint8Array) =>
    new Uint8Array(
      createHmac('sha256', key.length ? key : new Uint8Array(32))
        .update(data)
        .digest()
    );
  const extract = (s: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) =>
    hmac(salt, concat(utf8('HPKE-v1'), s, utf8(label), ikm));
  const expand = (s: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, length: number) => {
    const full = concat(Uint8Array.of(length >> 8, length & 0xff), utf8('HPKE-v1'), s, utf8(label), info);
    const out = new Uint8Array(length);
    let t: Uint8Array = new Uint8Array(0);
    for (let i = 1, at = 0; at < length; i++, at += 32) {
      t = hmac(prk, concat(t, full, Uint8Array.of(i)));
      out.set(t.subarray(0, Math.min(32, length - at)), at);
    }
    return out;
  };
  const publicKey = (raw: Uint8Array) =>
    createPublicKey({ key: Buffer.from(concat(X25519_SPKI_PREFIX, raw)), format: 'der', type: 'spki' });
  const privateKey = (raw: Uint8Array) =>
    createPrivateKey({ key: Buffer.from(concat(X25519_PKCS8_PREFIX, raw)), format: 'der', type: 'pkcs8' });
  const rawPublic = (key: ReturnType<typeof createPublicKey>) => new Uint8Array(key.export({ format: 'der', type: 'spki' })).subarray(12);
  const schedule = (dh: Uint8Array, enc: Uint8Array, pkR: Uint8Array, info: Uint8Array) => {
    const shared = expand(kemSuite, extract(kemSuite, new Uint8Array(0), 'eae_prk', dh), 'shared_secret', concat(enc, pkR), 32);
    const empty = new Uint8Array(0);
    const ctx = concat(Uint8Array.of(0), extract(hpkeSuite, empty, 'psk_id_hash', empty), extract(hpkeSuite, empty, 'info_hash', info));
    const secret = extract(hpkeSuite, shared, 'secret', empty);
    return { key: expand(hpkeSuite, secret, 'key', ctx, 16), nonce: expand(hpkeSuite, secret, 'base_nonce', ctx, 12) };
  };
  return {
    seal(pkR: Uint8Array, info: Uint8Array, aad: Uint8Array, pt: Uint8Array) {
      const pair = generateKeyPairSync('x25519');
      const enc = rawPublic(pair.publicKey);
      const dh = new Uint8Array(diffieHellman({ privateKey: pair.privateKey, publicKey: publicKey(pkR) }));
      const { key, nonce } = schedule(dh, enc, pkR, info);
      const cipher = createCipheriv('aes-128-gcm', key, nonce);
      cipher.setAAD(aad);
      return { enc, ciphertext: concat(cipher.update(pt), cipher.final(), cipher.getAuthTag()) };
    },
    open(enc: Uint8Array, skR: Uint8Array, info: Uint8Array, aad: Uint8Array, ct: Uint8Array) {
      const sk = privateKey(skR);
      const dh = new Uint8Array(diffieHellman({ privateKey: sk, publicKey: publicKey(enc) }));
      const { key, nonce } = schedule(dh, enc, rawPublic(createPublicKey(sk)), info);
      const decipher = createDecipheriv('aes-128-gcm', key, nonce);
      decipher.setAAD(aad);
      decipher.setAuthTag(ct.subarray(ct.length - 16));
      return new Uint8Array(concat(decipher.update(ct.subarray(0, ct.length - 16)), decipher.final()));
    }
  };
})();

describe('HPKE between Web Crypto and node:crypto', () => {
  const info = utf8('siteorigin-editorial test info');
  const aad = utf8('bound header');
  const message = utf8('A content key, or any short secret.');

  it('opens in node:crypto what Web Crypto sealed', async () => {
    const r = await generateHpkeKeyPair(true);
    const { enc, ciphertext } = await sealBase(r.publicKey, info, aad, message);
    expect(toHex(node.open(enc, await exportHpkePrivateKey(r), info, aad, ciphertext))).toBe(toHex(message));
  });

  it('opens in Web Crypto what node:crypto sealed', async () => {
    const r = await generateHpkeKeyPair();
    const { enc, ciphertext } = node.seal(r.publicKey, info, aad, message);
    expect(toHex((await openBase(enc, r, info, aad, ciphertext))!)).toBe(toHex(message));
  });
});

describe('HPKE refusals', () => {
  const info = utf8('info');
  const aad = utf8('aad');
  const message = utf8('secret');

  it('opens nothing whose info, AAD, ciphertext, enc or recipient differ', async () => {
    const r = await generateHpkeKeyPair();
    const other = await generateHpkeKeyPair();
    const { enc, ciphertext } = await sealBase(r.publicKey, info, aad, message);
    expect(await openBase(enc, r, info, aad, ciphertext)).not.toBeNull();
    expect(await openBase(enc, r, utf8('infO'), aad, ciphertext)).toBeNull();
    expect(await openBase(enc, r, info, utf8('aaD'), ciphertext)).toBeNull();
    const flipped = ciphertext.slice();
    flipped[0] ^= 1;
    expect(await openBase(enc, r, info, aad, flipped)).toBeNull();
    const badEnc = enc.slice();
    badEnc[5] ^= 1;
    expect(await openBase(badEnc, r, info, aad, ciphertext)).toBeNull();
    expect(await openBase(enc, other, info, aad, ciphertext)).toBeNull();
    expect(await openBase(enc.subarray(1), r, info, aad, ciphertext)).toBeNull();
    expect(await openBase(enc, r, info, aad, ciphertext.subarray(0, 10))).toBeNull();
  });

  it('refuses to seal to, or open from, a low-order point', async () => {
    const r = await generateHpkeKeyPair();
    const zero = new Uint8Array(32);
    const one = Uint8Array.of(1, ...new Uint8Array(31));
    await expect(sealBase(zero, info, aad, message)).rejects.toThrow();
    await expect(sealBase(one, info, aad, message)).rejects.toThrow();
    expect(await openBase(zero, r, info, aad, new Uint8Array(32))).toBeNull();
  });
});
