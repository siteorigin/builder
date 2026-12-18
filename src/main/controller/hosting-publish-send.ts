/**
 * Sending a built website to its host (#2492, #5720): as a preview (#3882), or to the live site, where it is recorded,
 * checked as it now runs, and followed by the project's own scripts.
 */
import { app } from 'electron';
import { createHash } from 'node:crypto';
import type { ExportBrowserCheck, ExportResult } from '@shared/api';
import { formPrint, formTestPage, formTestPages, websiteForms } from '@pipeline/website-forms';
import { isHoldingWebsite } from '@generator/holding';
import { PUBLISH_HISTORY_FILE, publishSlot, readPublishRecords, type PublishSlot } from '../publish-status';
import { webServerNodeUnavailableMessage } from '@shared/web-server-app';
import { passwordProtected, sitePassword } from '@shared/site-visibility';
import { PAGES_PREVIEW_ROUTES_PROTECTED, PAGES_PROTECTED_SINCE, pagesRouteGated } from '@shared/route-protection';
import { ProjectSession } from '../project/session';
import { readDeployBinding } from '../hosting/binding';
import { HostingError, UnconfirmedAddressError } from '../hosting/provider';
import { deployBuilt, type DeployBuiltResult, PREVIEW_CHANGED, siteAddress } from '../hosting/publish';
import { PREVIEW_SCRIPTS_DIFFER } from '../hosting/publish-hooks';
import { smokeAsks, smokeCheck } from '../hosting/smoke';
import { WEB_SERVER_OUTCOME_UNKNOWN } from '../hosting/web-server-host';
import {
  type HostingPreview,
  HOSTING_CANCELLED,
  HOSTING_PROVIDER_LABELS,
  type HostingBinding,
  HOSTING_RECEIPT_FORMS,
  type HostingReceipt,
  type HostingSmoke
} from '@shared/hosting';
import { holdsSecretValue } from '@shared/sources';
import { timed } from '../perf';
import { READ_ONLY, type PublishCapture } from './shared';
import {
  fail,
  newlyProtected,
  type BuiltWebsite,
  type PublishScriptRunner,
  type SendPlan,
  type TargetedPublish
} from './hosting-publish-attempt';
import { printDigest } from '../editorial/deploy';
import type { PublishedAttest } from '../editorial/keys';
import { HostingAccess } from './hosting-access';
import { HostingReceipts } from './hosting-receipts';
import { HostingReleases, PREVIEW_DISCARD_MS } from './hosting-releases';

/** A Password protected website as a preview (#3882): none is made. */
export const PREVIEW_PROTECTED =
  'A Password protected website can’t be published as a preview, so nothing was published. Publish it to the live site, or turn Password protected off in Site settings › Visibility to publish a preview.';

/** A preview to publish live (#3882) that the target no longer has. */
export const PREVIEW_GONE =
  'That preview was replaced or discarded, so nothing was published. Publish a new preview, or publish to the live site.';

/** A preview whose upload stopped before the host said whether it made it (#3882). */
const PREVIEW_UNKNOWN =
  'Publishing the preview stopped before the host said whether it made it, so there’s no preview to share yet. Publish the preview again; the live site was left as it was.';

/** A publish the host did not take, or may have taken without saying so. */
type LiveRefusal = Extract<DeployBuiltResult, { ok: false }>;

/** A publish the host confirmed. */
type LiveDeployed = Extract<DeployBuiltResult, { outcome: unknown }>;

/** The last publish a website is compared with (#2651), and whether the project's own record lists it. */
type ComparedPublish = { receipt: HostingReceipt | null; recorded: boolean };

/** Sends what a publish built, and records what came of it. */
export class PublishSending extends HostingReleases {
  /**
   * Told of each publish to a host once the host confirmed it and it was recorded (#4341): the contributor mailbox keeps
   * its own word of it (keys.ts, PublishedAttest), the only baseline an unattended deploy stands on.
   */
  onPublished: ((s: ProjectSession, slot: 'host' | 'hostFull', attest: PublishedAttest) => Promise<void>) | null = null;

  private async attestPublished(s: ProjectSession, slot: PublishSlot, bound: HostingBinding, deployId: string, sent: PublishCapture) {
    if (!this.onPublished || slot === 'git' || sent.authored === null) return;
    const { provider, accountId, kind, siteId, mode } = bound;
    await this.onPublished(s, slot, {
      bindingId: bound.id,
      target: { provider, accountId, kind, siteId, mode },
      delivery: deployId,
      print: await printDigest(sent.print),
      authored: sent.authored,
      at: Date.now()
    }).catch((e: unknown) => console.warn(`editorial: the publish could not be recorded for unattended deploys: ${(e as Error).message}`));
  }

  /**
   * A preview (#3882): sent to the host as one, and kept as the target's preview alone. Nothing the live site is, or the
   * project records of it, is asked about, marked or changed.
   */
  protected async sendPreview(t: TargetedPublish, website: BuiltWebsite, plan: SendPlan): Promise<ExportResult> {
    const {
      s,
      owner,
      bound,
      buildDay,
      buildAt,
      access,
      upload,
      sameTarget,
      target,
      run,
      signal,
      secretValues,
      redact,
      clean,
      say,
      outcome
    } = t;
    const { out, state, revision, notes, warn, sent, pagesForms, pagesRouteGate } = website;
    const { pages, pagesChecked, renewed } = plan;
    const p = await deployBuilt({
      root: out,
      adapter: access.adapter,
      token: access.token,
      accountId: bound.accountId,
      siteId: bound.siteId,
      secrets: secretValues,
      signal,
      stage: say,
      // As a publish to the live site packages it, so publishing the preview live builds the same digest.
      packaging: app.getVersion(),
      preview: true,
      ...(pagesForms ? { pagesForms: true } : {}),
      ...(pagesRouteGate ? { pagesRouteGate: true } : {}),
      ...pagesChecked,
      ...renewed,
      // Still this app's open project, still bound to the same site, and still not Password protected.
      beforeUpload: async () => {
        const gone = () => this.context.session !== s || this.context.closing;
        if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
        if (!(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
        const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
        if (!sameTarget(now))
          return {
            ok: false,
            code: 'not-bound',
            message: 'The site this project publishes to changed while it was built, so nothing was uploaded. Publish again.'
          };
        if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
        if (passwordProtected(s.state.site)) return { ok: false, code: 'unsupported-target', message: PREVIEW_PROTECTED };
        return null;
      },
      beforeLive: async () => {
        if (passwordProtected(s.state.site)) throw new HostingError('failed', PREVIEW_PROTECTED);
        if (pagesRouteGated(s.state, bound.kind)) throw new HostingError('failed', PAGES_PREVIEW_ROUTES_PROTECTED);
      },
      beforeRetry: () => {
        if (passwordProtected(s.state.site)) throw new HostingError('failed', PREVIEW_PROTECTED);
      }
    });
    const warnings = clean(notes).map((n) => n.message);
    if (!p.ok) {
      const broken = p.code === 'build-failed' ? pages.broken : null;
      if (broken)
        outcome.result = fail('build-failed', redact(broken.message), {
          warnings: broken.warnings.map(redact),
          ...(broken.details ? { details: redact(broken.details) } : {})
        });
      // A preview whose outcome isn't known is no publish to the live site that may have gone live: it is made again.
      else
        outcome.result = fail(
          p.code === 'outcome-unknown' ? 'failed' : p.code,
          p.code === 'outcome-unknown' ? PREVIEW_UNKNOWN : p.message,
          { warnings, ...(p.permission ? { permission: p.permission } : {}) }
        );
      return { ok: false, message: '', warnings: [] };
    }
    if ('upToDate' in p) {
      outcome.result = fail('failed', PREVIEW_UNKNOWN, { warnings });
      return { ok: false, message: '', warnings: [] };
    }
    // Confirmed by the host: from here on it is kept, whatever is asked of it since.
    run.finalizing = true;
    say('finalize');
    const made: HostingPreview = {
      deployId: p.outcome.deployId,
      url: p.outcome.url,
      digest: p.digest,
      revision,
      createdAt: new Date().toISOString(),
      day: buildDay!,
      at: buildAt!
    };
    const kept = await this.recordHostingPreview(s, owner, sameTarget, made);
    if (!kept.saved)
      warn(
        'The host has the preview, but the project could not keep it, so it can’t be published live or discarded from here. Publish the preview again.'
      );
    // With what it was built from, so a change saved since is said beside it (#6977).
    else {
      const { deployId: delivery, url, createdAt: publishedAt } = made;
      await this.exports.recordPreview(s, { bindingId: bound.id, url, delivery, publishedAt }, sent);
      await this.exports.refreshPublishing(s);
    }
    // The preview it replaced is no longer offered here: it is removed at the host too, as far as the host lets it.
    if (kept.replaced) {
      const discard = access.adapter.discardPreview?.bind(access.adapter);
      const removed = discard
        ? await discard(
            upload.token,
            target,
            kept.replaced,
            AbortSignal.any([run.closed.signal, AbortSignal.timeout(PREVIEW_DISCARD_MS)])
          ).then(
            () => true,
            () => false
          )
        : false;
      if (!removed)
        warn(
          `The earlier preview is still at ${HOSTING_PROVIDER_LABELS[bound.provider]}, which can remove it from its list of deployments.`
        );
    }
    const shown = clean(notes);
    outcome.result = {
      ok: true,
      preview: made,
      previewSaved: kept.saved,
      warnings: shown.map((n) => n.message),
      notes: shown,
      ...(pages.browserCheck ? { browserCheck: pages.browserCheck } : {}),
      ...this.exports.laterEdits(s, state)
    };
    return { ok: true, message: '', warnings: [] };
  }

  /** Send the `website` built for `t` to the live site, unless the host already serves it, and record what came of it. */
  protected async sendLive(
    t: TargetedPublish,
    website: BuiltWebsite,
    plan: SendPlan,
    runScripts: PublishScriptRunner
  ): Promise<ExportResult> {
    const { s, asked, editorial, owner, bound, passwordStop, promoted, web, access, upload, sameTarget, seen, unknownHere, liveGuard } = t;
    const { signal, secretValues, redact, say } = t;
    const { force, promote } = asked;
    const { out, server: built, state, warn, netlifyForms, pagesForms, pagesRouteGate } = website;
    const { behindHost, locked, pages, pagesChecked, renewed } = plan;
    // The last publish to the target, which the website is compared with (#2651): one whose full site was not seen
    // to answer as it should at the host is no publish to stand on, nor one kept for another target meanwhile.
    const compared: ComparedPublish = { receipt: null, recorded: false };
    const d = await deployBuilt({
      root: out,
      adapter: access.adapter,
      token: access.token,
      accountId: bound.accountId,
      siteId: bound.siteId,
      ...(built ? { server: { build: built.build, within: built.within, kind: bound.kind } } : {}),
      secrets: secretValues,
      signal,
      stage: say,
      // A Worker's settings are read against the day (UTC) it is deployed on (cloudflare-workers.ts, settingsOf): the
      // same build on a later day may run with others, so it is compared only within the day.
      packaging: bound.kind === 'worker' ? `${app.getVersion()}\0${new Date().toISOString().slice(0, 10)}` : app.getVersion(),
      force,
      // A preview published live (#3882): only as the very website it was.
      ...(promoted ? { expectDigest: promoted.digest } : {}),
      ...(locked ? { passwordGate: true } : {}),
      ...(pagesForms ? { pagesForms: true } : {}),
      ...(pagesRouteGate ? { pagesRouteGate: true } : {}),
      // A page with a form for Netlify Forms (#2991): Netlify's adapter turns the site's form detection on before the
      // deployment, and says so only when it could not.
      ...(netlifyForms ? { netlifyForms: true, warn: (message: string) => warn(message) } : {}),
      unchanged: {
        kind: bound.kind,
        last: async () => {
          // Behind the host's password, each publish is sent and checked there, whatever was live before.
          if (behindHost) return null;
          const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
          const receipt = now && sameTarget(now) ? now.receipt : null;
          // Nor while a publish of its own whose outcome was unknown may yet go live there (#2656): the website is sent.
          // One with no digest (recorded by Check what's live) says nothing of what it was built from.
          // Nor one checked behind the host's password: that check says nothing of how an open website answers. A static
          // site's is, whatever its visitors got: they are asked again without sending it again (#2815).
          const last =
            receipt?.digest && !receipt.hostProtected && !unknownHere && (receipt.mode === 'static' || receipt.smoke?.status === 'passed')
              ? { receipt, digest: receipt.digest }
              : null;
          if (!last) return null;
          compared.receipt = last.receipt;
          // A publish since that was never heard to finish may still go live in its place: the website is sent.
          await this.exports.publishingWrites;
          const record = (await readPublishRecords(s.local(PUBLISH_HISTORY_FILE)).catch(() => null))?.records.host;
          if (record?.unconfirmed && record.bindingId === bound.id) return (compared.receipt = null);
          compared.recorded = record?.bindingId === bound.id && record.delivery === last.receipt.deployId;
          return { digest: last.digest, deployId: last.receipt.deployId };
        }
      },
      ...pagesChecked,
      // Still this app's open project, still bound to the same site, just before anything is sent.
      beforeUpload: async () => {
        const gone = () => this.context.session !== s || this.context.closing;
        if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
        // Marked before the checks below, which are the last things waited for before anything is sent.
        upload.notSent = await this.exports.publishSending(s, publishSlot('host', bound.mode), bound.id);
        if (!(await s.stillOwner())) return { ok: false, code: 'read-only', message: s.readOnly?.reason ?? READ_ONLY };
        const now = await readDeployBinding(s.dir, owner, bound.mode).catch(() => null);
        if (!sameTarget(now))
          return {
            ok: false,
            code: 'not-bound',
            message: 'The site this project publishes to changed while it was built, so nothing was uploaded. Publish again.'
          };
        // The preview being published live is still the target's (#3882): never one replaced or discarded meanwhile.
        if (promote && now?.preview?.deployId !== promote) return { ok: false, code: 'failed', message: PREVIEW_GONE };
        // Its server found since to run no Node.js apps (#3343): nothing is sent to it.
        if (now?.app?.nodeUnavailable)
          return {
            ok: false,
            code: 'unsupported-target',
            message: webServerNodeUnavailableMessage(now.app.nodeUnavailable, now.app.minNode)
          };
        // Still serving what it served before the build: one published or rolled back meanwhile is asked about.
        const changed = await liveGuard();
        if (changed) {
          if ('live' in changed) seen.stop = changed;
          return { ok: false, code: 'failed', message: changed.message };
        }
        // Looked at last, after every wait: a project closing meanwhile sends nothing.
        if (gone()) return { ok: false, code: 'closed', message: 'The project was closed before it was published.' };
        // Turned Password protected since it was asked for: what was built before then doesn't go live either.
        const unconfirmed = passwordStop(s.state.site);
        if (unconfirmed) return { ok: false, code: 'unsupported-target', message: unconfirmed };
        return null;
      },
      ...renewed,
      // Asked by the adapter again just before the request that can put it live, once the files are up.
      beforeLive: async () => {
        const changed = await liveGuard();
        // Looked at after that wait, as the last thing before the request that can put it live.
        const unconfirmed = passwordStop(s.state.site);
        if (unconfirmed) throw new HostingError('failed', unconfirmed);
        // Password protected (#2619), or some pages (#5516): a password changed or taken off since the build (one given
        // to the wrong person, say) never goes live with the one it replaced. Read last, once nothing else is awaited
        // before the deployment.
        if (
          !changed &&
          (locked || pagesRouteGate) &&
          (this.context.session !== s || sitePassword(s.state.site)?.hash !== sitePassword(state.site)?.hash)
        )
          throw new HostingError(
            'failed',
            'The site’s password changed while it was being published, so the website wasn’t put live with the old one. Publish again.'
          );
        // Nor open at a page or collection protected since the build (#5516).
        if (!changed && !locked && bound.kind === 'pages' && this.context.session === s && newlyProtected(state, s.state))
          throw new HostingError('failed', PAGES_PROTECTED_SINCE);
        if (!changed) return;
        if ('live' in changed) seen.stop = changed;
        throw new HostingError(changed.code === 'cancelled' ? 'cancelled' : 'failed', changed.message);
      },
      // Nor is it sent again, after the host's limit or a lost answer, once the site was protected meanwhile, or the
      // owner's trust in an unattended approval changed (#4341).
      beforeRetry: () => {
        const unconfirmed = passwordStop(s.state.site);
        if (unconfirmed) throw new HostingError('failed', unconfirmed);
        if (editorial && !editorial.still())
          throw new HostingError('failed', 'The owner’s trust in the approval changed, so nothing was sent.');
      }
    });
    // A backup made of what a web server's upload replaced can be shown in the file manager (#2659), whatever came of it.
    if (web?.backup) this.context.allowReveal(web.backup.path);
    if (!d.ok) return this.liveRefused(t, website, plan, d);
    const shownCheck = pages.browserCheck && {
      ...pages.browserCheck,
      unchecked: pages.browserCheck.unchecked.map((p) => ({ ...p, title: redact(p.title), detail: redact(p.detail) })),
      failed: pages.browserCheck.failed.map((p) => ({ ...p, title: redact(p.title), detail: redact(p.detail) }))
    };
    return 'upToDate' in d
      ? this.liveUpToDate(t, website, plan, compared, shownCheck)
      : this.liveConfirmed(t, website, plan, d, shownCheck, runScripts);
  }

  /** Why the website did not go live, `d`, said and kept: nothing was sent, or the host may have it. */
  private async liveRefused(t: TargetedPublish, website: BuiltWebsite, plan: SendPlan, d: LiveRefusal): Promise<ExportResult> {
    const { s, asked, owner, bound, web, upload, seen, redact, clean, outcome } = t;
    const { promote } = asked;
    const { live, revision, day, notes } = website;
    const { pages } = plan;
    const warnings = clean(notes).map((n) => n.message);
    if (d.code !== 'outcome-unknown' && !d.mayBeLive) await upload.notSent?.();
    await this.exports.refreshPublishing(s);
    const broken = d.code === 'build-failed' ? pages.broken : null;
    if (broken)
      outcome.result = fail('build-failed', redact(broken.message), {
        warnings: broken.warnings.map(redact),
        ...(broken.details ? { details: redact(broken.details) } : {})
      });
    else if (seen.stop)
      outcome.result = { ...seen.stop, siteName: redact(seen.stop.siteName), message: redact(seen.stop.message), warnings };
    else if (web?.question) outcome.result = this.webServerAsked(s, bound, web, redact, warnings);
    else {
      // Kept until Check what's live finds it, or a publish goes over it: the host may have it (#2656). A web
      // server's upload picks up from its own record in the folder instead, so it is simply published again.
      if (d.code === 'outcome-unknown' && !web)
        this.hostingUnknown.set(`${owner.projectId}:${HostingAccess.targetKey(bound)}`, {
          owner,
          deployId: d.deployId ?? null,
          revision,
          before: seen.observed,
          live,
          day,
          checked: false,
          mode: bound.mode,
          ...(promote ? { promoted: promote } : {})
        });
      // A web server's failure once the files were in place (a Node.js app not asked to restart, #3339) is said as its
      // own: the new version is there, so nothing says the live site hasn't changed.
      outcome.result = fail(
        web && d.mayBeLive ? 'outcome-unknown' : d.code,
        web && d.code === 'outcome-unknown'
          ? WEB_SERVER_OUTCOME_UNKNOWN
          : // Scripts run before publishing (#4560) told a preview from the live site may have made it differently.
            d.message === PREVIEW_CHANGED && bound.publishHooks?.beforePublish.length
            ? `${d.message} ${PREVIEW_SCRIPTS_DIFFER}`
            : d.message,
        { warnings, ...(web?.backup ? { backup: web.backup } : {}), ...(d.permission ? { permission: d.permission } : {}) }
      );
    }
    return { ok: false, message: '', warnings: [] };
  }

  /**
   * Built the same as what the host serves: nothing was sent, and the last publish's receipt still says what is live.
   * (Only ever found against the receipt compared with, which is kept in `compared`.)
   */
  private async liveUpToDate(
    t: TargetedPublish,
    website: BuiltWebsite,
    plan: SendPlan,
    compared: ComparedPublish,
    shownCheck: ExportBrowserCheck | undefined
  ): Promise<ExportResult> {
    const { s, asked, owner, bound, access, upload, sameTarget, run, signal, secretValues, clean, say, outcome } = t;
    const { promote } = asked;
    const { live, state, notes, warn, sent } = website;
    const { visitorCheck } = plan;
    let kept = compared.receipt!;
    // What visitors get is asked again (#2815), at the address they use now: the site may have been made private at
    // the host since, with nothing of the website changed. Asked before the publish settles, so Cancel publish still
    // calls it off; one called off or closed is not known, and the receipt stays as it was.
    // Nothing was sent, whatever the check says: marked so first, so a check cut short by a crash leaves no upload
    // that never happened waiting to be heard of.
    await upload.notSent?.();
    upload.notSent = null;
    let smoke: HostingSmoke | null = null;
    if (visitorCheck) {
      say('smoke');
      const stop = AbortSignal.any([run.closed.signal, signal]);
      const address = await this.readHostAddress(access.adapter, upload.token, bound, secretValues, stop).catch((e: unknown) => {
        const own = e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null;
        return own && !holdsSecretValue(own, secretValues) ? own : null;
      });
      const url = address ?? kept.url;
      const asked = await timed(
        'hosting.smoke',
        () => smokeCheck({ ...this.hostingSmoke, url, live, endpoints: [], pageOnly: true, signal: stop }),
        (r) => ({ status: r?.status ?? 'failed' })
      )();
      if (asked.status !== 'interrupted') {
        smoke = asked;
        kept = { ...kept, url };
      } else if (signal.aborted) {
        // Called off while visitors were asked: nothing was sent, and what they get is not known, so nothing is
        // said to be up to date.
        outcome.result = fail('cancelled', HOSTING_CANCELLED);
        return { ok: false, message: '', warnings: [] };
      }
      say('finalize');
    }
    // Settled: nothing is left to call off.
    run.finalizing = true;
    // A preview published live (#3882) that the live site already is: used up, as one sent would be.
    if (promote) await this.recordHostingPreview(s, owner, sameTarget, null, promote);
    // The target holds what it did; and that is what this build is, as the record of that delivery now says. One
    // with no record of it lists no version of its own: it delivered nothing.
    if (compared.recorded) {
      await this.exports.recordPublished(
        s,
        'host',
        HOSTING_PROVIDER_LABELS[bound.provider],
        { bindingId: bound.id, url: kept.url, delivery: kept.deployId, publishedAt: kept.publishedAt },
        sent,
        warn
      );
      // Not this app's word of what the site holds: nothing was sent, and the receipt it was compared with is the
      // project folder's. An unattended deploy stands only on a publish this app saw confirmed.
    }
    await this.exports.refreshPublishing(s);
    const shown = clean(notes);
    // The receipt keeps what visitors got, whatever it was: one turned away is said, with Publish anyway still
    // offered, as the website is up to date there.
    let receiptSaved = true;
    if (smoke) {
      kept = { ...kept, smoke };
      receiptSaved = await this.recordHostingReceipt(s, owner, sameTarget, kept, promote);
    }
    outcome.result =
      smoke?.status === 'failed'
        ? {
            ok: false,
            code: 'smoke-failed',
            upToDate: true,
            message: HostingReceipts.smokeSaid(bound, smoke, false, false, undefined),
            receipt: kept,
            receiptSaved,
            firstPublish: false,
            formTests: [],
            warnings: shown.map((n) => n.message),
            notes: shown,
            ...this.exports.laterEdits(s, state)
          }
        : {
            ok: true,
            upToDate: true,
            receipt: kept,
            receiptSaved,
            firstPublish: false,
            formTests: [],
            warnings: shown.map((n) => n.message),
            notes: shown,
            ...(shownCheck ? { browserCheck: shownCheck } : {}),
            ...this.exports.laterEdits(s, state)
          };
    return { ok: true, message: '', warnings: [] };
  }

  /** The host confirmed the deployment `d`: it is recorded, checked where it runs, and followed by the project's scripts. */
  private async liveConfirmed(
    t: TargetedPublish,
    website: BuiltWebsite,
    plan: SendPlan,
    d: LiveDeployed,
    shownCheck: ExportBrowserCheck | undefined,
    runScripts: PublishScriptRunner
  ): Promise<ExportResult> {
    const { s, asked, owner, bound, hooks, web, access, upload, sameTarget, run, secretValues, redact, clean, say, outcome } = t;
    const { promote } = asked;
    const { project, live, state, revision, day, notes, warn, sent } = website;
    const { unavailable, behindHost, locked, visitorCheck, checkAtHost, endpoints } = plan;
    this.hostingUnknown.delete(`${owner.projectId}:${HostingAccess.targetKey(bound)}`);
    // Confirmed by the provider: from here on it is recorded, whatever is asked of it since.
    run.finalizing = true;
    // The forms that went live, each by a fingerprint of its settings: those new or changed since the last publish
    // there (all of them on the first) are the ones to send a test inquiry from (#2657).
    const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
    const forms = websiteForms(live).map((form) => ({ form: { ...form, key: digest(form.key) }, print: digest(formPrint(form)) }));
    const formTests = formTestPages(forms, bound.receipt?.forms ?? null, bound.provider, live.site);
    let confirmed: HostingReceipt = {
      url: d.outcome.url,
      revision,
      publishedAt: new Date().toISOString(),
      deployId: d.outcome.deployId,
      digest: d.digest,
      kind: bound.kind,
      mode: bound.mode,
      ...(behindHost ? { hostProtected: true as const } : {}),
      forms: Object.fromEntries(forms.slice(0, HOSTING_RECEIPT_FORMS).map((f) => [f.form.key, f.print]))
    };
    let receiptSaved: boolean;
    // A full site is checked where it now runs (#2524): how the host routes requests to its files and its server
    // code shows only there. A check that fails never takes the deployment back; its receipt says so. Its receipt
    // is kept as soon as the host confirms it, as not checked yet (interrupted), so a project closed during the
    // check, which calls the check off, still knows what went live; it is kept again with the check's answer.
    let smoke: HostingSmoke | undefined;
    // A Node.js app on a web server (#3340) is checked once it answers as the release just put there: what is still to
    // ask is kept from the start, so a project closed while the app restarts can still restart it and check it again.
    const release = checkAtHost ? web?.release : undefined;
    const pendingAsks = release
      ? smokeAsks(live, endpoints, { unavailable, locked, ...(behindHost ? { hostProtected: behindHost } : {}) })
      : null;
    const interrupted: HostingSmoke = { status: 'interrupted', checks: [], ...(pendingAsks ? { asks: pendingAsks } : {}) };
    say(checkAtHost ? 'smoke' : 'finalize');
    receiptSaved = await this.recordHostingReceipt(
      s,
      owner,
      sameTarget,
      checkAtHost ? { ...confirmed, smoke: interrupted } : confirmed,
      promote
    );
    // The receipt shows the address visitors use (#2640), which a host's deployment may not say: a custom domain the
    // deploy did not name, or one it named that is not serving yet. A host that does not say it now, or a project
    // closed meanwhile, keeps the address the deployment was confirmed at, kept above; one that cannot check a custom
    // domain gives its own address, as the deployment's may be that domain, not serving yet.
    // Asked with the token the upload went with: the one read before the build may have expired since.
    const address = await this.readHostAddress(access.adapter, upload.token, bound, secretValues, run.closed.signal).catch((e: unknown) => {
      const own = e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null;
      return own && !holdsSecretValue(own, secretValues) ? own : null;
    });
    // Kept before the check, so a project closed during it keeps this address too.
    if (address && address !== confirmed.url && !run.closed.signal.aborted) {
      confirmed = { ...confirmed, url: address };
      receiptSaved = await this.recordHostingReceipt(
        s,
        owner,
        sameTarget,
        checkAtHost ? { ...confirmed, smoke: interrupted } : confirmed,
        promote
      );
    }
    // The host has it from here on, whatever its check says: what was sent is recorded, with a version of it and the
    // address visitors use (#2649).
    await this.exports.recordPublished(
      s,
      'host',
      HOSTING_PROVIDER_LABELS[bound.provider],
      { bindingId: bound.id, url: confirmed.url, delivery: confirmed.deployId, publishedAt: confirmed.publishedAt },
      sent,
      warn,
      publishSlot('host', bound.mode)
    );
    await this.attestPublished(s, publishSlot('host', bound.mode), bound, confirmed.deployId, sent);
    await this.exports.refreshPublishing(s);
    let receipt = confirmed;
    if (checkAtHost) {
      smoke = await timed(
        'hosting.smoke',
        () =>
          smokeCheck({
            ...this.hostingSmoke,
            url: confirmed.url,
            live,
            endpoints,
            unavailable,
            locked,
            ...(behindHost ? { hostProtected: behindHost } : {}),
            ...(visitorCheck ? { pageOnly: true } : {}),
            ...(release ? { release } : {}),
            signal: run.closed.signal
          }),
        (r) => ({ status: r?.status ?? 'failed' })
      )();
      // Kept with what it expected, so it is said the same way when the project is opened again.
      receipt = {
        ...confirmed,
        smoke: { ...smoke, ...(unavailable ? { expect: 'unavailable' as const } : locked ? { expect: 'locked' as const } : {}) }
      };
      say('finalize');
      // A project closed during the check keeps the receipt kept as the host confirmed it, which says just that; any
      // other answer that could not be kept is said, as a receipt that could not be.
      receiptSaved =
        (await this.recordHostingReceipt(s, owner, sameTarget, receipt, promote)) || (receiptSaved && smoke.status === 'interrupted');
      // What the check found, for the toolbar's state: a check that failed says so there until the next publish.
      await this.exports.refreshPublishing(s);
    }
    if (!receiptSaved)
      warn('The host has the new version, but the project could not record it. It shows the last publish it recorded until the next one.');
    // The addresses visitors now reach are the project's published ones, as a website export records them. A holding
    // website (#2616) answers at none of them but Home: they are kept for the whole site's return.
    if (!isHoldingWebsite(live)) await this.exports.notePublished(s, live, warn, (n) => void notes.push(n), day);
    // The project's scripts to run once the host has it (#4560): whatever they do, the site was published. Cancel
    // publish stops them, and nothing else, now; so does the project closing, or each one's deadline.
    let afterPublishIssue: string | undefined;
    if (hooks?.afterPublish.length) {
      const stop = new AbortController();
      run.scripts = stop;
      try {
        const ran = await runScripts(
          project,
          'afterPublish',
          hooks.afterPublish,
          AbortSignal.any([run.closed.signal, stop.signal]),
          receipt.url
        );
        if (!ran.ok)
          afterPublishIssue = redact(`The site was published, but ${ran.message.charAt(0).toLowerCase()}${ran.message.slice(1)}`);
      } finally {
        run.scripts = null;
      }
    }
    const shown = clean(notes);
    const next = {
      firstPublish: !bound.receipt,
      formTests,
      formPage: formTestPage(forms, bound.receipt?.forms ?? null, bound.provider, live.site, receipt.url),
      ...(afterPublishIssue ? { afterPublishIssue } : {})
    };
    outcome.result =
      smoke && smoke.status !== 'passed'
        ? {
            ok: false,
            code: 'smoke-failed',
            message: HostingReceipts.smokeSaid(bound, smoke, unavailable, locked, behindHost),
            receipt,
            receiptSaved,
            ...next,
            warnings: shown.map((n) => n.message),
            notes: shown,
            ...this.exports.laterEdits(s, state)
          }
        : {
            ok: true,
            receipt,
            receiptSaved,
            ...next,
            warnings: shown.map((n) => n.message),
            notes: shown,
            ...(shownCheck ? { browserCheck: shownCheck } : {}),
            ...this.exports.laterEdits(s, state),
            ...(web?.backup ? { backup: web.backup } : {})
          };
    return { ok: true, message: '', warnings: [] };
  }
}
