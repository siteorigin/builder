/**
 * Named destinations beside Production (#4559, #5720): listing, adding and changing them, and publishing to one, on a
 * path of its own that nothing of Production's is published by.
 */
import { app } from 'electron';
import { randomBytes } from 'node:crypto';
import type { ExportNote } from '@shared/api';
import { publishesBuiltinForms } from '@generator/builtin-forms';
import { PUBLISH_HISTORY_FILE, readPublishRecords } from '../publish-status';
import { publishDeployTarget, runsOnNode } from '@shared/deploy-target';
import { passwordProtected, sitePassword } from '@shared/site-visibility';
import { PAGES_PROTECTED_SINCE } from '@shared/route-protection';
import { ProjectSession } from '../project/session';
import { readRemoteState } from '../remote/binding';
import { readDeployBindings, readDeployDestinations, writeDeployDestinations, type DeployOwner } from '../hosting/binding';
import {
  HOSTING_DESTINATION_ID_RE,
  aliasForms,
  HOSTING_DESTINATIONS_MAX,
  PAGES_ALIAS_MAX,
  PRODUCTION_NAME,
  destinationAliasProblem,
  destinationClaim,
  destinationConflict,
  destinationNameOf,
  destinationNameProblem,
  hostingAliasable,
  targetPhrase,
  type HostingDestination,
  type HostingDestinationChange,
  type HostingDestinationReceipt,
  type HostingDestinationsResult,
  type HostingDestinationTarget
} from '@shared/hosting-destinations';
import { DESTINATION_PROTECTED, otherRepository, parseDestinationChange, productionClaims } from '../hosting/destinations';
import { HostingError, type AliasFacts, type DeployAlias, type EnvTarget } from '../hosting/provider';
import { deployBuilt, hostingStageOf } from '../hosting/publish';
import {
  HOSTING_KIND_MODES,
  hostingCan,
  hostingKindNoun,
  isHostingPublishMode,
  type HostingPublishMode,
  HOSTING_CANCELLED,
  HOSTING_CHANGED_SINCE_CHECKS,
  HOSTING_PROVIDER_LABELS,
  type HostingBinding,
  type HostingBindings,
  type HostingFailure,
  type HostingProviderId,
  type HostingPublishOutcome,
  type HostingPublishRequest,
  type HostingPublishResult,
  type HostingSite,
  type HostingStage
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { loadSettings } from '../settings';
import {
  READ_ONLY,
  STOPPED,
  HOSTING_WANTS_FULL,
  HOSTING_WANTS_STATIC,
  hostingHookNeedsServer,
  HOSTING_FORMS_NEED_SERVER,
  hostingModeMismatch,
  untilCalledOff,
  type BrokenPagesStop,
  type DeployHandoff,
  type SiteExportJob
} from './shared';
import { newlyProtected } from './hosting-publish-attempt';
import { HostingAccess, HOSTING_UPLOAD_WINDOW_MS } from './hosting-access';
import { HostingReceipts } from './hosting-receipts';

/** Keeps the named destinations, and publishes to them. */
export class DestinationPublishing extends HostingReceipts {
  /** The open project's named destinations (#4559), as kept: none for a copy of the project in another folder. */
  async hostingDestinations(): Promise<HostingDestinationsResult> {
    const s = this.context.session;
    if (!s) return { ok: false, code: 'closed', message: 'No project open.' };
    try {
      return { ok: true, destinations: await readDeployDestinations(s.dir, this.deployOwner(s)) };
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
  }

  /**
   * Add, rename or remove one of the open project's named destinations (#4559). Adding one resolves where it publishes
   * from what the host says (an alias on Production's static target, or a target of its own listed with its
   * connection) and refuses it when that is where Production, or another destination, publishes. Renaming changes its
   * name alone; removing it forgets it and what was published there, and removes nothing at the host.
   */
  async hostingChangeDestination(change: unknown): Promise<HostingDestinationsResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (this.hostingRun || this.destinationChanging || this.previewDiscarding || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then change the destinations.'
      };
    const c = parseDestinationChange(change);
    if (!c) return { ok: false, code: 'invalid', message: 'That is not a change to the destinations.' };
    this.destinationChanging = true;
    try {
      return await this.changeDestinationNow(s, c);
    } finally {
      this.destinationChanging = false;
    }
  }

  private async changeDestinationNow(s: ProjectSession, c: HostingDestinationChange): Promise<HostingDestinationsResult> {
    const owner = this.deployOwner(s);
    let resolved: { target: HostingDestinationTarget; mode: HostingPublishMode } | null = null;
    if (c.kind === 'add') {
      const found = await this.resolveDestinationTarget(s, c.target);
      if ('ok' in found) return found;
      resolved = found;
    }
    let result: HostingDestinationsResult | null = null;
    let removed: string | null = null;
    const wrote = await this.context
      .writeFence(s)(async () => {
        // A publish that began meanwhile keeps the destinations it was started with.
        if (this.hostingRun)
          return void (result = { ok: false, code: 'busy', message: 'Wait for the publish to finish, then change the destinations.' });
        const list = await readDeployDestinations(s.dir, owner);
        let next: HostingDestination[];
        if (c.kind === 'add') {
          const named = destinationNameProblem(
            c.name,
            list.map((d) => d.name)
          );
          if (named) return void (result = { ok: false, code: 'invalid', message: named });
          if (list.length >= HOSTING_DESTINATIONS_MAX)
            return void (result = {
              ok: false,
              code: 'invalid',
              message: `This project has ${HOSTING_DESTINATIONS_MAX} destinations, the most it keeps. Remove one to add another.`
            });
          const made: HostingDestination = {
            id: `hd_${randomBytes(12).toString('hex')}`,
            name: destinationNameOf(c.name),
            mode: resolved!.mode,
            target: resolved!.target,
            receipt: null
          };
          // Never one that would publish where Production, or another destination, publishes: compared with both of
          // Production's targets as they are read now, whole, so a damaged one stops it.
          const conflict = destinationConflict(destinationClaim(made), [
            ...productionClaims(await readDeployBindings(s.dir, owner)),
            ...list.map(destinationClaim)
          ]);
          if (conflict)
            return void (result = {
              ok: false,
              code: 'conflict',
              message: `${conflict} Choose another ${made.target.via === 'alias' ? 'alias' : 'site'} for ${made.name}.`
            });
          next = [...list, made];
        } else {
          const at = list.findIndex((d) => d.id === c.id);
          if (at < 0) return void (result = { ok: false, code: 'not-found', message: 'That destination was removed already.' });
          if (c.kind === 'rename') {
            const named = destinationNameProblem(
              c.name,
              list.filter((d) => d.id !== c.id).map((d) => d.name)
            );
            if (named) return void (result = { ok: false, code: 'invalid', message: named });
            next = list.map((d) => (d.id === c.id ? { ...d, name: destinationNameOf(c.name) } : d));
          } else {
            next = list.filter((d) => d.id !== c.id);
            removed = c.id;
          }
        }
        await writeDeployDestinations(s.dir, owner, next);
        result = { ok: true, destinations: next };
      })
      .then(
        () => true,
        (e: unknown) => {
          result ??= { ok: false, code: 'failed', message: (e as Error).message };
          return false;
        }
      );
    if (!wrote && !result) return { ok: false, code: 'closed', message: 'The project was closed before the destinations were changed.' };
    const done = !!result && (result as HostingDestinationsResult).ok;
    // What was published to it is forgotten only once it is no longer kept: a write refused leaves both as they were.
    if (done && removed) await this.exports.forgetDestination(s, removed).catch(() => undefined);
    if (done) void this.exports.refreshPublishing(s);
    return result ?? { ok: false, code: 'failed', message: 'The destinations could not be changed.' };
  }

  /**
   * Where a destination being added publishes (#4559), as the host says it: an alias on Production's static target,
   * which must still be the target the editor showed, or a target of its own, found in its connection's list and asked
   * what it serves now, which the author agrees to replace as they add it.
   */
  private async resolveDestinationTarget(
    s: ProjectSession,
    t: Extract<HostingDestinationChange, { kind: 'add' }>['target']
  ): Promise<{ target: HostingDestinationTarget; mode: HostingPublishMode } | HostingFailure> {
    const mode: HostingPublishMode = runsOnNode(s.state.site) ? 'full' : 'static';
    if (t.via === 'alias') {
      let prod: HostingBinding | null;
      try {
        prod = (await readDeployBindings(s.dir, this.deployOwner(s))).static;
      } catch (e) {
        return { ok: false, code: 'failed', message: (e as Error).message };
      }
      if (!prod || prod.id !== t.bindingId)
        return { ok: false, code: 'not-bound', message: 'Production’s site changed. Check it, then add the destination again.' };
      if (mode !== 'static' || prod.provider === 'web-server' || !hostingAliasable(prod.provider, prod.kind, 'static'))
        return {
          ok: false,
          code: 'unsupported-target',
          message:
            mode !== 'static'
              ? 'An alias takes a static site only. Choose a site of its own for the destination.'
              : `SiteOrigin Studio can’t publish at an alias of a ${hostingKindNoun(prod.kind)} on ${HOSTING_PROVIDER_LABELS[prod.provider]}. Choose a site of its own for the destination.`
        };
      const problem = destinationAliasProblem(t.alias, prod.provider, prod.siteName);
      if (problem) return { ok: false, code: 'invalid', message: problem };
      return {
        mode,
        target: {
          via: 'alias',
          connectionId: prod.connectionId,
          provider: prod.provider,
          accountId: prod.accountId,
          ...(prod.accountName ? { accountName: prod.accountName } : {}),
          kind: prod.kind,
          siteId: prod.siteId,
          siteName: prod.siteName,
          bindingId: prod.id,
          alias: t.alias
        }
      };
    }
    if (!HOSTING_KIND_MODES[t.kind].includes(mode))
      return {
        ok: false,
        code: 'unsupported-target',
        message:
          mode === 'full'
            ? `A ${hostingKindNoun(t.kind)} takes a static site only, and this website runs as a server. Choose another site.`
            : `A ${hostingKindNoun(t.kind)} takes a site with a server only, and this website is a static site. Choose another site.`
      };
    if (!hostingCan(this.hostingCapabilities(t.provider), t.kind, mode))
      return {
        ok: false,
        code: 'unsupported-target',
        message: `SiteOrigin Studio can’t publish this website to a ${hostingKindNoun(t.kind)} on ${HOSTING_PROVIDER_LABELS[t.provider]} yet.`
      };
    const access = await this.hostingAccess(t.provider, {
      connectionId: t.connectionId,
      chosen: true,
      need: HostingAccess.kindFeature(t.kind)
    });
    if ('ok' in access) return access;
    let site: HostingSite | undefined;
    let accountName: string | undefined;
    try {
      const listed = await access.adapter.listSites(access.token);
      site = (Array.isArray(listed?.sites) ? listed.sites : [])
        .map((x) => this.shownSite(access.adapter.id, x, access.secrets))
        .find((x): x is HostingSite => !!x && x.id === t.siteId && x.accountId === t.accountId && x.kind === t.kind);
      accountName = this.shownAccounts(access.adapter.id, listed?.accounts, access.secrets).find((a) => a.id === t.accountId)?.name;
    } catch (e) {
      return this.hostingFailed(e, access.secrets);
    }
    if (!site)
      return {
        ok: false,
        code: 'not-found',
        message: `${HOSTING_PROVIDER_LABELS[t.provider]} doesn’t list that ${hostingKindNoun(t.kind)} for this account. Choose it again from the list.`
      };
    // What it serves now, which the author agrees to replace by adding it: anything else served there later stops a
    // publish to it.
    const read = await this.hostingLive(
      access.adapter,
      access.token,
      { accountId: t.accountId, kind: t.kind, siteId: t.siteId },
      access.secrets
    );
    if ('code' in read) return read;
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    return {
      mode,
      target: {
        via: 'site',
        connectionId: access.connectionId,
        provider: t.provider,
        accountId: t.accountId,
        ...(accountName && accountName !== t.accountId ? { accountName } : {}),
        kind: t.kind,
        siteId: site.id,
        siteName: site.name,
        replaces: read.live?.deployId ?? null
      }
    };
  }

  /**
   * Publish the open project's website to one of its named destinations (#4559), and nothing else: built and checked as
   * a publish to Production is, sent to the destination's alias or target, and kept as its own receipt. Production's
   * targets, receipts, previews and records are never touched. It fails closed: before anything is built, and again just
   * before anything is sent, the destination is compared with Production's targets and every other destination, and with
   * the branches the host deploys from, and goes nowhere any of them publishes.
   */
  protected async hostingPublishDestinationNow(r: Partial<Record<keyof HostingPublishRequest, unknown>>): Promise<HostingPublishOutcome> {
    const fail = (code: HostingFailure['code'], message: string, warnings: string[] = []): HostingPublishResult => ({
      ok: false,
      code,
      message,
      warnings
    });
    const intent = r.intent as { destinationId?: unknown };
    const id = intent.destinationId;
    if (typeof id !== 'string' || !HOSTING_DESTINATION_ID_RE.test(id)) return fail('invalid', 'Choose the destination to publish to.');
    if (!isHostingPublishMode(r.mode)) return fail('invalid', 'Choose whether to publish a static site or a site with a server.');
    const mode = r.mode;
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
      return fail('invalid', 'That is not a publish ID.');
    if (r.published !== undefined && !(Array.isArray(r.published) && r.published.every((p) => typeof p === 'string')))
      return fail('invalid', 'That is not a list of published pages.');
    if (r.checked !== undefined && !(typeof r.checked === 'number' && Number.isSafeInteger(r.checked) && r.checked >= 0))
      return fail('invalid', 'That is not a revision of the project.');
    if (r.publicUrl !== undefined && typeof r.publicUrl !== 'string') return fail('invalid', 'That is not a Public URL.');
    // Nothing only Production is published with: a destination replaces only what it agreed to as it was added.
    if (r.force !== undefined || r.replaceLive !== undefined || r.replaceSite !== undefined || r.hostProtected !== undefined)
      return fail('invalid', 'A destination is published as it is, with nothing to replace or confirm.');
    const checked = r.checked as number | undefined;
    const published = r.published as string[] | undefined;
    const publicUrl = r.publicUrl as string | undefined;
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    if (this.previewDiscarding) return fail('busy', 'A preview is being discarded. Publish once it is done.');
    if (this.destinationChanging) return fail('busy', 'The destinations are being changed. Publish once that is done.');
    const s = this.context.session;
    if (this.settingEnv(s)) return fail('busy', 'A variable or a domain is being changed at the host. Publish once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = {
      id: (r.id as string | undefined) ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: null,
      finalizing: false
    };
    this.hostingRun = run;
    const { signal } = run.abort;
    const secretValues: string[] = [];
    const redact = (text: string) => redactSecrets(text, secretValues);
    const clean = (notes: ExportNote[]): ExportNote[] => notes.map((n) => ({ ...n, message: redact(n.message) }));
    const stopped = () =>
      signal.reason === STOPPED ? fail('cancelled', HOSTING_CANCELLED) : fail('closed', 'The project was closed before it was published.');
    const say = (stage: HostingStage, done?: number, total?: number) => {
      if (run.id && this.hostingRun === run && this.context.session === s && (!signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage, ...(done !== undefined && total !== undefined ? { done, total } : {}) });
    };
    const owner = this.deployOwner(s);
    try {
      const blocked = this.exports.exportBlocked();
      if (blocked) return fail(s.readOnly ? 'read-only' : 'failed', blocked.message);
      const demo = this.context.shopifyStop(s);
      if (demo) return fail('failed', demo);
      if ((runsOnNode(s.state.site) ? 'full' : 'static') !== mode) return fail('unsupported-target', hostingModeMismatch(mode));
      if (mode === 'static') {
        const hook = s.ownServerHook();
        // A form that sends with the built-in form handler needs a server as the site's own code does (#5503).
        const forms = publishesBuiltinForms(s.state);
        if (
          (hook || forms) &&
          publishDeployTarget(
            s.state.site,
            { routes: [], ...(hook ? { hook } : {}), forms },
            (await loadSettings()).settings.developerMode === true
          ) === 'node'
        )
          return fail('unsupported-target', hook ? hostingHookNeedsServer(hook) : HOSTING_FORMS_NEED_SERVER);
      }
      // A destination is no place for a website that asks for a password: nothing it is published with checks one.
      if (passwordProtected(s.state.site)) return fail('unsupported-target', DESTINATION_PROTECTED);
      // Where it publishes, compared with everything else the project publishes to, read whole: a damaged target, or
      // list, stops it rather than being taken as none.
      const where = await this.destinationAt(s, owner, id);
      if ('ok' in where) return { ...where, warnings: [] };
      const dest = where.destination;
      if (dest.mode !== mode)
        return fail(
          'unsupported-target',
          `${dest.name} was added for a ${dest.mode === 'full' ? 'site with a server' : 'static site'}, and this website is now ${mode === 'full' ? 'set to run as a server' : 'a static site'}. Remove ${dest.name} and add it again.`
        );
      run.provider = dest.target.provider;
      try {
        secretValues.push(...(await this.hostingSecretValues()));
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      const t = dest.target;
      const access = await this.hostingAccess(t.provider, { connectionId: t.connectionId, need: HostingAccess.kindFeature(t.kind) });
      if ('ok' in access) return { ...access, warnings: [] };
      if (mode === 'full' && !this.hostingServerBuilder)
        return fail('unavailable', 'Publishing a site with a server is not available yet. Export it to deploy by hand.');
      if (
        !hostingCan(this.hostingCapabilities(t.provider), t.kind, mode) ||
        (t.via === 'alias' && !hostingAliasable(t.provider, t.kind, mode))
      )
        return fail('unsupported-target', `SiteOrigin Studio can’t publish ${dest.name} to ${targetPhrase(t)} from the app.`);
      secretValues.push(access.token, ...access.secrets.filter((v) => !secretValues.includes(v)));
      let uploadedWith = access.token;
      const secrets = await this.exports.publicationSecrets(s);
      if ('failed' in secrets) return fail('failed', secrets.failed.replace('so it was not prepared', 'so it was not published'));
      secretValues.push(...secrets.values);
      if (signal.aborted || this.context.session !== s) return stopped();
      const target: EnvTarget = { accountId: t.accountId, kind: t.kind, siteId: t.siteId };
      // A target of its own serves what this destination last published there, what the author agreed to replace as
      // they added it, or nothing: anything else stops it, and the destination is added again to replace that.
      const liveGuard = async (): Promise<string | null> => {
        if (t.via !== 'site') return null;
        const read = await this.hostingLive(access.adapter, uploadedWith, target, secretValues, signal);
        if (signal.aborted) return HOSTING_CANCELLED;
        if ('code' in read) return read.message;
        const live = read.live?.deployId;
        const own = [dest.receipt?.deployId, t.replaces].filter((v): v is string => !!v);
        return !live || own.includes(live)
          ? null
          : `${targetPhrase(t)} serves a deployment ${dest.name} didn’t publish there, so nothing was published. Remove ${dest.name} and add it again to replace it.`;
      };
      const first = await liveGuard();
      if (first) return fail('failed', redact(first));
      if (signal.aborted || this.context.session !== s) return stopped();
      await untilCalledOff(this.context.copiesMade(), signal);
      if (signal.aborted || this.context.session !== s) return stopped();
      // The project's own Git publishing (#2289), read again just before the upload: a host that deploys from the
      // repository it pushes to must not meet it. One that can't be read is never taken as none.
      const readGit = (): Promise<{ url: string; branch: string } | null | 'unreadable'> =>
        readRemoteState(s.dir).then(
          (st) => (st ? { url: st.binding.url, branch: st.binding.branch } : null),
          () => 'unreadable' as const
        );
      let gitRemote = await readGit();
      /** Why the target can't be published to, for the project's Git publishing, as the host says it deploys `facts`. */
      const gitClash = (facts: AliasFacts, branchMeets: (branch: string) => boolean): string | null => {
        if (!facts.repoUrl || gitRemote === null) return null;
        if (gitRemote === 'unreadable')
          return `Where this project’s Git publishing pushes to couldn’t be read, so whether ${targetPhrase(t)} deploys ${dest.name} from it can’t be told.`;
        if (otherRepository(facts.repoUrl, gitRemote.url) || !branchMeets(gitRemote.branch)) return null;
        return t.via === 'alias'
          ? `This project’s Git publishing pushes to the branch ${gitRemote.branch}, which the host deploys at the same address as ${dest.name}’s alias ${t.alias}.`
          : `${targetPhrase(t)} deploys its live site from the branch ${gitRemote.branch} this project’s Git publishing pushes to, so publishing ${dest.name} there would replace it.`;
      };
      // Same destination, same target, and still clear of everything else, read again just before anything is sent.
      const stillClear = async (): Promise<HostingFailure | null> => {
        const again = await this.destinationAt(s, owner, id);
        if ('ok' in again) return again;
        if (JSON.stringify(again.destination.target) !== JSON.stringify(t))
          return {
            ok: false,
            code: 'not-bound',
            message: `${dest.name} changed while the website was built, so nothing was sent. Publish again.`
          };
        return null;
      };
      const job: SiteExportJob = {
        signal,
        stage: (stage) => {
          const said = hostingStageOf(stage);
          if (said) say(said.stage, said.done, said.total);
        },
        commit: () => undefined
      };
      const outcome: { result?: HostingPublishOutcome } = {};
      let notSent: (() => Promise<void>) | null = null;
      const deploy: DeployHandoff = async ({
        out,
        server: built,
        state,
        revision,
        notes,
        warn,
        browserCheck: checkedBuilt,
        checkPages,
        sent,
        netlifyForms,
        pagesForms,
        pagesRouteGate
      }) => {
        let browserCheck = checkedBuilt;
        let brokenPages: BrokenPagesStop | null = null;
        const fresh = await this.exports.publicationSecrets(s);
        if ('failed' in fresh) {
          outcome.result = fail(
            'failed',
            fresh.failed.replace('so it was not prepared', 'so it was not published'),
            clean(notes).map((n) => n.message)
          );
          return { ok: false, message: '', warnings: [] };
        }
        secretValues.push(...fresh.values.filter((v) => !secretValues.includes(v)));
        const pagesChecked = checkPages
          ? {
              checkPages: async () => {
                const opened = await checkPages();
                if (signal.aborted || this.context.session !== s)
                  return signal.reason === STOPPED
                    ? { ok: false as const, code: 'cancelled' as const, message: HOSTING_CANCELLED }
                    : { ok: false as const, code: 'closed' as const, message: 'The project was closed before it was published.' };
                if ('stop' in opened) {
                  brokenPages = opened.stop;
                  return { ok: false as const, code: 'build-failed' as const, message: opened.stop.message };
                }
                browserCheck = opened.browserCheck;
                const again = await this.exports.publicationSecrets(s);
                if ('failed' in again)
                  return {
                    ok: false as const,
                    code: 'failed' as const,
                    message: again.failed.replace('so it was not prepared', 'so it was not published')
                  };
                secretValues.push(...again.values.filter((v) => !secretValues.includes(v)));
                return { ok: true as const, secrets: again.values };
              }
            }
          : {};
        // The alias's guard (#4559), asked by the adapter with what the host says just before the deployment is made:
        // the branch the live site is deployed from, and the repository and branches it deploys from Git.
        // What the host last said of the target, for the Git check made again with Git publishing read last (beforeLive).
        let hostSaid: AliasFacts | null = null;
        const aliasMeets = (branch: string) => {
          if (t.via !== 'alias') return false;
          const max = t.provider === 'cloudflare' ? PAGES_ALIAS_MAX : 63;
          return aliasForms(branch, max).some((f) => aliasForms(t.alias, max).includes(f));
        };
        const alias: DeployAlias | undefined =
          t.via === 'alias'
            ? {
                name: t.alias,
                check: (facts) => {
                  hostSaid = facts;
                  return (
                    destinationConflict(destinationClaim(dest), [], {
                      productionBranch: facts.productionBranch,
                      branches: facts.branches ?? [],
                      ...(facts.allBranches ? { allBranches: true } : {})
                    }) ??
                    // The project's own Git branch, when the host deploys from the repository it pushes to (or the
                    // repository can't be told apart from it).
                    gitClash(facts, aliasMeets)
                  );
                }
              }
            : undefined;
        // A target of its own never deploys its live site from the branch the project's Git publishing pushes to.
        const ownMeets = (branch: string) => branch === hostSaid?.productionBranch;
        const destinationCheck = t.via === 'site' ? (facts: AliasFacts) => ((hostSaid = facts), gitClash(facts, ownMeets)) : undefined;
        const d = await deployBuilt({
          root: out,
          adapter: access.adapter,
          token: access.token,
          accountId: t.accountId,
          siteId: t.siteId,
          ...(built ? { server: { build: built.build, within: built.within, kind: t.kind } } : {}),
          secrets: secretValues,
          signal,
          stage: say,
          packaging: t.kind === 'worker' ? `${app.getVersion()}\0${new Date().toISOString().slice(0, 10)}` : app.getVersion(),
          ...(alias ? { alias } : {}),
          ...(destinationCheck ? { destinationCheck } : {}),
          // A target of its own that still serves what this destination last published, built the same: nothing is sent.
          ...(t.via === 'site'
            ? {
                unchanged: {
                  kind: t.kind,
                  last: async () => {
                    const now = await this.destinationAt(s, owner, id);
                    const receipt = 'ok' in now ? null : now.destination.receipt;
                    if (!receipt) return null;
                    // A publish since that was never heard to finish may still go live in its place: the website is sent.
                    await this.exports.publishingWrites;
                    const read = await readPublishRecords(s.local(PUBLISH_HISTORY_FILE)).catch(() => null);
                    // Nor when what was last recorded of it can't be read: the website is sent.
                    const record = read && !read.unread ? read.records.destinations?.[id] : undefined;
                    if (!record || record.unconfirmed) return null;
                    return { digest: receipt.digest, deployId: receipt.deployId };
                  }
                }
              }
            : {}),
          // Its own Netlify site's form detection is its own to turn on; an alias leaves Production's site as it is.
          ...(netlifyForms && t.via === 'site' ? { netlifyForms: true, warn: (message: string) => warn(message) } : {}),
          ...(pagesForms ? { pagesForms: true } : {}),
          ...(pagesRouteGate ? { pagesRouteGate: true } : {}),
          ...pagesChecked,
          uploadToken: async () => {
            const renewed = await this.hostingAccess(t.provider, {
              connectionId: t.connectionId,
              minValidMs: HOSTING_UPLOAD_WINDOW_MS,
              need: HostingAccess.kindFeature(t.kind)
            });
            if ('ok' in renewed) return renewed;
            secretValues.push(...renewed.secrets.filter((v) => !secretValues.includes(v)));
            uploadedWith = renewed.token;
            return { ok: true as const, token: renewed.token, secrets: renewed.secrets };
          },
          beforeUpload: async () => {
            const gone = () => this.context.session !== s || this.context.closing;
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            if (!(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
            if (passwordProtected(s.state.site)) return { ok: false, code: 'unsupported-target', message: DESTINATION_PROTECTED };
            const stop = await stillClear();
            if (stop) return stop;
            gitRemote = await readGit();
            notSent = await this.exports.destinationSending(s, id);
            const changed = await liveGuard();
            if (changed) return { ok: false, code: 'failed', message: changed };
            if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
            return null;
          },
          // Last, before the deployment is made: still not Password protected (turned on while the files went up), and a
          // target of its own still serving only what it may replace.
          beforeLive: async () => {
            const changed = await liveGuard();
            if (changed) throw new HostingError('failed', changed);
            // The project's Git publishing read once more, against what the host said last.
            gitRemote = await readGit();
            if (signal.aborted) throw new HostingError('cancelled', HOSTING_CANCELLED);
            const clash = hostSaid ? gitClash(hostSaid, t.via === 'alias' ? aliasMeets : ownMeets) : null;
            if (clash) throw new HostingError('conflict', `${clash} Nothing was published.`);
            if (passwordProtected(s.state.site)) throw new HostingError('unsupported-target', DESTINATION_PROTECTED);
            // Some pages protected (#5516): never put live with a password changed since the build, or open at a page
            // protected since.
            if (pagesRouteGate && sitePassword(s.state.site)?.hash !== sitePassword(state.site)?.hash)
              throw new HostingError(
                'failed',
                'The site’s password changed while it was being published, so the website wasn’t put live with the old one. Publish again.'
              );
            if (t.kind === 'pages' && newlyProtected(state, s.state)) throw new HostingError('failed', PAGES_PROTECTED_SINCE);
          },
          beforeRetry: () => {
            if (passwordProtected(s.state.site)) throw new HostingError('unsupported-target', DESTINATION_PROTECTED);
          }
        });
        const warnings = clean(notes).map((n) => n.message);
        if (!d.ok) {
          const broken = d.code === 'build-failed' ? (brokenPages as BrokenPagesStop | null) : null;
          // Known not to have gone: the destination still holds what it held.
          if (d.code !== 'outcome-unknown' && !d.mayBeLive) await (notSent as (() => Promise<void>) | null)?.();
          outcome.result = broken
            ? fail('build-failed', redact(broken.message), broken.warnings.map(redact))
            : { ...fail(d.code, d.message, warnings), ...(d.permission ? { permission: d.permission } : {}) };
          return { ok: false, message: '', warnings: [] };
        }
        run.finalizing = true;
        say('finalize');
        if ('upToDate' in d) {
          // Still what it was sent last: recorded again as built now (a hand-written edit that builds the same, say),
          // with the delivery and time it went out at, so its row no longer shows changes waiting.
          if (dest.receipt)
            await this.exports.recordDestinationPublished(
              s,
              id,
              { url: dest.receipt.url, delivery: dest.receipt.deployId, publishedAt: dest.receipt.publishedAt },
              sent,
              warn
            );
          else await (notSent as (() => Promise<void>) | null)?.();
          void this.exports.refreshPublishing(s);
          const shown = clean(notes);
          outcome.result = {
            ok: true,
            destination: dest,
            upToDate: true,
            receiptSaved: true,
            warnings: shown.map((n) => n.message),
            notes: shown,
            ...(browserCheck ? { browserCheck } : {}),
            ...this.exports.laterEdits(s, state)
          };
          return { ok: true, message: '', warnings: [] };
        }
        const receipt: HostingDestinationReceipt = {
          url: d.outcome.url,
          deployId: d.outcome.deployId,
          digest: d.digest,
          revision,
          publishedAt: new Date().toISOString()
        };
        const kept = await this.recordDestinationReceipt(s, owner, id, t, receipt);
        if (!kept)
          warn(`${dest.name} has the website, but the project could not record it, so it may show changes as not published there.`);
        await this.exports.recordDestinationPublished(
          s,
          id,
          { url: receipt.url, delivery: receipt.deployId, publishedAt: receipt.publishedAt },
          sent,
          warn
        );
        // Its own row in the Publish menu says so now, not at the next edit.
        void this.exports.refreshPublishing(s);
        const shown = clean(notes);
        outcome.result = {
          ok: true,
          destination: kept ?? { ...dest, receipt },
          receiptSaved: !!kept,
          warnings: shown.map((n) => n.message),
          notes: shown,
          ...(browserCheck ? { browserCheck } : {}),
          ...this.exports.laterEdits(s, state)
        };
        return { ok: true, message: '', warnings: [] };
      };
      const built = await this.exports.withStaging((staging) =>
        this.exports.buildFromStaging(s, staging, '', 'folder', published, {
          job,
          deploy: {
            mode,
            provider: t.provider,
            server: mode === 'full' ? this.hostingServerBuilder : null,
            handoff: deploy,
            keepAuthored: true,
            publicUrl,
            ...(checked !== undefined ? { checked } : {})
          }
        })
      );
      if (outcome.result) return outcome.result;
      if (signal.aborted) return stopped();
      if (built.message === HOSTING_WANTS_FULL || built.message === HOSTING_WANTS_STATIC) return fail('unsupported-target', built.message);
      if (built.message === HOSTING_CHANGED_SINCE_CHECKS) return fail('busy', built.message);
      return fail('build-failed', redact(built.message), built.warnings.map(redact));
    } catch (e) {
      return fail('failed', redact(`The website could not be published: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }

  /**
   * The destination `id` (#4559) as kept, and still clear of everything else the project publishes to: Production's
   * targets either way, and every other destination; an alias still on the Production target it was added for. Read
   * whole, so a target or list that can't be read stops it.
   */
  private async destinationAt(
    s: ProjectSession,
    owner: DeployOwner,
    id: string
  ): Promise<{ destination: HostingDestination } | HostingFailure> {
    let bindings: HostingBindings;
    let list: HostingDestination[];
    try {
      [bindings, list] = await Promise.all([readDeployBindings(s.dir, owner), readDeployDestinations(s.dir, owner)]);
    } catch (e) {
      return { ok: false, code: 'failed', message: `${(e as Error).message} Nothing was published.` };
    }
    const destination = list.find((d) => d.id === id);
    if (!destination) return { ok: false, code: 'not-found', message: 'That destination was removed. Choose another.' };
    const t = destination.target;
    if (t.via === 'alias') {
      const prod = bindings.static;
      if (
        !prod ||
        prod.id !== t.bindingId ||
        prod.provider !== t.provider ||
        prod.accountId !== t.accountId ||
        prod.kind !== t.kind ||
        prod.siteId !== t.siteId
      )
        return {
          ok: false,
          code: 'not-bound',
          message: `${PRODUCTION_NAME}’s site changed since ${destination.name} was added at an alias of it, so nothing was published. Remove ${destination.name} and add it again.`
        };
    }
    const conflict = destinationConflict(destinationClaim(destination), [...productionClaims(bindings), ...list.map(destinationClaim)]);
    if (conflict) return { ok: false, code: 'conflict', message: `${conflict} Nothing was published, so ${PRODUCTION_NAME} is unchanged.` };
    return { destination };
  }

  /**
   * Keep `receipt` as the destination's (#4559), only while it is still the destination it was published to, at the same
   * target: what the author agreed to replace as it was added is spent. Resolves with the destination as kept, or null.
   */
  private async recordDestinationReceipt(
    s: ProjectSession,
    owner: DeployOwner,
    id: string,
    target: HostingDestinationTarget,
    receipt: HostingDestinationReceipt
  ): Promise<HostingDestination | null> {
    let kept: HostingDestination | null = null;
    await this.context
      .writeFence(s)(async () => {
        const list = await readDeployDestinations(s.dir, owner);
        const now = list.find((d) => d.id === id);
        if (!now || JSON.stringify(now.target) !== JSON.stringify(target)) return;
        const next: HostingDestination = {
          ...now,
          receipt,
          target: now.target.via === 'site' ? { ...now.target, replaces: null } : now.target
        };
        await writeDeployDestinations(
          s.dir,
          owner,
          list.map((d) => (d.id === id ? next : d))
        );
        kept = next;
      })
      .catch(() => undefined);
    return kept;
  }
}
