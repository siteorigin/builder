/**
 * The accounts at hosts the author connected (#2492, #5720): connecting with a token, signing in through the browser,
 * disconnecting, and what uses each connection.
 */
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { opaqueOk } from '../remote/binding';
import { HostingCredentialError, renewable, type HostingAuth, type HostingConnectionInfo } from '../hosting/credentials';
import { DEPLOY_STATE_FILE, publishesWith } from '../hosting/binding';
import { LoopbackError, startLoopback, type Loopback } from '../hosting/loopback';
import { grantOf, HostingError, signedInAdapter, type HostingProviderAdapter } from '../hosting/provider';
import {
  CLOUDFLARE_TOKEN_TEMPLATE_URL,
  CLOUDFLARE_CONNECTED_APPS_URL,
  NETLIFY_AUTHORIZED_APPS_URL,
  NETLIFY_SIGNIN_NOTICE,
  NETLIFY_TOKEN_URL,
  VERCEL_TOKENS_URL,
  HOSTING_CONNECTION_ID_RE,
  HOSTING_PROVIDER_LABELS,
  HOSTING_PROVIDERS,
  hostingTokenOk,
  isHostingProvider,
  type HostingSignInFeature,
  isHostingSignInFeature,
  namesInWords,
  type HostingCancelResult,
  type HostingConnection,
  type HostingConnectResult,
  type HostingFailure,
  type HostingProviderId,
  type HostingSignInResult,
  type HostingStatusResult
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { holdsSecretValue } from '@shared/sources';
import { loadSettings } from '../settings';
import { HostingAccess } from './hosting-access';

/** Connects the app to hosts, and disconnects it. */
export class HostingConnections extends HostingAccess {
  /** `provider` as the editor is told of it: each account connected to it, by the name the host gives it, and how. Never a secret. */
  private hostingConnection(provider: HostingProviderId, connections: readonly HostingConnectionInfo[]): HostingConnection {
    // A web server has no account to connect: each folder is signed in to with the credential kept for it (#2659).
    if (provider === 'web-server')
      return { provider, available: true, connected: true, accounts: [], capabilities: this.hostingCapabilities(provider) };
    const accounts = connections.filter((c) => c.provider === provider).map((c) => ({ id: c.id, name: c.accountName, method: c.method }));
    const adapter = this.hostingProviders[provider];
    // Netlify's sign-in has no scopes: the author is told it reaches their whole account before the browser opens (#2633).
    const notice = provider === 'netlify' ? { browserSignInNotice: NETLIFY_SIGNIN_NOTICE } : {};
    return {
      provider,
      available: !!adapter,
      connected: accounts.length > 0,
      accounts,
      capabilities: this.hostingCapabilities(provider),
      ...(adapter?.signIn ? { browserSignIn: true as const, ...notice } : {})
    };
  }

  /**
   * Every team ID a host named, sorted: what a Netlify sign-in's grant is a digest of (#2633). All of them, not only
   * those that can be shown, so the same grant gives the same digest whatever the teams are called.
   */
  private static teamIds(accounts: unknown): string[] {
    return (Array.isArray(accounts) ? accounts : [])
      .map((a) => (a as { id?: unknown } | null)?.id)
      .filter((id): id is string => typeof id === 'string')
      .sort();
  }

  /** Every hosting provider: whether the app can publish to it yet, and whether a token is saved for it. Never a token. */
  async hostingStatus(): Promise<HostingStatusResult> {
    try {
      const connections = await this.hostingCredentials.list();
      return { ok: true, connections: HOSTING_PROVIDERS.map((p) => this.hostingConnection(p, connections)) };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * Connect `provider` with the API token the author gave: checked with the provider first, and kept only once it
   * accepts it, as a connection for the account it is for, which becomes the provider's latest. Another token is another
   * account's connection, beside those already connected (#2653); the same token again keeps its connection, and one
   * given to `replace` a connection (its ID) takes its place, for the same account only, so the projects bound to it
   * publish with the new token. The only call a token is sent with, and none sends it back.
   */
  hostingConnect(provider: unknown, token: unknown, replace?: unknown): Promise<HostingConnectResult> {
    // The sign-in through the browser under way as the token was given: only it gives way to the token, once accepted.
    const pending = this.hostingSigningIn;
    return this.hostingOne(async (): Promise<HostingConnectResult> => {
      if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
      const adapter = this.hostingProviders[provider];
      if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
      const typed = typeof token === 'string' ? token.trim() : '';
      if (!hostingTokenOk(typed))
        return {
          ok: false,
          code: 'invalid',
          message: 'That is not an API token: a token is one line of letters, numbers and symbols, with no spaces.'
        };
      if (!HostingAccess.connectionIdOk(replace)) return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
      return this.hostingKeep(
        provider,
        adapter,
        { kind: 'token', token: typed },
        { ...(replace !== undefined ? { replace } : {}), beforeKeep: () => (this.hostingSignInSuperseded(provider, pending), true) }
      );
    });
  }

  /**
   * Check `auth` with `provider` and keep it as a connection for the account the host names, in the hosting queue: the
   * same for a pasted token and a sign-in through the browser. `beforeKeep`, when given, says at the last moment
   * whether to keep it after all (a sign-in called off while it was checked): false ends it `cancelled`. `replace`, when
   * given, is the connection it takes the place of, for the same account only (#2653): any other is kept beside those
   * connected, as another account's.
   */
  /*
   * `upgrade` (#2637): the connection a Cloudflare sign-in was asked to allow more on, which it takes the place of under
   * the same ID, for exactly the accounts that one reaches, and only once it allows everything `wanted` (what that one
   * allowed, and what `features` need): else that connection is kept as it was, and the author is told what to allow.
   */
  private async hostingKeep(
    provider: HostingProviderId,
    adapter: HostingProviderAdapter,
    auth: HostingAuth,
    o: {
      signal?: AbortSignal;
      beforeKeep?: () => boolean;
      replace?: string;
      upgrade?: string;
      wanted?: readonly string[];
      features?: readonly HostingSignInFeature[];
    } = {}
  ): Promise<HostingConnectResult> {
    const busy: HostingFailure = { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then connect again.' };
    if (this.hostingRun?.provider === provider) return busy;
    const token = auth.kind === 'token' ? auth.token : auth.accessToken;
    const own = renewable(auth) ? [auth.accessToken, auth.refreshToken] : [token];
    // Kept out of what the host's answer carries: this connection's secrets, and every one saved before them.
    let secrets = own;
    try {
      secrets = [...own, ...(await this.hostingCredentials.values())];
      // A sign-in with scopes is checked with its grant (#2637): the accounts it lists are all it needs to be kept.
      const grant =
        auth.kind === 'cloudflare-oauth' && adapter.grants ? grantOf(adapter.grants, o.upgrade ?? '', auth.grantedScopes) : undefined;
      // A sign-in's token the host refuses at once asks the author to sign in again, as it does later (signedInAdapter).
      const checked = await (auth.kind === 'token' ? adapter : signedInAdapter(adapter, grant)).verifyToken(token, o.signal);
      const accounts = this.shownAccounts(provider, checked.accounts, secrets);
      // A publish to this provider that began while the token was checked keeps the token it started with.
      if (this.hostingRun?.provider === provider) return busy;
      // The connection is for the account the host names: who the token belongs to, or else the first account it reaches.
      const user = this.shownUser(checked.user, secrets);
      const accountName = user.user ?? accounts[0]?.name;
      if (!accountName)
        return {
          ok: false,
          code: 'invalid',
          message:
            auth.kind === 'token'
              ? 'That token reaches no account at the host, so it was not kept.'
              : `The sign-in reaches no account at ${HOSTING_PROVIDER_LABELS[provider]}, so it was not kept.`
        };
      if (o.replace !== undefined) {
        // Only the account it was connected for: another account's token is connected beside it, never in its place.
        const old = (await this.hostingCredentials.list()).find((c) => c.id === o.replace && c.provider === provider);
        if (!old)
          return {
            ok: false,
            code: 'not-connected',
            message: 'That account is no longer connected. Connect the token as another account.'
          };
        if (old.accountName !== accountName)
          return {
            ok: false,
            code: 'invalid',
            message: `That token is for ${accountName}, not ${old.accountName}, so ${old.accountName}’s token was kept. Connect it as another account instead.`
          };
        // A browser sign-in is signed out (and revoked at the host) before another way takes its place, never dropped unrevoked.
        if (old.method === 'oauth')
          return {
            ok: false,
            code: 'invalid',
            message: `${old.accountName} was connected by signing in through the browser. Disconnect it, then connect the token.`
          };
      }
      // A Cloudflare sign-in (#2637) is kept with the accounts it reaches, by ID: what another sign-in in its place must reach.
      let replace = o.replace;
      let accountIds: string[] | undefined;
      if (auth.kind === 'cloudflare-oauth') {
        accountIds = [
          ...new Set(
            (Array.isArray(checked.accounts) ? checked.accounts : [])
              .map((a) => (a as { id?: unknown } | null)?.id)
              .filter((id): id is string => typeof id === 'string' && opaqueOk(id))
          )
        ].sort();
        const ids = JSON.stringify(accountIds);
        const signedIn = (await this.hostingCredentials.list()).filter((c) => c.provider === provider && c.method === 'oauth');
        const label = HOSTING_PROVIDER_LABELS[provider];
        if (o.upgrade !== undefined) {
          const old = signedIn.find((c) => c.id === o.upgrade);
          if (!old)
            return {
              ok: false,
              code: 'not-connected',
              message: `That ${label} account is no longer connected. Sign in to connect it again.`
            };
          // Never in place of another account's: the projects bound to it publish to sites there.
          if (JSON.stringify(old.accounts ?? []) !== ids)
            return {
              ok: false,
              code: 'invalid',
              message: `That sign-in reaches other ${label} accounts than ${old.accountName}, so the sign-in you had was kept. Sign in again, choosing the same account as before.`
            };
          // Declined again, or a permission it had turned off: the sign-in that works is kept, and the author told what to allow.
          const missing = (o.wanted ?? []).filter((id) => !auth.grantedScopes.includes(id));
          if (missing.length && grant) {
            const names = grant.names(missing);
            const feature = (o.features ?? []).find((f) => grant.lacking(f).length) ?? o.features?.[0] ?? 'pages';
            return HostingAccess.permissionFailure(
              { feature, permissions: names, connectionId: old.id },
              `${label} didn’t allow ${namesInWords(names)}, so the sign-in you had was kept. Sign in again and allow ${names.length > 1 ? 'them' : 'it'}.`
            );
          }
          replace = old.id;
        } else {
          // Signed in again to exactly the accounts a sign-in reaches already: in its place, once it allows all that one did.
          const same = signedIn.find(
            (c) => JSON.stringify(c.accounts ?? []) === ids && (c.grantedScopes ?? []).every((id) => auth.grantedScopes.includes(id))
          );
          if (same) replace = same.id;
        }
      }
      if (o.beforeKeep && !o.beforeKeep()) return { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
      // What a Netlify sign-in grants (#2633): the user, as Netlify identifies them for good, and the teams the token
      // reaches (one SSO team per token). Signing in again to the same grant replaces it; another grant of the same
      // user's (another SSO team) is another connection. Kept as a digest, never the IDs themselves.
      const netlifyGrant =
        auth.kind === 'netlify-oauth' && opaqueOk(checked.userId) && !holdsSecretValue(checked.userId, secrets)
          ? {
              grant: createHash('sha256')
                .update(JSON.stringify([checked.userId, HostingConnections.teamIds(checked.accounts)]))
                .digest('hex')
            }
          : {};
      // Every account it reaches is kept with it (#4428): connected again after a disconnect, it takes back the ID the
      // projects bound to it name, and they publish to their account and site without asking.
      const kept = await this.hostingCredentials.connect(provider, accountName, auth, {
        ...(replace !== undefined ? { replace } : {}),
        ...netlifyGrant,
        ...(accountIds ? { accounts: accountIds } : {}),
        // Only whole: one account left out could make a forgotten connection look reached when it is not.
        ...(accounts.length && Array.isArray(checked.accounts) && accounts.length === checked.accounts.length
          ? { reach: accounts.map((a) => a.id) }
          : {})
      });
      // The sign-in it took the place of is ended at the host (#2637), once this one is kept: never waited on, nor said.
      if (kept.superseded) void this.hostingRevoke(provider, kept.superseded);
      return {
        ok: true,
        connection: this.hostingConnection(provider, await this.hostingCredentials.list()),
        connectionId: kept.id,
        accounts,
        ...user
      };
    } catch (e) {
      if (o.signal?.aborted) return { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
      if (e instanceof HostingCredentialError) return { ok: false, code: 'invalid', message: redactSecrets(e.message, secrets) };
      return this.hostingFailed(e, secrets);
    }
  }

  /**
   * Sign in to `provider` through the system browser (#2632): a loopback listener on the first free registered port,
   * the host's sign-in page opened with it as the redirect, and the code the browser brings back traded for the
   * sign-in, which is checked and kept as a pasted token is (hostingKeep). One at a time. It ends when the browser
   * comes back, it is called off (hostingSignInCancel, or the app quitting), or no answer came in time, and leaves
   * nothing listening either way. Where it cannot be done (switched off, every port taken) the result carries the
   * host's page for making a token to paste instead. Never a secret in what it returns.
   *
   * `request` (#2637), for a host whose sign-in has scopes: the features to allow (the host's scopes for them are the
   * main process's to choose), and an existing sign-in's connection to allow them on, which the new sign-in replaces.
   * A sign-in that is not kept is ended at the host.
   */
  async hostingSignIn(provider: unknown, request?: unknown): Promise<HostingSignInResult> {
    if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
    const adapter = this.hostingProviders[provider];
    if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
    const asked = HostingConnections.signInAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That is not a sign-in the app can ask for.' };
    const label = HOSTING_PROVIDER_LABELS[provider];
    const fallbackUrl =
      provider === 'cloudflare'
        ? CLOUDFLARE_TOKEN_TEMPLATE_URL
        : provider === 'netlify'
          ? NETLIFY_TOKEN_URL
          : provider === 'vercel'
            ? VERCEL_TOKENS_URL
            : undefined;
    const fallback = (message: string): HostingSignInResult => ({
      ok: false,
      code: 'unavailable',
      message,
      ...(fallbackUrl ? { fallbackUrl } : {})
    });
    const signIn = adapter.signIn;
    if (!signIn) return fallback(`Signing in to ${label} through the browser isn’t available yet. Connect with an API token instead.`);
    if (this.hostingSigningIn)
      return { ok: false, code: 'busy', message: 'A sign-in is already waiting for the browser. Finish or cancel it first.' };
    if (this.hostingRun?.provider === provider)
      return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then connect again.' };
    // Taken before anything is awaited: two sign-ins (two upgrades of one connection, say) never overlap.
    const attempt = { provider, abort: new AbortController(), saving: false };
    this.hostingSigningIn = attempt;
    const signal = attempt.abort.signal;
    const cancelled: HostingFailure = { ok: false, code: 'cancelled', message: 'The sign-in was called off.' };
    let loopback: Loopback | null = null;
    // Whether the browser was sent to the host's page: a failure before that offers the host's other way of connecting.
    let sent = false;
    try {
      // What to ask the host for (#2637): what the features need, and on an upgrade what the sign-in allows already, so
      // allowing more never takes away what it had.
      const grants = adapter.grants;
      let scopes: string[] = [];
      let upgrade: string | undefined;
      if (grants) {
        let held: readonly string[] = [];
        if (asked.connectionId !== undefined) {
          let connections: HostingConnectionInfo[];
          try {
            connections = await this.hostingCredentials.list();
          } catch (e) {
            return { ok: false, code: 'failed', message: (e as Error).message };
          }
          if (signal.aborted) return cancelled;
          const old = connections.find((c) => c.id === asked.connectionId && c.provider === provider);
          if (!old)
            return {
              ok: false,
              code: 'not-connected',
              message: `That ${label} account is no longer connected. Sign in to connect it again.`
            };
          if (old.method !== 'oauth')
            return {
              ok: false,
              code: 'invalid',
              message: `${old.accountName} is connected with an API token. Edit the token in ${label} to give it the permission, then try again.`
            };
          held = (old.grantedScopes ?? []).filter((id) => grants.known.has(id) && !grants.base.includes(id));
          upgrade = old.id;
        }
        scopes = [...new Set([...held, ...grants.scopesFor(asked.features)])];
      }
      try {
        loopback = await startLoopback({
          ports: signIn.ports,
          path: signIn.callbackPath,
          hostLabel: label,
          timeoutMs: this.hostingSignInTimeoutMs,
          signal
        });
      } catch (e) {
        if (e instanceof LoopbackError && e.reason === 'ports-busy')
          return fallback(`Other programs are using every port the ${label} sign-in can come back to. Connect with an API token instead.`);
        throw e;
      }
      // Begun while the listener waits: should it end first (called off, timed out), so does the sign-in, and the
      // browser is never sent to a redirect no one is listening on. No callback is taken before its state is set.
      const listener = loopback;
      const begun = await Promise.race([
        signIn.begin(listener.redirectUri, signal, grants ? { scopes } : undefined),
        listener.code.then(() => new Promise<never>(() => undefined))
      ]);
      listener.expectState(begun.state);
      if (signal.aborted) return cancelled;
      // The browser may fail to open, or never say: the listener's own timeout still ends the sign-in.
      const opened = this.hostingOpenBrowser(begun.url).then(
        () => {
          sent = true;
          return new Promise<never>(() => undefined);
        },
        () =>
          Promise.reject(
            new HostingError('failed', `The browser could not be opened to sign in to ${label}. Connect with an API token instead.`)
          )
      );
      const code = await Promise.race([loopback.code, opened]);
      // The browser came back from the host: whatever happens next, it was sent there.
      sent = true;
      loopback.close();
      const auth = await begun.finish(code, signal);
      let kept: Promise<HostingConnectResult> = Promise.resolve(cancelled);
      let result: HostingSignInResult = cancelled;
      try {
        if (signal.aborted) return cancelled;
        // Checked and kept in the hosting queue, as a pasted token is: called off up to the moment it is kept, even while
        // it waits its turn behind another connection (which then finds it called off, and keeps nothing).
        const whenCancelled = new Promise<HostingFailure>((resolve) =>
          signal.addEventListener('abort', () => resolve(cancelled), { once: true })
        );
        kept = this.hostingOne(() =>
          signal.aborted
            ? Promise.resolve(cancelled)
            : this.hostingKeep(provider, adapter, auth, {
                signal,
                beforeKeep: () => {
                  if (signal.aborted) return false;
                  attempt.saving = true;
                  return true;
                },
                ...(upgrade !== undefined ? { upgrade, wanted: scopes } : {}),
                features: asked.features
              })
        );
        result = await Promise.race([kept, whenCancelled]);
        return result;
      } finally {
        // A sign-in that was not kept is ended at the host (#2637), once nothing can keep it any more: never waited on.
        if (!result.ok && renewable(auth)) void this.hostingDiscard(provider, auth, kept, () => attempt.saving);
      }
    } catch (e) {
      if (signal.aborted || (e instanceof LoopbackError && e.reason === 'cancelled')) return cancelled;
      if (e instanceof LoopbackError) return { ok: false, code: e.reason === 'denied' ? 'auth-rejected' : 'failed', message: e.message };
      const failed = this.hostingFailed(e, []);
      // Ended before the browser went anywhere (a sign-in service unreachable or refusing, the browser not opening).
      return !sent && fallbackUrl ? { ...failed, fallbackUrl } : failed;
    } finally {
      loopback?.close();
      // Ended either way: anything the provider still has under way for it (its setup, a request) is called off too.
      // Nothing is: a sign-in being kept has been kept by now, or was called off before it could be.
      if (!attempt.saving) attempt.abort.abort();
      if (this.hostingSigningIn === attempt) this.hostingSigningIn = null;
    }
  }

  /** What a sign-in through the browser was asked for (#2637): the features, each once, and a connection to upgrade; null when it is not one. */
  private static signInAsked(request: unknown): { features: HostingSignInFeature[]; connectionId?: string } | null {
    if (request === undefined || request === null) return { features: [] };
    if (typeof request !== 'object' || Array.isArray(request)) return null;
    const r = request as Record<string, unknown>;
    if (Object.keys(r).some((k) => k !== 'features' && k !== 'connectionId')) return null;
    if (r.features !== undefined && (!Array.isArray(r.features) || r.features.length > 8 || !r.features.every(isHostingSignInFeature)))
      return null;
    if (r.connectionId !== undefined && (typeof r.connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(r.connectionId))) return null;
    const features = [...new Set((r.features as HostingSignInFeature[] | undefined) ?? [])];
    return { features, ...(r.connectionId !== undefined ? { connectionId: r.connectionId as string } : {}) };
  }

  /**
   * End a sign-in through the browser that was not kept (#2637), once `kept` has settled and the credential file holds
   * none of it: one kept after all is never revoked, and one that can't be told is left.
   */
  private async hostingDiscard(
    provider: HostingProviderId,
    auth: HostingAuth,
    kept: Promise<unknown>,
    saved: () => boolean
  ): Promise<void> {
    await kept.catch(() => undefined);
    if (!renewable(auth)) return;
    // Never written (refused, called off or failed before it was saved): nothing holds it, whatever the file says now.
    if (saved()) {
      const held = await this.hostingCredentials.values().catch(() => null);
      if (!held || held.includes(auth.refreshToken) || held.includes(auth.accessToken)) return;
    }
    await this.hostingRevoke(provider, auth);
  }

  /**
   * Call off a sign-in through the browser to `provider` not yet being kept, as another change to its connections is
   * made (a token accepted, a sign-out), when it was the one under way as the change was asked for (`pending`): the
   * latest thing the author did wins, and a sign-in finishing later never brings back a connection they just removed.
   * In the hosting queue, so one being kept is kept first.
   */
  private hostingSignInSuperseded(
    provider: HostingProviderId,
    pending: { provider: HostingProviderId; abort: AbortController; saving: boolean } | null
  ) {
    // Only the one under way when the change was asked for: one started since is newer than the change.
    const attempt = this.hostingSigningIn;
    if (attempt && attempt === pending && attempt.provider === provider && !attempt.saving) attempt.abort.abort();
  }

  /** Call off the sign-in through the browser under way, unless it is already being kept. */
  async hostingSignInCancel(): Promise<HostingCancelResult> {
    const attempt = this.hostingSigningIn;
    if (!attempt) return 'not-found';
    if (attempt.saving) return 'too-late';
    attempt.abort.abort();
    return 'requested';
  }

  /**
   * Forget the connection `connectionId` names at `provider` (left out: its only one), leaving its other accounts'
   * connections as they are (#2653). Each project keeps the site it publishes to, and the connection it names, for when
   * it is connected again; one bound to another account publishes as before. A sign-in is forgotten here first, then
   * revoked at the host: one the host could not revoke, or did not in time, is still forgotten, and the result's
   * `warning` says so. A Netlify or Cloudflare sign-in has a `warning` and `revokeUrl` either way, for what is left there.
   */
  hostingDisconnect(provider: unknown, connectionId?: unknown): Promise<HostingConnectResult> {
    const pending = this.hostingSigningIn;
    return this.hostingOne(async (): Promise<HostingConnectResult> => {
      if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
      if (!HostingAccess.connectionIdOk(connectionId))
        return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
      if (this.hostingRun?.provider === provider)
        return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then disconnect.' };
      this.hostingSignInSuperseded(provider, pending);
      let forgotten: HostingAuth | null = null;
      let gone: string | undefined;
      let unanswered = false;
      try {
        const connections = (await this.hostingCredentials.list()).filter((c) => c.provider === provider);
        // None named, with several accounts connected: which one is never guessed (#2653).
        if (connectionId === undefined && connections.length > 1)
          return { ok: false, code: 'invalid', message: `Choose which ${HOSTING_PROVIDER_LABELS[provider]} account to disconnect.` };
        // Only this provider's: an ID of another's forgets nothing.
        gone = connectionId === undefined ? connections[0]?.id : connections.find((c) => c.id === connectionId)?.id;
        if (gone) forgotten = await this.hostingCredentials.forget(gone);
        // Read once forgotten: a renewal the forget waited behind is known to be unanswered only then.
        if (gone) unanswered = this.hostingCredentials.renewalUnanswered(gone);
      } catch (e) {
        return { ok: false, code: 'failed', message: (e as Error).message };
      }
      // A Netlify sign-in can't be revoked by the app (Netlify has no endpoint for it, #2633): forgotten here, and the
      // author is sent to their authorized applications in Netlify to end it there.
      const netlifySignIn = forgotten?.kind === 'netlify-oauth';
      const revoked = !forgotten || forgotten.kind === 'token' || (!netlifySignIn && (await this.hostingRevoke(provider, forgotten)));
      let connections: HostingConnectionInfo[] = [];
      try {
        connections = await this.hostingCredentials.list();
      } catch {
        // Forgotten all the same: the connection is said as it would be read next.
      }
      const connection = this.hostingConnection(provider, connections);
      const forgottenId = gone ? { connectionId: gone } : {};
      if (netlifySignIn)
        return {
          ok: true,
          connection,
          ...forgottenId,
          accounts: [],
          warning:
            'Signed out of Netlify here, but the access is still live at Netlify, which doesn’t let an app end its own. To end it, remove SiteOrigin Studio from your authorized applications in Netlify.',
          revokeUrl: NETLIFY_AUTHORIZED_APPS_URL
        };
      // Cloudflare ends a revoked sign-in's access, but can go on listing the app among the author's Connected
      // Applications, which an app has no way to take itself off (#4427): said, with where to remove it.
      if (forgotten?.kind === 'cloudflare-oauth')
        return {
          ok: true,
          connection,
          ...forgottenId,
          accounts: [],
          // With a renewal unanswered, the token revoked may be one Cloudflare has already replaced.
          warning:
            revoked && !unanswered
              ? 'Signed out of Cloudflare, and the sign-in’s access has ended. Cloudflare may still list SiteOrigin Studio under Connected Applications: to remove it, revoke it there.'
              : 'Signed out of Cloudflare here, but Cloudflare could not confirm the sign-in was revoked. Revoke SiteOrigin Studio under Connected Applications in Cloudflare.',
          revokeUrl: CLOUDFLARE_CONNECTED_APPS_URL
        };
      return {
        ok: true,
        connection,
        ...forgottenId,
        accounts: [],
        ...(revoked
          ? {}
          : {
              warning: `Signed out of ${HOSTING_PROVIDER_LABELS[provider]} here, but ${HOSTING_PROVIDER_LABELS[provider]} could not confirm the sign-in was revoked. Revoke the app’s access in your ${HOSTING_PROVIDER_LABELS[provider]} account settings.`
            })
      };
    });
  }

  /**
   * The recent projects that publish, either way, with the connection `connectionId` names at `provider` (#3080), by
   * name, for Disconnect to name before it forgets the connection. Only what the recent projects list knows: a project
   * not opened lately is not looked for. Never a token, and never more than their names.
   */
  async hostingConnectionUsers(provider: unknown, connectionId: unknown): Promise<string[]> {
    if (!isHostingProvider(provider) || typeof connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(connectionId)) return [];
    const recents = await loadSettings().then(
      (s) => s.recents,
      () => []
    );
    // Each folder resolved without blocking the main process (a recent project may be on a share that stopped
    // answering), as deployOwner resolves the open project's.
    const found = await Promise.all(
      recents.map(async (r) => {
        if (typeof r.dir !== 'string' || typeof r.name !== 'string' || !r.name) return false;
        const dir = await fs.realpath(r.dir).catch(() => null);
        // Only a folder that answers, with its deployment file in it and not a link elsewhere (a link to a share that
        // stopped answering would be followed), is read further: that read checks the path synchronously.
        const local = async (path: string, dirOk: boolean) =>
          fs.lstat(path).then(
            (st) => (dirOk ? st.isDirectory() : st.isFile()),
            () => false
          );
        if (!dir || !(await local(join(dir, dirname(DEPLOY_STATE_FILE)), true)) || !(await local(join(dir, DEPLOY_STATE_FILE), false)))
          return false;
        return publishesWith(dir, provider, connectionId, typeof r.projectId === 'string' ? r.projectId : undefined);
      })
    );
    // In the recent list's order, each name once.
    return [...new Set(recents.filter((_, i) => found[i]).map((r) => r.name))];
  }

  /** Ask `provider` to revoke the sign-in `auth`, waiting no longer than hostingRevokeTimeoutMs: whether it did. */
  private async hostingRevoke(provider: HostingProviderId, auth: HostingAuth): Promise<boolean> {
    const revoke = this.hostingProviders[provider]?.revoke;
    if (!revoke) return false;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<false>((resolve) => {
        timer = setTimeout(() => {
          abort.abort();
          resolve(false);
        }, this.hostingRevokeTimeoutMs);
      });
      return await Promise.race([revoke.call(this.hostingProviders[provider], auth, abort.signal).then(() => true), timeout]);
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
