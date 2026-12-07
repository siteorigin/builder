import {
  bytesEqual,
  concat,
  copy,
  hkdfExpand,
  hkdfExtract,
  i2osp,
  isAllZero,
  utf8,
  type Bytes,
  type EditorialCryptoKey
} from './bytes';

/**
 * RFC 9180 HPKE in base mode, for the one suite the editorial protocol uses: DHKEM(X25519, HKDF-SHA256), HKDF-SHA256
 * and AES-128-GCM. A submission's content key is sealed to each recipient (the owner, and any Editor assigned to it)
 * with a single-shot Seal, so the relay that stores it never holds anything that opens it. Built on Web Crypto alone:
 * X25519 Diffie-Hellman, HMAC-SHA256 for the labelled HKDF steps (Web Crypto's own HKDF cannot take HPKE's labels
 * between Extract and Expand), and AES-GCM.
 */

export const HPKE_KEM_ID = 0x0020;
export const HPKE_KDF_ID = 0x0001;
export const HPKE_AEAD_ID = 0x0001;
/** An X25519 public key, a serialized encapsulated key (`enc`), and a private scalar are each 32 bytes. */
export const X25519_KEY_BYTES = 32;
/** AES-128-GCM's key, nonce and tag lengths (Nk, Nn, Nt). */
const NK = 16;
const NN = 12;
const NT = 16;
/** HKDF-SHA256's output length (Nh), and DHKEM(X25519)'s shared secret length (Nsecret). */
const NH = 32;

const KEM_SUITE_ID = concat(utf8('KEM'), i2osp(HPKE_KEM_ID, 2));
const HPKE_SUITE_ID = concat(utf8('HPKE'), i2osp(HPKE_KEM_ID, 2), i2osp(HPKE_KDF_ID, 2), i2osp(HPKE_AEAD_ID, 2));
const VERSION_LABEL = utf8('HPKE-v1');
const MODE_BASE = 0x00;

const labeledExtract = (suite: Uint8Array, salt: Uint8Array, label: string, ikm: Uint8Array) =>
  hkdfExtract(salt, concat(VERSION_LABEL, suite, utf8(label), ikm));

const labeledExpand = (suite: Uint8Array, prk: Uint8Array, label: string, info: Uint8Array, length: number) =>
  hkdfExpand(prk, concat(i2osp(length, 2), VERSION_LABEL, suite, utf8(label), info), length);

/** The fixed PKCS #8 prefix of an X25519 private key (RFC 8410): Web Crypto takes no raw private key. */
const X25519_PKCS8_PREFIX = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x6e, 0x04, 0x22, 0x04, 0x20);

/** A recipient's X25519 key pair: the private key for Web Crypto, and the raw public key it is known by. */
export interface HpkeKeyPair {
  privateKey: EditorialCryptoKey;
  publicKey: Bytes;
}

/** The raw 32-byte public key of an X25519 key. */
async function rawPublicKey(publicKey: EditorialCryptoKey): Promise<Bytes> {
  // Worker types say exportKey may give a JWK; a raw export never does.
  const raw = await crypto.subtle.exportKey('raw', publicKey);
  if (!(raw instanceof ArrayBuffer) || raw.byteLength !== X25519_KEY_BYTES) throw new Error('X25519 public key export did not give 32 raw bytes.');
  return new Uint8Array(raw);
}

/** A fresh X25519 key pair. Its private key can be exported (as PKCS #8) only when `extractable`. */
export async function generateHpkeKeyPair(extractable = false): Promise<HpkeKeyPair> {
  const pair = await crypto.subtle.generateKey('X25519', extractable, ['deriveBits']);
  if (!('privateKey' in pair) || !('publicKey' in pair)) throw new Error('X25519 key generation did not make a key pair.');
  return { privateKey: pair.privateKey, publicKey: await rawPublicKey(pair.publicKey) };
}

/**
 * A key pair from its raw 32-byte private scalar, as a recipient keeps it. The public key is worked out by Web Crypto
 * itself (through a JWK export of a short-lived extractable copy), so it always matches the scalar.
 */
export async function importHpkePrivateKey(privateKey: Uint8Array, extractable = false): Promise<HpkeKeyPair> {
  if (!(privateKey instanceof Uint8Array) || privateKey.length !== X25519_KEY_BYTES) throw new Error('Not a 32-byte X25519 private key.');
  const pkcs8 = concat(X25519_PKCS8_PREFIX, privateKey);
  const open = await crypto.subtle.importKey('pkcs8', pkcs8, 'X25519', true, ['deriveBits']);
  const jwk = await crypto.subtle.exportKey('jwk', open);
  const x = typeof jwk === 'object' && jwk && 'x' in jwk && typeof jwk.x === 'string' ? jwk.x : null;
  const publicKey = x ? base64UrlBytes(x) : null;
  if (!publicKey || publicKey.length !== X25519_KEY_BYTES) throw new Error('X25519 private key export did not give its public key.');
  const key = extractable ? open : await crypto.subtle.importKey('pkcs8', pkcs8, 'X25519', false, ['deriveBits']);
  return { privateKey: key, publicKey };
}

/** The raw 32-byte private scalar of a key pair made extractable. */
export async function exportHpkePrivateKey(pair: HpkeKeyPair): Promise<Bytes> {
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', pair.privateKey);
  if (!(pkcs8 instanceof ArrayBuffer)) throw new Error('X25519 private key export did not give PKCS #8 bytes.');
  const bytes = new Uint8Array(pkcs8);
  if (bytes.length !== X25519_PKCS8_PREFIX.length + X25519_KEY_BYTES || !bytesEqual(bytes.subarray(0, X25519_PKCS8_PREFIX.length), X25519_PKCS8_PREFIX))
    throw new Error('X25519 private key export is not the expected PKCS #8 form.');
  return copy(bytes.subarray(X25519_PKCS8_PREFIX.length));
}

/** Unpadded base64url as bytes (a JWK's own encoding), or null. */
function base64UrlBytes(text: string): Bytes | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  try {
    return copy(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

/** RFC 9180's DeriveKeyPair for DHKEM(X25519): the private scalar from input keying material, then the pair. */
export async function deriveHpkeKeyPair(ikm: Uint8Array, extractable = false): Promise<HpkeKeyPair> {
  if (!(ikm instanceof Uint8Array) || ikm.length < NH) throw new Error('DeriveKeyPair needs at least 32 bytes of input keying material.');
  const dkpPrk = await labeledExtract(KEM_SUITE_ID, new Uint8Array(0), 'dkp_prk', ikm);
  const sk = await labeledExpand(KEM_SUITE_ID, dkpPrk, 'sk', new Uint8Array(0), X25519_KEY_BYTES);
  return importHpkePrivateKey(sk, extractable);
}

/** A recipient's raw public key ready for Diffie-Hellman, or null when it is not 32 bytes Web Crypto accepts. */
export async function importHpkePublicKey(publicKey: Uint8Array): Promise<EditorialCryptoKey | null> {
  if (!(publicKey instanceof Uint8Array) || publicKey.length !== X25519_KEY_BYTES) return null;
  try {
    return await crypto.subtle.importKey('raw', copy(publicKey), 'X25519', true, []);
  } catch {
    return null;
  }
}

/**
 * X25519 between a private key and a raw public key: the 32-byte shared value. Refuses a public key of low order,
 * whose shared value is all zeros (RFC 9180 section 7.1.4), whether or not the platform already does.
 */
async function dh(privateKey: EditorialCryptoKey, publicKey: Uint8Array): Promise<Bytes> {
  const pub = await importHpkePublicKey(publicKey);
  if (!pub) throw new Error('Not an X25519 public key.');
  // Not a literal: Worker types name the public key `$public`, while the platform (and every other) reads `public`.
  const params = { name: 'X25519', public: pub };
  let shared: Bytes;
  try {
    shared = new Uint8Array(await crypto.subtle.deriveBits(params, privateKey, 8 * X25519_KEY_BYTES));
  } catch {
    throw new Error('X25519 refused the public key.');
  }
  if (isAllZero(shared)) throw new Error('X25519 gave the all-zero shared value.');
  return shared;
}

async function extractAndExpand(dhValue: Uint8Array, kemContext: Uint8Array): Promise<Bytes> {
  const eaePrk = await labeledExtract(KEM_SUITE_ID, new Uint8Array(0), 'eae_prk', dhValue);
  return labeledExpand(KEM_SUITE_ID, eaePrk, 'shared_secret', kemContext, NH);
}

/** An HPKE context's secrets. Each AES-GCM nonce is the base nonce XOR the message's sequence number. */
export interface HpkeContext {
  key: Bytes;
  baseNonce: Bytes;
  exporterSecret: Bytes;
}

async function keySchedule(sharedSecret: Uint8Array, info: Uint8Array): Promise<HpkeContext> {
  const empty = new Uint8Array(0);
  const pskIdHash = await labeledExtract(HPKE_SUITE_ID, empty, 'psk_id_hash', empty);
  const infoHash = await labeledExtract(HPKE_SUITE_ID, empty, 'info_hash', info);
  const context = concat(Uint8Array.of(MODE_BASE), pskIdHash, infoHash);
  const secret = await labeledExtract(HPKE_SUITE_ID, sharedSecret, 'secret', empty);
  return {
    key: await labeledExpand(HPKE_SUITE_ID, secret, 'key', context, NK),
    baseNonce: await labeledExpand(HPKE_SUITE_ID, secret, 'base_nonce', context, NN),
    exporterSecret: await labeledExpand(HPKE_SUITE_ID, secret, 'exp', context, NH)
  };
}

/** The sender's side: a context for the recipient's public key, and `enc` to send with what it seals. */
export async function setupBaseSender(
  recipientPublicKey: Uint8Array,
  info: Uint8Array,
  /** The ephemeral key pair to use; a fresh one unless a test pins it to a known vector. */
  ephemeral?: HpkeKeyPair
): Promise<{ enc: Bytes; context: HpkeContext }> {
  if (!(recipientPublicKey instanceof Uint8Array) || recipientPublicKey.length !== X25519_KEY_BYTES) throw new Error('Not an X25519 public key.');
  const pairE = ephemeral ?? (await generateHpkeKeyPair());
  const dhValue = await dh(pairE.privateKey, recipientPublicKey);
  const enc = copy(pairE.publicKey);
  const sharedSecret = await extractAndExpand(dhValue, concat(enc, recipientPublicKey));
  return { enc, context: await keySchedule(sharedSecret, info) };
}

/** The recipient's side: the same context from `enc` and the recipient's own key pair. */
export async function setupBaseRecipient(enc: Uint8Array, recipient: HpkeKeyPair, info: Uint8Array): Promise<HpkeContext> {
  if (!(enc instanceof Uint8Array) || enc.length !== X25519_KEY_BYTES) throw new Error('Not an X25519 encapsulated key.');
  const dhValue = await dh(recipient.privateKey, enc);
  const sharedSecret = await extractAndExpand(dhValue, concat(enc, recipient.publicKey));
  return keySchedule(sharedSecret, info);
}

function nonceFor(context: HpkeContext, sequence: number): Bytes {
  const nonce = copy(context.baseNonce);
  const seq = i2osp(sequence, NN);
  for (let i = 0; i < NN; i++) nonce[i] ^= seq[i];
  return nonce;
}

async function aesKey(context: HpkeContext, usage: 'encrypt' | 'decrypt') {
  return crypto.subtle.importKey('raw', copy(context.key), 'AES-GCM', false, [usage]);
}

/** AES-128-GCM under the context's key, for message `sequence` (each sequence number seals one message only). */
export async function contextSeal(context: HpkeContext, sequence: number, aad: Uint8Array, plaintext: Uint8Array): Promise<Bytes> {
  const key = await aesKey(context, 'encrypt');
  const params = { name: 'AES-GCM', iv: nonceFor(context, sequence), additionalData: copy(aad), tagLength: 8 * NT };
  return new Uint8Array(await crypto.subtle.encrypt(params, key, copy(plaintext)));
}

/** The plaintext of message `sequence`, or null when the ciphertext, its tag or the AAD were changed. */
export async function contextOpen(context: HpkeContext, sequence: number, aad: Uint8Array, ciphertext: Uint8Array): Promise<Bytes | null> {
  if (!(ciphertext instanceof Uint8Array) || ciphertext.length < NT) return null;
  const key = await aesKey(context, 'decrypt');
  const params = { name: 'AES-GCM', iv: nonceFor(context, sequence), additionalData: copy(aad), tagLength: 8 * NT };
  try {
    return new Uint8Array(await crypto.subtle.decrypt(params, key, copy(ciphertext)));
  } catch {
    return null;
  }
}

/** HPKE's secret export: `length` bytes bound to the context and `exporterContext`. */
export function contextExport(context: HpkeContext, exporterContext: Uint8Array, length: number): Promise<Bytes> {
  return labeledExpand(HPKE_SUITE_ID, context.exporterSecret, 'sec', exporterContext, length);
}

/** Single-shot Seal (RFC 9180 section 6.1): `enc` and the ciphertext of one message to one recipient. */
export async function sealBase(
  recipientPublicKey: Uint8Array,
  info: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array,
  ephemeral?: HpkeKeyPair
): Promise<{ enc: Bytes; ciphertext: Bytes }> {
  const { enc, context } = await setupBaseSender(recipientPublicKey, info, ephemeral);
  return { enc, ciphertext: await contextSeal(context, 0, aad, plaintext) };
}

/** Single-shot Open: the plaintext, or null when anything it is bound to differs or the recipient is not the one it was sealed to. */
export async function openBase(enc: Uint8Array, recipient: HpkeKeyPair, info: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array): Promise<Bytes | null> {
  let context: HpkeContext;
  try {
    context = await setupBaseRecipient(enc, recipient, info);
  } catch {
    return null;
  }
  return contextOpen(context, 0, aad, ciphertext);
}
