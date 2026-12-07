/**
 * How the app publishes to hosting providers as the user (#2492, #2629): a file of the user's own
 * (`userData/hosting-credentials.json`), readable only by their account, as API keys, source secrets and remote
 * publishing credentials are, and encrypted when they turned that on in App settings (credential-protection.ts); never a
 * project, its history, logs, exports or the editor's window.
 *
 * It keeps connections, not providers: one host can have several accounts connected at once (a freelancer's own and
 * each client's), each with the name the host gives its account and how it was connected, a pasted API token or a
 * sign-in through the browser. A project's binding names the connection it publishes with (binding.ts), and holds no
 * secret.
 *
 * A sign-in whose access token expires is renewed here, one renewal at a time for each connection: callers that need
 * a fresh token at once share one renewal, and the token a renewal brings is kept on disk before anyone uses it.
 */
import { randomBytes } from 'node:crypto';
import { holdQuit, readCredentialFile, unreadableCredentials, writeCredentialFile } from '../credential-protection';
import { opaqueOk } from '../remote/binding';
import {
  HOSTING_CONNECTION_ID_RE,
  HOSTING_PROVIDER_LABELS,
  hostingTokenOk,
  isHostingProvider,
  type HostingConnectionMethod,
  type HostingFailure,
  type HostingProviderId
} from '@shared/hosting';

/** The credential file's name in the app's data folder (private-files.ts keeps it, and copies of it, out of projects). */
export const HOSTING_CREDENTIALS_FILE = 'hosting-credentials.json';

/**
 * How a connection was made, and its secrets: a pasted API token; a Netlify sign-in, whose token does not expire; or a
 * Cloudflare or Vercel sign-in, whose access token expires (`expiresAt`, milliseconds since the epoch) and is renewed
 * with its refresh token.
 */
export type HostingAuth =
  | { kind: 'token'; token: string }
  | { kind: 'netlify-oauth'; accessToken: string }
  /** `grantedScopes`: what Cloudflare said the sign-in allows (#2637), as its latest token answer said it: sorted, each once. */
  | { kind: 'cloudflare-oauth'; accessToken: string; refreshToken: string; expiresAt: number; grantedScopes: string[] }
  /** A Vercel sign-in (#3886): what it may do is set on the app at Vercel, not in scopes, so none are kept. */
  | { kind: 'vercel-oauth'; accessToken: string; refreshToken: string; expiresAt: number };

/** A sign-in whose access token expires and is renewed with its refresh token, one renewal at a time. */
export type RenewableAuth = Extract<HostingAuth, { kind: 'cloudflare-oauth' | 'vercel-oauth' }>;
export const renewable = (auth: HostingAuth): auth is RenewableAuth => auth.kind === 'cloudflare-oauth' || auth.kind === 'vercel-oauth';

/** A connection as the main process lists it: never a secret. */
export interface HostingConnectionInfo {
  id: string;
  provider: HostingProviderId;
  /** The account the host says the connection is for. */
  accountName: string;
  method: HostingConnectionMethod;
  /** A Cloudflare sign-in's scopes (#2637), as its latest token answer said them. Never a secret. */
  grantedScopes?: string[];
  /** The IDs of the Cloudflare accounts a sign-in reached as it was kept, sorted: what an upgrade must reach too. */
  accounts?: string[];
}

/** What a renewal brings: a new access token, a new refresh token when the host rotates it, and when the access token expires. */
export interface HostingRenewal {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  /** What the renewed sign-in allows, as the host said it (#2637): kept in place of what it allowed before. */
  grantedScopes?: string[];
}

/**
 * How the provider's sign-in renews an access token with `refreshToken`. It throws HostingRenewalRefused when the host
 * definitely refuses it (`invalid_grant`, a 400 or 401), and anything else when it could not be asked or answered
 * otherwise (a 429, a 5xx, the network): the first removes the connection, the second keeps it.
 */
export type HostingRenew = (provider: HostingProviderId, refreshToken: string, signal: AbortSignal) => Promise<HostingRenewal>;

/** The host refused a renewal outright: the author signs in again. */
export class HostingRenewalRefused extends Error {}

export class HostingCredentialError extends Error {}

/** How long an access token must still be good for when it is handed out, unless the caller asks for longer. */
export const HOSTING_ACCESS_MARGIN_MS = 60_000;
/** How long a renewal may take before it is given up as a failure that keeps the connection. */
export const HOSTING_RENEW_TIMEOUT_MS = 30_000;
/** How long a renewal given up on may still answer before its refresh token is sent again regardless. */
export const HOSTING_IN_DOUBT_MS = 5 * 60_000;

/**
 * A token handed to the main process to call the host with, until when it is good (Infinity: no expiry kept), and how
 * its connection was made: a sign-in's refused token asks the author to sign in again, not for a new token.
 */
export type HostingAccess =
  | {
      ok: true;
      token: string;
      expiresAt: number;
      method: HostingConnectionMethod;
      /** A Cloudflare sign-in's scopes, as kept with the token handed out. */ scopes?: string[];
    }
  | HostingFailure;

export interface HostingCredentialStore {
  /** Every connection, oldest connected first: never a secret. */
  list(): Promise<HostingConnectionInfo[]>;
  /**
   * Keep a connection to `provider` for the account named `accountName`, in place of one to the same provider with the
   * same token (or sign-in), or of the connection `replace` names, whose ID it keeps; it becomes the provider's latest
   * connection either way. Another token is another connection, even for an account of the same name (#2653): one
   * person's tokens for their own account and a client's can carry the same name. `grant`: what a Netlify sign-in
   * grants, as a digest of its user's ID and the teams it reaches: a later sign-in to the same grant replaces it (#2633).
   * `accounts`: the IDs of the Cloudflare accounts a sign-in reaches, kept with it; with `replace`, the connection
   * replaced must have been kept for exactly these (#2637), or nothing changes. `reach`: the IDs of every host account
   * the connection reaches, kept with it: a new connection that reaches every account one forgotten reached takes that
   * one's ID back (#4428), so the projects bound to it find their account and site again. `superseded`: what the
   * connection replaced held, for its grant to be revoked at the host.
   */
  connect(
    provider: HostingProviderId,
    accountName: string,
    auth: HostingAuth,
    opts?: { replace?: string; grant?: string; accounts?: readonly string[]; reach?: readonly string[] }
  ): Promise<HostingConnectionInfo & { superseded?: HostingAuth }>;
  /**
   * A token for connection `id` (of `provider`, when given), good for at least `minValidMs` more: renewed first when it
   * would expire sooner. For the main process alone.
   */
  access(id: string, opts?: { provider?: HostingProviderId; minValidMs?: number }): Promise<HostingAccess>;
  /** Forget connection `id`, and say what it held so a sign-in can be revoked at the host: null when there was none. */
  forget(id: string): Promise<HostingAuth | null>;
  /**
   * Whether a renewal of connection `id`, given up on, has not answered or was lost: the host may have rotated the refresh
   * token, so revoking the one kept proves nothing of the sign-in having ended (#4427).
   */
  renewalUnanswered(id: string): boolean;
  /** Every secret kept, for a website to be searched for before it is published: never shown, logged or sent. */
  values(): Promise<string[]>;
}

/** The file as stored. */
interface Stored {
  id: string;
  provider: HostingProviderId;
  accountName: string;
  auth: HostingAuth;
  /** What a Netlify sign-in grants (#2633): a digest of its user's ID and the teams it reaches. Never a secret. */
  grant?: string;
  /** The Cloudflare accounts a sign-in reaches (#2637), by ID, sorted. Never a secret. */
  accounts?: string[];
  /** Every host account the connection reached as it was kept (#4428), by ID, sorted. Never a secret. */
  reach?: string[];
}
/**
 * A connection no longer kept (#4428): its ID, and the host accounts it reached. Projects bound to it still name it, so
 * a connection made later to the same provider that reaches all of those accounts takes the ID back.
 */
interface Forgotten {
  id: string;
  provider: HostingProviderId;
  reach: string[];
}
interface CredentialFile {
  connections: Stored[];
  forgotten: Forgotten[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Exactly these keys: a secret added by hand under another would be missed by values(). */
const keysAre = (v: Record<string, unknown>, keys: string[]) =>
  Object.keys(v).length === keys.length && keys.every((k) => Object.hasOwn(v, k));
/** A Netlify sign-in's grant, as kept: a SHA-256 digest in hex. */
const GRANT_RE = /^[0-9a-f]{64}$/;
const expiryOk = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;
/** A host's name for a scope, or an account's ID, as kept: one short word of its own characters. */
const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;
/** A list of IDs as kept: sorted, each once. */
const idsOk = (v: unknown, max = 64): v is string[] =>
  Array.isArray(v) && v.length <= max && v.every((x, i) => typeof x === 'string' && ID_RE.test(x) && (i === 0 || (v[i - 1] as string) < x));
/** `v` as kept: sorted, each once, only IDs. */
const idsOf = (v: readonly unknown[]): string[] =>
  [...new Set(v.filter((x): x is string => typeof x === 'string' && ID_RE.test(x)))].sort();
/** The most Cloudflare accounts a sign-in is kept for: more than any author reaches, and a bound on the file. */
const MAX_ACCOUNTS = 1000;
/** The most connections no longer kept that the file remembers, the latest forgotten last (#4428). */
const MAX_FORGOTTEN = 20;

function authOk(provider: HostingProviderId, a: unknown): a is HostingAuth {
  if (!isRecord(a)) return false;
  switch (a.kind) {
    case 'token':
      return keysAre(a, ['kind', 'token']) && hostingTokenOk(a.token);
    case 'netlify-oauth':
      return provider === 'netlify' && keysAre(a, ['kind', 'accessToken']) && hostingTokenOk(a.accessToken);
    case 'cloudflare-oauth':
      return (
        provider === 'cloudflare' &&
        keysAre(a, ['kind', 'accessToken', 'refreshToken', 'expiresAt', 'grantedScopes']) &&
        hostingTokenOk(a.accessToken) &&
        hostingTokenOk(a.refreshToken) &&
        expiryOk(a.expiresAt) &&
        idsOk(a.grantedScopes)
      );
    case 'vercel-oauth':
      return (
        provider === 'vercel' &&
        keysAre(a, ['kind', 'accessToken', 'refreshToken', 'expiresAt']) &&
        hostingTokenOk(a.accessToken) &&
        hostingTokenOk(a.refreshToken) &&
        expiryOk(a.expiresAt)
      );
    default:
      return false;
  }
}

/** What the file keeps of each connection: these keys, and no other (a secret added by hand under another would be missed). */
const STORED_KEYS = new Set(['id', 'provider', 'accountName', 'auth', 'grant', 'accounts', 'reach']);
const storedOk = (v: unknown): v is Stored =>
  isRecord(v) &&
  Object.keys(v).every((k) => STORED_KEYS.has(k)) &&
  ['id', 'provider', 'accountName', 'auth'].every((k) => Object.hasOwn(v, k)) &&
  (!Object.hasOwn(v, 'grant') ||
    (typeof v.grant === 'string' && GRANT_RE.test(v.grant) && isRecord(v.auth) && v.auth.kind === 'netlify-oauth')) &&
  (!Object.hasOwn(v, 'accounts') || (idsOk(v.accounts, MAX_ACCOUNTS) && isRecord(v.auth) && v.auth.kind === 'cloudflare-oauth')) &&
  (!Object.hasOwn(v, 'reach') || (idsOk(v.reach, MAX_ACCOUNTS) && (v.reach as string[]).length > 0)) &&
  typeof v.id === 'string' &&
  HOSTING_CONNECTION_ID_RE.test(v.id) &&
  isHostingProvider(v.provider) &&
  opaqueOk(v.accountName) &&
  authOk(v.provider, v.auth);

const forgottenOk = (v: unknown): v is Forgotten =>
  isRecord(v) &&
  keysAre(v, ['id', 'provider', 'reach']) &&
  typeof v.id === 'string' &&
  HOSTING_CONNECTION_ID_RE.test(v.id) &&
  isHostingProvider(v.provider) &&
  idsOk(v.reach, MAX_ACCOUNTS) &&
  v.reach.length > 0;

/**
 * Take `c` out of `all`, remembering the accounts it reached under its ID (#4428): the latest forgotten last, and each
 * ID once.
 */
const retire = (all: CredentialFile, c: Stored) => {
  all.connections = all.connections.filter((x) => x !== c);
  if (c.reach)
    all.forgotten = [...all.forgotten.filter((f) => f.id !== c.id), { id: c.id, provider: c.provider, reach: [...c.reach] }].slice(
      -MAX_FORGOTTEN
    );
};

/** Every secret `auth` holds. */
const secretsOf = (auth: HostingAuth): string[] =>
  auth.kind === 'token' ? [auth.token] : auth.kind === 'netlify-oauth' ? [auth.accessToken] : [auth.accessToken, auth.refreshToken];
/** The token calls to the host are made with. */
const tokenOf = (auth: HostingAuth): string => (auth.kind === 'token' ? auth.token : auth.accessToken);
const expiryOf = (auth: HostingAuth): number => (renewable(auth) ? auth.expiresAt : Infinity);
const methodOf = (auth: HostingAuth): HostingConnectionMethod => (auth.kind === 'token' ? 'token' : 'oauth');
const info = (c: Stored): HostingConnectionInfo => ({
  id: c.id,
  provider: c.provider,
  accountName: c.accountName,
  method: methodOf(c.auth),
  ...(c.auth.kind === 'cloudflare-oauth' ? { grantedScopes: [...c.auth.grantedScopes] } : {}),
  ...(c.accounts ? { accounts: [...c.accounts] } : {})
});
/** Only the fields an entry has. */
const plainAuth = (a: HostingAuth): HostingAuth =>
  a.kind === 'token'
    ? { kind: 'token', token: a.token }
    : a.kind === 'netlify-oauth'
      ? { kind: 'netlify-oauth', accessToken: a.accessToken }
      : a.kind === 'vercel-oauth'
        ? { kind: 'vercel-oauth', accessToken: a.accessToken, refreshToken: a.refreshToken, expiresAt: a.expiresAt }
        : {
            kind: 'cloudflare-oauth',
            accessToken: a.accessToken,
            refreshToken: a.refreshToken,
            expiresAt: a.expiresAt,
            grantedScopes: [...a.grantedScopes]
          };
const sameAuth = (a: HostingAuth, b: HostingAuth) => JSON.stringify(plainAuth(a)) === JSON.stringify(plainAuth(b));

export function createHostingCredentialStore(
  file: () => string,
  opts: { renew?: HostingRenew; now?: () => number; renewTimeoutMs?: number } = {}
): HostingCredentialStore {
  const now = opts.now ?? Date.now;
  // Reads and writes of the file, and renewals, go one after another, so two changes at once never lose one of them.
  let writes: Promise<unknown> = Promise.resolve();
  /**
   * What the file should say of a connection but could not be written yet: a renewal whose rotated refresh token, or a
   * refusal whose removal, failed to be saved, or one that answered after it was given up on. `from` is the sign-in as
   * the file still has it; it applies only while the file still does, so a connection replaced or removed meanwhile is
   * never brought back. Kept until a write succeeds, so the process never asks the host again with a refresh token it
   * has rotated or refused.
   */
  const pending = new Map<string, { from: HostingAuth; to: HostingAuth | null }>();
  /** The renewal under way for each connection, which callers that need one at the same moment share. */
  const flights = new Map<string, Promise<Flight>>();
  /**
   * Renewals given up on that have not answered yet, by connection: the refresh token they were sent and when. That
   * refresh token is not sent again until they answer, or for HOSTING_IN_DOUBT_MS at most, should they never answer.
   */
  const inDoubt = new Map<string, { refreshToken: string; since: number }>();
  /** Connections whose given-up renewal ended without an answer to go by, until one renews. */
  const unheard = new Set<string>();

  /**
   * The file as stored. Only a file that is not there is an empty store: one that cannot be read, or is damaged, stops
   * the read, so the next change never writes over every other connection.
   */
  const read = async (): Promise<CredentialFile> => {
    const text = await readCredentialFile(file()).catch((e: unknown) =>
      Promise.reject(new HostingCredentialError(unreadableCredentials('Your saved hosting connections', e)))
    );
    if (text === null) return { connections: [], forgotten: [] };
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const ok =
      isRecord(parsed) &&
      (keysAre(parsed, ['connections']) ||
        (keysAre(parsed, ['connections', 'forgotten']) &&
          Array.isArray(parsed.forgotten) &&
          parsed.forgotten.length <= MAX_FORGOTTEN &&
          parsed.forgotten.every(forgottenOk))) &&
      Array.isArray(parsed.connections) &&
      parsed.connections.every(storedOk) &&
      new Set((parsed.connections as Stored[]).map((c) => c.id)).size === parsed.connections.length &&
      // Each forgotten ID once, and none of them kept.
      (!Array.isArray(parsed.forgotten) ||
        new Set([...(parsed.connections as Stored[]), ...(parsed.forgotten as Forgotten[])].map((c) => c.id)).size ===
          parsed.connections.length + parsed.forgotten.length);
    if (!ok)
      throw new HostingCredentialError(
        `Your saved hosting connections are damaged, so they were left as they are. Remove ${HOSTING_CREDENTIALS_FILE} from the app’s data folder to start again.`
      );
    const kept = parsed as unknown as { connections: Stored[]; forgotten?: Forgotten[] };
    return { connections: kept.connections, forgotten: kept.forgotten ?? [] };
  };
  /** Apply what is pending to `all`, forgetting what no longer applies: whether anything changed. In the queue alone. */
  const settle = (all: CredentialFile): boolean => {
    let changed = false;
    for (const [id, p] of pending) {
      const at = all.connections.findIndex((c) => c.id === id);
      if (at < 0 || !sameAuth(all.connections[at]!.auth, p.from)) {
        pending.delete(id);
        continue;
      }
      if (p.to) all.connections[at] = { ...all.connections[at]!, auth: p.to };
      else retire(all, all.connections[at]!);
      changed = true;
    }
    return changed;
  };
  const save = async (all: CredentialFile) => {
    await writeCredentialFile(
      file(),
      JSON.stringify({
        connections: all.connections.map((c) => ({
          id: c.id,
          provider: c.provider,
          accountName: c.accountName,
          auth: plainAuth(c.auth),
          ...(c.grant !== undefined ? { grant: c.grant } : {}),
          ...(c.accounts !== undefined ? { accounts: c.accounts } : {}),
          ...(c.reach !== undefined ? { reach: c.reach } : {})
        })),
        ...(all.forgotten.length ? { forgotten: all.forgotten } : {})
      })
    );
    // Everything pending was applied to what was just written: nothing else can be made pending outside the queue.
    pending.clear();
  };
  const locked = <T>(f: () => Promise<T>): Promise<T> => {
    const run = writes.then(f);
    writes = run.catch(() => undefined);
    return run;
  };
  /** Read the file in the queue, with what is pending applied and written first when it can be. */
  const load = async (): Promise<{ all: CredentialFile; unsaved: boolean }> => {
    const all = await read();
    if (!settle(all)) return { all, unsaved: false };
    try {
      await save(all);
      return { all, unsaved: false };
    } catch {
      return { all, unsaved: true };
    }
  };
  /** Read, change and write the file in the queue; `f` says whether it changed anything. */
  const change = <T>(f: (all: CredentialFile) => { result: T; changed: boolean }): Promise<T> =>
    locked(async () => {
      const { all, unsaved } = await load();
      const { result, changed } = f(all);
      if (changed || unsaved) await save(all);
      return result;
    });
  /**
   * What a renewal given up on brings once it answers, kept in the queue (so no other write can clear it unwritten), as
   * the connection's pending sign-in: a rotation, or a removal when the host refused it.
   */
  const lateRenewal = (c: RenewableStored, late: Promise<HostingRenewal>) => {
    const doubt = { refreshToken: c.auth.refreshToken, since: now() };
    inDoubt.set(c.id, doubt);
    const settleLate = (to: RenewableAuth | null | undefined) => {
      const kept = locked(async () => {
        if (to !== undefined) pending.set(c.id, { from: c.auth, to });
        await load();
      });
      // The app quits only once a rotated sign-in is written; a renewal that brought nothing holds up no one.
      return (to === undefined ? kept : holdQuit(kept))
        .catch(() => undefined)
        .finally(() => inDoubt.get(c.id) === doubt && inDoubt.delete(c.id));
    };
    late.then(
      (r) => settleLate(renewedAuth(c, r) ?? undefined),
      (e) => {
        if (!(e instanceof HostingRenewalRefused)) unheard.add(c.id);
        return settleLate(e instanceof HostingRenewalRefused ? null : undefined);
      }
    );
  };

  /** Renew `c`'s access token, inside the queue, the file just read as `all`. */
  const renewIn = async (all: CredentialFile, c: RenewableStored): Promise<Flight> => {
    const label = HOSTING_PROVIDER_LABELS[c.provider];
    const transient: HostingFailure = {
      ok: false,
      code: 'failed',
      message: `${label} could not renew the app’s sign-in just now. Try again in a few minutes.`
    };
    if (!opts.renew) return transient;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let renewal: HostingRenewal;
    const renew = opts.renew;
    // Never called off here, not even at the timeout: a renewal cut off after the host rotated the refresh token would
    // lose it, so it is left to answer, and what it answers is kept (lateRenewal). The adapter bounds its own requests.
    const signal = new AbortController().signal;
    // An adapter that throws at once is answered as one that rejects.
    const asked = (async () => renew(c.provider, c.auth.refreshToken, signal))();
    try {
      // A renewal that does not answer in time holds no one up: it is a failure that keeps the connection, and what it
      // brings if it answers later is still kept, so a refresh token the host rotated meanwhile is not lost.
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          lateRenewal(c, asked);
          reject(new Error('timed out'));
        }, opts.renewTimeoutMs ?? HOSTING_RENEW_TIMEOUT_MS);
      });
      renewal = await Promise.race([asked, timeout]);
    } catch (e) {
      if (!(e instanceof HostingRenewalRefused)) return transient;
      // Refused outright: removed once, and never asked again with the same refresh token, even if the removal could not be saved.
      pending.set(c.id, { from: c.auth, to: null });
      retire(all, c);
      await save(all).catch(() => undefined);
      return { ok: false, code: 'auth-rejected', message: `${label} no longer accepts the app’s sign-in. Sign in to ${label} again.` };
    } finally {
      clearTimeout(timer);
    }
    const next = renewedAuth(c, renewal);
    if (!next) return transient;
    unheard.delete(c.id);
    // Kept whatever its lifetime, as the host may have rotated the refresh token; handed out only when it is good for
    // the shortest time any call needs (a token shorter than a caller's window is still the best the host gives).
    const tooShort = next.expiresAt - now() < HOSTING_ACCESS_MARGIN_MS;
    // Kept on disk before the new access token is used: a refresh token the host rotated is never only in memory once
    // anyone calls the host with it. Until it is written it stays pending, and the access token is not handed out.
    pending.set(c.id, { from: c.auth, to: next });
    all.connections = all.connections.map((x) => (x.id === c.id ? { ...x, auth: next } : x));
    try {
      await save(all);
    } catch {
      return { ok: false, code: 'failed', message: `The renewed sign-in to ${label} could not be saved. Try again.` };
    }
    if (tooShort)
      return { ok: false, code: 'failed', message: `${label} renewed the app’s sign-in for too short a time. Try again in a few minutes.` };
    return {
      ok: true,
      token: next.accessToken,
      expiresAt: next.expiresAt,
      method: 'oauth',
      renewed: true,
      provider: c.provider,
      ...(next.kind === 'cloudflare-oauth' ? { scopes: [...next.grantedScopes] } : {})
    };
  };
  const mark = (f: HostingFailure, provider: HostingProviderId): Flight => ({ ...f, provider });

  const accessNow = (id: string, provider: HostingProviderId | undefined, minValidMs: number) =>
    locked(async (): Promise<Flight> => {
      // Read again in the queue: another caller may have renewed, replaced or removed the connection meanwhile.
      const { all, unsaved } = await load();
      // A rotated refresh token or a removal that could not be saved before is written first, before anything else.
      if (unsaved) return { ok: false, code: 'failed', message: 'Your saved hosting connections could not be saved. Try again.' };
      const c = all.connections.find((x) => x.id === id);
      if (!c) return NOT_CONNECTED;
      // Another provider's connection is none of this caller's: never renewed, nor removed, for it.
      if (provider && c.provider !== provider) return { ...NOT_CONNECTED, provider: c.provider, mismatch: true };
      if (!renewable(c.auth) || c.auth.expiresAt - now() >= minValidMs)
        return {
          ok: true,
          token: tokenOf(c.auth),
          expiresAt: expiryOf(c.auth),
          method: methodOf(c.auth),
          provider: c.provider,
          ...(c.auth.kind === 'cloudflare-oauth' ? { scopes: [...c.auth.grantedScopes] } : {})
        };
      const doubt = inDoubt.get(id);
      if (doubt && doubt.refreshToken === c.auth.refreshToken && now() - doubt.since < HOSTING_IN_DOUBT_MS)
        return mark(
          {
            ok: false,
            code: 'failed',
            message: `${HOSTING_PROVIDER_LABELS[c.provider]} has not finished renewing the app’s sign-in. Try again in a few minutes.`
          },
          c.provider
        );
      const renewed = await renewIn(all, c as RenewableStored);
      return renewed.ok ? renewed : mark(renewed, c.provider);
    });

  return {
    list() {
      return locked(async () => (await load()).all.connections.map(info));
    },
    connect(provider, accountName, auth, o = {}) {
      // Checked before anything is read or written, so a refused connection leaves the saved ones as they were.
      if (!isHostingProvider(provider)) return Promise.reject(new HostingCredentialError('That is not a hosting provider.'));
      if (!opaqueOk(accountName)) return Promise.reject(new HostingCredentialError('The host named no account for that connection.'));
      if (!authOk(provider, auth))
        return Promise.reject(
          new HostingCredentialError('That is not an API token: a token is one line of letters, numbers and symbols, with no spaces.')
        );
      const kept = plainAuth(auth);
      const grant = kept.kind === 'netlify-oauth' && typeof o.grant === 'string' && GRANT_RE.test(o.grant) ? o.grant : undefined;
      const accounts = kept.kind === 'cloudflare-oauth' && Array.isArray(o.accounts) ? idsOf(o.accounts) : undefined;
      // Kept only whole: an account left out could make a forgotten connection look reached when it is not.
      const reached = Array.isArray(o.reach) ? idsOf(o.reach) : [];
      const reach = reached.length > 0 && reached.length === new Set(o.reach).size && reached.length <= MAX_ACCOUNTS ? reached : undefined;
      // Never more than the file takes back (storedOk): one entry it refuses to read would hide every saved connection.
      if (accounts && !idsOk(accounts, MAX_ACCOUNTS))
        return Promise.reject(
          new HostingCredentialError(
            `That sign-in reaches more than ${MAX_ACCOUNTS} Cloudflare accounts, so it was not kept. Connect with an API token for the accounts to publish to instead.`
          )
        );
      return change((all) => {
        // The same sign-in (its refresh token), or else the same token, is the same connection: two would rotate one grant.
        const ofProvider = all.connections.filter((c) => c.provider === provider);
        // The connection named to be replaced keeps its ID, so the projects bound to it publish with the new token (a
        // token replaced after the host refused the old one).
        // A token another connection already holds is that connection's: never the one named to be replaced as well.
        const held = o.replace !== undefined ? ofProvider.find((c) => c.id !== o.replace && tokenOf(c.auth) === tokenOf(kept)) : undefined;
        if (held)
          throw new HostingCredentialError(`That token is already connected, as ${held.accountName}. Paste a new token for this account.`);
        // The connection named to be replaced, gone meanwhile (a sign-in the host refused): never kept under a new ID instead.
        if (o.replace !== undefined && !ofProvider.some((c) => c.id === o.replace))
          throw new HostingCredentialError('That account is no longer connected. Connect the token as another account.');
        const replaced = o.replace !== undefined ? ofProvider.find((c) => c.id === o.replace) : undefined;
        if (replaced && kept.kind === 'cloudflare-oauth') {
          // A sign-in in place of another (#2637): only for exactly the accounts that one was kept for, so every project
          // bound to it still reaches its account, and never while a renewal of it may still rotate its refresh token.
          if (replaced.auth.kind !== 'cloudflare-oauth' || JSON.stringify(replaced.accounts ?? []) !== JSON.stringify(accounts ?? []))
            throw new HostingCredentialError(
              'That sign-in reaches other Cloudflare accounts than the one it would replace, so it was not kept.'
            );
          const doubt = inDoubt.get(replaced.id);
          if (doubt && doubt.refreshToken === replaced.auth.refreshToken && now() - doubt.since < HOSTING_IN_DOUBT_MS)
            throw new HostingCredentialError(
              'Cloudflare has not finished renewing the sign-in this one would replace. Try again in a few minutes.'
            );
        }
        const same =
          (renewable(kept) ? ofProvider.find((c) => renewable(c.auth) && c.auth.refreshToken === kept.refreshToken) : undefined) ??
          ofProvider.find((c) => tokenOf(c.auth) === tokenOf(kept)) ??
          (o.replace !== undefined ? ofProvider.find((c) => c.id === o.replace) : undefined) ??
          // A Netlify sign-in to the same grant (#2633): the same user, by their ID and never their name, which two
          // accounts can share, reaching the same teams. Its token never expires and has nothing to rotate, and signing in
          // again is how the author mends one Netlify refused, so the projects bound to it publish with the new token.
          (grant !== undefined ? ofProvider.find((c) => c.auth.kind === 'netlify-oauth' && c.grant === grant) : undefined);
        // A new connection that reaches every account one forgotten reached takes its ID back (#4428): the projects bound
        // to that one publish with this one, to the same account and site, without being asked to choose them again.
        // One that reached exactly the same accounts first, then the latest forgotten. Never an ID kept again meanwhile,
        // nor one whose renewal was given up on and may still answer: what it brings is that sign-in's, not this one's.
        const takeable = (f: Forgotten) =>
          f.provider === provider &&
          !all.connections.some((c) => c.id === f.id) &&
          !inDoubt.has(f.id) &&
          !!reach &&
          f.reach.every((id) => reach.includes(id));
        const back = same
          ? undefined
          : (all.forgotten.findLast((f) => takeable(f) && f.reach.length === reach!.length) ?? all.forgotten.findLast(takeable));
        const entry: Stored = {
          id: same?.id ?? back?.id ?? `hc_${randomBytes(12).toString('hex')}`,
          provider,
          accountName,
          auth: kept,
          ...(grant !== undefined ? { grant } : {}),
          ...(accounts !== undefined ? { accounts } : {}),
          ...(reach !== undefined ? { reach } : {})
        };
        all.connections = [...all.connections.filter((c) => c !== same), entry];
        all.forgotten = all.forgotten.filter((f) => f.id !== entry.id);
        // What the replaced connection held, when it was another grant than this one: for the caller to revoke.
        const superseded =
          same && renewable(same.auth) && renewable(kept) && same.auth.refreshToken !== kept.refreshToken
            ? plainAuth(same.auth)
            : undefined;
        return { result: { ...info(entry), ...(superseded ? { superseded } : {}) }, changed: true };
      });
    },
    async access(id, o = {}) {
      if (typeof id !== 'string' || !HOSTING_CONNECTION_ID_RE.test(id)) return NOT_CONNECTED;
      const min = o.minValidMs ?? HOSTING_ACCESS_MARGIN_MS;
      const mineOf = (f: Flight): HostingAccess => (o.provider && f.provider && f.provider !== o.provider ? NOT_CONNECTED : strip(f));
      // A renewal under way for the connection is shared: one request, whatever it brings, for everyone waiting on it.
      // One that was not a renewal and brought too short a token is followed by this caller's own, unless another
      // caller waiting on it started one first.
      const joined = new Set<Promise<Flight>>();
      for (let flight = flights.get(id); flight && !joined.has(flight); flight = flights.get(id)) {
        joined.add(flight);
        const shared = await flight;
        // A caller that named another provider learnt nothing of this connection: this caller asks for itself.
        if (!shared.ok && shared.mismatch) continue;
        if (!shared.ok || shared.renewed || shared.expiresAt - now() >= min) return mineOf(shared);
      }
      const mine = accessNow(id, o.provider, min);
      flights.set(id, mine);
      void mine.finally(() => flights.get(id) === mine && flights.delete(id)).catch(() => undefined);
      return mineOf(await mine);
    },
    forget(id) {
      return change((all) => {
        const gone = all.connections.find((c) => c.id === id) ?? null;
        if (gone) retire(all, gone);
        return { result: gone && plainAuth(gone.auth), changed: !!gone };
      });
    },
    renewalUnanswered(id) {
      return inDoubt.has(id) || unheard.has(id);
    },
    values() {
      return locked(async () => {
        const raw = await read();
        // What is kept, and what could not be written yet: a renewal's secrets are secrets before they are on disk.
        const pendingSecrets = [...pending.values()].flatMap((p) => (p.to ? secretsOf(p.to) : []));
        return [...new Set([...raw.connections.flatMap((c) => secretsOf(c.auth)), ...pendingSecrets])];
      });
    }
  };
}

type RenewableStored = Stored & { auth: RenewableAuth };
/** What an access is in the store: which provider's connection it came from, and whether it was renewed for it. */
type Flight =
  | (HostingFailure & { provider?: HostingProviderId; mismatch?: boolean })
  | {
      ok: true;
      token: string;
      expiresAt: number;
      method: HostingConnectionMethod;
      renewed?: boolean;
      provider: HostingProviderId;
      scopes?: string[];
    };
const NOT_CONNECTED: HostingFailure = { ok: false, code: 'not-connected', message: 'Connect to the host first.' };

/** `c`'s sign-in as `r` renews it, or null when `r` is not a renewal: a host that does not rotate the refresh token keeps it. */
function renewedAuth(c: RenewableStored, r: unknown): RenewableAuth | null {
  const v = r as Partial<HostingRenewal> | null;
  if (!v || !hostingTokenOk(v.accessToken) || (v.refreshToken !== undefined && !hostingTokenOk(v.refreshToken)) || !expiryOk(v.expiresAt))
    return null;
  if (c.auth.kind === 'vercel-oauth')
    return {
      kind: 'vercel-oauth',
      accessToken: v.accessToken,
      refreshToken: v.refreshToken ?? c.auth.refreshToken,
      expiresAt: v.expiresAt
    };
  // What the renewal says it allows, in place of what was kept (#2637); unsaid, the sign-in allows what it did.
  const grantedScopes = Array.isArray(v.grantedScopes) ? idsOf(v.grantedScopes) : [...c.auth.grantedScopes];
  return {
    kind: 'cloudflare-oauth',
    accessToken: v.accessToken,
    refreshToken: v.refreshToken ?? c.auth.refreshToken,
    expiresAt: v.expiresAt,
    grantedScopes
  };
}

/** What a caller is handed: the token, its expiry and a sign-in's scopes, never how it was come by. */
const strip = (a: Flight): HostingAccess =>
  a.ok
    ? { ok: true, token: a.token, expiresAt: a.expiresAt, method: a.method, ...(a.scopes ? { scopes: a.scopes } : {}) }
    : { ok: false, code: a.code, message: a.message };
