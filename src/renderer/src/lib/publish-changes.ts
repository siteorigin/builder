/**
 * Publish changes (#2650): the toolbar's main action once the project publishes to a host. One click saves what is
 * being typed, runs the Publish dialog's own checks (lib/publish-readiness.ts) and publishes to the bound site, its
 * stages and result shown in the toolbar's popover. Anything that would stop the publish opens the dialog at it
 * instead; so does a project with no host to publish to, or a Git repository. What is only worth checking goes out
 * with it, counted in the popover (#2898).
 */
import { publicationIds, publicationPlan } from '@generator/checks';
import { targetAccountName, type HostingBinding, type HostingProviderId } from '@shared/hosting';
import { hostPublicUrl, publicUrlStanding, publicUrlUnset } from '@shared/public-url';
import { settledDeployTarget } from '@shared/deploy-target';
import { isPasswordHost, passwordProtected } from '@shared/site-visibility';
import { api, dismissToast, getState, setState, toast, toastWithId, useStore, type State } from '../store';
import { heldGone, hostingRunBusy, publishModeOf, startHostingRun, targetChanges, targetPublishable, type RunStop } from './hosting-run';
import { firstBlocker, publishStopsNow, type PublishFocus } from './publish-readiness';
import type { PublishStatus } from '@shared/api';
import { isRemoteShell } from './remote-session';

/** Whether the toolbar's main action publishes in one click now: the project publishes to a host, whatever it published to last. */
export const publishesInOneClick = (s: Pick<State, 'snapshot'>): boolean => !!s.snapshot?.publishStatus?.hostTarget;

/** The site the project publishes to in one click, as the toolbar names it (#3068): what Content says a change reaches. */
export const boundSite = (s: Pick<State, 'snapshot'>): string | null => s.snapshot?.publishStatus?.hostTarget?.site || null;

/**
 * Open the Publish dialog, at `focus` when there is something there to see to. Already open (from the shortcut while
 * a publish from the toolbar was being checked, say), it goes there.
 */
export const openPublishDialog = (focus?: PublishFocus): void => {
  const open = getState().modal;
  if (open && open.kind !== 'export') return;
  setState({ publishOpen: false, modal: { ...(open?.kind === 'export' ? open : { kind: 'export' as const }), ...(focus ? { focus } : {}) } });
};

/**
 * The bound target, read as the dialog reads it, when it can be published to now; else where the dialog opens instead.
 * `env`: whether the host can say which of a full site's variables it has (#2526), as the dialog's review reads them.
 */
async function readTarget(bindingId: string, mode: NonNullable<ReturnType<typeof publishModeOf>>): Promise<(HostingBinding & { env: boolean; accountName?: string }) | RunStop> {
  // A target being chosen in a dialog closed since: the dialog shows what it came to.
  if (targetChanges.size) return { stop: 'target' };
  // The target for the way the website goes out: the other way's is never published to as it (#2530).
  const [status, bound] = await Promise.all([api.project.hostingStatus().catch(() => null), api.project.hostingBinding(mode).catch(() => null)]);
  const binding = bound?.ok ? bound.binding : null;
  const connection = status?.ok ? status.connections.find((c) => c.provider === binding?.provider) : null;
  // Only the site the toolbar names: one changed since it said so is checked in the dialog first, and so is one whose
  // account is no longer connected, where the dialog asks for one (#2653).
  // Nor one a publish found its host no longer has (#3073): the dialog says what a list of its sites finds.
  if (!binding || binding.id !== bindingId || !targetPublishable(binding, connection, mode) || heldGone(binding.id)) return { stop: 'target' };
  return { ...binding, env: !!connection?.capabilities.targets[binding.kind]?.env, accountName: targetAccountName(connection, binding) };
}

/**
 * A full site's variables, read again just before it is published, as the dialog's review reads them (#2526): one the
 * host doesn't have, or an answer that couldn't say, is reviewed in the dialog first, where its warning would ask.
 */
async function envMissing(bindingId: string): Promise<boolean> {
  const r = await api.project.hostingEnv(bindingId).catch(() => null);
  return !r?.ok || r.variables.some((v) => !v.host);
}

/**
 * A static website's public variables, read again just before it is published, as the dialog's review reads them
 * (#3041): one .env on this computer gives no value, which the website would be built without, or an answer that
 * couldn't say, is reviewed in the dialog first. None declared reads nothing and stops nothing.
 */
async function publicEnvMissing(opening: string): Promise<boolean> {
  const r = await Promise.resolve()
    .then(() => api.project.publicEnv(opening))
    .catch(() => null);
  return !r?.ok || r.variables.some((v) => !v.local);
}

/**
 * The address the target is served at, read from its host as the dialog reads it (#2641): null when the host has none,
 * or couldn't say.
 */
async function liveAddress(bindingId: string): Promise<string | null> {
  const r = await api.project.hostingProductionUrl(bindingId).catch(() => null);
  return r?.ok ? hostPublicUrl(r.url) : null;
}

/**
 * Whether the Public URL is to be seen to in the dialog before the website is built with it (#2641): none set, where
 * the dialog sets it to the site's address and says so, or asks for it; or another address than the one the host
 * serves the site at, not kept on purpose, which the dialog says first. Publish changes never changes it unsaid.
 */
function publicUrlStops(s: Pick<State, 'snapshot' | 'keptPublicUrl'>, live: string | null): boolean {
  const saved = s.snapshot?.state.site.baseUrl ?? '';
  if (publicUrlUnset(saved)) return true;
  return !!live && publicUrlStanding(saved, live) === 'other' && !(s.keptPublicUrl?.url === saved && s.keptPublicUrl.live === live);
}

/**
 * The toolbar's Publish changes, its shortcut, the menu and the command menu: publish to the bound host now, or open
 * the dialog. While a publish is under way, it shows that one.
 */
export function publishChanges(): void {
  const s = getState();
  const snap = s.snapshot;
  // Never over a dialog: the shortcut and the menu reach here while one is open.
  if (!snap || isRemoteShell(s) || s.modal) return;
  // Opened read-only, nothing is published from here, and no target is said: the dialog says why.
  if (snap.readOnly) return openPublishDialog('read-only');
  const bindingId = snap.publishStatus?.hostTarget?.bindingId;
  if (hostingRunBusy() && bindingId && s.hostingRun?.opening === snap.workspaceKey) return void setState({ publishOpen: 'focus' });
  const mode = publishModeOf(snap);
  if (!bindingId || !mode) return openPublishDialog();
  // A blocker already: the dialog at once, with nothing saved or read first. What is only worth checking (#2898) is
  // counted in the popover, with Review, and never holds the publish back, as it doesn't hold back the dialog's own.
  const first = firstBlocker(publishStopsNow(s));
  if (first) return openPublishDialog(first.at);
  const opening = snap.workspaceKey;
  let env = false;
  let provider: HostingProviderId | undefined;
  // The revision the last of its checks ran on: the main process builds that one, or nothing (HostingPublishRequest.checked).
  let checked: number | undefined;
  setState({ publishOpen: 'focus' });
  const started = startHostingRun({
    source: 'toolbar',
    opening,
    mode,
    host: snap.publishStatus!.hostTarget!.host,
    target: async () => {
      const t = await readTarget(bindingId, mode);
      if ('env' in t) {
        env = t.env;
        provider = t.provider;
      }
      return t;
    },
    // Checked again once the edits are saved, as the dialog's Publish does: for a full site its variables on the host,
    // for a static site its public variables on this computer (#3041) and the endpoints of the site's own that need a
    // server, which its build would stop at; the Public
    // URL against the site's address (#2641); then, last, with nothing more to wait for, everything the dialog shows,
    // on the revision the build must then be made from, with the Public URL it is built with.
    ready: async () => {
      // The site's own server code first (#2798): one added or taken away since it was last published changes the way it
      // goes out, which the dialog follows and says, with where Publish goes now. A static site's endpoints that need a
      // server, which its build would stop at, among it.
      const r = await api.project.staticExportEndpoints(opening).catch(() => null);
      if (r?.ok) {
        const now = getState();
        const settled = settledDeployTarget(now.snapshot?.state.site ?? {}, { routes: r.routes, complete: r.complete === true, ...(r.hook ? { hook: r.hook } : {}) }, !!now.settings?.developerMode);
        if (settled && (settled === 'node' ? 'full' : 'static') !== mode) return { stop: 'endpoints' };
      }
      if (mode === 'full' && env && (await envMissing(bindingId))) return { stop: 'env' };
      if (mode === 'static' && (await publicEnvMissing(opening))) return { stop: 'env' };
      // None set needs no read: the dialog sets or asks for it.
      const live = publicUrlUnset(getState().snapshot?.state.site.baseUrl) ? null : await liveAddress(bindingId);
      const now = getState();
      const stop = firstBlocker(publishStopsNow(now, provider));
      if (stop) return { stop: stop.at };
      // Password protected at a host that checks it (#2620): confirmed in the dialog for each publish, never from here.
      if (isPasswordHost(provider) && passwordProtected(now.snapshot?.state.site)) return { stop: 'host-password' };
      if (publicUrlStops(now, live)) return { stop: 'public-url' };
      checked = now.snapshot?.revision;
      return { publicUrl: now.snapshot?.state.site.baseUrl ?? '' };
    },
    checked: () => checked,
    published: () => {
      const state = getState().snapshot?.state;
      return state ? publicationIds(publicationPlan(state)) : undefined;
    }
  });
  const run = getState().hostingRun?.id;
  void started.then((end) => {
    const now = getState();
    if (now.snapshot?.workspaceKey !== opening) return;
    if (end.kind === 'stopped') openPublishDialog(end.stop);
    // Put away while it ran: what it came to shows again, without taking focus from wherever the author is now, or
    // once a dialog open now is closed (the popover never shows over one).
    else if (!now.publishOpen && run !== undefined && now.hostingRun?.id === run && now.hostingRun.outcome) setState({ publishOpen: 'quiet' });
  });
}

/**
 * The live site Content offers to update (#3068): the host the project publishes to in one click, over this computer's
 * own project opened to write. Null with no host, in a read-only opening, and for a live session's guest, who never
 * publishes the host's site.
 */
export const liveUpdateTarget = (s: Pick<State, 'snapshot' | 'remote'>): NonNullable<PublishStatus['hostTarget']> | null => {
  const target = s.snapshot?.publishStatus?.hostTarget;
  return target && !s.snapshot?.readOnly && !isRemoteShell(s) ? target : null;
};

/**
 * Update live site, offered in `opening` for the site bound as `bindingId`: Publish changes, as the toolbar's, while
 * that project is open and still publishes there; a publish under way is shown instead of starting another. Another
 * project open since, or bound elsewhere, nothing.
 */
export function updateLiveSite(bindingId: string, opening: string): void {
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening || liveUpdateTarget(s)?.bindingId !== bindingId) return;
  publishChanges();
}

/** The notice offering Update live site now, if any: one at a time, and only while what it offers still applies. */
let liveOffer: { toast: number; bindingId: string; opening: string; state: string } | null = null;

/**
 * Say that a change to the website was made (an entry published, or moved to drafts), offering to update the live
 * site when the project publishes to a host in one click (#3068). The offer stays until it is used or dismissed, so it
 * is never gone before it can be clicked, and is taken down once it no longer applies: another project open, the
 * project bound elsewhere, read-only, or joined as a guest, or the site published since. Said only in `opening`, the
 * project the change was made in. Nothing is published until it is clicked.
 */
export function sayWebsiteChange(text: string, opening: string): void {
  if (liveOffer) {
    const was = liveOffer.toast;
    liveOffer = null;
    dismissToast(was);
  }
  const s = getState();
  if (s.snapshot?.workspaceKey !== opening) return;
  const target = liveUpdateTarget(s);
  if (!target) return toast(text, 'success');
  const { bindingId } = target;
  const id = toastWithId(text, 'info', { label: 'Update live site', opening, live: true, run: () => updateLiveSite(bindingId, opening) }, true);
  liveOffer = { toast: id, bindingId, opening, state: target.state };
}

useStore.subscribe((s) => {
  const offer = liveOffer;
  if (!offer) return;
  if (!s.toasts.some((t) => t.id === offer.toast)) return void (liveOffer = null);
  const target = s.snapshot?.workspaceKey === offer.opening ? liveUpdateTarget(s) : null;
  // Published since (from here, the toolbar or the dialog): up to date once it says so, having said otherwise. Up to
  // date when it was offered is the status from before the change, not yet sent.
  const published = target?.state === 'live' && offer.state !== 'live';
  if (target?.bindingId === offer.bindingId && !published) return void (offer.state = target.state);
  liveOffer = null;
  dismissToast(offer.toast);
});
