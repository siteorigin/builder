import { isHostPublicKey } from '../live/crypto';
import { concat, copy, digest64, fixedBytes, fromBase64Url, toBase64Url, type Bytes, type EditorialCryptoKey } from './bytes';

/**
 * The editorial protocol's signatures. A writer's device holds an ECDSA P-256 key (SHA-256) it made itself: it signs
 * the claim that binds the device to its grant, the relay's later challenges, and every submission it seals. The owner
 * signs its decisions with a P-256 key of its own. Both are Web Crypto's own algorithm in every browser, Node and the
 * Worker. A grant's link also yields an Ed25519 key (bootstrap.ts), which proves the claimant held the link.
 */

const P256_KEY = { name: 'ECDSA', namedCurve: 'P-256' };
const P256_SIGN = { name: 'ECDSA', hash: 'SHA-256' };
// The name alone: an object holding only `name` also matches one of Node's symmetric-key overloads.
const ED25519 = 'Ed25519';

/** A P-256 public key, raw and uncompressed (SEC 1): 0x04, then x and y of 32 bytes each. */
export const P256_PUBLIC_KEY_BYTES = 65;
/** A P-256 or Ed25519 signature as Web Crypto makes it: 64 bytes (for ECDSA, r then s, IEEE P1363). */
export const SIGNATURE_BYTES = 64;
/** An Ed25519 public key's raw bytes. */
export const ED25519_PUBLIC_KEY_BYTES = 32;

/** P-256's group order n, and half of it: a signature's s above half is the other spelling of one below it. */
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const P256_HALF_N = P256_N >> 1n;

const toBigInt = (bytes: Uint8Array): bigint => bytes.reduce((n, b) => (n << 8n) | BigInt(b), 0n);
function fromBigInt(value: bigint, length: number): Bytes {
  const out = new Uint8Array(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** A device's or owner's signing key pair: the private key for Web Crypto, and the public key as raw base64url. */
export interface SigningKeyPair {
  privateKey: EditorialCryptoKey;
  publicKey: string;
}

/** A fresh P-256 signing key pair. The private key can never be exported unless `extractable`. */
export async function generateSigningKeyPair(extractable = false): Promise<SigningKeyPair> {
  const pair = await crypto.subtle.generateKey(P256_KEY, extractable, ['sign', 'verify']);
  if (!('privateKey' in pair) || !('publicKey' in pair)) throw new Error('P-256 key generation did not make a key pair.');
  // Worker types say exportKey may give a JWK; a raw export never does.
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey);
  if (!(raw instanceof ArrayBuffer) || raw.byteLength !== P256_PUBLIC_KEY_BYTES)
    throw new Error('P-256 public key export did not give raw bytes.');
  return { privateKey: pair.privateKey, publicKey: toBase64Url(new Uint8Array(raw)) };
}

/** Whether `publicKey` is spelled as a P-256 public key: canonical base64url of 65 bytes starting 0x04. */
export function isSigningPublicKey(publicKey: unknown): publicKey is string {
  const raw = fixedBytes(publicKey, P256_PUBLIC_KEY_BYTES);
  return !!raw && raw[0] === 0x04;
}

/** A P-256 public key ready to verify with, or null when it is not a point on the curve Web Crypto accepts. */
export async function importSigningPublicKey(publicKey: string): Promise<EditorialCryptoKey | null> {
  if (!isSigningPublicKey(publicKey)) return null;
  try {
    return await crypto.subtle.importKey('raw', fromBase64Url(publicKey)!, P256_KEY, false, ['verify']);
  } catch {
    return null;
  }
}

/** A signing key's ID: SHA-256 of its raw public key, base64url. What an envelope names its signer by. */
export async function signingKeyId(publicKey: string): Promise<string> {
  if (!isSigningPublicKey(publicKey)) throw new Error('Not a P-256 public key.');
  return digest64(fromBase64Url(publicKey)!);
}

/**
 * Sign `bytes` with a P-256 private key: r and s, with s in the lower half of the group (the other spelling of the
 * same signature is refused by verifySignature), so each signature has one form.
 */
export async function signBytes(privateKey: EditorialCryptoKey, bytes: Uint8Array): Promise<string> {
  const sig = new Uint8Array(await crypto.subtle.sign(P256_SIGN, privateKey, copy(bytes)));
  if (sig.length !== SIGNATURE_BYTES) throw new Error('P-256 signature is not 64 bytes.');
  const s = toBigInt(sig.subarray(32));
  if (s <= P256_HALF_N) return toBase64Url(sig);
  return toBase64Url(concat(sig.subarray(0, 32), fromBigInt(P256_N - s, 32)));
}

/**
 * Whether `signature` is `publicKey` signing exactly `bytes`. Never throws: a malformed key or signature, a
 * signature whose s is in the upper half, r or s out of range, or any refusal from Web Crypto, is simply not a match.
 */
export async function verifySignature(publicKey: string, bytes: Uint8Array, signature: string): Promise<boolean> {
  const sig = fixedBytes(signature, SIGNATURE_BYTES);
  if (!sig) return false;
  const r = toBigInt(sig.subarray(0, 32));
  const s = toBigInt(sig.subarray(32));
  if (r < 1n || r >= P256_N || s < 1n || s > P256_HALF_N) return false;
  const key = await importSigningPublicKey(publicKey);
  if (!key) return false;
  try {
    return await crypto.subtle.verify(P256_SIGN, key, sig, copy(bytes));
  } catch {
    return false;
  }
}

/** The fixed PKCS #8 prefix of an Ed25519 private key (RFC 8410), before its 32-byte seed. */
const ED25519_PKCS8_PREFIX = Uint8Array.of(0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20);

/**
 * An Ed25519 key pair from its 32-byte seed: the private key (never extractable) and the raw public key as base64url,
 * worked out by Web Crypto itself through a JWK export of a short-lived extractable copy.
 */
export async function ed25519FromSeed(seed: Uint8Array): Promise<SigningKeyPair> {
  if (!(seed instanceof Uint8Array) || seed.length !== 32) throw new Error('Not a 32-byte Ed25519 seed.');
  const pkcs8 = concat(ED25519_PKCS8_PREFIX, seed);
  const open = await crypto.subtle.importKey('pkcs8', pkcs8, ED25519, true, ['sign']);
  const jwk = await crypto.subtle.exportKey('jwk', open);
  const x = typeof jwk === 'object' && jwk && 'x' in jwk && typeof jwk.x === 'string' ? jwk.x : null;
  if (!x || fixedBytes(x, ED25519_PUBLIC_KEY_BYTES) === null) throw new Error('Ed25519 private key export did not give its public key.');
  const privateKey = await crypto.subtle.importKey('pkcs8', pkcs8, ED25519, false, ['sign']);
  return { privateKey, publicKey: x };
}

/** Sign `bytes` with an Ed25519 private key. */
export async function signEd25519(privateKey: EditorialCryptoKey, bytes: Uint8Array): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign(ED25519, privateKey, copy(bytes))));
}

/**
 * Whether `signature` is the Ed25519 `publicKey` signing exactly `bytes`. Never throws. A key that is a small-order
 * point is never a match, whatever the platform's own checks (live/crypto.ts keeps the list).
 */
export async function verifyEd25519(publicKey: string, bytes: Uint8Array, signature: string): Promise<boolean> {
  const raw = isHostPublicKey(publicKey) ? fixedBytes(publicKey, ED25519_PUBLIC_KEY_BYTES) : null;
  const sig = fixedBytes(signature, SIGNATURE_BYTES);
  if (!raw || !sig) return false;
  try {
    const key = await crypto.subtle.importKey('raw', raw, ED25519, false, ['verify']);
    return await crypto.subtle.verify(ED25519, key, sig, copy(bytes));
  } catch {
    return false;
  }
}
