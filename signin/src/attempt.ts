import { DurableObject } from 'cloudflare:workers';
import type { SignInProvider } from '../../src/shared/signin/protocol';
import type { Env } from './config';

/** One sign-in attempt as its object keeps it, from its start until its exchange or its expiry. */
export interface AttemptRecord {
  provider: SignInProvider;
  /** The app's loopback listener's port: the only place the callback sends the browser. */
  port: number;
  /** The app's PKCE S256 challenge. */
  codeChallenge: string;
  /** The exact provider callback URI the authorize URL named, which the token request must repeat. */
  redirectUri: string;
  /**
   * The Shopify store the attempt is for (`<handle>.myshopify.com`), null for other providers. Its callback must name
   * the same store, and the code is exchanged at that store's token endpoint only.
   */
  shop: string | null;
  expiresAt: number;
  /** SHA-256 of the code the first callback carried, base64url; null until the callback arrives. */
  codeHash: string | null;
}

export type CallbackResult = { ok: true; port: number } | { ok: false; reason: 'unknown' | 'wrong_provider' | 'wrong_shop' | 'replayed' };

export type ExchangeResult =
  | { ok: true; redirectUri: string; shop: string | null }
  | { ok: false; reason: 'unknown' | 'wrong_provider' | 'no_callback' | 'wrong_code' | 'wrong_verifier' };

const KEY = 'attempt';

/**
 * One object per attempt, named by its `state`. A Durable Object runs one request at a time and its storage is
 * strongly consistent, so the first callback and the first exchange win however many race them, which a cache or KV
 * could not promise. Each method reads, checks and writes without awaiting anything but storage, so no other call to
 * the same object runs in between (the input gate). The alarm deletes the attempt at its expiry if nothing did
 * before; every method also treats an expired attempt as gone, so an alarm running late changes nothing.
 *
 * Hashes and the verifier's digest are computed by the caller, outside the object, so its methods stay synchronous
 * between their storage reads and writes.
 */
export class SignInAttempt extends DurableObject<Env> {
  /** Record a new attempt. False when this state is already taken (32 random bytes: in practice never). */
  async create(record: AttemptRecord): Promise<boolean> {
    if (await this.ctx.storage.get(KEY)) return false;
    // Issued together with no await between them, the record and its alarm commit as one write.
    await Promise.all([this.ctx.storage.put(KEY, record), this.ctx.storage.setAlarm(record.expiresAt)]);
    return true;
  }

  /**
   * The provider's callback. Only the first, for the attempt's own provider (and for Shopify its own store), is
   * accepted; it pins the code it carried. A refused callback leaves the attempt as it was, so knowing `state` alone
   * can't cancel someone's sign-in.
   */
  async callback(provider: SignInProvider, shop: string | null, codeHash: string): Promise<CallbackResult> {
    const found = await this.awaiting(provider, shop);
    if (!found.ok) return found;
    await this.ctx.storage.put(KEY, { ...found.record, codeHash });
    return { ok: true, port: found.record.port };
  }

  /**
   * Whether `callback` would accept a code for this provider and store now, without changing anything. The Worker
   * asks before claiming a code, so a callback for an unknown, expired, already answered or other store's attempt
   * never claims one.
   */
  async awaitsCallback(provider: SignInProvider, shop: string | null): Promise<CallbackResult> {
    const found = await this.awaiting(provider, shop);
    return found.ok ? { ok: true, port: found.record.port } : found;
  }

  /**
   * The provider's callback when the user didn't authorize (or the provider failed). It counts as the first callback
   * and ends the attempt, since there is no code to exchange; the app is told on its listener.
   */
  async deny(provider: SignInProvider, shop: string | null): Promise<CallbackResult> {
    const found = await this.awaiting(provider, shop);
    if (!found.ok) return found;
    await this.forget();
    return { ok: true, port: found.record.port };
  }

  /**
   * The app's exchange. Every check passes or nothing changes; when they all pass the attempt is deleted before the
   * Worker calls the provider, so a code is exchanged at most once, and a failed exchange needs a new attempt.
   */
  async exchange(provider: SignInProvider, codeHash: string, verifierDigest: string): Promise<ExchangeResult> {
    const record = await this.live();
    if (!record) return { ok: false, reason: 'unknown' };
    if (record.provider !== provider) return { ok: false, reason: 'wrong_provider' };
    if (record.codeHash === null) return { ok: false, reason: 'no_callback' };
    if (!equal(record.codeHash, codeHash)) return { ok: false, reason: 'wrong_code' };
    if (!equal(record.codeChallenge, verifierDigest)) return { ok: false, reason: 'wrong_verifier' };
    await this.forget();
    return { ok: true, redirectUri: record.redirectUri, shop: record.shop };
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  /** The attempt, when it is live, for this provider and store, and still waiting for its callback; else why not. */
  private async awaiting(
    provider: SignInProvider,
    shop: string | null
  ): Promise<{ ok: true; record: AttemptRecord } | Extract<CallbackResult, { ok: false }>> {
    const record = await this.live();
    if (!record) return { ok: false, reason: 'unknown' };
    if (record.provider !== provider) return { ok: false, reason: 'wrong_provider' };
    if (record.shop !== shop) return { ok: false, reason: 'wrong_shop' };
    if (record.codeHash !== null) return { ok: false, reason: 'replayed' };
    return { ok: true, record };
  }

  /** The attempt, or null when there is none or it has expired (and is then deleted). */
  private async live(): Promise<AttemptRecord | null> {
    const record = await this.ctx.storage.get<AttemptRecord>(KEY);
    if (!record) return null;
    if (Date.now() >= record.expiresAt) {
      await this.forget();
      return null;
    }
    return record;
  }

  /** Delete the attempt; on this compatibility date deleteAll() deletes the alarm with it. */
  private async forget(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/** How long a code stays claimed: longer than any provider keeps an unused code valid (Netlify's last ten minutes). */
export const CODE_CLAIM_MS = 30 * 60 * 1000;

/**
 * One object per authorization code the callback has seen, named by its provider and the code's SHA-256. A code can be pinned to one
 * attempt only, the one whose callback brought it first, which is the browser that authorized it. So a code taken from
 * that browser or its loopback listener can't be pinned to an attempt someone else started and exchanged with their
 * verifier, whether or not the provider itself checks PKCE.
 */
export class CodeClaim extends DurableObject<Env> {
  /** Claim the code for its first callback; false when a callback has claimed it already. */
  async claim(): Promise<boolean> {
    if (await this.ctx.storage.get('claimed')) return false;
    await Promise.all([this.ctx.storage.put('claimed', true), this.ctx.storage.setAlarm(Date.now() + CODE_CLAIM_MS)]);
    return true;
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/** Compare two strings of public length in time that doesn't depend on where they differ. */
function equal(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
