/**
 * What a project keeps of its publishes (#2492, #5720): the receipt and the preview of each target, and Check what's
 * live (#2656), which looks at the target and records a publish that went live unheard.
 */
import { createHash } from 'node:crypto';
import { formPrint, websiteForms } from '@pipeline/website-forms';
import { webServerAppNotAnswering, webServerAppNotAnsweringMessage } from '@shared/web-server-app';
import { isPasswordHost, passwordProtected, type PasswordHost } from '@shared/site-visibility';
import { ProjectSession } from '../project/session';
import {
  DEPLOY_BINDING_ID_RE,
  readDeployBindings,
  readDeployBindingsToReplace,
  writeDeployBindings,
  type DeployOwner
} from '../hosting/binding';
import { UnconfirmedAddressError } from '../hosting/provider';
import { siteAddress } from '../hosting/publish';
import { smokeMessage } from '../hosting/smoke';
import {
  type HostingPreview,
  ownDeployIds,
  receiptDeployIds,
  type HostingPublishMode,
  HOSTING_PROVIDER_LABELS,
  type HostingBinding,
  type HostingBindings,
  HOSTING_RECEIPT_FORMS,
  type HostingCheckLiveResult,
  type HostingReceipt,
  type HostingSmoke
} from '@shared/hosting';
import { redactSecrets } from '../sources/redact';
import { holdsSecretValue } from '@shared/sources';
import { timed } from '../perf';
import { sameHostingTarget } from './shared';
import { HostingAccess } from './hosting-access';
import { FormerPublishing } from './hosting-former';

/** Records what went live, and checks what's live now. */
export class HostingReceipts extends FormerPublishing {
  /**
   * What a full site's check at its host found (#2524, smokeMessage); for a Node.js app the author set up in cPanel that
   * didn't answer there, the step to check (#3343).
   */
  static smokeSaid(
    b: Pick<HostingBinding, 'provider' | 'app'>,
    smoke: HostingSmoke,
    unavailable: boolean,
    locked: boolean,
    hostProtected: PasswordHost | undefined
  ): string {
    // A site in Maintenance or behind its password is checked for that instead, and said as that.
    if (!unavailable && !locked && !hostProtected && b.app?.manualSetup && webServerAppNotAnswering(smoke))
      return webServerAppNotAnsweringMessage(smoke);
    return smokeMessage(smoke, unavailable, locked, hostProtected, HOSTING_PROVIDER_LABELS[b.provider]);
  }

  /**
   * Keep `receipt` as the open project's last publish to the target of its way of publishing, only while that is still
   * the target `same` names: the other way's target is left as it is. Says whether it was written.
   */
  protected async recordHostingReceipt(
    s: ProjectSession,
    owner: DeployOwner,
    same: (b: HostingBinding | null) => boolean,
    receipt: HostingReceipt,
    promoted: string | null = null
  ): Promise<boolean> {
    if (s.readOnly) return false;
    let wrote = false;
    let spent = false;
    try {
      await this.context.writeFence(s)(async () => {
        // Read once, and written back with only this target's receipt changed. The other way's target is written back
        // as it is (left out if it is damaged: it is chosen again anyway), less its receipt when it is the same site (a
        // Netlify site chosen both ways), which no longer serves what that receipt says.
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all[receipt.mode];
        if (!now || !same(now)) return;
        const otherMode: HostingPublishMode = receipt.mode === 'full' ? 'static' : 'full';
        const other = all[otherMode];
        // What the author agreed to replace there as they chose it the other way (#2656) is replaced now too.
        const replaced =
          other &&
          (other.receipt || other.replaces) &&
          other.provider === now.provider &&
          other.accountId === now.accountId &&
          other.kind === now.kind &&
          other.siteId === now.siteId
            ? { ...other, receipt: null, replaces: null }
            : other;
        // A receipt of its own now: what was agreed to as the target was chosen is spent. So is the preview it published
        // live (#3882), in the same write, and only that one.
        spent = promoted !== null && now.preview?.deployId === promoted;
        await writeDeployBindings(s.dir, owner, {
          ...all,
          [receipt.mode]: { ...now, receipt, replaces: null, ...(spent ? { preview: undefined } : {}) },
          [otherMode]: replaced
        });
        wrote = true;
      });
    } catch {
      return false;
    }
    // Nor is what the preview was built from kept any longer (#6977).
    if (wrote && spent) await this.exports.forgetPreview(s, promoted!);
    return wrote;
  }

  /**
   * Keep `preview` as the static site target's preview (#3882), or none (null), in place of the one it had: only on the
   * same target, and when `only` is given, only in place of that one. Nothing else of the target, or of the other way
   * of publishing's, changes. `replaced`: the preview it had before, when it was another.
   */
  protected async recordHostingPreview(
    s: ProjectSession,
    owner: DeployOwner,
    same: (b: HostingBinding | null) => boolean,
    preview: HostingPreview | null,
    only?: string
  ): Promise<{ saved: boolean; replaced: string | null }> {
    if (s.readOnly) return { saved: false, replaced: null };
    let saved = false;
    let replaced: string | null = null;
    try {
      await this.context.writeFence(s)(async () => {
        const all = await readDeployBindingsToReplace(s.dir, owner);
        const now = all.static;
        if (!now || !same(now)) return;
        if (only !== undefined && now.preview?.deployId !== only) return;
        await writeDeployBindings(s.dir, owner, { ...all, static: { ...now, preview: preview ?? undefined } });
        replaced = now.preview && now.preview.deployId !== preview?.deployId ? now.preview.deployId : null;
        saved = true;
      });
    } catch {
      return { saved: false, replaced: null };
    }
    // What another was built from is the caller's to keep (ExportController.recordPreview); none has nothing to compare.
    if (saved && !preview && replaced) await this.exports.forgetPreview(s, replaced);
    // Share offers the preview's address (#6991): a preview made, replaced, published live or discarded shows there now.
    if (saved) await this.exports.refreshPublishing(s);
    return { saved, replaced };
  }

  /**
   * What the open project's target serves now (#2656), for the target the author confirmed (`bindingId`): after an
   * upload whose outcome was unknown, the deployment the host named for it is recorded as the target's receipt once the
   * target serves it, so publishing again never repeats a publish that went live. Anything else it serves is said, and
   * a publish over it asks first. Not while a publish is under way.
   */
  hostingCheckLive(bindingId: unknown): Promise<HostingCheckLiveResult> {
    return timed(
      'controller.hostingCheckLive',
      () => this.hostingCheckLiveNow(bindingId),
      (r) => ({ ok: r?.ok ?? false, ...(r?.ok ? { status: r.status } : r ? { code: r.code } : {}) })
    )();
  }

  private async hostingCheckLiveNow(bindingId: unknown): Promise<HostingCheckLiveResult> {
    const s = this.context.session;
    if (!s || this.context.closing) return { ok: false, code: 'closed', message: 'No project open.' };
    if (typeof bindingId !== 'string' || !DEPLOY_BINDING_ID_RE.test(bindingId))
      return { ok: false, code: 'invalid', message: 'Choose the site to publish to.' };
    if (this.hostingRun) return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
    const owner = this.deployOwner(s);
    // The target confirmed, whichever way of publishing it is for (#2530), and the other way's.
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
    // The same site chosen for the other way serves this project's own when that way last published there.
    const other = all[binding.mode === 'full' ? 'static' : 'full'];
    const otherHere =
      other && sameHostingTarget({ ...other, mode: binding.mode, connectionId: binding.connectionId }, binding)
        ? receiptDeployIds(other.receipt)
        : [];
    // A web server keeps no deployments to look at: its upload picks up from its record in the folder (#2659).
    if (binding.server)
      return {
        ok: false,
        code: 'unavailable',
        message: 'A web server keeps no record of deployments to check. Publish again: the upload picks up where it stopped.'
      };
    const access = await this.hostingAccess(binding.provider, { connectionId: binding.connectionId });
    if ('ok' in access) return access;
    let tokens: string[];
    try {
      tokens = await this.hostingCredentials.values();
    } catch (e) {
      return { ok: false, code: 'failed', message: (e as Error).message };
    }
    // The file can be edited by hand: a target naming a token is never used, nor sent to the editor.
    if (holdsSecretValue(HostingAccess.bindingText(binding), [access.token, ...tokens]))
      return {
        ok: false,
        code: 'failed',
        message: 'Where this project publishes to holds an API token, so it was not used. Choose its site again.'
      };
    const lookedFor = this.hostingUnknown.get(`${owner.projectId}:${HostingAccess.targetKey(binding)}`);
    const read = await this.hostingLive(
      access.adapter,
      access.token,
      { accountId: binding.accountId, kind: binding.kind, siteId: binding.siteId },
      [access.token, ...tokens]
    );
    if ('code' in read) return read;
    if (this.context.session !== s || this.hostingRun)
      return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
    const live = read.live;
    const bound = binding;
    // The publish whose outcome was unknown as the host was asked: one that began and ended unknown since is not what
    // this answer looked at.
    const pending = this.hostingUnknown.get(`${owner.projectId}:${HostingAccess.targetKey(bound)}`);
    if (pending !== lookedFor) return { ok: false, code: 'busy', message: 'Another publish ended meanwhile. Check what’s live again.' };
    const unknown = pending && pending.owner.projectId === owner.projectId && pending.owner.dir === owner.dir ? pending : undefined;
    const label = HOSTING_PROVIDER_LABELS[bound.provider];
    // Looked at: a publish may start again, and goes over that publish's own deployment without asking.
    if (unknown) unknown.checked = true;
    if (!live)
      return {
        ok: true,
        status: 'none',
        message: `${bound.siteName} has nothing live at ${label}. Publish to put the website there.`,
        live: null,
        binding: bound
      };
    // A rollback whose outcome was unknown (#3880), asked over the receipt the target still has: recorded once the target
    // serves what it was to put back. One over another receipt (a publish since) is no longer the target's to record.
    const rollbackKey = `${owner.projectId}:${HostingAccess.targetKey(bound)}`;
    const rolled = this.hostingRollbacks.get(rollbackKey);
    // Only the target the rollback was asked for looks for it: the same site bound for the other mode leaves it be.
    const ours = rolled && rolled.bindingId === bound.id && rolled.owner.dir === owner.dir ? rolled : undefined;
    if (ours && ours.receipt !== (bound.receipt?.deployId ?? null)) this.hostingRollbacks.delete(rollbackKey);
    else if (ours && live.deployId === ours.deployId) {
      const secrets = [access.token, ...tokens];
      const address = await this.readHostAddress(access.adapter, access.token, bound, secrets).catch((e: unknown) =>
        e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null
      );
      const url = (address && !holdsSecretValue(address, secrets) ? address : null) ?? live.url ?? bound.receipt?.url ?? null;
      if (url) {
        if (this.context.session !== s || this.hostingRun)
          return { ok: false, code: 'busy', message: 'Wait for the publish under way to finish, then check the site.' };
        const receipt = HostingReceipts.rollbackReceipt(bound, live.deployId, url);
        const was = bound.receipt?.deployId ?? null;
        const same = (b: HostingBinding | null) =>
          !!b && b.id === bound.id && sameHostingTarget(b, bound) && (b.receipt?.deployId ?? null) === was;
        if (!(await this.recordHostingReceipt(s, owner, same, receipt)))
          return {
            ok: false,
            code: s.readOnly ? 'read-only' : 'failed',
            message: `The rollback went through on ${label}, but the project could not record it. Publishing again will ask before replacing it.`
          };
        this.hostingRollbacks.delete(rollbackKey);
        await this.exports.refreshPublishing(s);
        return {
          ok: true,
          status: 'recorded',
          message: `The rollback went through on ${label} after all, and the earlier deployment is recorded as what the site serves. Its home page wasn’t checked: open the site to check it.`,
          live,
          binding: { ...bound, receipt, replaces: null }
        };
      }
    }
    // The publish whose outcome was unknown went live after all: recorded as it would have been, once its address is known.
    // The address visitors use, as a publish records it (#2640): what the host says now, else what the deployment is at.
    const address =
      unknown?.deployId && live.deployId === unknown.deployId
        ? await this.readHostAddress(access.adapter, access.token, bound, [access.token, ...tokens]).catch((e: unknown) =>
            e instanceof UnconfirmedAddressError ? siteAddress(e.hostUrl) : null
          )
        : null;
    const url =
      (address && !holdsSecretValue(address, [access.token, ...tokens]) ? address : null) ?? live.url ?? bound.receipt?.url ?? null;
    if (unknown?.deployId && live.deployId === unknown.deployId && unknown.mode === bound.mode && url) {
      // The forms that went with it, by the same fingerprints a publish keeps (#2657).
      const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
      const forms = Object.fromEntries(
        websiteForms(unknown.live)
          .slice(0, HOSTING_RECEIPT_FORMS)
          .map((f) => [digest(f.key), digest(formPrint(f))])
      );
      // One left to the host's own protection (#2620) was never checked there: its receipt says so, and so does this.
      // So does one built while the site was open, when it has been protected since: what went live may be open.
      const behindHost = (passwordProtected(unknown.live.site) || passwordProtected(s.state.site)) && isPasswordHost(bound.provider);
      // One behind the check built for Cloudflare (#2619) is checked there too, for its lock page.
      const receipt: HostingReceipt = {
        url,
        revision: unknown.revision,
        publishedAt: live.deployedAt ?? new Date().toISOString(),
        deployId: live.deployId,
        kind: bound.kind,
        mode: bound.mode,
        forms,
        ...(behindHost ? { hostProtected: true as const } : {}),
        ...(behindHost || bound.mode === 'full' || passwordProtected(unknown.live.site)
          ? { smoke: { status: 'interrupted' as const, checks: [] } }
          : {})
      };
      const same = (b: HostingBinding | null) =>
        !!b &&
        b.id === bound.id &&
        b.provider === bound.provider &&
        b.accountId === bound.accountId &&
        b.kind === bound.kind &&
        b.siteId === bound.siteId &&
        b.mode === bound.mode;
      if (!(await this.recordHostingReceipt(s, owner, same, receipt, unknown.promoted ?? null)))
        return {
          ok: false,
          code: s.readOnly ? 'read-only' : 'failed',
          message: `The publish is live on ${label}, but the project could not record it. Publishing again will ask before replacing it.`
        };
      this.hostingUnknown.delete(`${owner.projectId}:${HostingAccess.targetKey(bound)}`);
      // The toolbar's live status reads the receipt just kept (#2649).
      await this.exports.refreshPublishing(s);
      // The addresses visitors now reach are the project's published ones, as a publish that was answered records them.
      const said: string[] = [];
      await this.exports.notePublished(
        s,
        unknown.live,
        (...m) => void said.push(...m.map((x) => redactSecrets(x, [access.token, ...tokens]))),
        undefined,
        unknown.day
      );
      const recorded = behindHost
        ? `The publish went live on ${label} after all, and is recorded as the last publish. Whether ${label} asks for a password there wasn’t checked: open the site in a private window to check that it does, or publish again to have it checked.`
        : `The publish went live on ${label} after all. It is recorded as the last publish, so there is no need to publish again.`;
      // Less the preview it published live (#3882), as it was just written.
      const spent = !!unknown.promoted && bound.preview?.deployId === unknown.promoted;
      return {
        ok: true,
        status: 'recorded',
        message: [recorded, ...said].join(' '),
        live,
        binding: { ...bound, receipt, replaces: null, ...(spent ? { preview: undefined } : {}) }
      };
    }
    if (ownDeployIds(bound).includes(live.deployId) || otherHere.includes(live.deployId) || (unknown && live.deployId === unknown.before))
      return {
        ok: true,
        status: 'unchanged',
        message: unknown
          ? `${label} still serves the version from before that publish, so it hasn’t gone live. The host may still be finishing it: check again in a minute, or publish again.`
          : `${label} serves the last version published from this project.`,
        live,
        binding: bound
      };
    const asked = HostingAccess.liveAsked('live-changed', bound.siteName, live);
    const where = live.url ? ` at ${live.url}` : '';
    return {
      ok: true,
      status: 'other',
      message: unknown
        ? `${bound.siteName} now serves a version${where} that ${label} didn’t name as this publish. It may be that publish, or one from somewhere else: open the site to check. Publishing again will ask before replacing it.`
        : asked.message,
      live,
      binding: bound
    };
  }

  /** Call off the publish asked for with `id`, unless the provider already confirmed it and it is being recorded. */
  /**
   * The receipt a rollback keeps (#3880): the deployment the target serves again, at its production address, from no
   * build the project knows (no revision, digest or forms), so a publish of a website that builds the same is still
   * sent, and its forms are asked about as new. Its check is still to come.
   */
  protected static rollbackReceipt(bound: HostingBinding, deployId: string, url: string): HostingReceipt {
    return {
      url,
      revision: null,
      publishedAt: new Date().toISOString(),
      deployId,
      kind: bound.kind,
      mode: bound.mode,
      forms: {},
      smoke: { status: 'interrupted', checks: [] }
    };
  }
}
