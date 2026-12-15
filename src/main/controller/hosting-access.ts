/**
 * Reaching a connected host (#2492, #5720): the adapter and token a call to it goes with, what the app can do there,
 * and what the host answers, shown with no secret in it and nothing taken on trust.
 */
import { opaqueOk } from '../remote/binding';
import { publicHttpsUrl } from '../hosting/binding';
import {
  grantOf,
  HostingError,
  HostingPermissionRequired,
  signedInAdapter,
  UnconfirmedAddressError,
  type EnvTarget,
  type HostingProviderAdapter,
  type HostingProviders
} from '../hosting/provider';
import { siteAddress } from '../hosting/publish';
import { WEB_SERVER_CAPABILITIES } from '../hosting/web-server-host';
import {
  HOSTING_PREVIEW_KINDS,
  HOSTING_KIND_MODES,
  HOSTING_PROVIDER_KINDS,
  HOSTING_PUBLISH_MODES,
  isHostingTargetKind,
  type HostingCapabilities,
  type HostingTargetKind,
  HOSTING_CONNECTION_ID_RE,
  HOSTING_PROVIDER_LABELS,
  isHostingProvider,
  type HostingAccount,
  type HostingBinding,
  type HostingPermissionNeed,
  type HostingSignInFeature,
  HOSTING_SIGNIN_FEATURE_DOING,
  isHostingSignInFeature,
  namesInWords,
  type HostingLiveDeployment,
  type HostingLiveFailure,
  type HostingFailure,
  type HostingProviderId,
  type HostingSite
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { holdsSecretValue } from '@shared/sources';
import { HostingState } from './hosting-state';

/**
 * How long a sign-in's access token must still be good for when a publish starts its upload: the upload itself, the
 * host's polling until the deployment is live, and the cleanup after it. One that would expire sooner is renewed first.
 */
export const HOSTING_UPLOAD_WINDOW_MS = 30 * 60_000;

/** The longest a host is given to say where a target is served (#2640). */
const ADDRESS_MS = 20_000;

/** What an adapter has to have for a target to take the author's own domains (hosting/provider.ts). */
const DOMAIN_METHODS = ['addDomain', 'listDomains', 'getDomain', 'removeDomain'] as const;

/** Signs a call in to a host, and reads what it answers. */
export class HostingAccess extends HostingState {
  /** What went wrong at a provider, said without any of `secrets`. */
  hostingFailed(e: unknown, secrets: readonly string[]): HostingFailure {
    if (e instanceof HostingPermissionRequired) return HostingAccess.permissionFailure(e.need, redactSecrets(e.message, secrets));
    if (e instanceof HostingError) return { ok: false, code: e.code, message: redactSecrets(e.message, secrets) };
    return {
      ok: false,
      code: 'failed',
      message: redactSecrets(`The host could not be reached: ${e instanceof Error ? e.message : String(e)}`, secrets)
    };
  }

  /**
   * A sign-in that does not allow what was asked (#2637), as the editor is told it: what to sign in again and allow, on
   * which connection. One that names no connection the editor could sign in again to is told as a refusal.
   */
  static permissionFailure(need: HostingPermissionNeed, message: string): HostingFailure {
    const ok =
      isHostingSignInFeature(need.feature) &&
      HOSTING_CONNECTION_ID_RE.test(need.connectionId) &&
      Array.isArray(need.permissions) &&
      need.permissions.length > 0 &&
      need.permissions.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 80);
    return ok
      ? {
          ok: false,
          code: 'permission-required',
          message,
          permission: { feature: need.feature, permissions: [...need.permissions], connectionId: need.connectionId }
        }
      : { ok: false, code: 'auth-rejected', message };
  }

  /** That `provider`'s sign-in does not allow `feature`, lacking `permissions` (#2637), in the app's words. */
  private static permissionMessage(provider: HostingProviderId, feature: HostingSignInFeature, permissions: readonly string[]): string {
    return `The ${HOSTING_PROVIDER_LABELS[provider]} sign-in doesn’t allow SiteOrigin Studio to ${HOSTING_SIGNIN_FEATURE_DOING[feature]}. Sign in again and allow ${namesInWords(permissions)}.`;
  }

  /** What publishing to a kind of target asks of a sign-in with scopes (#2637): nothing, for a kind no feature names. */
  static kindFeature(kind: HostingTargetKind): HostingSignInFeature | undefined {
    return kind === 'pages' ? 'pages' : kind === 'worker' ? 'workers' : undefined;
  }

  /** Whether `v` is a connection ID as a call may name one: left out, or one the credential file could hold. */
  protected static connectionIdOk(v: unknown): v is string | undefined {
    return v === undefined || (typeof v === 'string' && HOSTING_CONNECTION_ID_RE.test(v));
  }

  /**
   * What the app can publish to at `provider`, by kind of target: what its adapter claims, less what the provider's
   * targets cannot take (a full site in a Pages project), a full site its adapter has no deployServer for or the app no
   * builder for yet, variables it has no listEnv, setEnv and removeEnv for, and domains it has not all four domain methods for
   * (#2644). Variables are a full site's alone; domains are any target's.
   */
  hostingCapabilities(provider: HostingProviderId): HostingCapabilities {
    // A web server's adapter is made for each publish (webServerHostFor): a full site's Node.js app only once the app has a builder for one.
    if (provider === 'web-server') {
      const { app: nodeApp, ...targets } = WEB_SERVER_CAPABILITIES.targets;
      return { targets: { ...targets, ...(nodeApp && this.hostingServerBuilder ? { app: nodeApp } : {}) } };
    }
    const adapter = this.hostingProviders[provider];
    const targets: HostingCapabilities['targets'] = {};
    const claimed = adapter?.capabilities?.targets;
    if (!adapter || !claimed || typeof claimed !== 'object') return { targets };
    for (const kind of HOSTING_PROVIDER_KINDS[provider]) {
      const c = claimed[kind];
      if (!c || !Array.isArray(c.modes)) continue;
      const modes = HOSTING_PUBLISH_MODES.filter(
        (m) =>
          c.modes.includes(m) &&
          HOSTING_KIND_MODES[kind].includes(m) &&
          (m === 'static' || (typeof adapter.deployServer === 'function' && !!this.hostingServerBuilder))
      );
      if (!modes.length) continue;
      targets[kind] = {
        modes,
        env:
          modes.includes('full') &&
          c.env === true &&
          typeof adapter.listEnv === 'function' &&
          typeof adapter.setEnv === 'function' &&
          typeof adapter.removeEnv === 'function',
        domains: c.domains === true && DOMAIN_METHODS.every((m) => typeof adapter[m] === 'function'),
        // Rollback (#3880): only where the adapter both lists a target's deployments and can put one back live.
        ...(c.rollback === true && typeof adapter.listDeployments === 'function' && typeof adapter.rollbackDeployment === 'function'
          ? { rollback: true as const }
          : {}),
        // A static site's preview (#3882): only where the adapter can remove one again.
        ...(c.previews === true &&
        modes.includes('static') &&
        HOSTING_PREVIEW_KINDS[provider].includes(kind) &&
        typeof adapter.discardPreview === 'function'
          ? { previews: true as const }
          : {})
      };
    }
    return { targets };
  }

  /**
   * A provider's accounts as the editor is sent them: only those it can show, never with a secret in them, and with
   * the kinds of target the token may not use there (#2530), only kinds the provider has.
   */
  protected shownAccounts(provider: HostingProviderId, accounts: unknown, secrets: readonly string[]): HostingAccount[] {
    const clean = (v: unknown) => opaqueOk(v) && !holdsSecretValue(v, secrets);
    return (Array.isArray(accounts) ? accounts : [])
      .filter((a): a is HostingAccount => !!a && clean(a.id) && clean(a.name))
      .map((a) => {
        const denied = HOSTING_PROVIDER_KINDS[provider].filter((k) => Array.isArray(a.denied) && a.denied.includes(k));
        const sub =
          provider === 'cloudflare' && typeof a.workersSubdomain === 'string' && clean(a.workersSubdomain) ? a.workersSubdomain : null;
        return { id: a.id, name: a.name, ...(denied.length ? { denied } : {}), ...(sub ? { workersSubdomain: sub } : {}) };
      });
  }

  /** Who a token belongs to as the editor is sent it: nothing when the provider's adapter does not say, or it holds a secret. */
  protected shownUser(user: unknown, secrets: readonly string[]): { user?: string } {
    return opaqueOk(user) && !holdsSecretValue(user, secrets) ? { user } : {};
  }

  /** A site as the editor is sent it: of a kind `provider` has, and never with a secret in it. */
  protected shownSite(provider: HostingProviderId, site: unknown, secrets: readonly string[]): HostingSite | null {
    const clean = (v: unknown) => opaqueOk(v) && !holdsSecretValue(v, secrets);
    const v = site as HostingSite;
    if (
      !v ||
      !clean(v.id) ||
      !clean(v.name) ||
      !clean(v.accountId) ||
      !isHostingTargetKind(v.kind) ||
      !HOSTING_PROVIDER_KINDS[provider].includes(v.kind)
    )
      return null;
    return { id: v.id, name: v.name, accountId: v.accountId, kind: v.kind, url: publicHttpsUrl(v.url) && clean(v.url) ? v.url : null };
  }

  /** Everything a binding names that is kept or shown, for a search for the user's tokens in it. */
  protected static bindingText(b: HostingBinding): string {
    const smoke = b.receipt?.smoke?.checks.flatMap((c) => [c.path ?? '', c.answer ?? '']) ?? [];
    return [
      b.accountId,
      b.accountName ?? '',
      b.siteId,
      b.siteName,
      b.replaces ?? '',
      b.preview?.url ?? '',
      b.preview?.deployId ?? '',
      b.receipt?.url ?? '',
      b.receipt?.deployId ?? '',
      b.receipt?.envDeployId ?? '',
      ...smoke,
      ...(b.server ? [b.server.host, b.server.username, b.server.folder, b.server.publicUrl] : []),
      ...(b.app ? [b.app.root, b.app.startupFile] : []),
      ...Object.values(b.replacedDns ?? {}).flatMap((e) => e.records.map((r) => r.content))
    ].join('\n');
  }

  /** A target's key among those made from this app. */
  protected static targetKey(t: { provider: HostingProviderId; accountId: string; kind: HostingTargetKind; siteId: string }): string {
    return JSON.stringify([t.provider, t.accountId, t.kind, t.siteId]);
  }

  /**
   * What `target` serves now, as its host says (#2656), with only what is safe to keep and show: a deployment name with
   * none of `secrets` in it, a time, and a public HTTPS address (without a query or fragment). A failure when the host
   * could not say: nothing is published, or chosen, over a deployment that could not be seen.
   */
  protected async hostingLive(
    adapter: HostingProviderAdapter,
    token: string,
    target: EnvTarget,
    secrets: readonly string[],
    signal?: AbortSignal
  ): Promise<{ ok: true; live: HostingLiveDeployment | null } | HostingFailure> {
    const unread: HostingFailure = {
      ok: false,
      code: 'failed',
      message: 'The host did not say what the site serves now, so nothing was changed. Try again.'
    };
    if (typeof adapter.liveDeployment !== 'function') return unread;
    let got: HostingLiveDeployment | null;
    try {
      got = await adapter.liveDeployment(token, target, signal);
    } catch (e) {
      const failed = this.hostingFailed(e, secrets);
      return failed.code === 'failed' && !(e instanceof HostingError) ? unread : failed;
    }
    const live = HostingAccess.shownLive(got, secrets);
    return live === undefined ? unread : { ok: true, live };
  }

  /** A time a host said, as the editor is sent it (ISO 8601), or null when it is none. */
  protected static shownTime(v: unknown): string | null {
    return typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null;
  }

  /** An address a host said, as the editor is sent it: a public HTTPS one, without its query or fragment; else null. */
  protected static shownUrl(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    try {
      const u = new URL(v);
      u.search = '';
      u.hash = '';
      return publicHttpsUrl(u.href) ? u.href : null;
    } catch {
      return null;
    }
  }

  /** What an adapter said a target serves, as the editor is sent it: undefined when it can't be read, or holds a secret. */
  protected static shownLive(got: unknown, secrets: readonly string[]): HostingLiveDeployment | null | undefined {
    if (got === null) return null;
    if (!got || typeof got !== 'object' || !opaqueOk((got as HostingLiveDeployment).deployId)) return undefined;
    const g = got as HostingLiveDeployment;
    const url = HostingAccess.shownUrl(g.url);
    if (holdsSecretValue(`${g.deployId}\n${url ?? ''}`, secrets)) return undefined;
    return { deployId: g.deployId, deployedAt: HostingAccess.shownTime(g.deployedAt), url };
  }

  /** The author asked about a target serving a deployment this project did not put there (#2656), in the app's words. */
  protected static liveAsked(code: HostingLiveFailure['code'], siteName: string, live: HostingLiveDeployment): HostingLiveFailure {
    const where = live.url ? ` at ${live.url}` : '';
    const when = live.deployedAt ? `, last deployed ${live.deployedAt.slice(0, 10)} at ${live.deployedAt.slice(11, 16)} UTC` : '';
    const message =
      code === 'live-elsewhere'
        ? `${siteName} already has a live site${where}${when}, which wasn’t published from this project. Publishing from here will replace it.`
        : `${siteName} has changed at the host since this project last published it: it now serves a version${where}${when} that wasn’t published from here, from another publish or a rollback at the host. Publishing will replace it.`;
    return { ok: false, code, message, siteName, live };
  }

  /**
   * The adapter, and a token good for `minValidMs` more (renewed first when it would expire sooner), of the connection
   * `connectionId` names at `provider`, or with none named, the provider's latest; or why there is none.
   */
  async hostingAccess(
    provider: unknown,
    opts: { connectionId?: string; minValidMs?: number; chosen?: boolean; need?: HostingSignInFeature } = {}
  ): Promise<
    | {
        adapter: NonNullable<HostingProviders[HostingProviderId]>;
        token: string;
        connectionId: string;
        secrets: string[];
        lacks(feature: HostingSignInFeature): HostingFailure | null;
      }
    | HostingFailure
  > {
    if (!isHostingProvider(provider)) return { ok: false, code: 'invalid', message: 'That is not a hosting provider.' };
    const adapter = this.hostingProviders[provider];
    if (!adapter) return { ok: false, code: 'unavailable', message: 'Publishing to that host is not available yet.' };
    try {
      const mine = opts.connectionId === undefined ? (await this.hostingCredentials.list()).filter((c) => c.provider === provider) : [];
      // None named, with several accounts connected: which one is never guessed (#2653).
      if (mine.length > 1)
        return { ok: false, code: 'invalid', message: `Choose which ${HOSTING_PROVIDER_LABELS[provider]} account first.` };
      const connectionId = opts.connectionId ?? mine[0]?.id;
      if (!connectionId) return { ok: false, code: 'not-connected', message: 'Connect to the host first.' };
      const access = await this.hostingCredentials.access(connectionId, {
        provider,
        ...(opts.minValidMs !== undefined ? { minValidMs: opts.minValidMs } : {})
      });
      // `chosen`: the account chosen in the host's controls, rather than the one a project's target names.
      if (!access.ok)
        return access.code === 'not-connected' && opts.connectionId
          ? {
              ok: false,
              code: 'not-connected',
              message: opts.chosen
                ? `That ${HOSTING_PROVIDER_LABELS[provider]} account is no longer connected. Choose another, or connect it again.`
                : `The ${HOSTING_PROVIDER_LABELS[provider]} account this project publishes with is no longer connected. Choose a connected account, then choose the site again.`
            }
          : access;
      // A sign-in with scopes (#2637): its calls run with its grant, so what it lacks is said in its terms; what `need`
      // asks of it is checked first, so nothing is asked of the host that the sign-in does not allow.
      const grant = access.method === 'oauth' && adapter.grants ? grantOf(adapter.grants, connectionId, access.scopes ?? []) : undefined;
      /** What the sign-in lacks for `feature`, as the editor is told it: null when it allows it, or is no sign-in with scopes. */
      const lacks = (feature: HostingSignInFeature): HostingFailure | null => {
        const lacking = grant?.lacking(feature) ?? [];
        return grant && lacking.length
          ? HostingAccess.permissionFailure(
              { feature, permissions: grant.names(lacking), connectionId },
              HostingAccess.permissionMessage(provider, feature, grant.names(lacking))
            )
          : null;
      };
      const lacking = opts.need ? lacks(opts.need) : null;
      if (lacking) return lacking;
      // Every saved secret, not only this token, is kept out of what the host's answers carry to the editor. A sign-in's
      // token the host refuses asks the author to sign in again, not for a new token (#2633).
      return {
        adapter: access.method === 'oauth' ? signedInAdapter(adapter, grant) : adapter,
        token: access.token,
        connectionId,
        secrets: [...new Set([access.token, ...(await this.hostingCredentials.values())])],
        lacks
      };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * What `adapter` says `binding`'s target is served at, as a public address holding none of `secrets`, or null when it
   * has none. Throws when the host does not say, within ADDRESS_MS.
   */
  protected async readHostAddress(
    adapter: NonNullable<HostingProviders[HostingProviderId]>,
    token: string,
    binding: Pick<HostingBinding, 'accountId' | 'kind' | 'siteId'>,
    secrets: readonly string[],
    signal?: AbortSignal
  ): Promise<string | null> {
    const limit = AbortSignal.timeout(ADDRESS_MS);
    let said: string | null | undefined;
    try {
      said = await adapter.readProductionUrl?.(
        token,
        { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId },
        signal ? AbortSignal.any([signal, limit]) : limit
      );
    } catch (e) {
      // Out of time is the host not answering, not something called off.
      if (!limit.aborted || signal?.aborted) throw e;
      const slow = new HostingError('failed', 'The host took too long to say where the site is served. Try again in a few minutes.');
      throw e instanceof UnconfirmedAddressError ? new UnconfirmedAddressError(slow, e.hostUrl) : slow;
    }
    if (said === null || said === undefined) return null;
    const url = siteAddress(said);
    if (!url || holdsSecretValue(url, secrets))
      throw new HostingError('failed', 'The host’s answer about the site’s address could not be read. Try again.');
    return url;
  }
}
