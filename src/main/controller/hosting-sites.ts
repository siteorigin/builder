/**
 * The site at a host a project publishes to (#2492, #5720): listing and making sites, finding the one a project was
 * linked to, keeping the one chosen, and the address and visitors it has there.
 */
import { randomBytes } from 'node:crypto';
import { handoverPublicationOf } from '@shared/handover-note';
import { runsOnNode } from '@shared/deploy-target';
import { ProjectSession } from '../project/session';
import { opaqueOk } from '../remote/binding';
import type { HostingConnectionInfo, HostingCredentialStore } from '../hosting/credentials';
import type { HostingLinkListing } from '../hosting/links';
import { readDeployBinding, readDeployBindingsToReplace, writeDeployBindings } from '../hosting/binding';
import { siteAddress } from '../hosting/publish';
import {
  ownDeployIds,
  HOSTING_KIND_MODES,
  HOSTING_PROVIDER_KINDS,
  hostingKindTakes,
  isCloudHostingProvider,
  hostingKindNoun,
  isHostingPublishMode,
  isHostingTargetKind,
  HOSTING_CONNECTION_ID_RE,
  isHostingProvider,
  type HostingBinding,
  type HostingBindings,
  type HostingBindingResult,
  type HostingProductionUrlResult,
  type HostingVisitorAccessResult,
  type HostingVisitorAccess,
  type HostingFailure,
  type CloudHostingProviderId,
  type HostingDetectedLink,
  type HostingDetectLinksResult,
  type HostingProviderId,
  type HostingSite,
  type HostingSiteResult,
  type HostingSitesResult
} from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';
import { READ_ONLY, sameHostingTarget } from './shared';
import { HostingAccess } from './hosting-access';
import { HostingConnections } from './hosting-connections';

/** `provider`'s latest connection: the one a call that names none uses. */
const latestConnection = (provider: HostingProviderId, connections: readonly HostingConnectionInfo[]): HostingConnectionInfo | undefined =>
  connections.filter((c) => c.provider === provider).at(-1);

/** Who a host says a target is open to (#2815), as the editor is sent it: anything else is not known. */
const visitorAccessOf = (v: unknown): HostingVisitorAccess => (v === 'public' || v === 'team' ? v : 'unknown');

/** A binding without the name of its account. */
const withoutAccountName = ({ accountName: _name, ...rest }: HostingBinding): HostingBinding => (void _name, rest);

/** Chooses the site a project publishes to. */
export class HostingSites extends HostingConnections {
  /** The accounts the connection `connectionId` names at `provider` (left out: its latest) reaches, every one of them, and their sites. */
  async hostingListSites(provider: unknown, connectionId?: unknown): Promise<HostingSitesResult> {
    if (!HostingAccess.connectionIdOk(connectionId))
      return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
    const access = await this.hostingAccess(provider, connectionId === undefined ? {} : { connectionId, chosen: true });
    if ('ok' in access) return access;
    try {
      const listed = await access.adapter.listSites(access.token);
      const sites = (Array.isArray(listed?.sites) ? listed.sites : [])
        .map((site) => this.shownSite(access.adapter.id, site, access.secrets))
        .filter((site): site is HostingSite => !!site);
      // What the sign-in lacks for each kind (#2637), so a kind it may not use is told from one the account's role refuses.
      const permissions = HOSTING_PROVIDER_KINDS[access.adapter.id].flatMap((k) => {
        const feature = HostingAccess.kindFeature(k);
        const need = feature ? access.lacks(feature)?.permission : undefined;
        return need ? [need] : [];
      });
      return {
        ok: true,
        connectionId: access.connectionId,
        accounts: this.shownAccounts(access.adapter.id, listed?.accounts, access.secrets),
        sites,
        ...this.shownUser(listed?.user, access.secrets),
        ...(listed?.partial === true ? { partial: true as const } : {}),
        ...(permissions.length ? { permissions } : {})
      };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * Make a target of `kind` named `name` in account `accountId` at `provider`, or with no name (empty or left out), one
   * the provider names itself; a kind need not be named at a provider with one kind alone, Netlify's and Vercel's
   * sites. Made with the connection `connectionId` names (left out: the provider's latest). It becomes no project's
   * target until one chooses it.
   */
  async hostingCreateSite(
    provider: unknown,
    accountId: unknown,
    name: unknown,
    kind?: unknown,
    connectionId?: unknown
  ): Promise<HostingSiteResult> {
    if (!HostingAccess.connectionIdOk(connectionId))
      return { ok: false, code: 'invalid', message: 'That is not a connection to the host.' };
    const access = await this.hostingAccess(provider, connectionId === undefined ? {} : { connectionId, chosen: true });
    if ('ok' in access) return access;
    const p = provider as HostingProviderId;
    const siteName = typeof name === 'string' ? name.trim() : '';
    if (
      !opaqueOk(accountId) ||
      (name !== undefined && typeof name !== 'string') ||
      (siteName !== '' && !opaqueOk(siteName)) ||
      siteName.length > 100
    )
      return { ok: false, code: 'invalid', message: 'Give the site a name of up to 100 characters, on one line.' };
    // Named, unless the provider has one kind of target alone: a Cloudflare Pages project and a Worker are not interchangeable.
    const k = kind === undefined && HOSTING_PROVIDER_KINDS[p].length === 1 ? HOSTING_PROVIDER_KINDS[p][0] : kind;
    if (!isHostingTargetKind(k) || !HOSTING_PROVIDER_KINDS[p].includes(k))
      return { ok: false, code: 'invalid', message: 'That is not a kind of site this host has.' };
    if (!this.hostingCapabilities(p).targets[k])
      return { ok: false, code: 'unsupported-target', message: `The app cannot publish to a ${hostingKindNoun(k)} at this host yet.` };
    // A sign-in that does not allow this kind (#2637) makes nothing: the author is told what to allow.
    const feature = HostingAccess.kindFeature(k);
    const lacking = feature ? access.lacks(feature) : null;
    if (lacking) return lacking;
    // The project it is made from, as it was asked: one opened meanwhile is not given it.
    const asking = this.context.session;
    try {
      const site = this.shownSite(
        p,
        await access.adapter.createSite(access.token, siteName ? { accountId, name: siteName, kind: k } : { accountId, kind: k }),
        access.secrets
      );
      if (!site || site.kind !== k)
        return {
          ok: false,
          code: 'failed',
          message: 'The host made the site, but its reply could not be read. Choose it from the host’s sites.'
        };
      // What it serves as it is made (a Worker's placeholder) is the app's own: choosing it asks nothing while it still
      // serves just that (#2656). Not known, it is asked about as any site is.
      const made = asking;
      if (made && this.context.session === made) {
        const read = await this.hostingLive(
          access.adapter,
          access.token,
          { accountId: site.accountId, kind: site.kind, siteId: site.id },
          access.secrets
        );
        if (!('code' in read))
          this.hostingMade.set(HostingAccess.targetKey({ provider: p, accountId: site.accountId, kind: site.kind, siteId: site.id }), {
            projectId: made.state.manifest.projectId,
            deployId: read.live?.deployId ?? null
          });
      }
      return { ok: true, connectionId: access.connectionId, site };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * Where the open project publishes its website straight to a host the way `mode` says (left out: the way Site
   * settings › Deployment has it), and the last receipt there: null when it has no target for that way here. A static
   * site's target and a full site's are kept apart (#2530).
   */
  async hostingBinding(mode?: unknown): Promise<{ ok: true; binding: HostingBinding | null } | HostingFailure> {
    const s = this.context.session;
    if (!s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (mode !== undefined && !isHostingPublishMode(mode))
      return { ok: false, code: 'invalid', message: 'Choose whether to publish a static site or a site with a server.' };
    try {
      const binding = await readDeployBinding(s.dir, this.deployOwner(s), mode ?? (runsOnNode(s.state.site) ? 'full' : 'static'));
      // The file can be edited by hand: a target naming a token is never sent to the editor.
      if (binding && holdsSecretValue(HostingAccess.bindingText(binding), await this.hostingSecretValues()))
        return {
          ok: false,
          code: 'failed',
          message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.'
        };
      return { ok: true, binding };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * The provider link files in the open project's folder (#4561), for the way `mode` says while it has no target here:
   * each checked against the sites every account connected to its provider lists, so Publish offers the site it names to
   * choose (it is chosen as a listed site is, asked about if it serves what this project did not put there). None while
   * that way has a target, or one that can't be read: a saved target always comes first.
   */
  async hostingDetectLinks(mode: unknown, provider?: unknown): Promise<HostingDetectLinksResult> {
    const s = this.context.session;
    if (!s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!isHostingPublishMode(mode))
      return { ok: false, code: 'invalid', message: 'Choose whether to publish a static site or a site with a server.' };
    if (provider !== undefined && !isCloudHostingProvider(provider))
      return { ok: false, code: 'invalid', message: 'That is not a host the project can publish to.' };
    try {
      if (await readDeployBinding(s.dir, this.deployOwner(s), mode)) return { ok: true, links: [] };
    } catch {
      return { ok: true, links: [] };
    }
    // The link readers include a TOML parser for Wrangler. Load them only when Publish is looking for a target.
    const { matchHostingLink, readHostingLinks } = await import('../hosting/links');
    // Only the host asked about, when one is: its answer never waits on another's.
    const hints = (await readHostingLinks(s.dir)).filter((h) => provider === undefined || h.provider === provider);
    if (!hints.length) return { ok: true, links: [] };
    let tokens: string[];
    let connections: Awaited<ReturnType<HostingCredentialStore['list']>>;
    try {
      tokens = await this.hostingSecretValues();
      connections = await this.hostingCredentials.list();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // Each provider's connections listed once, whichever of its files asks, the providers at once: a failure is no
    // listing, so nothing is taken as gone. Nothing more is asked of a host once the project has closed.
    const listings = new Map<string, Promise<(HostingLinkListing | null)[]>>();
    const listed = (provider: HostingProviderId) => {
      let at = listings.get(provider);
      if (!at) {
        at = Promise.all(
          connections
            .filter((c) => c.provider === provider && this.hostingProviders[provider as CloudHostingProviderId])
            .map(async (c): Promise<HostingLinkListing | null> => {
              if (this.context.session !== s) return null;
              const r = await this.hostingListSites(provider, c.id).catch(() => null);
              if (!r?.ok) return null;
              // The kinds it couldn't list for want of a permission, the sign-in's or an account's: a site of one may be there
              // unseen. (An account refused every kind is left out of the listing altogether, so any refusal counts.)
              const denied = HOSTING_PROVIDER_KINDS[provider].filter(
                (k) =>
                  r.accounts.some((a) => a.denied?.includes(k)) ||
                  !!r.permissions?.some((need) => need.feature === HostingAccess.kindFeature(k))
              );
              return {
                connectionId: r.connectionId,
                accounts: r.accounts,
                sites: r.sites,
                ...(r.partial ? { partial: true } : {}),
                ...(denied.length ? { denied } : {})
              };
            })
        );
        listings.set(provider, at);
      }
      return at;
    };
    const links: HostingDetectedLink[] = await Promise.all(
      hints
        // A file edited to hold a token is never shown.
        .filter((hint) => !holdsSecretValue(`${hint.siteId ?? ''}\n${hint.siteName ?? ''}\n${hint.accountId ?? ''}`, tokens))
        // A target that takes the other way of publishing is said as it is, its host not asked.
        .map(async (hint) =>
          matchHostingLink(hint, mode, hostingKindTakes(hint.provider, hint.kind, mode) ? await listed(hint.provider) : [])
        )
    );
    // The project closed, or another opened, while the hosts were asked: nothing is said of it.
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    return { ok: true, links };
  }

  /**
   * The address visitors reach the open project's bound target at (#2640), read from the host without building or
   * publishing: its custom domain when one is verified and serving HTTPS, else its subdomain at the host; null when the
   * host has no address for it yet. A host that does not say is a failure, never an absent address.
   */
  async hostingProductionUrl(signal?: AbortSignal, bindingId?: unknown): Promise<HostingProductionUrlResult> {
    const s = this.context.session;
    const bound = await this.hostingBinding();
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!s || !binding) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    // Asked about a target the editor shows (#2641): one changed under it is not answered for.
    if (bindingId !== undefined && binding.id !== bindingId)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // Never hand back a stale live address while a domain is being added or removed at the host.
    const owner = this.deployOwner(s);
    if ([...this.hostingDomainWrites].some((w) => w.owner.projectId === owner.projectId && w.owner.dir === owner.dir)) {
      return { ok: false, code: 'busy', message: 'A domain is being changed at the host. Try again once it is done.' };
    }
    // A web server folder is reached at the Public URL the author gave for it (#2659).
    if (binding.server) return { ok: true, url: siteAddress(binding.server.publicUrl) };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    if (!access.adapter.readProductionUrl)
      return { ok: false, code: 'unavailable', message: 'The app cannot ask this host for the site’s address yet.' };
    let url: string | null;
    try {
      url = await this.readHostAddress(access.adapter, access.token, binding, access.secrets, signal);
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
    // Answered for the target as it was asked: another project, or another site chosen meanwhile, is not given it.
    const now = await this.hostingBinding();
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!now.ok) return now;
    if (!now.binding || now.binding.id !== binding.id || !sameHostingTarget(now.binding, binding))
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    return { ok: true, url };
  }

  /**
   * Who the live address of the open project's target is open to (#2815), for the way `mode` publishes, asked about
   * the target `bindingId` the editor shows. A host that cannot say is `unknown`.
   */
  async hostingVisitorAccess(mode: unknown, bindingId: unknown): Promise<HostingVisitorAccessResult> {
    if (!isHostingPublishMode(mode) || typeof bindingId !== 'string')
      return { ok: false, code: 'invalid', message: 'That is not a site this project publishes to.' };
    const bound = await this.hostingBinding(mode);
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!binding || binding.id !== bindingId)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // A web server folder is open to whoever the author's server lets in (#2659).
    if (binding.server || !this.hostingProviders[binding.provider]?.visitorAccess) return { ok: true, access: 'unknown' };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    if (!access.adapter.visitorAccess) return { ok: true, access: 'unknown' };
    try {
      // Read only: who can see it is changed at the host (the dialog links to where), never from here. The adapter's
      // own time limit says it ran out rather than that it was called off.
      return {
        ok: true,
        access: visitorAccessOf(
          await access.adapter.visitorAccess(access.token, { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId })
        )
      };
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
  }

  /**
   * Choose the site the open project publishes to the way it names, and with which connection (null: none, for either
   * way): the one the sites were listed with (`connectionId`), or with none named, the provider's latest. Only that way's
   * target changes: the other way's is kept as it is (#2530), so a Cloudflare Pages project chosen for the static site
   * and a Worker chosen for the full site are both there when the author switches between them. The same site again,
   * the same kind, way and connection, keeps what is known of it, its name refreshed; another, the same site for the
   * other way of publishing, or the same site with another account's connection, starts afresh, under a new binding, so
   * a publish under way never records onto it and a full site never goes to a target the author chose for a static one.
   */
  async hostingSetBinding(target: unknown, options?: unknown): Promise<HostingBindingResult> {
    const s = this.context.session;
    const o = (options && typeof options === 'object' ? options : {}) as { replaceLive?: unknown; onlyUnboundIn?: unknown };
    if (o.replaceLive !== undefined && !opaqueOk(o.replaceLive))
      return { ok: false, code: 'invalid', message: 'That is not a deployment at the host.' };
    if (o.onlyUnboundIn !== undefined && (typeof o.onlyUnboundIn !== 'string' || !target))
      return { ok: false, code: 'invalid', message: 'That is not a site the project can publish to.' };
    const blocked = await this.git.remoteBlocked(s);
    if (blocked || !s) return blocked as HostingFailure;
    if (this.hostingRun || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    const t = target as Partial<HostingBinding> | null;
    if (
      t !== null &&
      (!t ||
        !isHostingProvider(t.provider) ||
        !opaqueOk(t.accountId) ||
        (t.accountName !== undefined && !opaqueOk(t.accountName)) ||
        !opaqueOk(t.siteId) ||
        !opaqueOk(t.siteName) ||
        !isHostingTargetKind(t.kind) ||
        !isHostingPublishMode(t.mode) ||
        (t.connectionId !== undefined && (typeof t.connectionId !== 'string' || !HOSTING_CONNECTION_ID_RE.test(t.connectionId))))
    )
      return { ok: false, code: 'invalid', message: 'That is not a site the project can publish to.' };
    if (t && !HOSTING_PROVIDER_KINDS[t.provider!].includes(t.kind!))
      return { ok: false, code: 'invalid', message: 'That is not a kind of site this host has.' };
    // A web server folder is chosen with its server, folder and password (hostingSetWebServer, #2659).
    if (t?.provider === 'web-server')
      return { ok: false, code: 'invalid', message: 'Enter the web server’s address, folder and password to publish there.' };
    if (t && !HOSTING_KIND_MODES[t.kind!].includes(t.mode!))
      return {
        ok: false,
        code: 'unsupported-target',
        message:
          t.mode === 'full'
            ? `A ${hostingKindNoun(t.kind!)} takes a static site only. Choose a target for the site with a server.`
            : `A ${hostingKindNoun(t.kind!)} takes a site with a server only. Choose a target for the static site.`
      };
    // The project keeps the target: none of it may be a token, as it is or as an address spells it.
    let tokens: string[];
    let connectionId: string | undefined;
    try {
      tokens = await this.hostingSecretValues();
      // The connection it publishes with: one of this provider's, as connected now.
      if (t) {
        const connections = (await this.hostingCredentials.list()).filter((c) => c.provider === t.provider);
        // Left out only while the provider has one connection: with several, the one the sites were listed with is named.
        if (t.connectionId === undefined && connections.length > 1)
          return { ok: false, code: 'invalid', message: 'Choose the site again from the host’s list.' };
        connectionId =
          t.connectionId === undefined
            ? latestConnection(t.provider!, connections)?.id
            : connections.find((c) => c.id === t.connectionId)?.id;
      }
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (t && !connectionId)
      return {
        ok: false,
        code: 'not-connected',
        message:
          t.connectionId === undefined
            ? 'Connect to the host first.'
            : 'That account is no longer connected to the host. Choose the site again from the host’s list.'
      };
    if (t && holdsSecretValue(`${t.accountId}\n${t.accountName ?? ''}\n${t.siteId}\n${t.siteName}`, tokens))
      return { ok: false, code: 'invalid', message: 'The site’s name or ID holds an API token. Choose the site from the host’s list.' };
    const owner = this.deployOwner(s);
    // The same target as now, the same way and connection: kept as it is, and asked about at the next publish, if it changed.
    const sameAs = (b: HostingBinding | null): boolean =>
      !!b &&
      !!t &&
      b.provider === t.provider &&
      b.connectionId === connectionId &&
      b.accountId === t.accountId &&
      b.kind === t.kind &&
      b.siteId === t.siteId &&
      b.mode === t.mode;
    /** What a new target serves, which the author agreed to replace (or is this project's own): null when nothing. */
    let replaces: string | null = null;
    /** Whether what it serves was asked of its host: a target chosen again as it is asks nothing. */
    let looked = false;
    /** The handover note's record of where the site is published, when that made the target this project's own (#3070). */
    let handedOverAs: string | null = null;
    if (t) {
      // Both ways of publishing's targets (#2530): the same site may be the other way's, published to from here.
      // A link file's site (#4561) is chosen only while this way has no target, in the project it was found in: one
      // chosen meanwhile is kept, and one whose target can't be read is never taken as having none.
      const importing = o.onlyUnboundIn !== undefined;
      let both: HostingBindings;
      try {
        both = await readDeployBindingsToReplace(s.dir, owner);
      } catch (e) {
        if (importing) return { ok: false, code: 'failed', message: (e as Error).message };
        both = { static: null, full: null };
      }
      const before = both[t.mode!];
      if (importing && (before || !this.importingInto(s, o.onlyUnboundIn))) return HostingSites.alreadyBound();
      if (!sameAs(before)) {
        looked = true;
        // What it serves now, asked of its host before it is chosen (#2656): a site that holds something this project
        // did not put there is chosen only once the author agrees to replace it.
        const access = await this.hostingAccess(t.provider, { connectionId });
        if ('ok' in access) return access;
        const read = await this.hostingLive(
          access.adapter,
          access.token,
          { accountId: t.accountId!, kind: t.kind!, siteId: t.siteId! },
          access.secrets
        );
        if ('code' in read) return read;
        if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
        const live = read.live;
        // Its own: what this project last published there (the same site, chosen again or the other way), or agreed to
        // replace as it chose it, or what the site was made with from this app.
        const here = [both.static, both.full].filter(
          (b): b is HostingBinding =>
            !!b && b.provider === t.provider && b.accountId === t.accountId && b.kind === t.kind && b.siteId === t.siteId
        );
        const made = this.hostingMade.get(
          HostingAccess.targetKey({ provider: t.provider!, accountId: t.accountId!, kind: t.kind!, siteId: t.siteId! })
        );
        const own =
          !live ||
          here.some((b) => ownDeployIds(b).includes(live.deployId)) ||
          (made?.projectId === owner.projectId && made.deployId === live.deployId);
        if (!own && o.replaceLive !== live.deployId) {
          // Or what the handover note says the project last published there (#3070): this website, handed on without
          // the deploy record, which stays with the folder it was written in. Chosen without asking.
          handedOverAs = HostingSites.handedOverLive(s, t as HostingBinding, live.deployId);
          if (handedOverAs === null) return HostingAccess.liveAsked('live-elsewhere', t.siteName!, live);
        }
        replaces = live?.deployId ?? null;
      }
    }
    let next: HostingBinding | null = null;
    let failed = false;
    let busy = false;
    /** A link file's site, which a target chosen meanwhile for this way keeps from being saved (#4561). */
    let taken = false;
    /** The web server targets this change lets go of, whose credentials go with them (#2659). */
    let dropped: HostingBinding[] = [];
    const wrote = await this.context
      .writeFence(s)(async () => {
        // A publish that began meanwhile keeps the target it was started for, and a variable being set the target it is set on.
        if (this.hostingRun || this.settingEnv(s)) return void (busy = true);
        // Read once, and written back with only this way's target changed: the other way's stays as it is.
        const all = t ? await readDeployBindingsToReplace(s.dir, owner) : null;
        const before =
          all ?? (await readDeployBindingsToReplace(s.dir, owner).catch((): HostingBindings => ({ static: null, full: null })));
        const old = t && all ? all[t.mode!] : null;
        if (o.onlyUnboundIn !== undefined && (old || !this.importingInto(s, o.onlyUnboundIn))) return void (taken = true);
        if (t) {
          const same = old && sameAs(old) ? old : null;
          // Changed meanwhile from the target it was chosen again as, so never looked at: chosen again, it is asked about.
          if (!same && !looked) return void (busy = true);
          // Chosen as the site the handover note names, which changed meanwhile: chosen again, it is asked about afresh.
          if (handedOverAs !== null && JSON.stringify(handoverPublicationOf(s.state.handover?.published)) !== handedOverAs)
            return void (busy = true);
          // A receipt edited by hand to name a token is not kept, nor sent.
          const receipt =
            same?.receipt && holdsSecretValue(`${same.receipt.url}\n${same.receipt.deployId}\n${same.receipt.envDeployId ?? ''}`, tokens)
              ? null
              : (old?.receipt ?? null);
          // So is a preview (#3882) edited so.
          const kept =
            same?.preview && holdsSecretValue(`${same.preview.url}\n${same.preview.deployId}`, tokens)
              ? { ...same, preview: undefined }
              : same;
          next = kept
            ? {
                ...withoutAccountName(kept),
                siteName: t.siteName!,
                ...(t.accountName && t.accountName !== t.accountId
                  ? { accountName: t.accountName }
                  : kept.accountName && !holdsSecretValue(kept.accountName, tokens)
                    ? { accountName: kept.accountName }
                    : {}),
                receipt,
                replaces: kept.replaces !== null && holdsSecretValue(kept.replaces, tokens) ? null : kept.replaces
              }
            : {
                id: `hb_${randomBytes(12).toString('hex')}`,
                connectionId: connectionId!,
                provider: t.provider!,
                accountId: t.accountId!,
                ...(t.accountName && t.accountName !== t.accountId ? { accountName: t.accountName } : {}),
                kind: t.kind!,
                siteId: t.siteId!,
                siteName: t.siteName!,
                mode: t.mode!,
                receipt: null,
                replaces
              };
        }
        const written: HostingBindings = t && all ? { ...all, [t.mode!]: next } : { static: null, full: null };
        await writeDeployBindings(s.dir, owner, written);
        dropped = [before.static, before.full].filter(
          (b): b is HostingBinding => !!b?.server && b.id !== written.static?.id && b.id !== written.full?.id
        );
      })
      .catch(() => ((failed = true), false));
    if (!wrote)
      return failed
        ? { ok: false, code: 'failed', message: 'Where the project publishes to could not be saved.' }
        : { ok: false, code: 'read-only', message: READ_ONLY };
    if (taken) return HostingSites.alreadyBound();
    if (busy)
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then choose the site.'
      };
    for (const b of dropped) await this.webServerCredentials.forget(b.id, owner).catch(() => undefined);
    await this.exports.refreshPublishing(s);
    return { ok: true, binding: next };
  }

  /** Whether a link file's site (#4561), found in the opening `opening`, is chosen for `s`: the project still open as it was. */
  private importingInto(s: ProjectSession, opening: unknown): boolean {
    return this.context.session === s && !this.context.closing && opening === this.context.workspaceKey;
  }

  /** What choosing a link file's site says once this way of publishing has a target already (#4561): it is kept. */
  private static alreadyBound(): HostingFailure {
    return {
      ok: false,
      code: 'busy',
      message: 'This project was given a site to publish to meanwhile, so the one its link file names was not chosen.'
    };
  }

  /**
   * Whether `t`, serving `deployId`, is where the open project's handover note says it was published (#2655), still
   * serving a deployment the project put live there (#3070): the host's own ID for it, which no other site serves. The note's record as it is (to check it is unchanged when the target is saved), or null: another site, or
   * one published to since, is asked about as any is.
   */
  private static handedOverLive(
    s: ProjectSession,
    t: Pick<HostingBinding, 'provider' | 'kind' | 'siteName'>,
    deployId: string
  ): string | null {
    const published = handoverPublicationOf(s.state.handover?.published);
    if (
      !published?.deployIds ||
      published.provider !== t.provider ||
      published.kind !== t.kind ||
      published.siteName !== t.siteName ||
      !published.deployIds.includes(deployId)
    )
      return null;
    return JSON.stringify(published);
  }
}
