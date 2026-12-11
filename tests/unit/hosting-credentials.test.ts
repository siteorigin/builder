/**
 * The hosting providers' connections and a project's deployment target (#2492, #2629): connections in the user's own
 * 0600 file, several per provider, each with its account's name and how it was made (a pasted token, a Netlify or a
 * Cloudflare sign-in), read, replaced and forgotten without losing another's, and every secret listed for the leak
 * checks; a Cloudflare sign-in renewed one renewal at a time, its rotated refresh token kept on disk before the new
 * access token is handed out, removed once when the host refuses it and kept when it could not answer. The target is
 * in `.siteorigin/deploy.json`, holding no token, and read as none in a copy of the folder made elsewhere.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostingBinding } from '@shared/hosting';

/** Writes of the credential file can be held, or made to fail, before the file is replaced. */
const writes = vi.hoisted(() => ({ hold: null as null | Promise<void>, fail: 0, count: 0 }));
vi.mock('../../src/main/project/fsutil', async (original) => {
  const real = await original<typeof import('../../src/main/project/fsutil')>();
  return {
    ...real,
    atomicWrite: async (path: string, data: string | Buffer, opts?: Parameters<typeof real.atomicWrite>[2]) => {
      if (path.endsWith('hosting-credentials.json')) {
        writes.count++;
        await writes.hold;
        if (writes.fail > 0) {
          writes.fail--;
          throw new Error('ENOSPC: no space left on device');
        }
      }
      return real.atomicWrite(path, data, opts);
    }
  };
});

const { createHostingCredentialStore, HOSTING_CREDENTIALS_FILE, HostingRenewalRefused } =
  await import('../../src/main/hosting/credentials');
const { DEPLOY_STATE_FILE, deployBindingsFit, readDeployBinding, readDeployBindings, writeDeployBinding, writeDeployBindings } =
  await import('../../src/main/hosting/binding');
const { isPrivateFileName } = await import('../../src/main/project/private-files');
const { snapshotPlace } = await import('../../src/main/project/snapshot-inventory');
type HostingRenewal = import('../../src/main/hosting/credentials').HostingRenewal;

const VERCEL = 'vcl_4f9a2c7e1b3d5f6a8c0e2b4d';
const NETLIFY = 'nfp_8B2d6F0h4J8l2N6p0R4t8V2x6Z0';

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-hosting-${name}-`)));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('the hosting credential store', () => {
  const T0 = Date.UTC(2026, 11, 1, 9, 0, 0);
  const HOUR = 3600_000;
  const CF_ACCESS = 'cfat_0a1b2c3d4e5f6a7b8c9d0e1f';
  const CF_REFRESH = 'cfrt_9f8e7d6c5b4a39281706f5e4';
  const NETLIFY_OAUTH = 'nfo_5s7u9w1y3a5c7e9g1i3k5m7o';
  /** What the sign-in allows, as Cloudflare's token answer said it (#2637). */
  const CF_SCOPES = ['account-settings.read', 'offline_access', 'page.write'];
  const cloudflare = (expiresAt: number) => ({
    kind: 'cloudflare-oauth' as const,
    accessToken: CF_ACCESS,
    refreshToken: CF_REFRESH,
    expiresAt,
    grantedScopes: CF_SCOPES
  });
  /** The signal each renewal was handed. */
  const signals: AbortSignal[] = [];
  afterEach(() => {
    writes.hold = null;
    writes.fail = 0;
    writes.count = 0;
  });

  /** A store on a new file, with the time at `clock.now` and renewals answered by `renew`. */
  const storeWith = (renew?: (refreshToken: string) => Promise<HostingRenewal>, extra: { renewTimeoutMs?: number } = {}) => {
    const file = join(temp('userdata'), HOSTING_CREDENTIALS_FILE);
    const clock = { now: T0 };
    const asked: string[] = [];
    const make = () =>
      createHostingCredentialStore(() => file, {
        now: () => clock.now,
        ...extra,
        ...(renew
          ? {
              renew: (provider, refreshToken, signal) => {
                expect(provider).toBe('cloudflare');
                asked.push(refreshToken);
                signals.push(signal);
                return renew(refreshToken);
              }
            }
          : {})
      });
    return { file, clock, asked, store: make(), again: make };
  };

  it('keeps several connections per provider in a 0600 file, each with its account and how it was made, and never a secret in what it lists', async () => {
    const { file, store, again } = storeWith();
    expect(await store.list()).toEqual([]);
    // Two at once: neither is lost.
    const [own, client] = await Promise.all([
      store.connect('netlify', 'Greg’s team', { kind: 'token', token: NETLIFY }),
      store.connect('netlify', 'Client Co', { kind: 'netlify-oauth', accessToken: NETLIFY_OAUTH })
    ]);
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 + HOUR));
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    for (const c of [own, client, cf]) expect(c.id).toMatch(/^hc_[0-9a-f]{24}$/);
    expect(new Set([own.id, client.id, cf.id]).size).toBe(3);
    expect(await store.list()).toEqual([
      { id: own.id, provider: 'netlify', accountName: 'Greg’s team', method: 'token' },
      { id: client.id, provider: 'netlify', accountName: 'Client Co', method: 'oauth' },
      { id: cf.id, provider: 'cloudflare', accountName: 'Studio', method: 'oauth', grantedScopes: CF_SCOPES }
    ]);
    expect(JSON.stringify(await store.list())).not.toMatch(/nfp_|nfo_|cfat_|cfrt_/);
    // Another store on the same file reads what was kept, and hands out each connection's own token.
    const other = again();
    expect(await other.access(own.id)).toEqual({ ok: true, token: NETLIFY, expiresAt: Infinity, method: 'token' });
    expect(await other.access(client.id, { provider: 'netlify' })).toEqual({
      ok: true,
      token: NETLIFY_OAUTH,
      expiresAt: Infinity,
      method: 'oauth'
    });
    expect(await other.access(cf.id)).toEqual({ ok: true, token: CF_ACCESS, expiresAt: T0 + HOUR, method: 'oauth', scopes: CF_SCOPES });
    // Never another provider's, nor one that is no connection.
    expect(await other.access(cf.id, { provider: 'netlify' })).toMatchObject({ ok: false, code: 'not-connected' });
    expect(await other.access('hc_000000000000000000000000')).toMatchObject({ ok: false, code: 'not-connected' });
    expect(await other.access('../etc')).toMatchObject({ ok: false, code: 'not-connected' });
    // The same token again keeps its connection, renamed, as the provider's latest.
    const renamed = await other.connect('netlify', 'Greg Priday', { kind: 'token', token: NETLIFY });
    expect(renamed.id).toBe(own.id);
    expect((await store.list()).map((c) => c.accountName)).toEqual(['Client Co', 'Studio', 'Greg Priday']);
    // Forgetting one leaves the others; it says what it held, so a sign-in can be revoked.
    expect(await store.forget(client.id)).toEqual({ kind: 'netlify-oauth', accessToken: NETLIFY_OAUTH });
    expect(await store.forget(client.id)).toBeNull();
    expect((await store.list()).map((c) => c.id)).toEqual([cf.id, own.id]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      connections: [
        { id: cf.id, provider: 'cloudflare', accountName: 'Studio', auth: cloudflare(T0 + HOUR) },
        { id: own.id, provider: 'netlify', accountName: 'Greg Priday', auth: { kind: 'token', token: NETLIFY } }
      ]
    });
  });

  it('lists every secret each connection holds for the leak checks', async () => {
    const { store } = storeWith();
    await store.connect('vercel', 'Greg', { kind: 'token', token: VERCEL });
    await store.connect('netlify', 'Client Co', { kind: 'netlify-oauth', accessToken: NETLIFY_OAUTH });
    await store.connect('cloudflare', 'Studio', cloudflare(T0 + HOUR));
    expect((await store.values()).sort()).toEqual([VERCEL, NETLIFY_OAUTH, CF_ACCESS, CF_REFRESH].sort());
  });

  it('refuses what is no token, no provider, no account, or a sign-in of another provider’s kind, leaving the saved ones as they were', async () => {
    const { store } = storeWith();
    const kept = await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL });
    for (const bad of ['short', 'has a space in it 1234567', `${VERCEL}\nsecond-line`, 'x'.repeat(5000), 42 as unknown as string])
      await expect(store.connect('cloudflare', 'Studio', { kind: 'token', token: bad })).rejects.toThrow(/not an API token/);
    await expect(store.connect('netlify', 'Studio', cloudflare(T0 + HOUR))).rejects.toThrow(/not an API token/);
    await expect(store.connect('cloudflare', 'Studio', { ...cloudflare(T0 + HOUR), expiresAt: -1 })).rejects.toThrow(/not an API token/);
    await expect(store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL, extra: NETLIFY } as never)).rejects.toThrow(
      /not an API token/
    );
    await expect(store.connect('heroku' as never, 'Studio', { kind: 'token', token: VERCEL })).rejects.toThrow(/not a hosting provider/);
    await expect(store.connect('cloudflare', '', { kind: 'token', token: VERCEL })).rejects.toThrow(/no account/);
    await expect(store.connect('cloudflare', 'two\nlines', { kind: 'token', token: VERCEL })).rejects.toThrow(/no account/);
    expect(await store.list()).toEqual([kept]);
    expect(await store.values()).toEqual([VERCEL]);
  });

  it('stops at a damaged file, or one of the old shape, instead of writing over every connection', async () => {
    const { file, store } = storeWith();
    const entry = { id: 'hc_0123456789abcdef01234567', provider: 'vercel', accountName: 'Greg', auth: { kind: 'token', token: VERCEL } };
    for (const bad of [
      { vercel: { token: VERCEL } },
      { connections: [{ ...entry, provider: 'heroku' }] },
      { connections: [entry, { ...entry, accountName: 'Again' }] },
      { connections: [{ ...entry, auth: { ...entry.auth, hidden: NETLIFY } }] },
      { connections: [{ ...entry, auth: { kind: 'netlify-oauth', accessToken: NETLIFY } }] },
      {
        connections: [{ ...entry, provider: 'cloudflare', auth: { kind: 'cloudflare-oauth', accessToken: NETLIFY, refreshToken: VERCEL } }]
      },
      { connections: [entry], extra: NETLIFY }
    ]) {
      writeFileSync(file, JSON.stringify(bad));
      await expect(store.values(), JSON.stringify(bad)).rejects.toThrow(/damaged/);
      await expect(store.connect('netlify', 'Greg', { kind: 'token', token: NETLIFY })).rejects.toThrow(/damaged/);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(bad);
    }
  });

  it('renews a sign-in that would expire, once for everyone who needs it at the same moment, and keeps the rotated refresh token on disk before anyone uses the new access token', async () => {
    let answer!: (r: HostingRenewal) => void;
    const { file, clock, asked, store, again } = storeWith(() => new Promise((resolve) => (answer = resolve)));
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 + 30_000));
    // Good for 30 seconds more: too little for anyone.
    const first = store.access(cf.id, { provider: 'cloudflare' });
    const second = store.access(cf.id, { provider: 'cloudflare', minValidMs: 20 * 60_000 });
    const third = store.access(cf.id);
    await vi.waitFor(() => expect(asked).toEqual([CF_REFRESH]));
    // The write of what the renewal brings is held: nobody is handed the new access token until it is on disk.
    let release!: () => void;
    writes.hold = new Promise((r) => (release = r));
    const settled = vi.fn();
    void Promise.all([first, second]).then(settled);
    answer({
      accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
      expiresAt: T0 + HOUR,
      grantedScopes: CF_SCOPES
    });
    await vi.waitFor(() => expect(writes.count).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    expect(settled).not.toHaveBeenCalled();
    // A crash here loses nothing the host has not already been asked with: the file still holds the old pair.
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth.refreshToken).toBe(CF_REFRESH);
    release();
    const fresh = { ok: true, token: 'cfat_renewed_1a2b3c4d5e6f7a8b', expiresAt: T0 + HOUR, method: 'oauth', scopes: CF_SCOPES };
    expect(await first).toEqual(fresh);
    expect(await second).toEqual(fresh);
    // The rotated pair is what a restarted app reads.
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth).toEqual({
      kind: 'cloudflare-oauth',
      accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
      expiresAt: T0 + HOUR,
      grantedScopes: CF_SCOPES
    });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await third).toEqual(fresh);
    // Another store on the file, as a restarted app, uses the renewed token without asking again.
    clock.now = T0 + 10 * 60_000;
    expect(await again().access(cf.id)).toEqual(fresh);
    expect(asked).toEqual([CF_REFRESH]);
    expect((await store.values()).sort()).toEqual(['cfat_renewed_1a2b3c4d5e6f7a8b', 'cfrt_rotated_9z8y7x6w5v4u3t2s'].sort());
  });

  it('keeps a rotated refresh token that could not be written, never hands out its access token unsaved, and writes it before the host is asked again', async () => {
    const rotated = { accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b', refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s', expiresAt: T0 + HOUR };
    const { file, asked, store, again } = storeWith(async (refreshToken) => {
      if (refreshToken !== CF_REFRESH || asked.length > 1) throw new HostingRenewalRefused('invalid_grant');
      return rotated;
    });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    writes.fail = 1;
    const failed = await store.access(cf.id);
    expect(failed).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/could not be saved/) });
    expect(JSON.stringify(failed)).not.toContain(rotated.accessToken);
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth.refreshToken).toBe(CF_REFRESH);
    // Held in memory meanwhile, and searched for as every other secret is.
    expect(await store.values()).toEqual(expect.arrayContaining([rotated.accessToken, rotated.refreshToken, CF_ACCESS, CF_REFRESH]));
    // A restarted app before it was written has only the old refresh token: the host refuses it, once, and the
    // connection is removed for the author to sign in again.
    const restarted = again();
    expect(await restarted.access(cf.id)).toMatchObject({
      ok: false,
      code: 'auth-rejected',
      message: expect.stringMatching(/Sign in to Cloudflare again/)
    });
    expect(asked).toEqual([CF_REFRESH, CF_REFRESH]);
    expect(await restarted.access(cf.id)).toMatchObject({ ok: false, code: 'not-connected' });
    expect(asked).toHaveLength(2);
  });

  it('writes a rotated refresh token it could not write before, without asking the host again', async () => {
    const rotated = { accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b', refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s', expiresAt: T0 + HOUR };
    const { file, asked, store, again } = storeWith(async () => rotated);
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    writes.fail = 1;
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    expect(await store.access(cf.id)).toEqual({
      ok: true,
      token: rotated.accessToken,
      expiresAt: rotated.expiresAt,
      method: 'oauth',
      scopes: CF_SCOPES
    });
    expect(asked).toEqual([CF_REFRESH]);
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth).toEqual({
      kind: 'cloudflare-oauth',
      ...rotated,
      grantedScopes: CF_SCOPES
    });
    expect(await again().access(cf.id)).toMatchObject({ ok: true, token: rotated.accessToken });
  });

  it('never brings back a connection replaced or removed while its renewal could not be written', async () => {
    const { asked, store } = storeWith(async () => ({
      accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
      expiresAt: T0 + HOUR,
      grantedScopes: CF_SCOPES
    }));
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    writes.fail = 1;
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    // Forgotten as it now stands, the renewed sign-in, so that is what is revoked.
    expect(await store.forget(cf.id)).toEqual({
      kind: 'cloudflare-oauth',
      accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
      expiresAt: T0 + HOUR,
      grantedScopes: CF_SCOPES
    });
    expect(await store.list()).toEqual([]);
    expect(await store.values()).toEqual([]);
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'not-connected' });
    expect(asked).toHaveLength(1);
  });

  it('removes a sign-in the host refuses outright, once, with one request for everyone waiting, and leaves the others', async () => {
    let refuse!: () => void;
    const { asked, store } = storeWith(
      () => new Promise((_, reject) => (refuse = () => reject(new HostingRenewalRefused('invalid_grant'))))
    );
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 + 1000));
    const other = await store.connect('cloudflare', 'Client Co', { kind: 'token', token: VERCEL });
    const waiting = [store.access(cf.id), store.access(cf.id, { minValidMs: 30 * 60_000 })];
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    refuse();
    for (const r of await Promise.all(waiting))
      expect(r).toMatchObject({ ok: false, code: 'auth-rejected', message: expect.stringMatching(/Sign in to Cloudflare again/) });
    expect(asked).toHaveLength(1);
    expect(await store.list()).toEqual([other]);
    expect(await store.values()).toEqual([VERCEL]);
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'not-connected' });
    expect(asked).toHaveLength(1);
  });

  it('removes a refused sign-in it could not remove at once without asking the host again', async () => {
    const { file, asked, store } = storeWith(async () => {
      throw new HostingRenewalRefused('invalid_grant');
    });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    writes.fail = 1;
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(JSON.parse(readFileSync(file, 'utf8')).connections).toHaveLength(1);
    expect(await store.list()).toEqual([]);
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'not-connected' });
    expect(asked).toHaveLength(1);
    expect(JSON.parse(readFileSync(file, 'utf8')).connections).toEqual([]);
  });

  it('keeps a sign-in the host could not renew just now (busy, failing, unreachable or answering nonsense), and tries again next time', async () => {
    let answer: () => Promise<HostingRenewal> = async () => {
      throw new Error('HTTP 429');
    };
    const { file, asked, store } = storeWith(() => answer(), { renewTimeoutMs: 50 });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 + 1000));
    const before = readFileSync(file, 'utf8');
    for (const fail of [
      async () => {
        throw new Error('HTTP 429');
      },
      async () => {
        throw new Error('HTTP 503');
      },
      async () => {
        throw new TypeError('fetch failed');
      },
      async () => ({ accessToken: 'has a space in it 1234567', expiresAt: T0 + HOUR })
    ]) {
      answer = fail;
      const r = await store.access(cf.id);
      expect(r).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/could not renew/) });
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
    expect(asked).toHaveLength(4);
    // The queue goes on after each.
    answer = async () => ({ accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b', expiresAt: T0 + HOUR });
    expect(await store.access(cf.id)).toMatchObject({ ok: true, token: 'cfat_renewed_1a2b3c4d5e6f7a8b' });
    // A host that does not rotate the refresh token keeps the old one.
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth.refreshToken).toBe(CF_REFRESH);
  });

  it('reads the connection again before renewing, so one removed or renewed meanwhile is never renewed', async () => {
    const { asked, store } = storeWith(async () => ({ accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b', expiresAt: T0 + HOUR }));
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 + 1000));
    const [, gone] = await Promise.all([store.forget(cf.id), store.access(cf.id)]);
    expect(gone).toMatchObject({ ok: false, code: 'not-connected' });
    const again = await store.connect('cloudflare', 'Studio', cloudflare(T0 + 1000));
    // Signed in again meanwhile, with an expiry far off: the connection is that one, kept under its ID.
    const [replaced, renewed] = await Promise.all([
      store.connect('cloudflare', 'Studio', { ...cloudflare(T0 + HOUR), refreshToken: 'cfrt_replaced_0a0b0c0d0e0f0a0b' }),
      store.access(again.id)
    ]);
    expect(replaced.id).toBe(again.id);
    expect(renewed).toEqual({ ok: true, token: CF_ACCESS, expiresAt: T0 + HOUR, method: 'oauth', scopes: CF_SCOPES });
    expect(asked).toEqual([]);
  });

  it('shares a renewal that failed with everyone waiting on it, whichever provider they named, so the host is asked once', async () => {
    let fail!: () => void;
    const { asked, store } = storeWith(() => new Promise((_, reject) => (fail = () => reject(new Error('HTTP 429')))));
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    const waiting = [
      store.access(cf.id),
      store.access(cf.id, { provider: 'cloudflare' }),
      store.access(cf.id, { minValidMs: 30 * 60_000 }),
      store.access(cf.id, { provider: 'netlify' })
    ];
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    fail();
    const [a, b, c, d] = await Promise.all(waiting);
    for (const r of [a, b, c]) expect(r).toMatchObject({ ok: false, code: 'failed' });
    expect(d).toMatchObject({ ok: false, code: 'not-connected' });
    expect(asked).toHaveLength(1);
    expect(await store.list()).toHaveLength(1);
  });

  it('keeps what a renewal given up on brings when it answers late, and does not ask the host again meanwhile', async () => {
    let answer!: (r: HostingRenewal) => void;
    const { file, asked, store } = storeWith(() => new Promise((resolve) => (answer = resolve)), { renewTimeoutMs: 30 });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/could not renew/) });
    // Never called off: cut off after the host rotated the refresh token, the renewal would lose it.
    expect(signals.at(-1)?.aborted).toBe(false);
    // Said of it, so a sign-out meanwhile never counts revoking the old token as the end of the access (#4427).
    expect(store.renewalUnanswered(cf.id)).toBe(true);
    // Still in doubt: the refresh token may have been rotated, so it is not sent again.
    expect(await store.access(cf.id)).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringMatching(/has not finished renewing/)
    });
    expect(asked).toHaveLength(1);
    answer({
      accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
      expiresAt: T0 + HOUR,
      grantedScopes: CF_SCOPES
    });
    await vi.waitFor(() =>
      expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth.refreshToken).toBe('cfrt_rotated_9z8y7x6w5v4u3t2s')
    );
    expect(await store.access(cf.id)).toEqual({
      ok: true,
      token: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      expiresAt: T0 + HOUR,
      method: 'oauth',
      scopes: CF_SCOPES
    });
    expect(asked).toHaveLength(1);
    await vi.waitFor(() => expect(store.renewalUnanswered(cf.id)).toBe(false));
  });

  it('still counts a renewal as unanswered when the answer it gave up on never comes, until one renews (#4427)', async () => {
    let lose!: (e: Error) => void;
    let calls = 0;
    const { store } = storeWith(
      () =>
        ++calls === 1
          ? new Promise<HostingRenewal>((_, reject) => (lose = reject))
          : Promise.resolve({
              accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
              refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
              expiresAt: T0 + HOUR,
              grantedScopes: CF_SCOPES
            }),
      { renewTimeoutMs: 30 }
    );
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    const other = await store.connect('cloudflare', 'Agency', {
      ...cloudflare(T0 + HOUR),
      accessToken: 'cfat_other_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_other_9z8y7x6w5v4u3t2s'
    });
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    expect(store.renewalUnanswered(other.id)).toBe(false);
    lose(new Error('connection reset'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.renewalUnanswered(cf.id)).toBe(true);
    // The doubt is over (it may be renewed again), but nothing said the refresh token kept is still the one.
    await vi.waitFor(async () => expect(await store.access(cf.id)).toMatchObject({ ok: true }));
    expect(calls).toBe(2);
    expect(store.renewalUnanswered(cf.id)).toBe(false);
  });

  it('removes a sign-in the host refused after it was given up on', async () => {
    let refuse!: () => void;
    const { asked, store } = storeWith(
      () => new Promise((_, reject) => (refuse = () => reject(new HostingRenewalRefused('invalid_grant')))),
      { renewTimeoutMs: 30 }
    );
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    refuse();
    await vi.waitFor(async () => expect(await store.list()).toEqual([]));
    expect(asked).toHaveLength(1);
  });

  it('keeps a late answer that arrives while another write holds the file', async () => {
    let answer!: (r: HostingRenewal) => void;
    const { file, store } = storeWith(() => new Promise((resolve) => (answer = resolve)), { renewTimeoutMs: 30 });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    // Another connection is being written as the late answer comes in.
    let release!: () => void;
    writes.hold = new Promise((r) => (release = r));
    const writing = store.connect('vercel', 'Greg', { kind: 'token', token: VERCEL });
    await vi.waitFor(() => expect(writes.count).toBe(2));
    answer({
      accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
      expiresAt: T0 + HOUR,
      grantedScopes: CF_SCOPES
    });
    await new Promise((r) => setTimeout(r, 20));
    writes.hold = null;
    release();
    await writing;
    await vi.waitFor(() =>
      expect(JSON.parse(readFileSync(file, 'utf8')).connections.find((c: { id: string }) => c.id === cf.id).auth.refreshToken).toBe(
        'cfrt_rotated_9z8y7x6w5v4u3t2s'
      )
    );
  });

  it('sends a refresh token again once a renewal given up on has not answered for long', async () => {
    const { clock, asked, store } = storeWith(() => new Promise<HostingRenewal>(() => undefined), { renewTimeoutMs: 20 });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    expect(await store.access(cf.id)).toMatchObject({ ok: false, message: expect.stringMatching(/has not finished/) });
    expect(asked).toHaveLength(1);
    clock.now = T0 + 5 * 60_000;
    expect(await store.access(cf.id)).toMatchObject({ ok: false, message: expect.stringMatching(/could not renew/) });
    expect(asked).toHaveLength(2);
  });

  it('never renews, nor removes, a connection for a caller that named another provider', async () => {
    const { asked, store } = storeWith(async () => {
      throw new HostingRenewalRefused('invalid_grant');
    });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id, { provider: 'netlify' })).toMatchObject({ ok: false, code: 'not-connected' });
    expect(asked).toEqual([]);
    expect(await store.list()).toHaveLength(1);
  });

  it('answers a renewal that throws at once as one that rejects', async () => {
    const file = join(temp('userdata'), HOSTING_CREDENTIALS_FILE);
    const store = createHostingCredentialStore(() => file, {
      now: () => T0,
      renew: () => {
        throw new HostingRenewalRefused('invalid_grant');
      }
    });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(await store.list()).toEqual([]);
  });

  it('keeps a renewal good for too short a time, and hands out none of it', async () => {
    const rotated = { accessToken: 'cfat_brief_1a2b3c4d5e6f7a8b9c', refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s', expiresAt: T0 + 10_000 };
    const { file, store } = storeWith(async () => rotated);
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    const r = await store.access(cf.id);
    expect(r).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/too short/) });
    expect(JSON.stringify(r)).not.toContain(rotated.accessToken);
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth).toEqual({
      kind: 'cloudflare-oauth',
      ...rotated,
      grantedScopes: CF_SCOPES
    });
  });

  it('keeps what a sign-in allows as each renewal says it, on disk and with the token handed out (#2637)', async () => {
    const answers: HostingRenewal[] = [
      {
        accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b',
        refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s',
        expiresAt: T0 + HOUR,
        grantedScopes: ['account-settings.read', 'offline_access']
      },
      // Scopes that could not be read: kept allowing nothing more, never assumed.
      {
        accessToken: 'cfat_renewed_2b3c4d5e6f7a8b9c',
        refreshToken: 'cfrt_rotated_8y7x6w5v4u3t2s1r',
        expiresAt: T0 + 2 * HOUR,
        grantedScopes: []
      }
    ];
    const { file, clock, store, again } = storeWith(async () => answers.shift()!);
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id)).toEqual({
      ok: true,
      token: 'cfat_renewed_1a2b3c4d5e6f7a8b',
      expiresAt: T0 + HOUR,
      method: 'oauth',
      scopes: ['account-settings.read', 'offline_access']
    });
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth.grantedScopes).toEqual(['account-settings.read', 'offline_access']);
    expect((await again().list())[0]).toMatchObject({ grantedScopes: ['account-settings.read', 'offline_access'] });
    clock.now = T0 + HOUR;
    expect(await store.access(cf.id)).toMatchObject({ ok: true, token: 'cfat_renewed_2b3c4d5e6f7a8b9c', scopes: [] });
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth).toMatchObject({
      refreshToken: 'cfrt_rotated_8y7x6w5v4u3t2s1r',
      grantedScopes: []
    });
  });

  it('reads a sign-in’s scopes and accounts only as kept: sorted, once each, and only on a Cloudflare sign-in', async () => {
    const { file, store } = storeWith();
    const entry = { id: 'hc_0123456789abcdef01234567', provider: 'cloudflare', accountName: 'Studio', auth: cloudflare(T0 + HOUR) };
    writeFileSync(file, JSON.stringify({ connections: [{ ...entry, accounts: ['a1', 'b2'] }] }));
    expect(await store.list()).toEqual([
      { id: entry.id, provider: 'cloudflare', accountName: 'Studio', method: 'oauth', grantedScopes: CF_SCOPES, accounts: ['a1', 'b2'] }
    ]);
    for (const bad of [
      { connections: [{ ...entry, auth: { ...entry.auth, grantedScopes: ['page.write', 'account-settings.read'] } }] },
      { connections: [{ ...entry, auth: { ...entry.auth, grantedScopes: ['page.write', 'page.write'] } }] },
      { connections: [{ ...entry, auth: { ...entry.auth, grantedScopes: 'page.write' } }] },
      { connections: [{ ...entry, auth: { ...entry.auth, grantedScopes: ['has space'] } }] },
      { connections: [{ ...entry, auth: { kind: 'cloudflare-oauth', accessToken: CF_ACCESS, refreshToken: CF_REFRESH, expiresAt: T0 } }] },
      { connections: [{ ...entry, accounts: ['b2', 'a1'] }] },
      { connections: [{ ...entry, provider: 'vercel', auth: { kind: 'token', token: VERCEL }, accounts: ['a1'] }] }
    ]) {
      writeFileSync(file, JSON.stringify(bad));
      await expect(store.list(), JSON.stringify(bad)).rejects.toThrow(/damaged/);
    }
  });

  it('never keeps a sign-in for more accounts than it reads back, so one never hides every connection (#2637)', async () => {
    const { file, store } = storeWith();
    await store.connect('netlify', 'Studio', { kind: 'token', token: NETLIFY });
    const before = readFileSync(file, 'utf8');
    const many = Array.from({ length: 1001 }, (_, i) => `acc${String(i).padStart(4, '0')}`);
    await expect(store.connect('cloudflare', 'Studio', cloudflare(T0 + HOUR), { accounts: many })).rejects.toThrow(
      /more than 1000 Cloudflare accounts/
    );
    expect(readFileSync(file, 'utf8')).toBe(before);
    // As many as it reads back are kept, and read back.
    const kept = await store.connect('cloudflare', 'Studio', cloudflare(T0 + HOUR), { accounts: many.slice(0, 1000) });
    expect((await store.list()).find((c) => c.id === kept.id)?.accounts).toHaveLength(1000);
  });

  it('puts a sign-in in another’s place, under its ID, only for the same accounts, and says what it replaced (#2637)', async () => {
    const { store } = storeWith();
    const first = await store.connect('cloudflare', 'Studio', cloudflare(T0 + HOUR), { accounts: ['b2', 'a1', 'a1'] });
    expect((await store.list())[0]).toMatchObject({ accounts: ['a1', 'b2'] });
    const wider = {
      kind: 'cloudflare-oauth' as const,
      accessToken: 'cfat_wider_0a1b2c3d4e5f6a7b8c',
      refreshToken: 'cfrt_wider_9f8e7d6c5b4a392817',
      expiresAt: T0 + HOUR,
      grantedScopes: [...CF_SCOPES, 'workers-scripts.write'].sort()
    };
    // Another account set: nothing changes.
    await expect(store.connect('cloudflare', 'Studio', wider, { replace: first.id, accounts: ['a1'] })).rejects.toThrow(
      /other Cloudflare accounts/
    );
    expect(await store.values()).toEqual(expect.arrayContaining([CF_ACCESS, CF_REFRESH]));
    const replaced = await store.connect('cloudflare', 'Studio', wider, { replace: first.id, accounts: ['a1', 'b2'] });
    expect(replaced).toMatchObject({ id: first.id, grantedScopes: wider.grantedScopes, superseded: cloudflare(T0 + HOUR) });
    expect(await store.list()).toEqual([
      {
        id: first.id,
        provider: 'cloudflare',
        accountName: 'Studio',
        method: 'oauth',
        grantedScopes: wider.grantedScopes,
        accounts: ['a1', 'b2']
      }
    ]);
    expect((await store.values()).sort()).toEqual([wider.accessToken, wider.refreshToken].sort());
    // The same grant again replaces nothing it would have to revoke.
    expect(await store.connect('cloudflare', 'Studio', wider, { replace: first.id, accounts: ['a1', 'b2'] })).not.toHaveProperty(
      'superseded'
    );
  });

  it('never puts a sign-in in the place of one whose renewal may still rotate its refresh token', async () => {
    let answer!: (r: HostingRenewal) => void;
    const { store } = storeWith(() => new Promise((resolve) => (answer = resolve)), { renewTimeoutMs: 20 });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1), { accounts: ['a1'] });
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    const wider = {
      kind: 'cloudflare-oauth' as const,
      accessToken: 'cfat_wider_0a1b2c3d4e5f6a7b8c',
      refreshToken: 'cfrt_wider_9f8e7d6c5b4a392817',
      expiresAt: T0 + HOUR,
      grantedScopes: CF_SCOPES
    };
    await expect(store.connect('cloudflare', 'Studio', wider, { replace: cf.id, accounts: ['a1'] })).rejects.toThrow(
      /has not finished renewing/
    );
    // Once it answers, the rotated sign-in is the one replaced, and said, for its refresh token to be revoked.
    answer({ accessToken: 'cfat_renewed_1a2b3c4d5e6f7a8b', refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s', expiresAt: T0 + HOUR });
    await vi.waitFor(async () => expect(await store.values()).toContain('cfrt_rotated_9z8y7x6w5v4u3t2s'));
    const kept = await store.connect('cloudflare', 'Studio', wider, { replace: cf.id, accounts: ['a1'] });
    expect(kept.superseded).toMatchObject({ refreshToken: 'cfrt_rotated_9z8y7x6w5v4u3t2s' });
    expect(await store.values()).not.toContain('cfrt_rotated_9z8y7x6w5v4u3t2s');
  });

  it('replaces a pasted token only under the connection named to be replaced, keeping its ID', async () => {
    const { store } = storeWith();
    const first = await store.connect('netlify', 'Greg', { kind: 'token', token: NETLIFY });
    const other = await store.connect('netlify', 'Client Co', { kind: 'token', token: VERCEL });
    const replaced = await store.connect('netlify', 'Greg', { kind: 'token', token: `${NETLIFY}-new` }, { replace: first.id });
    expect(replaced.id).toBe(first.id);
    expect((await store.list()).map((c) => c.id)).toEqual([other.id, first.id]);
    expect(await store.access(first.id)).toMatchObject({ token: `${NETLIFY}-new` });
    expect(await store.access(other.id)).toMatchObject({ token: VERCEL });
    expect(await store.values()).not.toContain(NETLIFY);
    // One gone meanwhile is never brought back under a new ID.
    await store.forget(other.id);
    await expect(store.connect('netlify', 'Client Co', { kind: 'token', token: `${VERCEL}-new` }, { replace: other.id })).rejects.toThrow(
      'no longer connected'
    );
    expect((await store.list()).map((c) => c.id)).toEqual([first.id]);
  });

  it('keeps two accounts of one host apart, even under the same name, until one is named to be replaced (#2653)', async () => {
    const { store } = storeWith();
    // One person's tokens for their own account and for a client's: the host names both after that person.
    const own = await store.connect('cloudflare', 'greg@example.com', { kind: 'token', token: NETLIFY });
    const client = await store.connect('cloudflare', 'greg@example.com', { kind: 'token', token: VERCEL });
    expect(client.id).not.toBe(own.id);
    expect((await store.list()).map((c) => [c.id, c.accountName])).toEqual([
      [own.id, 'greg@example.com'],
      [client.id, 'greg@example.com']
    ]);
    expect(await store.access(own.id)).toMatchObject({ token: NETLIFY });
    expect(await store.access(client.id)).toMatchObject({ token: VERCEL });
    // The same token again is the same connection.
    expect((await store.connect('cloudflare', 'greg@example.com', { kind: 'token', token: VERCEL })).id).toBe(client.id);
    // Forgetting one leaves the other.
    await store.forget(own.id);
    expect((await store.list()).map((c) => c.id)).toEqual([client.id]);
    expect(await store.access(client.id)).toMatchObject({ token: VERCEL });
  });

  it('gives a connection forgotten and connected again its ID back, so the projects bound to it find their account and site (#4428)', async () => {
    const { file, store, again } = storeWith();
    // A pasted token, disconnected and pasted again.
    const token = await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a'] });
    await store.forget(token.id);
    expect(await store.list()).toEqual([]);
    expect(await store.values()).toEqual([]);
    expect(await store.access(token.id)).toMatchObject({ ok: false, code: 'not-connected' });
    const pasted = await again().connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a'] });
    expect(pasted.id).toBe(token.id);
    expect(await store.access(token.id)).toMatchObject({ ok: true, token: VERCEL });
    // A browser sign-in, signed out and signed in again: a new grant, to the same accounts and more.
    const signedIn = await store.connect('cloudflare', 'Studio', cloudflare(T0 + HOUR), { accounts: ['acc-b'], reach: ['acc-b'] });
    expect(signedIn.id).not.toBe(token.id);
    expect(await store.forget(signedIn.id)).toEqual(cloudflare(T0 + HOUR));
    const renewedGrant = {
      ...cloudflare(T0 + 2 * HOUR),
      accessToken: 'cfat_again_1a2b3c4d5e6f7a8b',
      refreshToken: 'cfrt_again_9z8y7x6w5v4u3t2s'
    };
    const back = await store.connect('cloudflare', 'Studio', renewedGrant, { accounts: ['acc-b', 'acc-c'], reach: ['acc-c', 'acc-b'] });
    expect(back.id).toBe(signedIn.id);
    expect(await store.access(signedIn.id)).toMatchObject({ ok: true, token: 'cfat_again_1a2b3c4d5e6f7a8b' });
    // Taken back once: the file no longer remembers either as forgotten.
    expect(JSON.parse(readFileSync(file, 'utf8')).forgotten).toBeUndefined();
  });

  it('gives an ID back only to a connection of the same host that reaches every account the forgotten one reached (#4428)', async () => {
    const { file, store } = storeWith();
    const both = await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a', 'acc-b'] });
    const unknown = await store.connect('cloudflare', 'Other', { kind: 'token', token: NETLIFY });
    await store.forget(both.id);
    await store.forget(unknown.id);
    // Only the one that reached known accounts is remembered, with no secret.
    const kept = JSON.parse(readFileSync(file, 'utf8'));
    expect(kept).toEqual({ connections: [], forgotten: [{ id: both.id, provider: 'cloudflare', reach: ['acc-a', 'acc-b'] }] });
    expect(JSON.stringify(kept)).not.toMatch(/vcl_|nfp_/);
    // Fewer accounts, another host, or none said: a new connection, and the forgotten one is still remembered.
    const fewer = await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a'] });
    const vercel = await store.connect('vercel', 'Studio', { kind: 'token', token: NETLIFY }, { reach: ['acc-a', 'acc-b'] });
    for (const c of [fewer, vercel]) expect(c.id).not.toBe(both.id);
    // Nor one that names an account it could not be kept with: what it reaches is not known whole.
    await store.forget(fewer.id);
    const partial = await store.connect(
      'cloudflare',
      'Studio',
      { kind: 'token', token: VERCEL },
      { reach: ['acc-a', 'acc-b', 'has space'] }
    );
    expect([both.id, fewer.id]).not.toContain(partial.id);
    await store.forget(partial.id);
    // The one that reached exactly the same accounts first, though the token reaching only acc-a was forgotten after it.
    const again = await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a', 'acc-b'] });
    expect(again.id).toBe(both.id);
    await store.forget(again.id);
    // Two to take back: the same accounts first again, and the next connection that reaches them all takes the other.
    const first = await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a', 'acc-b'] });
    const second = await store.connect('cloudflare', 'Studio', { kind: 'token', token: NETLIFY }, { reach: ['acc-a', 'acc-b'] });
    expect([first.id, second.id]).toEqual([both.id, fewer.id]);
    expect(JSON.parse(readFileSync(file, 'utf8')).forgotten).toBeUndefined();
  });

  it('remembers a sign-in the host refused as forgotten, so signing in again finds the projects bound to it (#4428)', async () => {
    const { store } = storeWith(async () => {
      throw new HostingRenewalRefused('invalid_grant');
    });
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1), { accounts: ['acc-a'], reach: ['acc-a'] });
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'auth-rejected' });
    expect(await store.list()).toEqual([]);
    const fresh = { ...cloudflare(T0 + HOUR), accessToken: 'cfat_again_1a2b3c4d5e6f7a8b', refreshToken: 'cfrt_again_9z8y7x6w5v4u3t2s' };
    expect((await store.connect('cloudflare', 'Studio', fresh, { accounts: ['acc-a'], reach: ['acc-a'] })).id).toBe(cf.id);
  });

  it('never gives back the ID of a sign-in whose renewal may still answer, so what it brings is never another sign-in’s (#4428)', async () => {
    const R2 = { access: 'cfat_second_1a2b3c4d5e6f7a8b', refresh: 'cfrt_second_9z8y7x6w5v4u3t2s' };
    let late!: (r: HostingRenewal) => void;
    const { asked, store } = storeWith(
      (refreshToken) =>
        refreshToken === CF_REFRESH
          ? new Promise((resolve) => (late = resolve))
          : Promise.reject(new HostingRenewalRefused('invalid_grant')),
      { renewTimeoutMs: 30 }
    );
    // The first sign-in's renewal is given up on, and the sign-in forgotten while it may still answer.
    const first = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1), { accounts: ['acc-a'], reach: ['acc-a'] });
    expect(await store.access(first.id)).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/could not renew/) });
    await store.forget(first.id);
    // Signed in again meanwhile: a connection of its own, not the one whose renewal is out.
    const second = { ...cloudflare(T0 + HOUR), accessToken: R2.access, refreshToken: R2.refresh };
    const again = await store.connect('cloudflare', 'Studio', second, { accounts: ['acc-a'], reach: ['acc-a'] });
    expect(again.id).not.toBe(first.id);
    // The first sign-in's renewal answers at last: nothing of it is kept, and the second sign-in is as it was.
    late({ accessToken: 'cfat_late_5t6y7u8i9o0p1a2s', refreshToken: 'cfrt_late_3d4f5g6h7j8k9l0z', expiresAt: T0 + HOUR });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await store.access(again.id)).toMatchObject({ ok: true, token: R2.access });
    expect((await store.values()).sort()).toEqual([R2.access, R2.refresh].sort());
    // Answered, its ID can be given back: to a sign-in after the second is forgotten too, the latest forgotten first.
    await store.forget(again.id);
    const third = { ...cloudflare(T0 + HOUR), accessToken: 'cfat_third_0p9o8i7u6y5t4r3e', refreshToken: 'cfrt_third_2w3e4r5t6y7u8i9o' };
    const fourth = { ...cloudflare(T0 + HOUR), accessToken: 'cfat_fourth_0p9o8i7u6y5t4r3e', refreshToken: 'cfrt_fourth_2w3e4r5t6y7u8i9o' };
    expect((await store.connect('cloudflare', 'Studio', third, { accounts: ['acc-a'], reach: ['acc-a'] })).id).toBe(again.id);
    expect((await store.connect('cloudflare', 'Studio', fourth, { accounts: ['acc-a'], reach: ['acc-a'] })).id).toBe(first.id);
    expect(asked).toEqual([CF_REFRESH]);
  });

  it('gives back the ID of a connection that reached exactly the same accounts before the latest that reached fewer (#4428)', async () => {
    const { store } = storeWith();
    const both = await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a', 'acc-b'] });
    const one = await store.connect('cloudflare', 'Studio', { kind: 'token', token: NETLIFY }, { reach: ['acc-a'] });
    await store.forget(both.id);
    await store.forget(one.id);
    expect((await store.connect('cloudflare', 'Studio', { kind: 'token', token: VERCEL }, { reach: ['acc-a', 'acc-b'] })).id).toBe(both.id);
    expect(
      (await store.connect('cloudflare', 'Studio', { kind: 'token', token: NETLIFY }, { reach: ['acc-a', 'acc-b', 'acc-c'] })).id
    ).toBe(one.id);
  });

  it('reads what a connection reaches, and what was forgotten, only as kept (#4428)', async () => {
    const { file, store } = storeWith();
    const entry = { id: 'hc_0123456789abcdef01234567', provider: 'vercel', accountName: 'Greg', auth: { kind: 'token', token: VERCEL } };
    const gone = { id: 'hc_76543210fedcba9876543210', provider: 'cloudflare', reach: ['a1'] };
    writeFileSync(file, JSON.stringify({ connections: [{ ...entry, reach: ['a1', 'b2'] }], forgotten: [gone] }));
    expect(await store.list()).toEqual([{ id: entry.id, provider: 'vercel', accountName: 'Greg', method: 'token' }]);
    for (const bad of [
      { connections: [{ ...entry, reach: ['b2', 'a1'] }] },
      { connections: [{ ...entry, reach: [] }] },
      { connections: [{ ...entry, reach: 'a1' }] },
      { connections: [entry], forgotten: [{ ...gone, reach: [] }] },
      { connections: [entry], forgotten: [{ ...gone, token: VERCEL }] },
      { connections: [entry], forgotten: [{ ...gone, id: '../etc' }] },
      { connections: [entry], forgotten: [{ ...gone, provider: 'heroku' }] },
      { connections: [entry], forgotten: Array.from({ length: 21 }, (_, i) => ({ ...gone, id: `hc_${String(i).padStart(24, '0')}` })) },
      { connections: [entry], forgotten: gone },
      { connections: [entry], forgotten: [gone, gone] },
      { connections: [entry], forgotten: [{ ...gone, id: entry.id }] }
    ]) {
      writeFileSync(file, JSON.stringify(bad));
      await expect(store.list(), JSON.stringify(bad)).rejects.toThrow(/damaged/);
    }
  });

  it('keeps one Netlify sign-in per grant: signing in again to the same grant replaces it under the same ID, and never another user of the same name', async () => {
    const { file, store, again: reopen } = storeWith();
    // Digests of a user's ID and the teams the token reaches (controller.ts, hostingKeep).
    const GREG = 'a'.repeat(64);
    const NAMESAKE = 'b'.repeat(64);
    const pasted = await store.connect('netlify', 'Greg', { kind: 'token', token: NETLIFY });
    const first = await store.connect('netlify', 'Greg', { kind: 'netlify-oauth', accessToken: NETLIFY_OAUTH }, { grant: GREG });
    // Another Netlify user who goes by the same name (a second account of one person's, or a namesake).
    const namesake = await store.connect(
      'netlify',
      'Greg',
      { kind: 'netlify-oauth', accessToken: `${NETLIFY_OAUTH}-namesake` },
      { grant: NAMESAKE }
    );
    // One whose user Netlify did not say is never matched by name either.
    const unknown = await store.connect('netlify', 'Greg', { kind: 'netlify-oauth', accessToken: `${NETLIFY_OAUTH}-unknown` });
    expect(new Set([pasted.id, first.id, namesake.id, unknown.id]).size).toBe(4);
    // Signed in again as the first user, by another name since, after Netlify refused the first token (#2633): the
    // projects bound to it publish with the new one.
    const back = await store.connect('netlify', 'Greg P', { kind: 'netlify-oauth', accessToken: `${NETLIFY_OAUTH}-new` }, { grant: GREG });
    expect(back.id).toBe(first.id);
    expect((await store.list()).map((c) => c.id)).toEqual([pasted.id, namesake.id, unknown.id, first.id]);
    expect(await store.access(first.id)).toMatchObject({ token: `${NETLIFY_OAUTH}-new`, method: 'oauth' });
    expect(await store.access(namesake.id)).toMatchObject({ token: `${NETLIFY_OAUTH}-namesake` });
    expect(await store.access(pasted.id)).toMatchObject({ token: NETLIFY, method: 'token' });
    expect(await store.values()).not.toContain(NETLIFY_OAUTH);
    // The user is kept on disk, and read back, through a write of another connection.
    await store.forget(unknown.id);
    const kept = await reopen().connect(
      'netlify',
      'Greg',
      { kind: 'netlify-oauth', accessToken: `${NETLIFY_OAUTH}-newer` },
      { grant: GREG }
    );
    expect(kept.id).toBe(first.id);
    // A pasted token never carries one, nor replaces the sign-in of the user named with it.
    const another = await store.connect('netlify', 'Greg', { kind: 'token', token: `${NETLIFY}-2` }, { grant: GREG });
    expect([pasted.id, first.id, namesake.id]).not.toContain(another.id);
    expect(JSON.parse(readFileSync(file, 'utf8')).connections.find((c: { id: string }) => c.id === another.id)).not.toHaveProperty('grant');
  });

  it('keeps one connection for one sign-in: connecting the same refresh token again replaces it', async () => {
    const { store } = storeWith();
    const first = await store.connect('cloudflare', 'Studio', cloudflare(T0 + HOUR));
    const again = await store.connect('cloudflare', 'Studio Ltd', {
      ...cloudflare(T0 + 2 * HOUR),
      accessToken: 'cfat_other_0a1b2c3d4e5f6a7b8c'
    });
    expect(again.id).toBe(first.id);
    expect(await store.list()).toEqual([again]);
    expect(await store.access(again.id)).toMatchObject({ token: 'cfat_other_0a1b2c3d4e5f6a7b8c' });
    // Even when a pasted token is that sign-in's new access token: the sign-in is matched first.
    const pasted = await store.connect('cloudflare', 'Pasted', { kind: 'token', token: 'cfat_pasted_1z2y3x4w5v6u7t8s9r' });
    const moved = await store.connect('cloudflare', 'Studio', {
      ...cloudflare(T0 + 2 * HOUR),
      accessToken: 'cfat_pasted_1z2y3x4w5v6u7t8s9r'
    });
    expect(moved.id).toBe(first.id);
    expect((await store.list()).map((c) => c.id).sort()).toEqual([first.id, pasted.id].sort());
  });

  it('cannot renew a sign-in without its provider’s renewal, and keeps it', async () => {
    const { store } = storeWith();
    const cf = await store.connect('cloudflare', 'Studio', cloudflare(T0 - 1));
    expect(await store.access(cf.id)).toMatchObject({ ok: false, code: 'failed' });
    expect(await store.list()).toHaveLength(1);
  });

  it('is private wherever a copy of the file lands in a project, and never part of a snapshot', () => {
    for (const name of [
      HOSTING_CREDENTIALS_FILE,
      'hosting-credentials.json~',
      '.hosting-credentials.json.swp',
      'hosting-credentials (1).json',
      'Copy of hosting-credentials.json',
      'Hosting-Credentials.JSON',
      'hosting-credentials (Someone’s conflicted copy 2026-11-27).json'
    ]) {
      expect(isPrivateFileName(name), name).toBe(true);
      expect(snapshotPlace(`static/${name}`), name).toMatchObject({ kind: 'excluded', reason: 'private' });
    }
    expect(isPrivateFileName('hosting-credentials-guide.json')).toBe(false);
  });
});

describe('a Vercel sign-in in the hosting credential store (#3886)', () => {
  const T0 = Date.UTC(2026, 11, 6, 9, 0, 0);
  const HOUR = 3600_000;
  const VC_ACCESS = 'vca_0a1b2c3d4e5f6a7b8c9d0e1f';
  const VC_REFRESH = 'vcr_9f8e7d6c5b4a39281706f5e4';
  const vercel = (expiresAt: number) => ({ kind: 'vercel-oauth' as const, accessToken: VC_ACCESS, refreshToken: VC_REFRESH, expiresAt });
  afterEach(() => {
    writes.hold = null;
    writes.fail = 0;
    writes.count = 0;
  });

  /** A store on a new file, with the time at `clock.now` and Vercel's renewals answered by `renew`. */
  const storeWith = (renew?: (refreshToken: string) => Promise<HostingRenewal>, extra: { renewTimeoutMs?: number } = {}) => {
    const file = join(temp('userdata'), HOSTING_CREDENTIALS_FILE);
    const clock = { now: T0 };
    const asked: string[] = [];
    const make = () =>
      createHostingCredentialStore(() => file, {
        now: () => clock.now,
        ...extra,
        ...(renew
          ? {
              renew: (provider, refreshToken) => {
                expect(provider).toBe('vercel');
                asked.push(refreshToken);
                return renew(refreshToken);
              }
            }
          : {})
      });
    return { file, clock, asked, store: make(), again: make };
  };

  it('keeps a Vercel sign-in with exactly its tokens and expiry, lists it as a sign-in with no scopes, and lists both tokens for the leak checks', async () => {
    const { file, store, again } = storeWith();
    const vc = await store.connect('vercel', 'Sam', vercel(T0 + HOUR));
    expect(await store.list()).toEqual([{ id: vc.id, provider: 'vercel', accountName: 'Sam', method: 'oauth' }]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
      connections: [{ id: vc.id, provider: 'vercel', accountName: 'Sam', auth: vercel(T0 + HOUR) }]
    });
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(await again().access(vc.id, { provider: 'vercel' })).toEqual({
      ok: true,
      token: VC_ACCESS,
      expiresAt: T0 + HOUR,
      method: 'oauth'
    });
    expect((await store.values()).sort()).toEqual([VC_ACCESS, VC_REFRESH].sort());
    // Forgotten, it says what it held, for the sign-in to be revoked at Vercel, and holds it no longer.
    expect(await store.forget(vc.id)).toEqual(vercel(T0 + HOUR));
    expect(await store.list()).toEqual([]);
    expect(await store.values()).toEqual([]);
  });

  it('refuses a Vercel sign-in for another provider, or with fields it does not have, and stops at a file that holds one', async () => {
    const { file, store } = storeWith();
    await expect(store.connect('cloudflare', 'Sam', vercel(T0 + HOUR))).rejects.toThrow(/not an API token/);
    await expect(store.connect('vercel', 'Sam', { ...vercel(T0 + HOUR), grantedScopes: [] } as never)).rejects.toThrow(/not an API token/);
    await expect(store.connect('vercel', 'Sam', { ...vercel(T0 + HOUR), refreshToken: 'short' })).rejects.toThrow(/not an API token/);
    await expect(store.connect('vercel', 'Sam', { ...vercel(T0 + HOUR), accessToken: 'has a space 0123456789' })).rejects.toThrow(
      /not an API token/
    );
    await expect(store.connect('vercel', 'Sam', { ...vercel(T0 + HOUR), expiresAt: 0 })).rejects.toThrow(/not an API token/);
    // A Cloudflare sign-in kept for Vercel cannot be one either.
    await expect(
      store.connect('vercel', 'Sam', {
        kind: 'cloudflare-oauth',
        accessToken: VC_ACCESS,
        refreshToken: VC_REFRESH,
        expiresAt: T0 + HOUR,
        grantedScopes: []
      })
    ).rejects.toThrow(/not an API token/);
    expect(await store.list()).toEqual([]);
    const entry = { id: 'hc_0123456789abcdef01234567', provider: 'cloudflare', accountName: 'Sam', auth: vercel(T0 + HOUR) };
    for (const bad of [{ connections: [entry] }, { connections: [{ ...entry, provider: 'vercel', accounts: ['team_sam'] }] }]) {
      writeFileSync(file, JSON.stringify(bad));
      await expect(store.values(), JSON.stringify(bad)).rejects.toThrow(/damaged/);
    }
  });

  it('renews a sign-in that would expire once for everyone who needs it, and keeps Vercel’s rotated refresh token on disk before handing out the new access token', async () => {
    let answer!: (r: HostingRenewal) => void;
    const { file, asked, store, again } = storeWith(() => new Promise((resolve) => (answer = resolve)));
    const vc = await store.connect('vercel', 'Sam', vercel(T0 + 30_000));
    const first = store.access(vc.id, { provider: 'vercel' });
    const second = store.access(vc.id, { minValidMs: 20 * 60_000 });
    await vi.waitFor(() => expect(asked).toEqual([VC_REFRESH]));
    let release!: () => void;
    writes.hold = new Promise((r) => (release = r));
    const settled = vi.fn();
    void Promise.all([first, second]).then(settled);
    answer({ accessToken: 'vca_renewed_1a2b3c4d5e6f7a8b', refreshToken: 'vcr_rotated_9z8y7x6w5v4u3t2s', expiresAt: T0 + HOUR });
    await vi.waitFor(() => expect(writes.count).toBe(2));
    await new Promise((r) => setTimeout(r, 20));
    // Nobody is handed the new access token until the rotated refresh token is on disk.
    expect(settled).not.toHaveBeenCalled();
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth.refreshToken).toBe(VC_REFRESH);
    release();
    const fresh = { ok: true, token: 'vca_renewed_1a2b3c4d5e6f7a8b', expiresAt: T0 + HOUR, method: 'oauth' };
    expect(await first).toEqual(fresh);
    expect(await second).toEqual(fresh);
    expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth).toEqual({
      kind: 'vercel-oauth',
      accessToken: 'vca_renewed_1a2b3c4d5e6f7a8b',
      refreshToken: 'vcr_rotated_9z8y7x6w5v4u3t2s',
      expiresAt: T0 + HOUR
    });
    expect(await again().access(vc.id)).toEqual(fresh);
    expect(asked).toEqual([VC_REFRESH]);
  });

  it('removes a sign-in Vercel refuses outright, once, and keeps one it could not renew just now', async () => {
    let refuse = false;
    const { asked, store } = storeWith(async () => {
      if (refuse) throw new HostingRenewalRefused('refused');
      throw new Error('Vercel is busy');
    });
    const vc = await store.connect('vercel', 'Sam', vercel(T0 - 1));
    expect(await store.access(vc.id)).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringMatching(/Vercel could not renew/)
    });
    expect(await store.list()).toHaveLength(1);
    refuse = true;
    const [a, b] = await Promise.all([store.access(vc.id), store.access(vc.id)]);
    for (const r of [a, b])
      expect(r).toMatchObject({ ok: false, code: 'auth-rejected', message: expect.stringMatching(/Sign in to Vercel again/) });
    expect(asked).toEqual([VC_REFRESH, VC_REFRESH]);
    expect(await store.list()).toEqual([]);
  });

  it('keeps what a renewal given up on brings when it answers late, and does not send the refresh token again meanwhile', async () => {
    let answer!: (r: HostingRenewal) => void;
    const { file, asked, store } = storeWith(() => new Promise((resolve) => (answer = resolve)), { renewTimeoutMs: 30 });
    const vc = await store.connect('vercel', 'Sam', vercel(T0 - 1));
    expect(await store.access(vc.id)).toMatchObject({ ok: false, code: 'failed', message: expect.stringMatching(/could not renew/) });
    expect(await store.access(vc.id)).toMatchObject({
      ok: false,
      code: 'failed',
      message: expect.stringMatching(/has not finished renewing/)
    });
    expect(asked).toHaveLength(1);
    answer({ accessToken: 'vca_renewed_1a2b3c4d5e6f7a8b', refreshToken: 'vcr_rotated_9z8y7x6w5v4u3t2s', expiresAt: T0 + HOUR });
    await vi.waitFor(() =>
      expect(JSON.parse(readFileSync(file, 'utf8')).connections[0].auth.refreshToken).toBe('vcr_rotated_9z8y7x6w5v4u3t2s')
    );
    expect(await store.access(vc.id)).toEqual({ ok: true, token: 'vca_renewed_1a2b3c4d5e6f7a8b', expiresAt: T0 + HOUR, method: 'oauth' });
    expect(asked).toHaveLength(1);
  });

  it('keeps one connection for one sign-in, and a pasted token beside it', async () => {
    const { store } = storeWith();
    const first = await store.connect('vercel', 'Sam', vercel(T0 + HOUR));
    const same = await store.connect('vercel', 'Sam', { ...vercel(T0 + 2 * HOUR), accessToken: 'vca_other_0a1b2c3d4e5f6a7b8c' });
    expect(same.id).toBe(first.id);
    expect(same).not.toHaveProperty('superseded');
    const pasted = await store.connect('vercel', 'Sam', { kind: 'token', token: VERCEL });
    expect(pasted.id).not.toBe(first.id);
    // Another sign-in of the same user is another connection: what it reaches at Vercel may differ.
    const other = await store.connect('vercel', 'Sam', {
      kind: 'vercel-oauth',
      accessToken: 'vca_second_0a1b2c3d4e5f6a7b8c',
      refreshToken: 'vcr_second_0a1b2c3d4e5f6a7b8c',
      expiresAt: T0 + HOUR
    });
    expect(new Set([first.id, pasted.id, other.id]).size).toBe(3);
  });
});

describe('the project’s deployment target', () => {
  const binding: HostingBinding = {
    id: 'hb_0123456789abcdef01234567',
    connectionId: 'hc_0123456789abcdef01234567',
    provider: 'netlify',
    accountId: 'team_bookshop',
    kind: 'site',
    siteId: 'site-42',
    siteName: 'bookshop',
    mode: 'static',
    receipt: null,
    replaces: null
  };
  const receiptOf = (over: Record<string, unknown> = {}) => ({
    url: 'https://bookshop.example/',
    revision: 1,
    publishedAt: '2026-11-30T10:00:00.000Z',
    deployId: 'd',
    digest: 'a'.repeat(64),
    kind: 'site',
    mode: 'static',
    forms: {},
    ...over
  });

  it('is kept in .siteorigin/deploy.json with its owner, and read back without it', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    expect(await readDeployBinding(dir, owner, 'static')).toBeNull();
    expect(await readDeployBindings(dir, owner)).toEqual({ static: null, full: null });
    const receipt = {
      url: 'https://bookshop.netlify.app/',
      revision: 12,
      publishedAt: '2026-11-30T10:00:00.000Z',
      deployId: 'dpl_9',
      digest: 'a'.repeat(64),
      kind: 'site' as const,
      mode: 'static' as const,
      forms: { '00000000000000ff': '0123456789abcdef' }
    };
    await writeDeployBinding(dir, owner, { ...binding, receipt });
    expect(await readDeployBinding(dir, owner, 'static')).toEqual({ ...binding, receipt });
    expect(await readDeployBinding(dir, owner, 'full')).toBeNull();
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8'))).toEqual({
      owner,
      bindings: { static: { ...binding, receipt } }
    });
    // Only the fields a binding has are written.
    await writeDeployBinding(dir, owner, { ...binding, token: VERCEL } as HostingBinding);
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain(VERCEL);
    await writeDeployBinding(dir, owner, null);
    expect(await readDeployBinding(dir, owner, 'static')).toBeNull();
  });

  it('keeps a Cloudflare Worker for a full site and a Pages project for a static one at once, each changed alone (#2530)', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    const worker: HostingBinding = {
      ...binding,
      id: 'hb_aaaaaaaaaaaaaaaaaaaaaaaa',
      provider: 'cloudflare',
      kind: 'worker',
      mode: 'full',
      receipt: receiptOf({ kind: 'worker', mode: 'full', envDeployId: 'dpl_secret' }) as HostingBinding['receipt']
    };
    await writeDeployBinding(dir, owner, worker);
    // With the deployment Cloudflare made of it as a secret was set (#2868), read back as written.
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).bindings.full.receipt.envDeployId).toBe('dpl_secret');
    expect(await readDeployBinding(dir, owner, 'full')).toEqual(worker);
    const pages: HostingBinding = { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'static' };
    await writeDeployBinding(dir, owner, pages);
    // Choosing the static site's Pages project keeps the full site's Worker, and its receipt.
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: worker });
    const other: HostingBinding = { ...worker, id: 'hb_bbbbbbbbbbbbbbbbbbbbbbbb', siteId: 'shop-api', siteName: 'shop-api', receipt: null };
    await writeDeployBinding(dir, owner, other);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: other });
    // A target never shares its ID with the other way's: refused, and both kept as they were.
    await expect(writeDeployBinding(dir, owner, { ...pages, id: other.id })).rejects.toThrow(/not a deployment target/);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: other });
    // A file that is not one the app writes is replaced by the target chosen.
    writeFileSync(join(dir, DEPLOY_STATE_FILE), '{ not json');
    await writeDeployBinding(dir, owner, pages);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: null });
    await writeDeployBindings(dir, owner, { static: null, full: null });
    expect(existsSync(join(dir, DEPLOY_STATE_FILE))).toBe(false);
    // With the deployment the author agreed to replace as they chose it (#2656), the other way's kept as it was.
    const replacing: HostingBinding = { ...pages, replaces: 'dpl_theirs' };
    await writeDeployBinding(dir, owner, replacing);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: replacing, full: null });
  });

  it('keeps a static site’s preview with its target, as the app writes one, and refuses one it would not (#3882)', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    const preview = {
      deployId: 'dpl_preview',
      url: 'https://dpl-preview--bookshop.netlify.app/',
      digest: 'b'.repeat(64),
      revision: 3,
      createdAt: '2026-12-01T09:00:00.000Z',
      day: '2026-12-01',
      at: Date.parse('2026-12-01T09:00:00.000Z')
    };
    const withPreview: HostingBinding = { ...binding, preview };
    // The epoch itself is a moment.
    await writeDeployBinding(dir, owner, { ...binding, preview: { ...preview, at: 0 } });
    expect((await readDeployBinding(dir, owner, 'static'))?.preview?.at).toBe(0);
    await writeDeployBinding(dir, owner, withPreview);
    expect(await readDeployBinding(dir, owner, 'static')).toEqual(withPreview);
    // Only a preview's own fields are written.
    await writeDeployBinding(dir, owner, { ...binding, preview: { ...preview, token: VERCEL } } as HostingBinding);
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain(VERCEL);
    expect(await readDeployBinding(dir, owner, 'static')).toEqual(withPreview);
    const pages: HostingBinding = { ...binding, provider: 'cloudflare', kind: 'pages', preview };
    await writeDeployBinding(dir, owner, pages);
    expect(await readDeployBinding(dir, owner, 'static')).toEqual(pages);
    for (const bad of [
      { ...binding, preview: { ...preview, url: 'http://dpl-preview--bookshop.netlify.app/' } },
      { ...binding, preview: { ...preview, digest: 'nope' } },
      { ...binding, preview: { ...preview, digest: 'g'.repeat(64) } },
      { ...binding, preview: { ...preview, revision: -1 } },
      { ...binding, preview: { ...preview, revision: 1.5 } },
      { ...binding, preview: { ...preview, day: '2026-13-01' } },
      { ...binding, preview: { ...preview, day: '2026-12-32' } },
      { ...binding, preview: { ...preview, day: undefined } },
      { ...binding, preview: { ...preview, at: undefined } },
      { ...binding, preview: { ...preview, at: 1.5 } },
      { ...binding, preview: { ...preview, at: -1 } },
      { ...binding, preview: { ...preview, createdAt: 'yesterday' } },
      { ...binding, preview: { ...preview, deployId: '' } },
      { ...binding, preview: null },
      // Only a static site's, at a kind of target that makes them.
      { ...binding, mode: 'full', preview },
      { ...binding, id: 'hb_eeeeeeeeeeeeeeeeeeeeeeee', provider: 'cloudflare', kind: 'worker', mode: 'full', preview }
    ])
      await expect(writeDeployBinding(dir, owner, bad as HostingBinding), JSON.stringify(bad)).rejects.toThrow(/not a deployment target/);
    writeFileSync(
      join(dir, DEPLOY_STATE_FILE),
      JSON.stringify({ owner, bindings: { static: { ...binding, preview: { ...preview, digest: 'x' } } } })
    );
    await expect(readDeployBinding(dir, owner, 'static')).rejects.toThrow(/could not be read/);
  });

  it('reads as none for another project or folder: a copy made outside the app never publishes over the original', async () => {
    const dir = temp('project');
    await writeDeployBinding(dir, { projectId: 'prj_books', dir }, binding);
    expect(await readDeployBindings(dir, { projectId: 'prj_books', dir: join(dir, 'elsewhere') })).toEqual({ static: null, full: null });
    expect(await readDeployBinding(dir, { projectId: 'prj_other', dir }, 'static')).toBeNull();
    // Choosing one there starts afresh: nothing of the original's other target is kept for the copy.
    const copy = { projectId: 'prj_books', dir: join(dir, 'elsewhere') };
    await writeDeployBinding(dir, copy, {
      ...binding,
      id: 'hb_cccccccccccccccccccccccc',
      provider: 'cloudflare',
      kind: 'worker',
      mode: 'full'
    });
    expect(await readDeployBindings(dir, copy)).toMatchObject({ static: null, full: { kind: 'worker' } });
  });

  it('refuses a target or receipt the app would not write, and a file that is not one', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    for (const bad of [
      { ...binding, id: 'rb_0123456789abcdef01234567' },
      // The connection it publishes with is named by its ID alone, never a token.
      { ...binding, connectionId: undefined },
      { ...binding, connectionId: VERCEL },
      { ...binding, provider: 'heroku' },
      { ...binding, siteName: 'two\nlines' },
      { ...binding, replaces: '' },
      { ...binding, replaces: 7 },
      { ...binding, receipt: receiptOf({ url: 'http://bookshop.example/' }) },
      { ...binding, receipt: receiptOf({ url: 'https://user:pass@bookshop.example/' }) },
      { ...binding, receipt: receiptOf({ revision: -1 }) },
      // A kind or way of publishing that is none, or that the provider's targets cannot take (#2522).
      { ...binding, kind: 'bucket' },
      { ...binding, mode: 'server' },
      { ...binding, kind: 'worker' },
      { ...binding, kind: 'worker', mode: 'full' },
      { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'full' },
      { ...binding, provider: 'cloudflare', kind: 'worker', mode: 'static' },
      // A receipt of a publish to another kind of target, or the other way, is none of this target's.
      { ...binding, receipt: receiptOf({ mode: 'full' }) },
      { ...binding, receipt: receiptOf({ kind: 'pages' }) },
      { ...binding, receipt: receiptOf({ kind: undefined }) },
      // Its forms' fingerprints, as the app writes them (#2657), or none at all.
      { ...binding, receipt: receiptOf({ forms: undefined }) },
      { ...binding, receipt: receiptOf({ forms: { '00000000000000ff': 'nope' } }) }
    ])
      await expect(writeDeployBinding(dir, owner, bad as HostingBinding)).rejects.toThrow(/not a deployment target/);
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(
      join(dir, DEPLOY_STATE_FILE),
      JSON.stringify({ owner, bindings: { static: { ...binding, extra: { provider: 'x' }, siteId: '' } } })
    );
    await expect(readDeployBinding(dir, owner, 'static')).rejects.toThrow(/could not be read/);
    // Edited by hand to another kind or way, or a receipt of the other way: refused as read, not only as written.
    for (const bad of [
      { ...binding, kind: 'worker', mode: 'full' },
      { ...binding, mode: undefined },
      { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'full' },
      { ...binding, receipt: receiptOf({ mode: 'full' }) },
      { ...binding, receipt: receiptOf({ forms: { '00000000000000ff': 'nope' } }) }
    ]) {
      writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify({ owner, bindings: { static: bad } }));
      await expect(readDeployBinding(dir, owner, 'static'), JSON.stringify(bad)).rejects.toThrow(/could not be read/);
    }
    // A target kept under the other way's name, two sharing an ID, a way that is none, or the old one-target file.
    const full = { ...binding, id: 'hb_dddddddddddddddddddddddd', provider: 'cloudflare', kind: 'worker', mode: 'full' };
    for (const bad of [
      { owner, bindings: { full: binding } },
      { owner, bindings: { static: binding, full: { ...full, id: binding.id } } },
      { owner, bindings: { server: full } },
      { owner, bindings: [binding] },
      { ...binding, owner }
    ]) {
      writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify(bad));
      await expect(readDeployBindings(dir, owner), JSON.stringify(bad)).rejects.toThrow(/could not be read/);
    }
  });

  it('reads a damaged target as damaged without losing the other way’s, which a new choice keeps', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    const pages: HostingBinding = {
      ...binding,
      provider: 'cloudflare',
      kind: 'pages',
      mode: 'static',
      receipt: receiptOf({ kind: 'pages' }) as HostingBinding['receipt']
    };
    const worker = {
      ...binding,
      id: 'hb_abababababababababababab',
      provider: 'cloudflare',
      kind: 'worker',
      mode: 'full',
      receipt: receiptOf({ kind: 'worker', mode: 'full', url: 'http://not-https.example/' })
    };
    mkdirSync(join(dir, '.siteorigin'), { recursive: true });
    writeFileSync(join(dir, DEPLOY_STATE_FILE), JSON.stringify({ owner, bindings: { static: pages, full: worker } }));
    expect(await readDeployBinding(dir, owner, 'static')).toEqual(pages);
    await expect(readDeployBinding(dir, owner, 'full')).rejects.toThrow(/could not be read/);
    await expect(readDeployBindings(dir, owner)).rejects.toThrow(/could not be read/);
    // A Worker chosen again replaces the damaged one, and the Pages project and its receipt stay.
    const fresh: HostingBinding = { ...binding, id: 'hb_cdcdcdcdcdcdcdcdcdcdcdcd', provider: 'cloudflare', kind: 'worker', mode: 'full' };
    await writeDeployBinding(dir, owner, fresh);
    expect(await readDeployBindings(dir, owner)).toEqual({ static: pages, full: fresh });
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'stops at a file it cannot read, never replacing the other way’s target',
    async () => {
      const dir = temp('project');
      const owner = { projectId: 'prj_books', dir };
      const worker: HostingBinding = {
        ...binding,
        id: 'hb_ffffffffffffffffffffffff',
        provider: 'cloudflare',
        kind: 'worker',
        mode: 'full'
      };
      await writeDeployBinding(dir, owner, worker);
      const file = join(dir, DEPLOY_STATE_FILE);
      const before = readFileSync(file, 'utf8');
      chmodSync(file, 0o000);
      try {
        await expect(readDeployBindings(dir, owner)).rejects.not.toThrow(/could not be read/);
        // Choosing the static site's target stops too, rather than start from nothing and lose the Worker.
        await expect(writeDeployBinding(dir, owner, binding)).rejects.toThrow();
      } finally {
        chmodSync(file, 0o600);
      }
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
  );

  it('keeps the records a Pages project’s domains replaced, only as the app writes them, and never a file larger than it reads (#3327)', async () => {
    const dir = temp('project');
    const owner = { projectId: 'prj_books', dir };
    const zoneId = 'a'.repeat(32);
    const pages: HostingBinding = { ...binding, provider: 'cloudflare', kind: 'pages', mode: 'static' };
    const kept = {
      'shop.example.com': {
        zoneId,
        records: [
          { type: 'A' as const, content: '192.0.2.10', proxied: false, ttl: 300 },
          { type: 'AAAA' as const, content: '2001:db8::1', proxied: true, ttl: 1 },
          { type: 'CNAME' as const, content: 'old-host.example.net', proxied: false, ttl: 86400 }
        ]
      }
    };
    await writeDeployBinding(dir, owner, { ...pages, replacedDns: kept });
    expect(await readDeployBinding(dir, owner, 'static')).toEqual({ ...pages, replacedDns: kept });
    // Only the fields a kept record has are written.
    const extra = {
      'shop.example.com': {
        ...kept['shop.example.com'],
        note: VERCEL,
        records: kept['shop.example.com'].records.map((r) => ({ ...r, comment: VERCEL }))
      }
    };
    await writeDeployBinding(dir, owner, { ...pages, replacedDns: extra } as HostingBinding);
    expect(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).not.toContain(VERCEL);
    expect(await readDeployBinding(dir, owner, 'static')).toEqual({ ...pages, replacedDns: kept });
    // None kept is written as none.
    await writeDeployBinding(dir, owner, { ...pages, replacedDns: {} });
    expect(JSON.parse(readFileSync(join(dir, DEPLOY_STATE_FILE), 'utf8')).bindings.static).not.toHaveProperty('replacedDns');

    const record = kept['shop.example.com'].records[0];
    const one = (r: Record<string, unknown>, name = 'shop.example.com', zone = zoneId) => ({
      ...pages,
      replacedDns: { [name]: { zoneId: zone, records: [r] } }
    });
    for (const bad of [
      // Only a Cloudflare Pages project's domains replace records.
      { ...binding, replacedDns: kept },
      { ...pages, id: 'hb_aaaaaaaaaaaaaaaaaaaaaaaa', kind: 'worker', mode: 'full', replacedDns: kept },
      one(record, 'https://shop.example.com/'),
      one(record, 'Shop.example.com'),
      one(record, 'shop.example.com', 'zone/1'),
      { ...pages, replacedDns: { 'shop.example.com': { zoneId, records: [] } } },
      {
        ...pages,
        replacedDns: {
          'shop.example.com': { zoneId, records: Array.from({ length: 21 }, (_, i) => ({ ...record, content: `192.0.2.${i + 1}` })) }
        }
      },
      { ...pages, replacedDns: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`d${i}.example.com`, kept['shop.example.com']])) },
      one({ ...record, type: 'TXT', content: 'v=spf1 -all' }),
      one({ ...record, content: '2001:db8::1' }),
      one({ ...record, type: 'AAAA', content: '192.0.2.10' }),
      one({ ...record, type: 'CNAME', content: 'Old-Host.example.net' }),
      one({ ...record, type: 'CNAME', content: 'localhost' }),
      one({ ...record, type: 'CNAME', content: `${'a'.repeat(64)}.example.net` }),
      one({ ...record, proxied: 'yes' }),
      one({ ...record, ttl: 0 }),
      one({ ...record, ttl: 2.5 }),
      one({ ...record, ttl: 90000 })
    ])
      await expect(writeDeployBinding(dir, owner, bad as HostingBinding), JSON.stringify(bad).slice(0, 120)).rejects.toThrow(
        /not a deployment target/
      );

    // As many as it keeps, each holding the longest a CNAME can: too large to read back, so never written.
    const label = 'a'.repeat(60);
    const long = { type: 'CNAME' as const, content: `${label}.${label}.${label}.${label}.example`, proxied: false, ttl: 1 };
    const most = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [`d${i}.example.com`, { zoneId, records: Array.from({ length: 20 }, () => long) }])
    );
    await writeDeployBinding(dir, owner, pages);
    await expect(writeDeployBinding(dir, owner, { ...pages, replacedDns: most })).rejects.toThrow(/too much to keep/);
    expect(await readDeployBinding(dir, owner, 'static')).toEqual(pages);
    // Asked before a change the app would then have to keep: the same answer as the write.
    expect(await deployBindingsFit(dir, owner, { static: { ...pages, replacedDns: most }, full: null })).toBe(false);
    expect(await deployBindingsFit(dir, owner, { static: { ...pages, replacedDns: kept }, full: null })).toBe(true);
    expect(
      await deployBindingsFit(dir, owner, {
        static: { ...pages, replacedDns: { 'shop.example.com': { zoneId, records: [{ ...record, ttl: 29 }] } } },
        full: null
      })
    ).toBe(false);

    // Edited on disk into what the app would not write: never read as a target.
    await writeDeployBinding(dir, owner, { ...pages, replacedDns: kept });
    const file = join(dir, DEPLOY_STATE_FILE);
    writeFileSync(file, readFileSync(file, 'utf8').replace('"ttl": 300', '"ttl": 29'));
    await expect(readDeployBinding(dir, owner, 'static')).rejects.toThrow();
  });

  it('is never read or written through a link out of the project', async () => {
    const dir = temp('project');
    const outside = temp('outside');
    symlinkSync(outside, join(dir, '.siteorigin'));
    await expect(writeDeployBinding(dir, { projectId: 'prj_books', dir }, binding)).rejects.toThrow(/outside the project/);
    await expect(readDeployBinding(dir, { projectId: 'prj_books', dir }, 'static')).rejects.toThrow(/outside the project/);
  });
});
