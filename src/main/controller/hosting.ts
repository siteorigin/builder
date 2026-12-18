/**
 * Publishing straight to a hosting provider or the author's own web server, moved out of the Controller (#3714). This
 * file is the publish itself: what it is asked for, the target it checks, and the website it builds and sends.
 *
 * HostingPublishing is one object made of layers (#5720), each a class that extends the one before it and uses only
 * those before it:
 * - hosting-state.ts: what every layer shares, the one publish under way among it;
 * - hosting-access.ts: signing a call in to a host, and reading its answer;
 * - hosting-connections.ts: connecting, signing in and disconnecting (#2492);
 * - hosting-sites.ts: the site a project publishes to, its address and its visitors;
 * - hosting-web-server.ts: the web server's folders, credential and apps;
 * - hosting-former.ts: taking up where the project published before;
 * - hosting-receipts.ts: what went live, and Check what's live;
 * - hosting-destinations.ts: named destinations and publishing to them;
 * - hosting-env.ts: a full site's variables, and the publish scripts;
 * - hosting-releases.ts: previews discarded, rollbacks and app restarts;
 * - hosting-publish-send.ts: sending what a publish built (its state is hosting-publish-attempt.ts).
 */
import { designSeen, onDesignAsked } from '../design-asked';
import type { ExportNote, ExportResult } from '@shared/api';
import type { ProjectState } from '@shared/types';
import { isHoldingWebsite } from '@generator/holding';
import { publishesBuiltinForms } from '@generator/builtin-forms';
import { publishDeployTarget, runsOnNode } from '@shared/deploy-target';
import { WEB_SERVER_APP_SETUP_NEEDED, webServerAppAwaitsSetup, webServerNodeUnavailableMessage } from '@shared/web-server-app';
import { answersUnavailable, holdingServerOf, isPasswordHost, passwordProtected, passwordPublishStop } from '@shared/site-visibility';
import { PAGES_PREVIEW_ROUTES_PROTECTED, pagesRouteGated } from '@shared/route-protection';
import { readDeployBinding } from '../hosting/binding';
import { isRecordLike } from '../hosting/destinations';
import { HostingError, HostingPermissionRequired, type EnvTarget, type HostingProviderAdapter } from '../hosting/provider';
import { hostingStageOf } from '../hosting/publish';
import { declaredScripts, linkChanged, publishHookEnv, readPackageJson, runPublishHooks, stagedLinks } from '../hosting/publish-hooks';
import { checkTarget } from '../hosting/target-check';
import type { WebServerLog } from '../hosting/web-server-log';
import type { WebServerHostAdapter } from '../hosting/web-server-host';
import {
  hostingCanPreview,
  ownDeployIds,
  receiptDeployIds,
  hostingCan,
  hostingKindNoun,
  HOSTING_CANCELLED,
  HOSTING_CHANGED_SINCE_CHECKS,
  HOSTING_PROVIDER_LABELS,
  type HostingBinding,
  type HostingCancelResult,
  type HostingLiveFailure,
  type HostingFailure,
  type HostingPublishOutcome,
  type HostingPublishRequest,
  type HostingPublishResult,
  type HostingStage
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { npmCliPath, projectEnv } from '../runtime/manager';
import { toolsLocation } from '../runtime/project-tools';
import { loadSettings } from '../settings';
import { listEndpoints } from '../project/endpoints';
import { timed } from '../perf';
import {
  STOPPED,
  sameHostingTarget,
  HOSTING_WANTS_FULL,
  HOSTING_WANTS_STATIC,
  hostingHookNeedsServer,
  HOSTING_FORMS_NEED_SERVER,
  hostingModeMismatch,
  untilCalledOff,
  type SiteExportJob
} from './shared';
import {
  fail,
  readPublishRequest,
  type BuiltWebsite,
  type PublishAttempt,
  type PublishScriptRunner,
  type SendPlan,
  type TargetedPublish
} from './hosting-publish-attempt';
import { sameDeployTarget, samePrint, type EditorialDeployGuard } from '../editorial/deploy';
import { HostingState } from './hosting-state';
import { HostingAccess, HOSTING_UPLOAD_WINDOW_MS } from './hosting-access';
import { WebServerSetup } from './hosting-web-server';
import { PublishSending, PREVIEW_PROTECTED, PREVIEW_GONE } from './hosting-publish-send';

export { HOSTING_UPLOAD_WINDOW_MS } from './hosting-access';

/** Today on this computer's calendar (YYYY-MM-DD), as the starter's vite.config.js says the day a website is built. */
const calendarDay = (now = new Date()) =>
  `${String(now.getFullYear()).padStart(4, '0')}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

/** Publishes the open project's website to a hosting provider or the author's own web server. */
export class HostingPublishing extends PublishSending {
  /**
   * Publish the open project's website straight to the site it is bound to (#2492): built and checked as the website
   * export does it, searched for the user's secrets, uploaded through the provider's adapter, and, once the provider
   * confirms it went live, recorded as the target's receipt. Only to the target the author confirmed (`bindingId`):
   * one changed meanwhile is never published to. Only the way the author chose (`mode`, #2522), when it is Site
   * settings › Deployment's and the target's, and the host can take it: a full site is built by hostingServerBuilder
   * with the host's adapter and handed over with its server code. `published` is as exportStatic's. With `id`, its
   * stages are sent as `hosting:progress` events carrying it, and hostingCancel(id) calls it off until it is being
   * recorded.
   */
  hostingPublish(request: HostingPublishRequest & { intent?: undefined }): Promise<HostingPublishResult>;
  hostingPublish(request: unknown, editorial?: EditorialDeployGuard): Promise<HostingPublishOutcome>;
  hostingPublish(request: unknown, editorial?: EditorialDeployGuard): Promise<HostingPublishOutcome> {
    const logged: { log?: WebServerLog } = {};
    const publish = async () => {
      // A named destination (#4559): published on its own path, which nothing of Production's is published by.
      const asked = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingPublishRequest, unknown>>;
      if (isRecordLike(asked.intent) && asked.intent.kind === 'destination')
        return editorial
          ? ({
              ok: false,
              code: 'invalid',
              message: 'That is not a way to publish a contributor’s approval.',
              warnings: []
            } as HostingPublishResult)
          : this.hostingPublishDestinationNow(asked);
      const r = await this.hostingPublishNow(request, logged, editorial);
      // A preview goes to no web server (#3882), nor a destination (#4559).
      if ('preview' in r || 'destination' in r) return r;
      // A receipt means the server has it, whatever its check there said.
      if (r.ok) logged.log?.note(`done: ${r.upToDate ? 'up to date, so nothing was sent' : 'published'}`);
      // An unknown outcome is always said in the app's own words, so they are never left out.
      else if (r.code === 'outcome-unknown') logged.log?.note(`not published (${r.code}): ${r.message}`);
      else logged.log?.note(`${'receipt' in r ? 'published, but' : 'not published'} (${r.code})`, r.message);
      return r;
    };
    // The design it was asked for (#5406): a switch landing before the project is captured stops it.
    const seen = request && typeof request === 'object' ? designSeen((request as { designSeen?: unknown }).designSeen) : undefined;
    return onDesignAsked(this.context.session, seen, () =>
      timed('controller.hostingPublish', publish, (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))()
    );
  }

  /**
   * Publish a contributor's approval unattended (#4341), and nothing else: only while the target serves exactly the
   * deployment `guard.baseline` names, and only a website built from a capture that is exactly the approved one
   * (EditorialDeployGuard). The main process's alone: nothing the editor sends reaches it.
   */
  publishEditorial(request: HostingPublishRequest & { intent?: undefined }, guard: EditorialDeployGuard): Promise<HostingPublishOutcome> {
    return this.hostingPublish(request, guard);
  }

  /** `logged` gets the publish's log once it is known to go to a web server (#3334). */
  private async hostingPublishNow(
    request: unknown,
    logged: { log?: WebServerLog },
    editorial?: EditorialDeployGuard
  ): Promise<HostingPublishOutcome> {
    const asked = readPublishRequest(request, !!editorial);
    if ('ok' in asked) return asked;
    const { mode } = asked;
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    if (this.previewDiscarding) return fail('busy', 'A preview is being discarded. Publish once it is done.');
    if (this.destinationChanging) return fail('busy', 'The destinations are being changed. Publish once that is done.');
    const s = this.context.session;
    if (s && this.webServerSaving.has(s)) return fail('busy', 'The web server is being saved. Publish once it is done.');
    if (s && this.publishHooksSaving.has(s)) return fail('busy', 'The publish scripts are being saved. Publish once they are.');
    if (s && mode === 'full' && this.webServerTestingFull.has(s))
      return fail('busy', 'The web server is being tested for the site with a server. Publish once it is done.');
    if (this.settingEnv(s)) return fail('busy', 'A variable or a domain is being changed at the host. Publish once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    // Registered before anything is waited for, so calling it off, or the project closing, stops it at any point.
    // `closed` ends what is still done once the host has the deployment (its check there): only the project closing does.
    const run: NonNullable<HostingState['hostingRun']> = {
      id: asked.id ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: null,
      finalizing: false
    };
    this.hostingRun = run;
    const { signal } = run.abort;
    // Every value it must never say: the user's secrets, the provider's token among them, once they are read.
    const secretValues: string[] = [];
    const redact = (text: string) => redactSecrets(text, secretValues);
    const clean = (notes: ExportNote[]): ExportNote[] => notes.map((n) => ({ ...n, message: redact(n.message) }));
    const stopped = () =>
      signal.reason === STOPPED ? fail('cancelled', HOSTING_CANCELLED) : fail('closed', 'The project was closed before it was published.');
    let lastStage: HostingStage | null = null;
    const say = (stage: HostingStage, done?: number, total?: number) => {
      if (stage !== lastStage) logged.log?.note(`publish stage: ${stage}`);
      lastStage = stage;
      // Said only to the editor of the project it is publishing, and never once it was called off.
      if (run.id && this.hostingRun === run && this.context.session === s && (!signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage, ...(done !== undefined && total !== undefined ? { done, total } : {}) });
    };
    try {
      const t = await this.targetedPublish({ s, asked, logged, editorial, run, signal, secretValues, redact, clean, stopped, say });
      if ('ok' in t) return t;
      return await this.buildAndSend(t);
    } catch (e) {
      return fail('failed', redact(`The website could not be published: ${e instanceof Error ? e.message : String(e)}`));
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }

  /** What `attempt` publishes to, read and checked before anything is built; or why it may not be published. */
  private async targetedPublish(attempt: PublishAttempt): Promise<TargetedPublish | HostingPublishResult> {
    const { s, asked, logged, editorial, run, signal, secretValues, stopped } = attempt;
    const { mode, intent, preview, promote, hostProtected } = asked;
    const blocked = this.exports.exportBlocked();
    if (blocked) return fail(s.readOnly ? 'read-only' : 'failed', blocked.message);
    // A demo store's website goes out only as a demo the author chose, labelled so on every page (#3218).
    const demo = this.context.shopifyStop(s);
    if (demo) return fail('failed', demo);
    // The way the author chose is Site settings › Deployment's: a website set to run as a server goes out as a full site.
    if ((runsOnNode(s.state.site) ? 'full' : 'static') !== mode) return fail('unsupported-target', hostingModeMismatch(mode));
    // A server hook of the author's own that came after the editor last looked (#2798): a static site would go out
    // without it running, so it goes nowhere until Publish to web has followed the pick and said so.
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
    const owner = this.deployOwner(s);
    let binding: HostingBinding | null;
    try {
      binding = await readDeployBinding(s.dir, owner, mode);
    } catch (e) {
      return fail('failed', (e as Error).message);
    }
    if (!binding)
      return fail(
        'not-bound',
        mode === 'full'
          ? 'Choose where this project publishes with a server first.'
          : 'Choose the site this project publishes its static site to first.'
      );
    if (binding.id !== asked.bindingId)
      return fail('not-bound', 'The site this project publishes to has changed. Check it, then publish again.');
    // Password protected (#2618): nothing is built or sent but to Cloudflare, which checks the password built into the
    // website (#2619), or to a host whose own protection the author confirmed is on (#2620).
    const provider = binding.provider;
    const passwordStop = (site: ProjectState['site']) =>
      passwordPublishStop(site, provider, HOSTING_PROVIDER_LABELS[provider], hostProtected);
    const locked = passwordStop(s.state.site);
    if (locked) return fail('unsupported-target', locked);
    // A preview (#3882) of a Password protected website would be one without its password asked, or a password check
    // set up in the live site's settings: none is made.
    if (preview && passwordProtected(s.state.site)) return fail('unsupported-target', PREVIEW_PROTECTED);
    // Nor of a Pages project's website with password protected pages (#5516): fail closed covers its live site alone.
    if (preview && pagesRouteGated(s.state, binding.kind)) return fail('unsupported-target', PAGES_PREVIEW_ROUTES_PROTECTED);
    // Published live, a preview is the target's own, as it was kept: never one replaced or discarded since.
    const promoted = promote && binding.preview?.deployId === promote ? binding.preview : null;
    // Said as a failure of its own: the target is still there (not-found would have it looked for again).
    if (promote && !promoted) return fail('failed', PREVIEW_GONE);
    // The day a preview is built for, and so the day it is built for again when published live: dated lists of
    // entries go live as they were previewed, whichever day that is.
    const buildDay = preview ? calendarDay() : promoted?.day;
    // And the moment (#5504): a scheduled entry whose time came since the preview goes live with the next publish.
    const buildAt = preview ? Date.now() : promoted?.at;
    // A target chosen for the other way of publishing is never published to this way: the author chooses one again.
    if (binding.mode !== mode)
      return fail(
        'unsupported-target',
        `The site this project publishes to was chosen for a ${binding.mode === 'full' ? 'site with a server' : 'static site'}. Choose a site for the ${mode === 'full' ? 'site with a server' : 'static site'}, then publish again.`
      );
    // A web server's Node.js app (#3343): never one whose server was found since to run no Node.js apps, nor one the
    // author sets up in cPanel before they say it is set up. Nothing is signed in to or built.
    if (binding.app?.nodeUnavailable)
      return fail('unsupported-target', webServerNodeUnavailableMessage(binding.app.nodeUnavailable, binding.app.minNode));
    if (webServerAppAwaitsSetup(binding)) return fail('invalid', WEB_SERVER_APP_SETUP_NEEDED);
    // Unattended (#4341), nothing a script of the author's would do was approved: such a site waits for its author,
    // Developer mode or not (what its scripts made may be what is live there now).
    if (editorial && binding.publishHooks)
      return fail('failed', 'This site runs its own scripts when it is published, so its author publishes it from SiteOrigin Studio.');
    run.provider = binding.provider;
    // The project's own scripts this publish runs (#4560): only in Developer mode, and kept for it while it is off.
    const hooks = binding.publishHooks && (await loadSettings()).settings.developerMode === true ? binding.publishHooks : null;
    // Every secret saved as the publish starts, before a renewal can replace any: one retired since is still searched for.
    try {
      secretValues.push(...(await this.hostingSecretValues()));
    } catch (e) {
      return fail('failed', (e as Error).message);
    }
    // A folder on the author's own web server (#2659): signed in to with the credential kept for this target alone.
    let web: WebServerHostAdapter | null = null;
    if (binding.server) {
      // Replacing the website found in the folder is agreed to for the server it was found on: a target saved to sign
      // in another way since (#3294) is asked again, as that server's folder may hold another website.
      const found = this.webServerFound.get(binding.id);
      const replaceSite = asked.replaceSite && found?.s === s && found.endpoint === HostingState.webServerEndpoint(binding.server);
      const ready = await this.webServerHostFor(s, binding, replaceSite, logged, replaceSite ? (found?.app ?? null) : null);
      if ('ok' in ready) return { ...ready, warnings: [] };
      web = ready;
    }
    // Only with the connection the target was chosen with: another account's never publishes to it.
    const access = web
      ? { adapter: web as HostingProviderAdapter, token: '', connectionId: binding.connectionId, secrets: web.secrets }
      : await this.hostingAccess(binding.provider, {
          connectionId: binding.connectionId,
          need: HostingAccess.kindFeature(binding.kind)
        });
    if ('ok' in access) return { ...access, warnings: [] };
    // The app builds a full site only once it has a builder for one (#2523, #2524).
    if (mode === 'full' && !this.hostingServerBuilder)
      return fail(
        'unavailable',
        'Publishing a site with a server is not available yet. Publish it as a static site, or export it to deploy by hand.'
      );
    // The host, and the app, can take this way of publishing to this kind of target: else nothing is built.
    if (!hostingCan(this.hostingCapabilities(binding.provider), binding.kind, mode))
      return fail(
        'unsupported-target',
        mode === 'full'
          ? `This host cannot publish a site with a server to a ${hostingKindNoun(binding.kind)} from the app yet, so nothing was published. Publish it as a static site, or export it to deploy by hand.`
          : `This host cannot take a static site in a ${hostingKindNoun(binding.kind)} from the app yet, so nothing was published.`
      );
    if (intent && !hostingCanPreview(this.hostingCapabilities(binding.provider), binding.kind, mode))
      return fail(
        'unsupported-target',
        `SiteOrigin Studio can’t publish a preview to a ${hostingKindNoun(binding.kind)} on ${HOSTING_PROVIDER_LABELS[binding.provider]}, so nothing was published.`
      );
    const server = mode === 'full' ? this.hostingServerBuilder : null;
    if (access.token) secretValues.push(access.token);
    if (web) secretValues.push(...web.secrets);
    const upload: TargetedPublish['upload'] = { token: access.token, notSent: null };
    const secrets = await this.exports.publicationSecrets(s);
    if ('failed' in secrets) return fail('failed', secrets.failed.replace('so it was not prepared', 'so it was not published'));
    secretValues.push(...secrets.values);
    if (signal.aborted || this.context.session !== s) return stopped();
    const bound = binding;
    // Unattended (#4341), only to the very target last published to from here, whatever the binding's file says now.
    if (editorial && !sameDeployTarget(bound, editorial.target))
      return fail('failed', 'The site this project is bound to is not the one last published from here.');
    // The same target, by its binding and by what it names: an ID kept with another site (edited by hand) is not it.
    const sameTarget = (b: HostingBinding | null) => !!b && b.id === bound.id && sameHostingTarget(b, bound);
    // What the target may serve as it is published over (#2656): what this project last published there, what the
    // author agreed to replace (as they chose it, or just now), and a publish of its own whose outcome was unknown.
    // Anything else live there is asked about first, before the build and again just before it can go live.
    const pending = this.hostingUnknown.get(`${owner.projectId}:${HostingAccess.targetKey(bound)}`);
    const unknownHere = pending && pending.owner.projectId === owner.projectId && pending.owner.dir === owner.dir ? pending : undefined;
    // What the author agreed to replace as they chose the target counts only until this project first publishes there.
    // The same site chosen for the other way of publishing (#2530) serves this project's own when that way last published.
    const other = await readDeployBinding(s.dir, owner, mode === 'full' ? 'static' : 'full').catch(() => null);
    const otherHere =
      other && sameHostingTarget({ ...other, mode: bound.mode, connectionId: bound.connectionId }, bound)
        ? receiptDeployIds(other.receipt)
        : [];
    const expected = new Set(
      [...ownDeployIds(bound), ...otherHere, asked.replaceLive, unknownHere?.deployId].filter((v): v is string => typeof v === 'string')
    );
    const target: EnvTarget = { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId };
    const seen: TargetedPublish['seen'] = { observed: null, stop: null };
    const liveGuard = async (): Promise<HostingFailure | HostingLiveFailure | null> => {
      // With the token the upload goes with, once a sign-in was renewed for it.
      const read = await this.hostingLive(access.adapter, upload.token, target, secretValues, signal);
      if (signal.aborted) return { ok: false, code: 'cancelled', message: HOSTING_CANCELLED };
      if ('code' in read) return read;
      seen.observed = read.live?.deployId ?? null;
      // Unattended (#4341), only the very deployment last published from here: never an empty target, another way's
      // deployment, or one the author may have meant to replace.
      if (editorial) {
        if (!editorial.still())
          return { ok: false, code: 'failed', message: 'The owner’s trust in the approval changed, so nothing was sent.' };
        return read.live?.deployId === editorial.baseline
          ? null
          : { ok: false, code: 'failed', message: 'The site at the host is not the one last published from this project.' };
      }
      return !read.live || expected.has(read.live.deployId) ? null : HostingAccess.liveAsked('live-changed', bound.siteName, read.live);
    };
    // The last publish here ended with its outcome unknown, and nobody has looked since: it may be live, so it is
    // looked at first, never repeated blindly.
    // A preview (#3882) goes nowhere the live site is served, so what may be live there stops nothing.
    if (!preview && unknownHere && !unknownHere.checked)
      return fail(
        'outcome-unknown',
        'The last publish stopped during its upload, so the host may already have it. Check what’s live before publishing again.'
      );
    return {
      ...attempt,
      owner,
      bound,
      passwordStop,
      promoted,
      buildDay,
      buildAt,
      hooks,
      web,
      access,
      server,
      upload,
      sameTarget,
      target,
      seen,
      unknownHere: !!unknownHere,
      liveGuard,
      outcome: {}
    };
  }

  /** Look at the target once more, build the website `t` publishes, and send it. */
  private async buildAndSend(t: TargetedPublish): Promise<HostingPublishOutcome> {
    const { s, asked, bound, promoted, buildDay, buildAt, hooks, web, access, server, liveGuard, signal, redact, stopped, say, outcome } =
      t;
    const { mode, preview, published, publicUrl, hostProtected, checked } = asked;
    const job: SiteExportJob = {
      signal,
      stage: (stage) => {
        const said = hostingStageOf(stage);
        if (said) say(said.stage, said.done, said.total);
      },
      commit: () => undefined
    };
    const scripts = this.publishScripts(t);
    say('prepare');
    // A web server is signed in to and its folder looked at before anything is built (#2659): an identity to accept,
    // a refused password, or a website already in the folder is said at once.
    if (web && bound.server) {
      const urlStop = WebServerSetup.webServerUrlStop(s.state.site, bound.server);
      if (urlStop) return fail('invalid', urlStop);
      const looked = await web.inspect(signal);
      if (signal.aborted || this.context.session !== s) return stopped();
      if (looked && !(looked instanceof HostingError)) return this.webServerAsked(s, bound, web, redact, []);
      if (looked) return fail(looked.code, redact(looked.message));
    }
    // The host is asked first whether the token still reaches the target (#2652), so being offline, a revoked token
    // or a deleted site is said at once, not after the build. A host slow to answer holds the build a few seconds at
    // most: then it goes ahead, and the upload says what it finds.
    const refused = web
      ? null
      : await checkTarget(
          access.adapter,
          access.token,
          { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId },
          signal,
          this.hostingTargetCheckMs
        );
    if (signal.aborted || this.context.session !== s) return stopped();
    if (refused) {
      const said = redact(
        refused.code === 'not-found'
          ? `${HOSTING_PROVIDER_LABELS[bound.provider]} no longer has ${bound.siteName}, or the saved token can’t reach it, so nothing was built. Choose the site again, then publish.`
          : refused.message
      );
      // A sign-in that does not allow publishing here (#2637) says what to allow.
      return refused instanceof HostingPermissionRequired
        ? { ...HostingAccess.permissionFailure(refused.need, said), warnings: [] }
        : fail(refused.code, said);
    }
    // What the target serves now, against what this project last put there (#2656), before anything is built.
    // Not for a preview (#3882): it changes nothing the live site serves, and could not replace it if asked.
    const first = preview ? null : await liveGuard();
    if (first)
      return 'live' in first
        ? { ...first, siteName: redact(first.siteName), message: redact(first.message), warnings: [] }
        : fail(first.code, first.message);
    if (signal.aborted || this.context.session !== s) return stopped();
    // The website offers every copy of the images just added, as the website export does (#979).
    await untilCalledOff(this.context.copiesMade(), signal);
    if (signal.aborted || this.context.session !== s) return stopped();
    // The version of what is sent, captured as it is staged and listed once the host has it.
    const held: Array<() => void> = [];
    const built = await this.exports
      .withStaging((staging) =>
        this.exports.buildFromStaging(s, staging, '', 'folder', published, {
          job,
          ...(preview ? {} : { held }),
          deploy: {
            mode,
            provider: bound.provider,
            server,
            handoff: (website) => this.sendBuilt(t, website, scripts.run),
            // Its packages stay in the staged copy for the project's own scripts until it is handed over (#4560).
            ...(hooks && (hooks.beforePublish.length || hooks.afterPublish.length) ? { scripts: { before: scripts.before } } : {}),
            publicUrl,
            hostProtected,
            ...(checked !== undefined ? { checked } : {}),
            ...(buildDay ? { buildDay } : {}),
            ...(buildAt !== undefined ? { buildAt } : {}),
            ...(promoted ? { promoting: true } : {}),
            // What the hand-written files held goes with the preview's record (#6977).
            ...(preview ? { keepAuthored: true as const } : {})
          }
        })
      )
      .finally(() => held.forEach((release) => release()));
    if (outcome.result) return outcome.result;
    if (signal.aborted) return stopped();
    if (built.message === HOSTING_WANTS_FULL || built.message === HOSTING_WANTS_STATIC) return fail('unsupported-target', built.message);
    if (built.message === HOSTING_CHANGED_SINCE_CHECKS) return fail('busy', built.message);
    return fail('build-failed', redact(built.message), {
      warnings: built.warnings.map(redact),
      ...(built.details ? { details: redact(built.details) } : {})
    });
  }

  /** The project's own scripts (#4560) as the publish `t` runs them: `before`, on the staged build, and any others by `run`. */
  private publishScripts(t: TargetedPublish) {
    const { s, asked, bound, hooks, signal, secretValues, redact, stopped, say, outcome } = t;
    const { preview } = asked;
    // The project's own scripts (#4560), each the very one the staged package.json declared before any of them ran.
    let pinned: Record<string, string> | null = null;
    const run: PublishScriptRunner = async (project, phase, names, stop, url) =>
      runPublishHooks(phase, names, {
        ...(phase === 'afterPublish' ? { keepGoing: true } : {}),
        dir: project,
        pinned: (pinned ??= declaredScripts(await readPackageJson(project))),
        env: publishHookEnv(
          projectEnv(),
          {
            publishEnv: preview ? 'preview' : 'production',
            destination: `${bound.provider}:${bound.siteName}`,
            ...(url ? { url } : {})
          },
          secretValues
        ),
        npmCli: npmCliPath(),
        execPath: process.execPath,
        toolsBin: toolsLocation(project).bin,
        signal: stop,
        run: this.context.projectTestRunner,
        redact,
        onScript: (done, total) => say(phase === 'beforePublish' ? 'before-scripts' : 'after-scripts', done, total)
      });
    // Those to run before publishing, on the staged build before it is checked: one that fails stops it, nothing sent.
    const before = async (project: string) => {
      pinned = declaredScripts(await readPackageJson(project));
      if (!hooks?.beforePublish.length) return null;
      const halt = { ok: false as const, message: '', warnings: [] };
      // A secret saved while the website was built is kept from them too: none run while they cannot all be read.
      const fresh = await this.exports.publicationSecrets(s);
      if (signal.aborted || this.context.session !== s) {
        outcome.result = stopped();
        return halt;
      }
      if ('failed' in fresh) {
        outcome.result = fail('failed', fresh.failed.replace('so it was not prepared', 'so it was not published'));
        return halt;
      }
      secretValues.push(...fresh.values.filter((v) => !secretValues.includes(v)));
      // Every link in the staged copy, and the folders it is in, as the scripts find them.
      const links = await stagedLinks(project, signal);
      // Not looked at whole, it could not be compared after them: none is run.
      if (links.unread && !signal.aborted) {
        outcome.result = fail(
          'failed',
          redact(
            `The copy of the project could not be looked at whole for links a script put in it (at ${links.unread}), so nothing was published.`
          )
        );
        return halt;
      }
      const ran = await run(project, 'beforePublish', hooks.beforePublish, signal);
      if (!ran.ok) {
        outcome.result = ran.cancelled && signal.aborted ? stopped() : fail('failed', redact(`${ran.message} Nothing was published.`));
        return halt;
      }
      if (signal.aborted || this.context.session !== s) {
        outcome.result = stopped();
        return halt;
      }
      // What is checked and sent is still the build in the staged copy: never through a link a script put in its place.
      const linked = linkChanged(links, await stagedLinks(project, signal));
      if (signal.aborted || this.context.session !== s) {
        outcome.result = stopped();
        return halt;
      }
      if (linked) {
        outcome.result = fail(
          'failed',
          redact(
            linked === '.'
              ? 'A script run before publishing moved the copy of the project it ran in, so nothing was published.'
              : typeof linked === 'object'
                ? `The copy of the project could not be looked at whole for links a script put in it (at ${linked.unread}), so nothing was published.`
                : `A script run before publishing put a link at ${linked} in the copy of the project, so nothing was published.`
          )
        );
        return halt;
      }
      return null;
    };
    return { run, before };
  }

  /** The `website` built for `t`, checked once more and sent: as a preview, or to the live site. */
  private async sendBuilt(t: TargetedPublish, website: BuiltWebsite, runScripts: PublishScriptRunner): Promise<ExportResult> {
    const { s, asked, editorial, bound, web, upload, signal, secretValues, clean, outcome } = t;
    const { server: built, live, notes, browserCheck: checkedBuilt, checkPages, sent } = website;
    // Unattended (#4341), only a website built from exactly the approved capture: what the project's documents make
    // of it, and its hand-written files as they were when it was last published. Anything else waits for the author.
    if (editorial && (!editorial.still() || !samePrint(sent.print, editorial.print) || sent.authored !== editorial.authored)) {
      outcome.result = fail('failed', 'The website changed beyond the approved submission while it was built, so nothing was sent.');
      return { ok: false, message: '', warnings: [] };
    }
    const pages: SendPlan['pages'] = { browserCheck: checkedBuilt, broken: null };
    // A full site in Maintenance whose host answers it with HTTP 503 (#2617), as its build was set up to.
    const unavailable = !!built && isHoldingWebsite(live) && answersUnavailable(live.site, holdingServerOf(bound.provider, bound.mode));
    // Password protected, left to the host's own protection (#2620): checked there once it is live, static or full.
    const behindHost = passwordProtected(live.site) && isPasswordHost(bound.provider) ? bound.provider : undefined;
    // Password protected otherwise (#2619): built with the host's password check, which must go live with it, and is
    // checked where it runs, as a full site is, for the lock page.
    const locked = passwordProtected(live.site) && !behindHost;
    // A static site on Netlify has its page asked for as a visitor would (#2815): a team's default Project visibility
    // can make it private to the team, and visitors then get Netlify's sign-in page.
    const visitorCheck = !built && !locked && !behindHost && bound.provider === 'netlify';
    const checkAtHost = !!built || locked || !!behindHost || visitorCheck;
    // Listed from the build before anything is sent: once the host has it, its receipt is kept without a wait (#3340).
    const endpoints = checkAtHost && built ? await listEndpoints(built.within).catch(() => []) : [];
    // Read again as the files are handed over: a secret saved while the website was built is searched for too.
    const fresh = await this.exports.publicationSecrets(s);
    if ('failed' in fresh) {
      outcome.result = fail('failed', fresh.failed.replace('so it was not prepared', 'so it was not published'), {
        warnings: clean(notes).map((n) => n.message)
      });
      return { ok: false, message: '', warnings: [] };
    }
    secretValues.push(...fresh.values.filter((v) => !secretValues.includes(v)));
    // A web server folder is reached at the Public URL its author gave, which the website was built for (#2659).
    if (web && bound.server) {
      const urlStop = WebServerSetup.webServerUrlStop(live.site, bound.server);
      if (urlStop) {
        outcome.result = fail('invalid', urlStop, { warnings: clean(notes).map((n) => n.message) });
        return { ok: false, message: '', warnings: [] };
      }
    }
    // Its pages opened once it is to be sent, then the secrets read again: one saved meanwhile is searched for too.
    const pagesChecked: SendPlan['pagesChecked'] = checkPages
      ? {
          checkPages: async () => {
            const opened = await checkPages();
            // Called off, or the project closed, while they were opened: said as either is before anything is built.
            if (signal.aborted || this.context.session !== s) {
              return signal.reason === STOPPED
                ? { ok: false as const, code: 'cancelled' as const, message: HOSTING_CANCELLED }
                : { ok: false as const, code: 'closed' as const, message: 'The project was closed before it was published.' };
            }
            if ('stop' in opened) {
              pages.broken = opened.stop;
              return { ok: false as const, code: 'build-failed' as const, message: opened.stop.message };
            }
            pages.browserCheck = opened.browserCheck;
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
    // A sign-in that would expire before the upload, the host's polling and the cleanup are done is renewed first.
    // A web server signs in with its own password or key, which never expires (#2659).
    const renewed: SendPlan['renewed'] = web
      ? {}
      : {
          uploadToken: async () => {
            // What the renewed sign-in allows is checked again (#2637): a renewal may bring fewer scopes.
            const fresh = await this.hostingAccess(bound.provider, {
              connectionId: bound.connectionId,
              minValidMs: HOSTING_UPLOAD_WINDOW_MS,
              need: HostingAccess.kindFeature(bound.kind)
            });
            if ('ok' in fresh) return fresh;
            secretValues.push(...fresh.secrets.filter((v) => !secretValues.includes(v)));
            upload.token = fresh.token;
            return { ok: true as const, token: fresh.token, secrets: fresh.secrets };
          }
        };
    const plan: SendPlan = { unavailable, behindHost, locked, visitorCheck, checkAtHost, endpoints, pages, pagesChecked, renewed };
    return asked.preview ? this.sendPreview(t, website, plan) : this.sendLive(t, website, plan, runScripts);
  }

  hostingCancel(id: unknown): HostingCancelResult {
    const run = this.hostingRun;
    if (!run || typeof id !== 'string' || !run.id || run.id !== id) return 'not-found';
    // Once the host has it, only the project's own scripts still running after publishing (#4560) can be stopped.
    if (run.finalizing) {
      if (!run.scripts) return 'too-late';
      run.scripts.abort();
      return 'requested';
    }
    run.abort.abort(STOPPED);
    return 'requested';
  }
}
