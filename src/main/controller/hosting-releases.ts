/**
 * What a target already has (#5720): discarding a preview (#3882), the deployments it keeps and rolling back to one
 * (#3880), and restarting a web server's Node.js app (#3340).
 */
import { passwordProtected } from '@shared/site-visibility';
import { PAGES_ROLLBACK_ROUTES_PROTECTED, pagesRouteGated } from '@shared/route-protection';
import { ProjectSession } from '../project/session';
import { opaqueOk } from '../remote/binding';
import { DEPLOY_BINDING_ID_RE, readDeployBinding, readDeployBindings, type DeployOwner } from '../hosting/binding';
import { HostingError, UnconfirmedAddressError, type EnvTarget, type HostingProviderAdapter } from '../hosting/provider';
import { siteAddress } from '../hosting/publish';
import { smokeCheck, smokeMessage } from '../hosting/smoke';
import type { WebServerLog } from '../hosting/web-server-log';
import type { AppRelease } from '../hosting/web-server-release';
import {
  type HostingDiscardPreviewResult,
  hostingKindNoun,
  HOSTING_CANCELLED,
  HOSTING_PROVIDER_LABELS,
  type HostingBinding,
  type HostingBindings,
  type HostingLiveDeployment,
  type HostingFailure,
  type HostingProviderId,
  type HostingPublishResult,
  type HostingReceipt,
  type HostingRestartAppRequest,
  type HostingRollbackRequest,
  type HostingDeployment,
  type HostingDeploymentsResult,
  HOSTING_HISTORY_MAX,
  type HostingStage,
  appRestartPending
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { holdsSecretValue } from '@shared/sources';
import { timed } from '../perf';
import { READ_ONLY, STOPPED, sameHostingTarget } from './shared';
import { HostingAccess } from './hosting-access';
import { HostingReceipts } from './hosting-receipts';
import { HostingEnvironment } from './hosting-env';

/** The longest a host is given to remove a preview (#3882). */
export const PREVIEW_DISCARD_MS = 30_000;

/** Discards, rolls back and restarts what was published. */
export class HostingReleases extends HostingEnvironment {
  /**
   * Discard the open project's preview (#3882): removed at the host, then no longer kept for the target. Only the
   * preview the author was shown (`deployId`): one replaced or discarded meanwhile is not asked about, and the target is
   * said as it is. One the host could not remove stays kept, to discard again. Nothing of the live site changes.
   */
  hostingDiscardPreview(request: unknown): Promise<HostingDiscardPreviewResult> {
    return timed(
      'controller.hostingDiscardPreview',
      () => this.hostingDiscardPreviewNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingDiscardPreviewNow(request: unknown): Promise<HostingDiscardPreviewResult> {
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<'bindingId' | 'deployId', unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId) || !opaqueOk(r.deployId))
      return { ok: false, code: 'invalid', message: 'Choose the preview to discard.' };
    const deployId = r.deployId;
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (s.readOnly) return { ok: false, code: 'read-only', message: s.readOnly.reason ?? READ_ONLY };
    // Held before anything is waited for: no publish starts meanwhile, and no second discard.
    if (this.hostingRun || this.previewDiscarding || this.settingEnv(s))
      return {
        ok: false,
        code: 'busy',
        message: 'Wait for the publish, or the change being made at the host, to finish, then discard the preview.'
      };
    this.previewDiscarding = s;
    try {
      const owner = this.deployOwner(s);
      let binding: HostingBinding | null;
      try {
        binding = await readDeployBinding(s.dir, owner, 'static');
      } catch (e) {
        return { ok: false, code: 'failed', message: (e as Error).message };
      }
      if (!binding || binding.id !== r.bindingId)
        return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
      // Discarded already, or replaced by a newer one, which is never what goes.
      if (binding.preview?.deployId !== deployId) return { ok: true, binding };
      const access = await this.hostingAccess(binding.provider, {
        connectionId: binding.connectionId,
        need: HostingAccess.kindFeature(binding.kind)
      });
      if ('ok' in access) return access;
      const discard = access.adapter.discardPreview?.bind(access.adapter);
      if (!discard)
        return {
          ok: false,
          code: 'unsupported-target',
          message: 'This host can’t remove the preview from the app. Remove it among the site’s deployments at the host.'
        };
      const secrets = [access.token, ...access.secrets];
      const bound = binding;
      try {
        await discard(
          access.token,
          { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId },
          deployId,
          AbortSignal.timeout(PREVIEW_DISCARD_MS)
        );
      } catch (e) {
        return this.hostingFailed(e, secrets);
      }
      if (this.context.session !== s)
        return {
          ok: false,
          code: 'closed',
          message: 'The project was closed before the preview was discarded here. It was removed at the host.'
        };
      const kept = await this.recordHostingPreview(
        s,
        owner,
        (b) => !!b && b.id === bound.id && sameHostingTarget(b, bound),
        null,
        deployId
      );
      if (!kept.saved)
        return {
          ok: false,
          code: 'failed',
          message: 'The preview was removed at the host, but the project could not forget it. Discard it again.'
        };
      return { ok: true, binding: await readDeployBinding(s.dir, owner, 'static').catch(() => null) };
    } finally {
      if (this.previewDiscarding === s) this.previewDiscarding = null;
    }
  }

  /**
   * The open project's target confirmed as `bindingId`, for a rollback (#3880): at a host that keeps its deployments and
   * can put one back live, with the token saved for it.
   */
  private async rollbackTarget(
    s: ProjectSession,
    bindingId: string
  ): Promise<
    { owner: DeployOwner; binding: HostingBinding; adapter: HostingProviderAdapter; token: string; secrets: string[] } | HostingFailure
  > {
    const owner = this.deployOwner(s);
    let all: HostingBindings;
    try {
      all = await readDeployBindings(s.dir, owner);
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    if (!all.static && !all.full) return { ok: false, code: 'not-bound', message: 'Choose the site this project publishes to first.' };
    const binding = [all.static, all.full].find((b): b is HostingBinding => b?.id === bindingId);
    if (!binding)
      return { ok: false, code: 'not-bound', message: 'The site this project publishes to has changed. Check it, then try again.' };
    if (binding.server)
      return {
        ok: false,
        code: 'unsupported-target',
        message: 'A web server keeps no earlier deployments to roll back to. Publish to put the website there.'
      };
    if (!this.hostingCapabilities(binding.provider).targets[binding.kind]?.rollback)
      return {
        ok: false,
        code: 'unsupported-target',
        message: `Rolling back to an earlier deployment isn’t offered for a ${hostingKindNoun(binding.kind)} on ${HOSTING_PROVIDER_LABELS[binding.provider]}. Use the host’s own dashboard.`
      };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    // The file can be edited by hand: a target naming a token is never used, nor sent to the editor.
    if (holdsSecretValue(HostingAccess.bindingText(binding), access.secrets))
      return {
        ok: false,
        code: 'failed',
        message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.'
      };
    return { owner, binding, adapter: access.adapter, token: access.token, secrets: access.secrets };
  }

  /**
   * The recent deployments of the open project's target confirmed as `bindingId` (#3880), newest first, that a rollback
   * can put back live, and what it serves now: as the host says, each checked as what it serves is.
   */
  hostingDeployments(bindingId: unknown): Promise<HostingDeploymentsResult> {
    return timed(
      'controller.hostingDeployments',
      () => this.hostingDeploymentsNow(bindingId),
      (r) => ({ ok: r?.ok ?? false, ...(r?.ok ? { count: r.deployments.length } : r ? { code: r.code } : {}) })
    )();
  }

  private async hostingDeploymentsNow(bindingId: unknown): Promise<HostingDeploymentsResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    const at = await this.rollbackTarget(s, bindingId);
    if ('ok' in at) return at;
    const unread: HostingFailure = {
      ok: false,
      code: 'failed',
      message: `${HOSTING_PROVIDER_LABELS[at.binding.provider]} did not say which deployments the site has. Try again.`
    };
    let got: Awaited<ReturnType<NonNullable<HostingProviderAdapter['listDeployments']>>>;
    try {
      got = await at.adapter.listDeployments!(at.token, {
        accountId: at.binding.accountId,
        kind: at.binding.kind,
        siteId: at.binding.siteId
      });
    } catch (e) {
      return this.hostingFailed(e, at.secrets);
    }
    if (this.context.session !== s) return { ok: false, code: 'closed', message: 'No project open.' };
    if (!got || typeof got !== 'object' || !Array.isArray(got.deployments)) return unread;
    const live = HostingAccess.shownLive(got.live, at.secrets);
    if (live === undefined) return unread;
    const deployments: HostingDeployment[] = [];
    for (const d of got.deployments.slice(0, HOSTING_HISTORY_MAX)) {
      if (!d || typeof d !== 'object' || !opaqueOk(d.deployId)) return unread;
      const url = HostingAccess.shownUrl(d.url);
      if (holdsSecretValue(`${d.deployId}\n${url ?? ''}`, at.secrets)) return unread;
      deployments.push({ deployId: d.deployId, createdAt: HostingAccess.shownTime(d.createdAt), url });
    }
    return { ok: true, deployments, live, bindingId };
  }

  /**
   * Put one of the open project's target's earlier deployments back live (#3880), and check it as a visitor would: in
   * place of publishing, nothing is built or sent. Only while the target still serves what its history said as the
   * deployment was chosen (`expectedLive`), and the deployment is still one the host offers. As a publish, it holds the
   * publish slot, says its stages with `id`, and is called off by hostingCancel(id) until the host is asked; after
   * that, only the project closing stops its check. The target's receipt becomes the rollback's, from no build the
   * project knows.
   */
  hostingRollback(request: unknown): Promise<HostingPublishResult> {
    return timed(
      'controller.hostingRollback',
      () => this.hostingRollbackNow(request),
      (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) })
    )();
  }

  private async hostingRollbackNow(request: unknown): Promise<HostingPublishResult> {
    const fail = (code: HostingFailure['code'], message: string, warnings: string[] = []): HostingPublishResult => ({
      ok: false,
      code,
      message,
      warnings
    });
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingRollbackRequest, unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId)) return fail('invalid', 'Choose the site to roll back.');
    if (!opaqueOk(r.deployId)) return fail('invalid', 'Choose the deployment to roll back to.');
    if (r.expectedLive !== null && !opaqueOk(r.expectedLive)) return fail('invalid', 'That is not a deployment at the host.');
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
      return fail('invalid', 'That is not a publish ID.');
    const deployId = r.deployId as string;
    const expectedLive = r.expectedLive as string | null;
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    if (this.previewDiscarding) return fail('busy', 'A preview is being discarded. Roll back once it is done.');
    const s = this.context.session;
    if (this.settingEnv(s)) return fail('busy', 'A variable or a domain is being changed at the host. Roll back once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    if (s.readOnly) return fail('read-only', READ_ONLY);
    // Registered before anything is waited for, as a publish's is: calling it off, or the project closing, stops it.
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = {
      id: (r.id as string | undefined) ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: null,
      finalizing: false
    };
    this.hostingRun = run;
    const say = (stage: HostingStage) => {
      if (run.id && this.hostingRun === run && this.context.session === s && (!run.abort.signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage });
    };
    const stopped = () =>
      run.abort.signal.reason === STOPPED
        ? fail('cancelled', HOSTING_CANCELLED)
        : fail('closed', 'The project was closed before the site was rolled back.');
    try {
      say('prepare');
      const at = await this.rollbackTarget(s, r.bindingId);
      if (run.abort.signal.aborted || this.context.session !== s) return stopped();
      if ('ok' in at) return fail(at.code, at.message);
      const { owner, binding: bound, adapter, token, secrets } = at;
      run.provider = bound.provider;
      const label = HOSTING_PROVIDER_LABELS[bound.provider];
      const target: EnvTarget = { accountId: bound.accountId, kind: bound.kind, siteId: bound.siteId };
      const key = `${owner.projectId}:${HostingAccess.targetKey(bound)}`;
      // An earlier deployment may not ask for the password a Password protected site's visitors are asked for now.
      // Nor while a Pages project's pages are password protected (#5516).
      if (!passwordProtected(s.state.site) && pagesRouteGated(s.state, bound.kind)) return fail('invalid', PAGES_ROLLBACK_ROUTES_PROTECTED);
      if (passwordProtected(s.state.site) || bound.receipt?.hostProtected || bound.receipt?.smoke?.expect === 'locked')
        return fail(
          'invalid',
          'Rolling back isn’t offered while the site is Password protected, or was when it was last published: an earlier deployment may not ask for the password. Publish instead.'
        );
      // A publish whose outcome is unknown there is looked at first: it may be what the site serves.
      const pending = this.hostingUnknown.get(key);
      if (pending && !pending.checked)
        return fail('busy', 'The last publish there may have gone live. Check what’s live first, then roll back.');
      // What the target serves now, and whether the deployment chosen is still one the host offers: asked again, as the
      // list the author chose from may be stale.
      let listed: Awaited<ReturnType<NonNullable<HostingProviderAdapter['listDeployments']>>>;
      try {
        listed = await adapter.listDeployments!(token, target, run.abort.signal);
      } catch (e) {
        if (run.abort.signal.aborted || this.context.session !== s) return stopped();
        const f = this.hostingFailed(e, secrets);
        return fail(f.code, f.message);
      }
      if (run.abort.signal.aborted || this.context.session !== s) return stopped();
      const live = HostingAccess.shownLive(listed?.live, secrets);
      if (live === undefined || !Array.isArray(listed?.deployments))
        return fail('failed', `${label} did not say what the site serves now, so nothing was changed. Try again.`);
      if (live?.deployId === deployId) return fail('invalid', `${bound.siteName} already serves that deployment.`);
      if ((live?.deployId ?? null) !== expectedLive)
        return fail(
          'failed',
          `${bound.siteName} has changed at ${label} since its deployments were listed, so nothing was changed. Look at them again, then choose.`
        );
      if (!listed.deployments.some((d) => d && d.deployId === deployId))
        return fail(
          'failed',
          `${label} no longer offers that deployment to roll back to, so nothing was changed. Look at the deployments again, then choose another.`
        );
      // Asked again just before the host is: a project closing, or made Password protected, while the list was read.
      if (this.context.closing || this.context.session !== s) return stopped();
      if (passwordProtected(s.state.site))
        return fail(
          'invalid',
          'Rolling back isn’t offered while the site is Password protected: an earlier deployment may not ask for the password. Publish instead.'
        );
      // Still the project's writer, as a publish is before it uploads: one that lost its lock could not record what it changed.
      if (s.readOnly || !(await s.stillOwner())) return fail('read-only', READ_ONLY);
      // Read once that wait is over, as the last thing before the host is asked (#5516).
      if (pagesRouteGated(s.state, bound.kind)) return fail('invalid', PAGES_ROLLBACK_ROUTES_PROTECTED);
      if (run.abort.signal.aborted || this.context.closing || this.context.session !== s) return stopped();
      // Asked of the host from here: only the project closing stops what follows, and the rollback is looked for by
      // Check what's live if its outcome is unknown.
      run.finalizing = true;
      say('rollback');
      const before = bound.receipt?.deployId ?? null;
      this.hostingRollbacks.set(key, { owner, bindingId: bound.id, deployId, before: live?.deployId ?? null, receipt: before });
      let confirmed: HostingLiveDeployment | null | undefined;
      try {
        confirmed = HostingAccess.shownLive(await adapter.rollbackDeployment!(token, target, deployId, run.closed.signal), secrets);
      } catch (e) {
        const f = this.hostingFailed(e, secrets);
        // Stopped once the host was asked may have been done there, as an answer that didn't come may.
        const code = f.code === 'cancelled' ? 'outcome-unknown' : f.code;
        // The host's definite answer: nothing changed there, so there is nothing to look for.
        if (code !== 'outcome-unknown') this.hostingRollbacks.delete(key);
        if (this.context.session !== s)
          return fail('closed', `The project was closed as ${label} was asked to roll back. Check what’s live once it is open again.`);
        return fail(
          code,
          f.code === 'cancelled' ? `The rollback was stopped after ${label} was asked, so it may be live. Check what’s live.` : f.message
        );
      }
      if (this.context.session !== s)
        return fail('closed', `The project was closed as ${label} rolled back. Check what’s live once it is open again.`);
      if (!confirmed) return fail('outcome-unknown', `${label} rolled back, but what it serves now could not be read. Check what’s live.`);
      // Where visitors reach it, as a publish records it (#2640): what the host says now, else where it is served.
      const address = await this.readHostAddress(adapter, token, bound, secrets, run.closed.signal).catch((e: unknown) =>
        e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null
      );
      const url = (address && !holdsSecretValue(address, secrets) ? address : null) ?? confirmed.url ?? bound.receipt?.url ?? null;
      if (!url)
        return fail('outcome-unknown', `${label} rolled back, but did not say at what address the site is served. Check what’s live.`);
      // Kept at once, its check still to come, so a project closed during the check still knows what the site serves.
      const receipt = HostingReceipts.rollbackReceipt(bound, confirmed.deployId, url);
      const same = (b: HostingBinding | null) =>
        !!b && b.id === bound.id && sameHostingTarget(b, bound) && (b.receipt?.deployId ?? null) === before;
      const kept = await this.recordHostingReceipt(s, owner, same, receipt);
      // Kept, the rollback is no longer to look for. A publish still looked for is kept: it may yet go live over this.
      if (kept) this.hostingRollbacks.delete(key);
      say('smoke');
      // The same check a static site's publish has (#2815), of the home page at the address visitors use: what the site
      // was then is not known, so nothing else of it is asked.
      const smoke = await timed(
        'hosting.smoke',
        () => smokeCheck({ ...this.hostingSmoke, url, asks: { mount: '', page: '/' }, pageOnly: true, signal: run.closed.signal }),
        (c) => ({ status: c?.status ?? 'failed' })
      )();
      if (smoke.status === 'interrupted' || this.context.session !== s)
        return fail('closed', `The project was closed before the site could be checked. ${label} serves the earlier deployment again.`);
      say('finalize');
      const checked: HostingReceipt = { ...receipt, smoke };
      const sameRollback = (b: HostingBinding | null) =>
        !!b &&
        b.id === bound.id &&
        sameHostingTarget(b, bound) &&
        b.receipt?.deployId === receipt.deployId &&
        b.receipt.publishedAt === receipt.publishedAt;
      // Over the rollback's receipt kept above; or, when that could not be kept, over the one it would have replaced.
      const receiptSaved = await this.recordHostingReceipt(s, owner, kept ? sameRollback : same, checked);
      if (receiptSaved && !kept) this.hostingRollbacks.delete(key);
      await this.exports.refreshPublishing(s);
      const unrecorded = receiptSaved
        ? []
        : [
            {
              message: `${label} serves the earlier deployment again, but the project could not record it, so publishing again will ask before replacing it.`
            }
          ];
      const done = {
        receipt: checked,
        receiptSaved,
        firstPublish: false,
        formTests: [],
        warnings: unrecorded.map((n) => n.message),
        notes: unrecorded
      };
      return smoke.status === 'passed'
        ? { ok: true, ...done }
        : { ok: false, code: 'smoke-failed', message: smokeMessage(smoke, false, false, undefined, label), ...done };
    } catch (e) {
      return fail('failed', `The site could not be rolled back: ${e instanceof Error ? redactSecrets(e.message, []) : String(e)}`);
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }

  /**
   * Restart the Node.js app the open project's site with a server was last published to on a web server, and check it
   * again (#3340): for a receipt whose app didn't answer as the release that publish put there. Nothing is built or
   * sent: once the app's folder still holds just that publish, only its restart file is written, then the app is asked
   * whether it runs that release, and the site is checked as that publish would have checked it, whatever the project
   * has become since. The receipt is kept with what that found. As a publish, it holds the publish slot, says its
   * stages with `id`, and is called off by hostingCancel(id) until the app has been asked to restart.
   */
  hostingRestartApp(request: unknown): Promise<HostingPublishResult> {
    const logged: { log?: WebServerLog } = {};
    const restart = async () => {
      const r = await this.hostingRestartAppNow(request, logged);
      logged.log?.note(
        r.ok ? 'done: the app answers as the release published' : `${'receipt' in r ? 'restarted, but' : 'not restarted'} (${r.code})`,
        r.ok ? undefined : r.message
      );
      return r;
    };
    return timed('controller.hostingRestartApp', restart, (r) => ({ ok: r?.ok ?? false, ...(r && !r.ok ? { code: r.code } : {}) }))();
  }

  private async hostingRestartAppNow(request: unknown, logged: { log?: WebServerLog }): Promise<HostingPublishResult> {
    const fail = (code: HostingFailure['code'], message: string): HostingPublishResult => ({ ok: false, code, message, warnings: [] });
    const r = (request && typeof request === 'object' ? request : {}) as Partial<Record<keyof HostingRestartAppRequest, unknown>>;
    if (typeof r.bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(r.bindingId)) return fail('invalid', 'Choose the app to restart.');
    if (r.id !== undefined && !(typeof r.id === 'string' && r.id.length > 0 && r.id.length <= 64))
      return fail('invalid', 'That is not a publish ID.');
    if (this.hostingRun) return fail('busy', 'A publish is already under way.');
    const s = this.context.session;
    if (s && this.webServerSaving.has(s)) return fail('busy', 'The web server is being saved. Restart the app once it is done.');
    if (!s || this.context.closing) return fail('closed', 'No project open.');
    if (s.readOnly) return fail('read-only', READ_ONLY);
    const run: { id: string; abort: AbortController; closed: AbortController; provider: HostingProviderId | null; finalizing: boolean } = {
      id: (r.id as string | undefined) ?? '',
      abort: new AbortController(),
      closed: new AbortController(),
      provider: 'web-server',
      finalizing: false
    };
    this.hostingRun = run;
    const say = (stage: HostingStage) => {
      logged.log?.note(`restart stage: ${stage}`);
      if (run.id && this.hostingRun === run && this.context.session === s && (!run.abort.signal.aborted || run.finalizing))
        this.context.send('hosting:progress', { id: run.id, stage });
    };
    const stopped = () =>
      run.abort.signal.reason === STOPPED
        ? fail('cancelled', HOSTING_CANCELLED)
        : fail('closed', 'The project was closed before the app was restarted.');
    try {
      say('restart');
      const owner = this.deployOwner(s);
      let binding: HostingBinding | null;
      try {
        binding = await readDeployBinding(s.dir, owner, 'full');
      } catch (e) {
        return fail('failed', (e as Error).message);
      }
      if (!binding || binding.id !== r.bindingId)
        return fail('not-bound', 'The site this project publishes to has changed. Check it, then try again.');
      const receipt = binding.receipt;
      const asks = receipt?.smoke?.asks;
      if (binding.provider !== 'web-server' || binding.kind !== 'app' || !receipt || !appRestartPending(receipt) || !asks)
        return fail('invalid', 'The last publish there has no app waiting to restart. Publish to put the website there.');
      const web = await this.webServerHostFor(s, binding, false, logged, null, 'restart app');
      if ('ok' in web) return fail(web.code, web.message);
      const redact = (text: string) => redactSecrets(text, web.secrets);
      if (run.abort.signal.aborted || this.context.session !== s) return stopped();
      let release: AppRelease;
      try {
        release = await web.restartApp(receipt.deployId, run.abort.signal);
      } catch (e) {
        if (run.abort.signal.aborted || this.context.session !== s) return stopped();
        if (web.question) return this.webServerAsked(s, binding, web, redact, []);
        return e instanceof HostingError
          ? fail(e.code, redact(e.message))
          : fail('failed', redact(`The app could not be restarted: ${e instanceof Error ? e.message : String(e)}`));
      }
      // Asked to restart: from here on it is checked, and only the project closing stops that.
      run.finalizing = true;
      say('smoke');
      const bound = binding;
      const smoke = await timed(
        'hosting.smoke',
        () => smokeCheck({ ...this.hostingSmoke, url: receipt.url, asks, release, signal: run.closed.signal }),
        (c) => ({ status: c?.status ?? 'failed' })
      )();
      // Closed during the check: the receipt stays as it was, with its restart still to check.
      if (smoke.status === 'interrupted')
        return fail(
          'closed',
          'The project was closed before the app could be checked. The app was asked to restart: check it again once the project is open.'
        );
      say('finalize');
      const expect = receipt.smoke?.expect;
      const checked: HostingReceipt = { ...receipt, smoke: { ...smoke, ...(expect ? { expect } : {}) } };
      // Kept only over the receipt it was asked for: a publish since has its own.
      const same = (b: HostingBinding | null) =>
        !!b && b.id === bound.id && sameHostingTarget(b, bound) && b.receipt?.deployId === receipt.deployId;
      const receiptSaved = await this.recordHostingReceipt(s, owner, same, checked);
      await this.exports.refreshPublishing(s);
      // A check that couldn't be recorded is said, as a publish's is: the project shows the one before until the next.
      const unrecorded = receiptSaved
        ? []
        : [
            {
              message:
                'The project could not record this check, so it still shows the one before until the app is checked again or published to.'
            }
          ];
      const kept = {
        receipt: checked,
        receiptSaved,
        firstPublish: false,
        formTests: [],
        warnings: unrecorded.map((n) => n.message),
        notes: unrecorded
      };
      return smoke.status === 'passed'
        ? { ok: true, ...kept }
        : {
            ok: false,
            code: 'smoke-failed',
            message: HostingReceipts.smokeSaid(bound, checked.smoke!, expect === 'unavailable', false, undefined),
            ...kept
          };
    } catch (e) {
      return fail('failed', `The app could not be restarted: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      if (this.hostingRun === run) this.hostingRun = null;
    }
  }
}
