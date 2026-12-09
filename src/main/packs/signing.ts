/**
 * Signed theme releases. A release SiteOrigin publishes and a person installs from a file carries
 * `pack.sig` beside its `pack.json`: an Ed25519 signature over the manifest's exact bytes, which list the size and
 * SHA-256 of every other file in the release, so the signature covers the whole release. A release signed by a key
 * this app trusts may bring Svelte code of its own; an unsigned installed release brings data
 * only, as before (loader.ts).
 *
 * The private key never lives in a repository: `scripts/packs/sign-pack.ts` reads it from a file named on the command
 * line. This app trusts only the public keys below.
 */
import { createPublicKey, sign as cryptoSign, verify, createPrivateKey, generateKeyPairSync, type KeyObject } from 'node:crypto';

/** The signature file inside a release folder. */
export const PACK_SIGNATURE = 'pack.sig';

/** What pack.sig holds. */
export interface PackSignature {
  /** Which trusted key made it. */
  keyId: string;
  /** Ed25519 over the bytes of pack.json, base64. */
  signature: string;
}

/**
 * The publishers' keys this app trusts, by key ID: SubjectPublicKeyInfo PEM. Only SiteOrigin's production release key
 * (#4978), whose private half lives only in builder-themes' reviewed `theme-release` environment: no test or
 * development key is trusted in a build. Rotating a key is adding the new one here, shipping that app, and only then
 * signing with it.
 */
export const TRUSTED_PACK_KEYS: Readonly<Record<string, string>> = {
  'siteorigin-release-2026': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAsVsH7wOVgs5ieiChj7xaiq3M32a/unuNxj1bdV2sbrY=
-----END PUBLIC KEY-----`
};

/** Keys a test adds for the run (never set by the app itself), as PEM. */
const extraKeys = new Map<string, string>();

/** Trust another key for this run: for tests, which sign releases with a key of their own. */
export function trustPackKeyForTests(keyId: string, publicKeyPem: string): () => void {
  // Read now, so a key that is not one fails here rather than at the first release it should check.
  createPublicKey(publicKeyPem);
  extraKeys.set(keyId, publicKeyPem);
  return () => void extraKeys.delete(keyId);
}

/**
 * Every key this run trusts, by key ID, as PEM: what a task thread checking a signature is handed, since it shares
 * none of this module's state. A test's key stands in for a shipped one with its ID.
 */
export function trustedPackKeys(): Readonly<Record<string, string>> {
  return { ...TRUSTED_PACK_KEYS, ...Object.fromEntries(extraKeys) };
}

function trustedKey(keys: Readonly<Record<string, string>>, keyId: string): KeyObject | null {
  const pem = Object.hasOwn(keys, keyId) ? keys[keyId] : undefined;
  if (!pem) return null;
  try {
    return createPublicKey(pem);
  } catch {
    return null;
  }
}

/**
 * Whether `sigText` (pack.sig's contents) is a signature of `manifest` (pack.json's bytes) by one of `keys` (by key
 * ID, as PEM: the keys this run trusts unless given). Answers with the reason when it is not.
 */
export function checkPackSignature(
  manifest: Uint8Array,
  sigText: string,
  keys: Readonly<Record<string, string>> = trustedPackKeys()
): { ok: true; keyId: string } | { ok: false; reason: string } {
  let sig: PackSignature;
  try {
    sig = JSON.parse(sigText) as PackSignature;
  } catch {
    return { ok: false, reason: `${PACK_SIGNATURE} is not valid JSON.` };
  }
  if (!sig || typeof sig.keyId !== 'string' || typeof sig.signature !== 'string' || sig.signature.length > 200)
    return { ok: false, reason: `${PACK_SIGNATURE} is malformed.` };
  const key = trustedKey(keys, sig.keyId);
  if (!key)
    return {
      ok: false,
      reason: `${PACK_SIGNATURE} is signed with the key "${sig.keyId.slice(0, 40)}", which this version of SiteOrigin Builder does not trust.`
    };
  let good = false;
  try {
    good = verify(null, manifest, key, Buffer.from(sig.signature, 'base64'));
  } catch {
    good = false;
  }
  return good
    ? { ok: true, keyId: sig.keyId }
    : { ok: false, reason: `${PACK_SIGNATURE} does not match the pack. The pack is damaged or was changed after it was signed.` };
}

/** Sign a release's pack.json with a private key (PEM): the contents of pack.sig. */
export function signPackManifest(manifest: Buffer, privateKeyPem: string, keyId: string): string {
  const signature = cryptoSign(null, manifest, createPrivateKey(privateKeyPem)).toString('base64');
  return JSON.stringify({ keyId, signature } satisfies PackSignature, null, '\t') + '\n';
}

/** A new Ed25519 key pair, as PEM: for the signing script's keygen, and for tests. */
export function newPackKeyPair(): { publicKey: string; privateKey: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
  };
}
