/**
 * The author's own domains at their host (#2645), moved out of the Controller (#3714): listing, adding and checking a
 * domain, the DNS records it needs and the ones it would replace, and removing it.
 */
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { runsOnNode } from '@shared/deploy-target';
import { ProjectSession } from '../project/session';
import { recordName, shownDomain } from '../hosting/shown-domain';
import {
  DEPLOY_BINDING_ID_RE,
  deployBindingsFit,
  readDeployBinding,
  readDeployBindingsToReplace,
  writeDeployBindings
} from '../hosting/binding';
import {
  grantOf,
  HostingDnsConflict,
  HostingError,
  type EnvTarget,
  type HostingDnsTokens,
  type HostingProviders
} from '../hosting/provider';
import {
  type HostingPublishMode,
  HOSTING_PROVIDER_LABELS,
  dnsRecordsInWords,
  hostingDomainName,
  isCloudHostingProvider,
  type HostingBinding,
  type HostingWwwRedirect,
  type HostingPermissionNeed,
  type DnsManager,
  type HostingDnsMade,
  type HostingDomain,
  type HostingDnsRecordInWay,
  type HostingDomainDnsResult,
  type HostingDomainResult,
  type HostingDomainsResult,
  type HostingRemoveDomainResult,
  type HostingReplacedDns,
  type HostingFailure,
  type HostingProviderId
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { holdsSecretValue } from '@shared/sources';
import { timed } from '../perf';
import type { ControllerContext, Coordinators } from './context';
import { READ_ONLY, sameHostingTarget } from './shared';
import { HostingPublishing } from './hosting';

/** How long a host has to answer about the author's domains (#2645) before the dialog is told it took too long. */
const DOMAIN_MS = 60_000;

/** How long it has to say what removing one would do to its DNS (#3326), which the confirmation waits for. */
const DOMAIN_DNS_MS = 10_000;

/** How much longer than that the dialog waits for an adapter that stops slowly, before saying the host took too long. */
const DOMAIN_GRACE_MS = 5_000;

/**
 * What a redirect of an added domain's www (#3328) leaves of the call's DOMAIN_MS, and how long past its own end it is
 * waited for: its answer, or that it took too long, always comes before the call's deadline, so a domain the host added
 * is never said to have failed.
 */
const DOMAIN_WWW_SPARE_MS = 3_000;

const DOMAIN_WWW_GRACE_MS = 1_000;

/** Adds, checks and removes the author's own domains at the host the open project publishes to. */
export class DomainSetup {
  /** What this sees of the Controller: read when needed, never a copy. */
  private readonly context: ControllerContext;
  /** The other coordinators the Controller made with this one. */
  private readonly peers: Coordinators;

  constructor(context: ControllerContext, peers: Coordinators) {
    this.context = context;
    this.peers = peers;
  }

  private get hosting(): HostingPublishing {
    return this.peers.hosting;
  }

  // -------------------------------------------------------------------------
  // The author's own domains at their host (#2645)
  // -------------------------------------------------------------------------

  /**
   * Signs what the author is asked about a domain's DNS records (#3327): the records in its way they agree to replace,
   * and what was kept to put back as they choose whether to. Nothing outside the app can make one.
   */
  private domainConfirmKey = randomBytes(32);

  /**
   * The open project's target for the author's own domains (#2645): bound for the way the website goes out now, as the
   * author confirmed it (`bindingId`), at a host that can attach domains to that kind of target, with its token.
   */
  private async hostingDomainTarget(
    bindingId: unknown,
    write = false
  ): Promise<
    | {
        s: ProjectSession;
        binding: HostingBinding;
        target: EnvTarget;
        adapter: NonNullable<HostingProviders[HostingProviderId]>;
        token: string;
        secrets: string[];
        dns: HostingDnsTokens;
      }
    | HostingFailure
  > {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    const bound = await this.hosting.hostingBinding();
    if (!bound.ok) return bound;
    const binding = bound.binding;
    if (!binding) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    if (binding.id !== bindingId)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    // A web server of the author's own has no host to add a domain at: it is reached at their domain already.
    if (!isCloudHostingProvider(binding.provider))
      return {
        ok: false,
        code: 'unsupported-target',
        message: 'A web server of your own is reached at your domain already: there is no host to add it at.'
      };
    // A sign-in with scopes is asked first for what the call needs (#2637): a Worker's domains are attached and detached
    // with Workers Routes; a Pages project's DNS records are asked of it as they are found to be needed.
    const need = write && binding.kind === 'worker' ? 'worker-domains' : HostingPublishing.kindFeature(binding.kind);
    const access = await this.hosting.hostingAccess(binding.provider, { connectionId: binding.connectionId, ...(need ? { need } : {}) });
    if ('ok' in access) return access;
    const label = HOSTING_PROVIDER_LABELS[binding.provider];
    if (!this.hosting.hostingCapabilities(binding.provider).targets[binding.kind]?.domains)
      return {
        ok: false,
        code: 'unsupported-target',
        message: `SiteOrigin Builder can’t add domains at ${label} yet. Add yours in ${label}’s own settings.`
      };
    if (this.context.session !== s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    const secrets = [...new Set([...access.secrets, ...(await this.hosting.hostingSecretValues())])];
    // The host's other connections (#3352), for a domain whose DNS is kept in an account this one's token does not
    // reach: their tokens are read once, only when the adapter asks, one at a time (the store renews a sign-in under its
    // own lock, and other callers wait their turn between them), and each is kept out of what the host's answers carry,
    // as a sign-in's may be renewed meanwhile. One that can't be used now is left out; the adapter stops waiting for
    // them when its call is.
    let others: Promise<string[]> | null = null;
    const dns: HostingDnsTokens = () =>
      (others ??= (async () => {
        const out: string[] = [];
        const grants = this.hosting.hostingProviders[binding.provider]?.grants;
        for (const c of (await this.hosting.hostingCredentials.list().catch(() => [])).filter(
          (c) => c.provider === binding.provider && c.id !== binding.connectionId
        )) {
          // A sign-in that does not allow DNS changes (#2637) can't make them for this one: never asked.
          if (grants && c.method === 'oauth' && grantOf(grants, c.id, c.grantedScopes ?? []).lacking('pages-dns').length) continue;
          const got = await this.hosting.hostingCredentials.access(c.id, { provider: binding.provider }).catch(() => null);
          if (!got?.ok) continue;
          out.push(got.token);
          if (!secrets.includes(got.token)) secrets.push(got.token);
        }
        return out;
      })());
    return {
      s,
      binding,
      target: { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId },
      adapter: access.adapter,
      token: access.token,
      secrets,
      dns
    };
  }

  /** The domain the editor asks about, as the host names it: null when it isn't one an author can attach. `www` only when asked with `true` (#3328). */
  private static domainAsked(request: unknown): { bindingId: unknown; name: string; www: boolean } | null {
    const r = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    const name = hostingDomainName(r.name);
    return name ? { bindingId: r.bindingId, name, www: r.www === true } : null;
  }

  /** What a host said about sending a domain's www to it (#3328), as the editor is told it: never with a saved secret, and nothing when it said nothing. */
  private static wwwShown(said: unknown, secrets: readonly string[]): HostingWwwRedirect | undefined {
    if (!said || typeof said !== 'object') return undefined;
    const x = said as Record<string, unknown>;
    if (x.status === 'made') return { status: 'made' };
    if (x.status !== 'skipped') return undefined;
    const reason =
      typeof x.reason === 'string'
        ? redactSecrets(x.reason, secrets)
            .replace(/[\u0000-\u001f\u007f]+/g, ' ')
            .trim()
            .slice(0, 1200)
        : '';
    // What a sign-in lacks for it (#2637), for the editor to offer to sign in again: only one that reads as one.
    const need =
      x.permission && typeof x.permission === 'object'
        ? HostingPublishing.permissionFailure(x.permission as HostingPermissionNeed, '').permission
        : undefined;
    return { status: 'skipped', reason: reason || 'The host did not say why.', ...(need ? { permission: need } : {}) };
  }

  /** Where an add made the domain's DNS record (#3352), in the author's words: nothing when it made none, or what it said can't be read. */
  private static addedShown(said: unknown, secrets: readonly string[]): string | undefined {
    const added = said && typeof said === 'object' ? (said as { added?: unknown }).added : undefined;
    if (!added || typeof added !== 'object') return undefined;
    const { zone, account } = added as Record<string, unknown>;
    if (typeof zone !== 'string' || hostingDomainName(zone) !== zone || typeof account !== 'string') return undefined;
    const who = account
      .replace(/[\u0000-\u001f\u007f]+/g, ' ')
      .trim()
      .slice(0, 200);
    const words = `Added the record in the Cloudflare DNS of ${zone}${who ? ` (${who})` : ''}.`;
    return holdsSecretValue(words, secrets) ? undefined : words;
  }

  /** What a host's answer about a domain says to the editor: the domain itself, or why it can't be shown. */
  private static domainShown(said: unknown, name: string, secrets: readonly string[]): HostingDomainResult {
    const domain = shownDomain(said, secrets);
    if (!domain || domain.name !== name)
      return { ok: false, code: 'failed', message: `The host’s answer about ${name} could not be read. Check again in a moment.` };
    return { ok: true, domain };
  }

  /** What a host's refusal about a domain says: its own words, without a saved secret, or that it took too long. */
  private domainFailed(e: unknown, secrets: readonly string[]): HostingFailure {
    if (e instanceof HostingError && e.code === 'cancelled')
      return { ok: false, code: 'failed', message: 'The host took too long to answer. Check the domains again in a moment.' };
    return this.hosting.hostingFailed(e, secrets);
  }

  /**
   * A host's call about the target's domains, given `ms` (DOMAIN_MS when not said) to answer: a host still working past it (an adapter
   * confirming a lost answer, say) is said to have taken too long, and the dialog is free again. `settled` runs once the
   * call itself is over, whatever was said meanwhile.
   */
  private static async domainBounded<T>(
    call: (signal: AbortSignal) => Promise<T>,
    settled?: () => void,
    ms = DOMAIN_MS
  ): Promise<T | 'late'> {
    const going = call(AbortSignal.timeout(ms));
    // Its end is heard here too, so an answer that comes after the dialog was told is never an unhandled rejection.
    void going.then(
      () => settled?.(),
      () => settled?.()
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), ms + DOMAIN_GRACE_MS)));
    try {
      return await Promise.race([going, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Change the target's domains at its host with `write` (#2645): adding or removing one, or checking one, as Netlify
   * adds a domain again when it is asked after one waiting for its TXT record. Looked at under the project's write lock
   * first, as setting a variable is, so it goes to the target the author sees and no other: the same target for the way
   * the website goes out now, and no publish begun. An add or a removal (`hold`) is counted until the host's call is
   * over, so no publish starts and no target is chosen meanwhile; a check, of a domain the target already has, holds
   * nothing up.
   */
  private async hostingDomainWrite<T extends { ok: boolean }>(
    at: { s: ProjectSession; binding: HostingBinding; secrets: string[] },
    hold: boolean,
    write: (signal: AbortSignal, binding: HostingBinding) => Promise<T>
  ): Promise<T | HostingFailure> {
    const busy: HostingFailure = { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then try again.' };
    const changed: HostingFailure = {
      ok: false,
      code: 'not-bound',
      message: 'The site this project publishes to has changed. Check it, then try again.'
    };
    const unread: HostingFailure = {
      ok: false,
      code: 'failed',
      message: 'The site this project publishes to could not be checked. Try again.'
    };
    if (this.hosting.hostingRun) return busy;
    const writing = { owner: this.hosting.deployOwner(at.s) };
    // One add or removal at a time (#3327): another, from the dialog opened again meanwhile, would change the records
    // at a name the first is changing, or ask about what it is about to keep.
    if (
      hold &&
      [...this.hosting.hostingDomainWrites].some((w) => w.owner.projectId === writing.owner.projectId && w.owner.dir === writing.owner.dir)
    )
      return { ok: false, code: 'busy', message: 'Another change to the website’s domains is under way. Try again once it is done.' };
    if (hold) this.hosting.hostingDomainWrites.add(writing);
    let handed = false;
    const release = () => void this.hosting.hostingDomainWrites.delete(writing);
    try {
      let refused = null as HostingFailure | null;
      // The target as it is once this change holds the others off (#3327): what `write` acts on, rather than what was
      // read before, when another add or removal may still have been changing it.
      let fresh = null as HostingBinding | null;
      const fenced = await this.context
        .writeFence(at.s)(async () => {
          if (this.hosting.hostingRun) return void (refused = busy);
          const mode: HostingPublishMode = runsOnNode(at.s.state.site) ? 'full' : 'static';
          if (mode !== at.binding.mode) return void (refused = changed);
          let now: HostingBinding | null;
          try {
            now = await readDeployBinding(at.s.dir, this.hosting.deployOwner(at.s), mode);
          } catch {
            return void (refused = unread);
          }
          if (!now || now.id !== at.binding.id || now.connectionId !== at.binding.connectionId || !sameHostingTarget(now, at.binding))
            refused = changed;
          else fresh = now;
        })
        .then(
          (ok) => ok,
          () => 'failed' as const
        );
      if (refused) return refused;
      if (this.context.session !== at.s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
      if (fenced === 'failed') return unread;
      if (!fenced) return { ok: false, code: 'read-only', message: at.s.readOnly?.reason ?? READ_ONLY };
      const binding = fresh;
      if (!binding) return unread;
      handed = true;
      try {
        const r = await DomainSetup.domainBounded((signal) => write(signal, binding), release);
        return r === 'late' ? this.domainFailed(new HostingError('cancelled', 'Took too long.'), at.secrets) : r;
      } catch (e) {
        return this.domainFailed(e, at.secrets);
      }
    } finally {
      // Before the host was asked: nothing is under way. Once it was asked, the call's own end releases it.
      if (!handed) release();
    }
  }

  /** The author's own domains on the target the author confirmed (`bindingId`), as its host has them now (#2645). */
  hostingDomains(bindingId: unknown): Promise<HostingDomainsResult> {
    return timed(
      'controller.hostingDomains',
      () => this.hostingDomainsNow(bindingId),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingDomainsNow(bindingId: unknown): Promise<HostingDomainsResult> {
    try {
      const at = await this.hostingDomainTarget(bindingId);
      if ('ok' in at) return at;
      let listed: unknown;
      try {
        listed = await DomainSetup.domainBounded((signal) => at.adapter.listDomains!(at.token, at.target, signal, at.dns));
      } catch (e) {
        return this.domainFailed(e, at.secrets);
      }
      if (listed === 'late') return this.domainFailed(new HostingError('cancelled', 'Took too long.'), at.secrets);
      if (!Array.isArray(listed)) return { ok: false, code: 'failed', message: 'The host’s list of domains could not be read. Try again.' };
      const domains = listed.map((d) => shownDomain(d, at.secrets)).filter((d): d is HostingDomain => !!d);
      // None of them readable: said, rather than shown as a target with no domains.
      if (listed.length && !domains.length)
        return {
          ok: false,
          code: 'failed',
          message: 'The host’s answer about the site’s domains could not be read. Check again in a moment.'
        };
      // Each once, in the order the host gave them.
      return { ok: true, domains: domains.filter((d, i) => domains.findIndex((o) => o.name === d.name) === i) };
    } catch {
      return { ok: false, code: 'failed', message: 'The host’s list of domains could not be read. Try again.' };
    }
  }

  /**
   * Attach the domain the author typed to the target they confirmed (#2645), or report it again when the target has
   * it already. The host says which records it needs; the app never changes the domain's DNS or nameservers.
   */
  hostingAddDomain(request: unknown): Promise<HostingDomainResult> {
    return timed(
      'controller.hostingAddDomain',
      () => this.hostingDomainCall(request, 'add'),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  /** One domain on the target the author confirmed, as its host has it now: checked again on demand (#2645). */
  hostingCheckDomain(request: unknown): Promise<HostingDomainResult> {
    return timed(
      'controller.hostingCheckDomain',
      () => this.hostingDomainCall(request, 'check'),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingDomainCall(request: unknown, doing: 'add' | 'check'): Promise<HostingDomainResult> {
    const asked = DomainSetup.domainAsked(request);
    if (!asked)
      return {
        ok: false,
        code: 'invalid',
        message: 'That isn’t a domain name. Enter one like example.com or www.example.com, without https:// or a path.'
      };
    const { name } = asked;
    const replace = doing === 'add' ? DomainSetup.domainConfirmAsked(request, 'replace') : undefined;
    if (replace === null) return { ok: false, code: 'invalid', message: 'That is not a confirmation to replace DNS records.' };
    try {
      const at = await this.hostingDomainTarget(asked.bindingId, doing === 'add');
      if ('ok' in at) return at;
      // A saved secret typed as a domain is never sent to the host, nor said back.
      if (holdsSecretValue(name, at.secrets))
        return {
          ok: false,
          code: 'invalid',
          message: 'That isn’t a domain name. Enter one like example.com or www.example.com, without https:// or a path.'
        };
      return await this.hostingDomainWrite(at, doing === 'add', async (signal): Promise<HostingDomainResult> => {
        // When the call's time runs out (DOMAIN_MS, from about now): a redirect of its www stops short of it.
        const deadline = performance.now() + DOMAIN_MS - DOMAIN_WWW_SPARE_MS;
        let said: unknown;
        try {
          // Records in the name's way are replaced only when they are the very ones the author agreed to (#3327).
          said =
            doing === 'add'
              ? await at.adapter.addDomain!(
                  at.token,
                  at.target,
                  name,
                  signal,
                  replace
                    ? async (found) => {
                        if (found.domain !== name || this.domainConfirm(at, DomainSetup.replaceAsked(name, found)) !== replace)
                          return false;
                        // Never replaced unless they can be kept with the target, to put back: refused before anything changes.
                        const refusal = await this.replacedDnsRefusal(at, name, found);
                        if (refusal) throw new HostingError('failed', refusal);
                        return true;
                      }
                    : undefined,
                  at.dns
                )
              : await at.adapter.getDomain!(at.token, at.target, name, signal, at.dns);
        } catch (e) {
          if (e instanceof HostingDnsConflict && e.domain === name) return this.domainConflict(at, name, e);
          throw e;
        }
        const shown = await (async (): Promise<HostingDomainResult> => {
          const shownNow = DomainSetup.domainShown(said, name, at.secrets);
          // Where the add made the domain's record (#3352), said once with its answer.
          const added = doing === 'add' && shownNow.ok ? DomainSetup.addedShown(said, at.secrets) : undefined;
          const got = added && shownNow.ok ? { ...shownNow, added } : shownNow;
          const replaced =
            doing === 'add' && got.ok && said && typeof said === 'object'
              ? (said as { replaced?: HostingReplacedDns }).replaced
              : undefined;
          if (!got.ok || !replaced) return got;
          const it = replaced.records.length === 1 ? 'it' : 'them';
          // One holding a saved secret (as Cloudflare said it deleted it) is never kept, nor said.
          if (holdsSecretValue(replaced.records.map((r) => r.content).join('\n'), at.secrets))
            return {
              ...got,
              note: `Adding ${name} replaced its DNS records in Cloudflare, but SiteOrigin Builder could not keep ${it} with this project, so removing ${name} can’t put ${it} back.`
            };
          // Kept with the target, so removing the domain can offer to put them back; never lost unsaid when they can't be.
          if (await this.keepReplacedDns(at, name, replaced)) return got;
          const words = dnsRecordsInWords(replaced.records.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied })));
          return {
            ...got,
            note: redactSecrets(
              `Adding ${name} replaced ${words}, but SiteOrigin Builder could not keep ${it} with this project, so removing ${name} can’t put ${it} back. Note ${it} down if you may need ${it} again.`,
              at.secrets
            )
          };
        })();
        if (!shown.ok || doing !== 'add' || !asked.www || !at.adapter.redirectWww) return shown;
        // Its www, once the domain is on, in what is left of the call's time: whatever comes of it, the domain was added
        // (#3328), and said so before the call's own deadline could take that answer away.
        const late: HostingWwwRedirect = {
          status: 'skipped',
          reason: `www.${name} is not sent to ${name}: the host did not answer in time. Add ${name} again to try once more.`
        };
        const left = deadline - performance.now();
        if (left <= 0) return { ...shown, www: late };
        const stop = new AbortController();
        const stopping = setTimeout(() => stop.abort(), left);
        let timer: ReturnType<typeof setTimeout> | undefined;
        let www: HostingWwwRedirect | undefined;
        try {
          const ran = at.adapter.redirectWww(at.token, at.target, name, AbortSignal.any([signal, stop.signal]), at.dns);
          // A redirect still being made once the add is answered holds publishing and the choice of target, as the add's
          // own call does, until it is over; its end is heard here too, never an unhandled rejection.
          const writing = { owner: this.hosting.deployOwner(at.s) };
          this.hosting.hostingDomainWrites.add(writing);
          void ran.then(
            () => this.hosting.hostingDomainWrites.delete(writing),
            () => this.hosting.hostingDomainWrites.delete(writing)
          );
          const said = await Promise.race([
            ran,
            new Promise<'late'>((resolve) => (timer = setTimeout(() => resolve('late'), left + DOMAIN_WWW_GRACE_MS)))
          ]);
          www = said === 'late' ? late : DomainSetup.wwwShown(said, at.secrets);
        } catch {
          www = late;
        } finally {
          clearTimeout(timer);
          clearTimeout(stopping);
        }
        return www ? { ...shown, www } : shown;
      });
    } catch {
      return {
        ok: false,
        code: 'failed',
        message: doing === 'add' ? `${name} could not be added. Try again.` : `${name} could not be checked. Try again.`
      };
    }
  }

  /** A confirmation the editor sends back (#3327): none (undefined), one as the app makes them, or null when it is not one. */
  private static domainConfirmAsked(request: unknown, field: 'replace' | 'confirm'): string | undefined | null {
    const v = request && typeof request === 'object' ? (request as Record<string, unknown>)[field] : undefined;
    if (v === undefined) return undefined;
    return typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v) ? v : null;
  }

  /** What agreeing to replace the records in `name`'s way stands for: the zone, and each record as it is, by its ID. */
  private static replaceAsked(name: string, found: HostingDnsConflict): unknown[] {
    const records = found.records
      .map((r) => [r.id, r.type, r.content, r.proxied, r.ttl] as const)
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return ['replace', name, found.zone.id, records];
  }

  /**
   * A confirmation about a domain's DNS records (#3327), for this opening of the project and its target: the author's
   * answer stands for exactly what they were asked, and for no other project, folder or target.
   */
  private domainConfirm(at: { s: ProjectSession; binding: HostingBinding }, asked: unknown[]): string {
    let opening = this.hosting.envConfirmOpenings.get(at.s);
    if (!opening) this.hosting.envConfirmOpenings.set(at.s, (opening = randomUUID()));
    return createHmac('sha256', this.domainConfirmKey)
      .update(JSON.stringify([opening, at.s.dir, at.binding.id, at.binding.connectionId, ...asked]))
      .digest('base64url');
  }

  /**
   * The records in the way of `name` (#3327), as the author is asked whether to replace them: every one, with what
   * agreeing stands for. One holding a saved secret is never shown, nor kept with the target.
   */
  private domainConflict(
    at: { s: ProjectSession; binding: HostingBinding; secrets: string[] },
    name: string,
    e: HostingDnsConflict
  ): HostingDomainResult {
    const records: HostingDnsRecordInWay[] = e.records.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied }));
    const n = records.length;
    if (holdsSecretValue([e.zone.name, ...records.map((r) => r.value)].join('\n'), at.secrets))
      return {
        ok: false,
        code: 'failed',
        message: `${name} already has DNS records in Cloudflare that send it elsewhere. Remove ${n === 1 ? 'it' : 'them'} in Cloudflare’s DNS settings, then add the domain again.`
      };
    return {
      ok: false,
      code: 'dns-conflict',
      message: `${name} already has ${n === 1 ? 'a DNS record' : `${n} DNS records`} in the Cloudflare DNS of ${e.zone.name} that send${n === 1 ? 's' : ''} visitors somewhere else.`,
      zone: e.zone.name,
      records,
      confirm: this.domainConfirm(at, DomainSetup.replaceAsked(name, e))
    };
  }

  /**
   * Why the records in `found` would not be replaced (#3327): they could not be kept with the target as it is now, to put
   * back. Null when they could be. Asked before anything changes at the host; the write that keeps them checks again.
   */
  private async replacedDnsRefusal(
    at: { s: ProjectSession; binding: HostingBinding },
    name: string,
    found: HostingDnsConflict
  ): Promise<string | null> {
    const unkept = `The DNS records in the way of ${name} were not replaced, as SiteOrigin Builder could not keep them with this project to put back later. Try again.`;
    try {
      const owner = this.hosting.deployOwner(at.s);
      const all = await readDeployBindingsToReplace(at.s.dir, owner);
      const now = all[at.binding.mode];
      if (!now || now.id !== at.binding.id || !sameHostingTarget(now, at.binding)) return unkept;
      const entry: HostingReplacedDns = {
        zoneId: found.zone.id,
        records: found.records.map(({ type, content, proxied, ttl }) => ({ type, content, proxied, ttl }))
      };
      if (
        await deployBindingsFit(at.s.dir, owner, {
          ...all,
          [at.binding.mode]: { ...now, replacedDns: { ...now.replacedDns, [name]: entry } }
        })
      )
        return null;
      return `The DNS records in the way of ${name} were not replaced: this project already keeps as many replaced DNS records as it can, to put back when their domains are removed. Remove them in Cloudflare’s DNS settings, then add the domain again.`;
    } catch {
      return unkept;
    }
  }

  /**
   * Keep the records adding `name` replaced with the target the author confirmed (#3327), or let go of them (null):
   * written under the project's write lock, onto the target as it is now, and only while it is still that target. False
   * when they could not be.
   */
  private async keepReplacedDns(
    at: { s: ProjectSession; binding: HostingBinding },
    name: string,
    entry: HostingReplacedDns | null
  ): Promise<boolean> {
    let kept = false;
    try {
      await this.context.writeFence(at.s)(async () => {
        const owner = this.hosting.deployOwner(at.s);
        const all = await readDeployBindingsToReplace(at.s.dir, owner);
        const now = all[at.binding.mode];
        if (!now || now.id !== at.binding.id || !sameHostingTarget(now, at.binding)) return;
        const { [name]: was, ...rest } = now.replacedDns ?? {};
        if (!entry && !was) return void (kept = true);
        const replacedDns = entry ? { ...rest, [name]: entry } : rest;
        const { replacedDns: _before, ...target } = now;
        await writeDeployBindings(at.s.dir, owner, {
          ...all,
          [at.binding.mode]: Object.keys(replacedDns).length ? { ...target, replacedDns } : target
        });
        kept = true;
      });
    } catch {
      return false;
    }
    return kept;
  }

  /**
   * What removing the domain would do to its DNS (#3326), for the confirmation to say: read at the host now, and nothing
   * changed. A host that does not answer soon is `unknown`, so the author is never kept waiting for the question.
   */
  hostingDomainDns(request: unknown): Promise<HostingDomainDnsResult> {
    return timed(
      'controller.hostingDomainDns',
      () => this.hostingDomainDnsNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingDomainDnsNow(request: unknown): Promise<HostingDomainDnsResult> {
    const asked = DomainSetup.domainAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That isn’t a domain name.' };
    try {
      const at = await this.hostingDomainTarget(asked.bindingId);
      if ('ok' in at) return at;
      // What adding it replaced (#3327), which removing it can put back: kept with the target, and said as it is now.
      const kept = at.binding.replacedDns?.[asked.name] ?? null;
      const restore = kept
        ? {
            restore: kept.records.map((r) => ({ type: r.type, value: r.content, proxied: r.proxied })),
            confirm: this.domainConfirm(at, ['restore', asked.name, kept])
          }
        : {};
      if (!at.adapter.domainDns) return { ok: true, dns: { record: 'kept', www: 'kept' }, ...restore };
      const dns: unknown = await DomainSetup.domainBounded(
        (signal) => at.adapter.domainDns!(at.token, at.target, asked.name, signal, at.dns),
        undefined,
        DOMAIN_DNS_MS
      ).catch(() => null);
      const said = (dns && typeof dns === 'object' ? dns : {}) as Record<string, unknown>;
      const made = (v: unknown): HostingDnsMade => (v === 'made' || v === 'kept' ? v : 'unknown');
      return { ok: true, dns: { record: made(said.record), www: made(said.www) }, ...restore };
    } catch {
      return { ok: true, dns: { record: 'unknown', www: 'unknown' } };
    }
  }

  /**
   * Who runs the DNS the records named `names` go in (#3330), for the records help: best effort, apart from the host's
   * own calls so it holds none of them up. A name that is no record's, or holds a saved secret, is never asked of DNS.
   */
  async hostingDnsManager(names: unknown): Promise<DnsManager | null> {
    try {
      if (!this.context.session || this.context.closing || !Array.isArray(names) || !names.length || names.length > 8) return null;
      if (!names.every((n): n is string => typeof n === 'string' && recordName(n) && n.includes('.'))) return null;
      const secrets = await this.hosting.hostingSecretValues();
      if (!this.context.session || this.context.closing || names.some((n) => holdsSecretValue(n, secrets))) return null;
      return await this.hosting.hostingDns.managerOf(names);
    } catch {
      return null;
    }
  }

  /** Take the domain off the target the author confirmed (#2645): one it doesn't have is already off. */
  hostingRemoveDomain(request: unknown): Promise<HostingRemoveDomainResult> {
    return timed(
      'controller.hostingRemoveDomain',
      () => this.hostingRemoveDomainNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingRemoveDomainNow(request: unknown): Promise<HostingRemoveDomainResult> {
    const asked = DomainSetup.domainAsked(request);
    if (!asked) return { ok: false, code: 'invalid', message: 'That isn’t a domain name.' };
    const confirm = DomainSetup.domainConfirmAsked(request, 'confirm');
    if (confirm === null) return { ok: false, code: 'invalid', message: 'That is not a confirmation to remove the domain.' };
    const restore = (request as Record<string, unknown>).restore === true;
    try {
      const at = await this.hostingDomainTarget(asked.bindingId, true);
      if ('ok' in at) return at;
      return await this.hostingDomainWrite(at, true, async (signal, binding): Promise<HostingRemoveDomainResult> => {
        // The records adding it replaced (#3327), as kept once no other add or removal is under way. Ones kept, or kept
        // otherwise, since the author was asked (an add whose answer came after the question) are asked about again, so
        // they choose whether to put them back.
        const kept = binding.replacedDns?.[asked.name] ?? null;
        if (kept && confirm !== this.domainConfirm(at, ['restore', asked.name, kept]))
          return {
            ok: false,
            code: 'failed',
            message: `The DNS records adding ${asked.name} replaced were kept since you were asked. Remove it again to choose whether to put them back.`
          };
        // An answer to a question that offered them back, when none are kept now: asked again, never taken as Remove only.
        if (!kept && (confirm !== undefined || restore))
          return {
            ok: false,
            code: 'failed',
            message: `The DNS records adding ${asked.name} replaced are no longer kept with this project, so they can’t be put back. Remove it again to remove it only.`
          };
        const said = await at.adapter.removeDomain!(at.token, at.target, asked.name, signal, kept && restore ? kept : undefined, at.dns);
        // Off the target: what was kept to put back is let go of, whichever the author chose, and any not put back are
        // said in `left`. A domain the target lists again is still its own, and so is what adding it replaced.
        if (kept && !said?.listed) await this.keepReplacedDns(at, asked.name, null);
        // Off the target, whatever became of its DNS record: one still there is told, not taken as a failure (#3326).
        return { ok: true, ...(said?.left ? { left: redactSecrets(said.left, at.secrets) } : {}) };
      });
    } catch {
      return { ok: false, code: 'failed', message: `${asked.name} could not be removed. Try again.` };
    }
  }
}
