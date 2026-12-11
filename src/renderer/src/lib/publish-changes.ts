/**
 * Publish changes (#2650): the toolbar's main action once the project publishes to a host. One click saves what is
 * being typed, runs the Publish dialog's own checks (lib/publish-readiness.ts) and publishes to the bound site, its
 * stages and result shown in the toolbar's popover. Anything that would stop the publish opens the dialog at it
 * instead; so does a project with no host to publish to, or a Git repository. What is only worth checking goes out
 * with it, counted in the popover (#2898).
 */
import { publicationIds, publicationPlan } from '@generator/checks';
import { publishesBuiltinForms } from '@generator/builtin-forms';
import { targetAccountName, type HostingBinding, type HostingProviderId } from '@shared/hosting';
import { hostPublicUrl, publicUrlStanding, publicUrlUnset } from '@shared/public-url';
import { settledDeployTarget } from '@shared/deploy-target';
import { webServerAppAwaitsSetup } from '@shared/web-server-app';
import { isPasswordHost, passwordProtected } from '@shared/site-visibility';
import { api, dismissToast, getState, setState, toast, toastWithId, useStore, type State } from '../store';
import { heldGone, hostingRunBusy, publishModeOf, startHostingRun, targetChanges, targetPublishable, type RunStop } from './hosting-run';
import { firstBlocker, publishStopsNow, type PublishFocus } from './publish-readiness';
import type { PublishStatus } from '@shared/api';
import { isRemoteShell } from './remote-session';
import { canvasMayBeBranch } from './canvas-branch';
import { viewAsRefusal, viewAsRole } from './view-as';
import { publishButtonLabel } from './publish-state';

/** Whether the toolbar's main action publishes in one click now: the project publishes to a host, whatever it published to last. */
export const publishesInOneClick = (s: Pick<State, 'snapshot'>): boolean => !!s.snapshot?.publishStatus?.hostTarget;

/** The site the project publishes to in one click, as the toolbar names it (#3068): what Content says a change reaches. */
export const boundSite = (s: Pick<State, 'snapshot'>): string | null => s.snapshot?.publishStatus?.hostTarget?.site || null;

/**
 * Open the Publish dialog, at `focus` when there is something there to see to. Already open (from the shortcut while
 * a publish from the toolbar was being checked, say), it goes there, and its variables are read again (#4729): what the
 * host had when it opened may be gone since.
 */
export const openPublishDialog = (focus?: PublishFocus): void => {
  const s = getState();
  const open = s.modal;
  if (open && open.kind !== 'export') return;
  setState({
    publishOpen: false,
    modal: { ...(open?.kind === 'export' ? open : { kind: 'export' as const }), ...(focus ? { focus } : {}) },
    ...(open ? { publishAskedAgain: s.publishAskedAgain + 1 } : {})
  });
};

/**
 * The bound target, read as the dialog reads it, when it can be published to now; else where the dialog opens instead.
 * `env`: whether the host can say which of a full site's variables it has (#2526), as the dialog's review reads them.
 */
async function readTarget(
  bindingId: string,
  mode: NonNullable<ReturnType<typeof publishModeOf>>
): Promise<(HostingBinding & { env: boolean; accountName?: string }) | RunStop> {
  // A target being chosen in a dialog closed since: the dialog shows what it came to.
  if (targetChanges.size) return { stop: 'target' };
  // The target for the way the website goes out: the other way's is never published to as it (#2530).
  const [status, bound] = await Promise.all([
    api.project.hostingStatus().catch(() => null),
    api.project.hostingBinding(mode).catch(() => null)
  ]);
  const binding = bound?.ok ? bound.binding : null;
  const connection = status?.ok ? status.connections.find((c) => c.provider === binding?.provider) : null;
  // Only the site the toolbar names: one changed since it said so is checked in the dialog first, and so is one whose
  // account is no longer connected, where the dialog asks for one (#2653).
  // Nor one a publish found its host no longer has (#3073): the dialog says what a list of its sites finds.
  if (!binding || binding.id !== bindingId || !targetPublishable(binding, connection, mode) || heldGone(binding.id))
    return { stop: 'target' };
  // A web server's Node.js app the author hasn't said is set up in cPanel, or that its server can't run (#3343): the
  // dialog's card says which, with the steps.
  if (webServerAppAwaitsSetup(binding) || binding.app?.nodeUnavailable) return { stop: 'target' };
  return { ...binding, env: !!connection?.capabilities.targets[binding.kind]?.env, accountName: targetAccountName(connection, binding) };
}

/**
 * A full site's variables, read again just before it is published, as the dialog's review reads them (#2526): one the
 * host doesn't have, or an answer that couldn't say, is reviewed in the dialog first, where its warning would ask.
 * Names alone, where a web server's app can't be asked (#3342), ask nothing, as the dialog's review doesn't.
 */
async function envMissing(bindingId: string): Promise<boolean> {
  const r = await api.project.hostingEnv(bindingId).catch(() => null);
  if (!r?.ok) return true;
  return 'variables' in r && r.variables.some((v) => !v.host);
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
  // Nor from a View as preview (#5206): the key, a toast's action or a command waits for Author view, so no publish it
  // started can reach the host after the author goes back.
  const viewing = viewAsRole(s);
  if (viewing) return toast(viewAsRefusal(viewing), 'info');
  // Opened read-only, nothing is published from here, and no target is said: the dialog says why.
  if (snap.readOnly) return openPublishDialog('read-only');
  const bindingId = snap.publishStatus?.hostTarget?.bindingId;
  if (hostingRunBusy() && bindingId && s.hostingRun?.opening === snap.workspaceKey) return void setState({ publishOpen: 'focus' });
  const mode = publishModeOf(snap);
  if (!bindingId || !mode) return openPublishDialog();
  // A forked conversation's design on the canvas (#5406), or one not known yet to be the main design, is published only
  // from the dialog, which names the branch.
  if (canvasMayBeBranch(s)) return openPublishDialog();
  // Whose design the site holds as it was asked for: another's put there while the checks run goes to the dialog.
  const owner = snap.designOwner;
  // A blocker already: the dialog at once, with nothing saved or read first. What is only worth checking (#2898) is
  // counted in the popover, with Review, and never holds the publish back, as it doesn't hold back the dialog's own.
  const first = firstBlocker(publishStopsNow(s));
  if (first) return openPublishDialog(first.at);
  // A publish to a named destination under way (#4559): its row in the popover shows it, with Cancel publish.
  if (s.destinationRun?.busy) {
    toast('A publish is already under way. Publish again once it finishes.', 'info');
    return void setState({ publishOpen: 'focus' });
  }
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
        const settled = settledDeployTarget(
          now.snapshot?.state.site ?? {},
          {
            routes: r.routes,
            complete: r.complete === true,
            ...(r.hook ? { hook: r.hook } : {}),
            // A form that sends with the site's built-in form handler needs a server too (#5503).
            ...(now.snapshot && publishesBuiltinForms(now.snapshot.state) ? { forms: true } : {})
          },
          !!now.settings?.developerMode
        );
        if (settled && (settled === 'node' ? 'full' : 'static') !== mode) return { stop: 'endpoints' };
      }
      if (mode === 'full' && env && (await envMissing(bindingId))) return { stop: 'env' };
      if (mode === 'static' && (await publicEnvMissing(opening))) return { stop: 'env' };
      // None set needs no read: the dialog sets or asks for it.
      const live = publicUrlUnset(getState().snapshot?.state.site.baseUrl) ? null : await liveAddress(bindingId);
      const now = getState();
      const stop = firstBlocker(publishStopsNow(now, provider));
      if (stop) return { stop: stop.at };
      // A branch's design put on the canvas while the checks ran, or one that may be (#5406): the dialog names it. Another
      // conversation's design that is none of those still stops it, at the target, so it is published from there.
      if (canvasMayBeBranch(now)) return { stop: 'design-branch' };
      if (now.snapshot?.designOwner !== owner) return { stop: 'target' };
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
    else if (!now.publishOpen && run !== undefined && now.hostingRun?.id === run && now.hostingRun.outcome)
      setState({ publishOpen: 'quiet' });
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
  // A publish that started before the change doesn't carry it: said, rather than showing that one as if it did.
  if (s.hostingRun?.busy && s.hostingRun.opening === opening && s.hostingRun.id === liveOffer?.run)
    return void toast('A publish already under way doesn’t include this change. Publish again once it finishes.', 'info');
  publishChanges();
}

/** The notice offering Update live site now, if any: one at a time, and only while what it offers still applies. */
let liveOffer: { toast: number; bindingId: string; opening: string; state: string; run?: string } | null = null;

/**
 * Say that a change to the website was made (an entry added to the next publish, or moved to drafts), offering to
 * publish the site when the project publishes to a host in one click (#3068), named as the toolbar's main button names
 * that same action (Publish, or Publish changes). The offer stays until it is used or dismissed, so it is never gone
 * before it can be clicked, and is taken down once it no longer applies: another project open, the project bound
 * elsewhere, read-only, or joined as a guest, a publish of it under way (the toolbar shows it), or the site published
 * since. Said only in `opening`, the project the change was made in. Nothing is published until it is clicked.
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
  const label = publishButtonLabel({ hostTarget: target }, false) ?? 'Publish changes';
  const id = toastWithId(text, 'info', { label, opening, live: true, run: () => updateLiveSite(bindingId, opening) }, true);
  // A publish already under way when it was said started before the change: it doesn't carry it, so the offer stays.
  const run = s.hostingRun?.busy && s.hostingRun.opening === opening ? s.hostingRun.id : undefined;
  liveOffer = { toast: id, bindingId, opening, state: target.state, run };
}

/**
 * Every entry of the project as it was when the publish of it under way started, by `{collection}/{entry}`: what that
 * publish carries. An entry edited since (added, changed, moved to drafts) waits for the next one.
 */
let runPin: { run: string; snap: unknown; entries: Map<string, string> } | null = null;

// Taken as the run starts and again as it saves the edits in hand, until the host is first heard from (its progress):
// what it builds from is the project as saved then.
useStore.subscribe((s) => {
  const r = s.hostingRun;
  if (!r?.busy) return void (runPin = null);
  if ((runPin?.run === r.id && (r.progress || runPin.snap === s.snapshot)) || s.snapshot?.workspaceKey !== r.opening) return;
  const entries = new Map<string, string>();
  for (const [cid, c] of Object.entries(s.snapshot.state.collections ?? {}))
    for (const [id, e] of Object.entries(c.entries)) entries.set(`${cid}/${id}`, JSON.stringify(e));
  runPin = { run: r.id, snap: s.snapshot, entries };
});

/**
 * Whether the publish under way carries `entry` as it is now: a publish of the project shown, to the host its status
 * speaks of, started with the entry as it is (so a post opened or edited mid-run is judged by the run, not the writer).
 */
export function carriedByRun(s: State, collectionId: string, entryId: string, entry: unknown): boolean {
  const r = s.hostingRun;
  // A preview (#3882) puts nothing live.
  if (!r?.busy || r.preview || runPin?.run !== r.id || r.opening !== s.snapshot?.workspaceKey) return false;
  const target = s.snapshot.publishStatus?.hostTarget;
  // To the binding the status speaks of, once the run has read its target (a second site at the same host is another).
  if (!target || r.bindingId !== target.bindingId) return false;
  return runPin.entries.get(`${collectionId}/${entryId}`) === JSON.stringify(entry);
}

useStore.subscribe((s) => {
  const offer = liveOffer;
  if (!offer) return;
  if (!s.toasts.some((t) => t.id === offer.toast)) return void (liveOffer = null);
  const target = s.snapshot?.workspaceKey === offer.opening ? liveUpdateTarget(s) : null;
  // A publish of the project started since: the toolbar shows it, and this change goes with it.
  // Not a preview (#3882): nothing of it goes live, so the change still waits to be offered.
  const publishing =
    !!s.hostingRun?.busy && !s.hostingRun.preview && s.hostingRun.opening === offer.opening && s.hostingRun.id !== offer.run;
  // Published since (from here, the toolbar or the dialog): up to date once it says so, having said otherwise. Up to
  // date when it was offered is the status from before the change, not yet sent.
  const published = target?.state === 'live' && offer.state !== 'live';
  if (target?.bindingId === offer.bindingId && !published && !publishing) {
    offer.state = target.state;
    // Named as the toolbar names the same action now: a first publish since makes Publish into Publish changes.
    const label = publishButtonLabel({ hostTarget: target }, false) ?? 'Publish changes';
    const shown = s.toasts.find((t) => t.id === offer.toast);
    if (shown?.action && shown.action.label !== label)
      setState({ toasts: s.toasts.map((t) => (t.id === offer.toast && t.action ? { ...t, action: { ...t.action, label } } : t)) });
    return;
  }
  liveOffer = null;
  dismissToast(offer.toast);
});
