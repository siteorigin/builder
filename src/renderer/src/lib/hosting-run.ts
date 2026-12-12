/**
 * The one publish to a host under way in this editor (#2497, #2650), whoever started it: the Publish dialog, or the
 * toolbar's Publish changes. Its stages, calling it off and what it came to are kept here, in the store's `hostingRun`,
 * so the dialog opened during a publish from the toolbar shows that publish, and the toolbar's popover shows one
 * however it was started. Everything that comes back is checked against the project and the run it was asked for: an
 * answer for a project closed meanwhile, or for an earlier run, changes nothing.
 */
import { targetChanges } from './target-changes';
import {
  connectedAccount,
  HOSTING_CANCELLED,
  hostingCan,
  hostWithAccount,
  type HostingAccount,
  type HostingBinding,
  type HostingCheckLiveResult,
  type HostingPermissionNeed,
  type HostingConnection,
  type HostingFormPage,
  type HostingFormTest,
  type HostingLiveDeployment,
  type HostingProgress,
  type HostingPreview,
  type HostingProviderId,
  type HostingPublishIntent,
  type HostingPublishMode,
  type HostingPublishOutcome,
  type HostingPublishRequest,
  type HostingPublishResult,
  type HostingReceipt,
  type HostingSite,
  type WebServerBackup,
  type WebServerIdentityShown
} from '@shared/hosting';
import { runsOnNode } from '@shared/deploy-target';
import type { ExportNote } from '@shared/api';
import { api, getState, setState } from '../store';
import { settleEdits } from './leave';
import { afterEditsSettle } from './pending';
import type { PublishFocus } from './publish-readiness';
import { noteSitePublished } from '../panels/FirstSteps';

/**
 * What a publish came to. `replace`: the site serves a deployment this project did not put there, and the author is
 * asked whether to replace it (#2656); `checked`: what Check what's live found after an upload whose outcome was unknown.
 */
export type PublishOutcome =
  | {
      kind: 'live';
      receipt: HostingReceipt;
      host: string;
      siteName: string;
      warnings: string[];
      notes: ExportNote[];
      firstPublish: boolean;
      laterEdits: boolean;
      unverified?: string;
      /** Nothing was sent: the host already serves the website as it builds (#2651). */ upToDate?: true;
      /** The pages to send a test from, each with its kind of form: those of the forms new or changed since the last publish (#2657). */ formTests: HostingFormTest[];
      /** The page of one of them a first publish's steps open (#3526). */ formPage: HostingFormPage | null;
      /** An earlier deployment put back live (#3880), not a publish of the project. */ rolledBack?: true;
      /** The way it went out, and the target it went to: shown only while that way is chosen. */ mode: HostingPublishMode;
      bindingId: string;
      /** What a first publish to a web server replaced, backed up first (#2659). */ backup?: WebServerBackup;
      /** What the project's own scripts run after publishing did not do (#4560): it was published all the same. */ afterPublishIssue?: string;
    }
  | {
      kind: 'failed';
      code: string;
      message: string;
      warnings: string[];
      details?: string;
      bindingId?: string;
      mode?: HostingPublishMode;
      backup?: WebServerBackup;
      /** What a browser sign-in lacks to publish there (#2637). */ permission?: HostingPermissionNeed;
    }
  /** A web server whose identity needs the author's word before anything is sent to it (#2659). */
  | {
      kind: 'trust';
      identity: WebServerIdentityShown;
      message: string;
      bindingId: string;
      mode?: HostingPublishMode;
      backup?: WebServerBackup;
      /** Asked as the app was restarted (#3340): once trusted, it is restarted again, never published, with a first publish's steps still to show. */ restart?: {
        firstPublish?: FirstPublishGuide;
      };
    }
  /** A web server folder that holds a website already: the author tries a subfolder, or replaces it (#2659). */
  | { kind: 'existing-site'; found: string[]; message: string; bindingId: string; mode?: HostingPublishMode; backup?: WebServerBackup }
  | { kind: 'cancelled'; message: string; mode?: HostingPublishMode }
  | {
      kind: 'replace';
      live: HostingLiveDeployment;
      siteName: string;
      message: string;
      bindingId: string;
      mode?: HostingPublishMode;
      /** A preview being published live (#3882): replacing what's live publishes that preview, and nothing else. */ intent?: HostingPublishIntent;
    }
  /** A preview published (#3882): the host has it at its own address, and the live site is as it was. */
  | {
      kind: 'preview';
      preview: HostingPreview;
      previewSaved: boolean;
      host: string;
      siteName: string;
      warnings: string[];
      notes: ExportNote[];
      laterEdits: boolean;
      mode: HostingPublishMode;
      bindingId: string;
    }
  | {
      kind: 'checked';
      status: Extract<HostingCheckLiveResult, { ok: true }>['status'];
      message: string;
      live: HostingLiveDeployment | null;
      bindingId: string;
      mode?: HostingPublishMode;
    };

/** What a first publish shows once it is live (#2657): its steps, with the forms to send a test inquiry from. */
export interface FirstPublishGuide {
  formTests: HostingFormTest[];
  formPage: HostingFormPage | null;
}

/** A publish's outcome as it is shown: each with its own report id, so a test can tell one from the next. */
export type ShownOutcome = PublishOutcome & { report: string };

/** The publish under way, or the last one, as the store has it (State.hostingRun). */
export interface HostingRunView {
  id: string;
  /** The project's opening it publishes: nothing of it is shown for another. */
  opening: string;
  /** Where it was started: the dialog's own is called off when the dialog goes, the toolbar's keeps going. */
  source: 'dialog' | 'toolbar';
  provider: HostingProviderId | null;
  /** The host, as the banner and the popover name it: with the account it publishes with, once its target is read (#2653). */
  host: string;
  /** The site it publishes to, once its target is read. */
  site?: string;
  /** The binding it publishes with, once its target is read: what a post's status checks the run against. */
  bindingId?: string;
  /** A preview (#3882): nothing of it goes to the live site, so it publishes no post there. */
  preview?: true;
  /** Under way, from saving its edits to its result. */
  busy: boolean;
  progress: HostingProgress | null;
  stopping: boolean;
  /** The host confirmed it: Cancel publish can no longer stop it. */
  finalizing: boolean;
  outcome: ShownOutcome | null;
}

/** The way the open project's website goes out, as Site settings › Deployment has it: a site set to run as a server is a full site. */
export const publishModeOf = (
  snapshot: { state: { site: Parameters<typeof runsOnNode>[0] } } | null | undefined
): HostingPublishMode | null => (snapshot ? (runsOnNode(snapshot.state.site) ? 'full' : 'static') : null);

/**
 * Whether `binding` can be published to from here the way the website goes out (`mode`): its host available, the
 * account it publishes with still connected (another account of the same host is not it, #2653), its token not
 * refused, and the target one chosen for that way, which the host takes it in.
 */
export function targetPublishable(
  binding: HostingBinding | null,
  connection: HostingConnection | null | undefined,
  mode: HostingPublishMode,
  refused: readonly HostingProviderId[] = []
): boolean {
  // A web server folder has no account at the host: it signs in with the credential kept for it (#2659).
  return (
    !!binding &&
    !!connection?.available &&
    (!!binding.server || !!connectedAccount(connection, binding.connectionId)) &&
    !refused.includes(binding.provider) &&
    binding.mode === mode &&
    hostingCan(connection.capabilities, binding.kind, mode)
  );
}

/**
 * Whether a list of the host's sites, read after a publish found it no longer has `binding` (#3073), says the target was
 * deleted: true when the list leaves it out of an account it reads with the same connection, false when it still has
 * it. Null when it can't say: another connection's list, an account (or a kind of target in it) the token can't read,
 * or a list cut short that leaves it out.
 */
export function goneFromList(
  binding: HostingBinding,
  listed: { connectionId?: string; accounts: readonly HostingAccount[]; sites: readonly HostingSite[]; partial?: true }
): boolean | null {
  if (listed.connectionId && binding.connectionId && listed.connectionId !== binding.connectionId) return null;
  const account = listed.accounts.find((a) => a.id === binding.accountId);
  if (!account || account.denied?.includes(binding.kind)) return null;
  // A list cut short by the host's pages may have left it out: only one that has it says anything.
  return listed.sites.some((s) => s.id === binding.siteId && s.accountId === binding.accountId && s.kind === binding.kind)
    ? false
    : listed.partial
      ? null
      : true;
}

/** A target a publish stopped at because its host no longer has it, or the token can't reach it (#3073). */
export interface GoneTarget {
  bindingId: string;
  mode: HostingPublishMode;
  provider: HostingProviderId;
  /** The report of the publish that stopped. */
  report: string;
  /** A list of the host's sites read since leaves it out of an account the token still reads: it was deleted. */
  deleted: boolean;
}

/**
 * Targets publishes found gone (#3073), by binding ID, for as long as the app runs: from whichever start, a dialog
 * opened then or later, and Publish changes, hold them until a list read since finds them still there. Another target
 * chosen is another binding, never held.
 */
const goneTargets = new Map<string, GoneTarget>();

/** The target `bindingId` names, while a publish found it gone and nothing since found it still there. */
export const heldGone = (bindingId: string | undefined): GoneTarget | null => (bindingId ? (goneTargets.get(bindingId) ?? null) : null);

/**
 * What a list read since the publish that stopped at `report` found of its target, `bindingId`: deleted, or still there
 * (let go). A list read for another target says nothing of it.
 */
export function settleHeldGone(report: string, deleted: boolean, bindingId: string): boolean {
  const g = goneTargets.get(bindingId);
  if (!g || g.report !== report) return false;
  if (!deleted) goneTargets.delete(bindingId);
  else if (!g.deleted) goneTargets.set(bindingId, { ...g, deleted: true });
  return true;
}

/** The target `bindingId` names, chosen again (re-created under the same name, say): no longer held. */
export const releaseHeldGone = (bindingId: string): boolean => goneTargets.delete(bindingId);

export { targetChanges };

let runs = 0;
/** A new publish's ID: its stages are said with it, and it is called off by it. */
const newPublishId = () => `pub-${Date.now().toString(36)}-${++runs}`;
let reports = 0;
/** A new outcome's report id. */
export const nextReport = (): string => `publish-${++reports}`;

const UNEXPECTED = 'The website could not be published.';
/** What a publish says when the way the website goes out changed between asking for it and its start. */
const MODE_CHANGED =
  'How the website is published changed before publishing started, so nothing was published. Check it, then publish again.';

interface Job {
  id: string;
  opening: string;
  /** The snapshot's designPuts as it was asked for (#5406): main stops it if another design lands before its capture. */
  designSeen: number | undefined;
  source: HostingRunView['source'];
  /** The way of publishing chosen when it was asked for: a project set the other way since is never published this way. */
  mode: HostingPublishMode;
  /** The main process has been asked for it (its edits are saved first). */
  asked: boolean;
  stopAsked: boolean;
  /** The host confirmed it: it is being recorded, and can no longer be called off. */
  finalizing: boolean;
  /** The project's own scripts run after publishing have begun (#4560): only they are stopped from here on. */
  afterScripts?: boolean;
  /** Each Cancel publish asked of the main process, counted: an answer to one asked before another, or before the scripts after publishing began, is not heard. */
  cancels: number;
}

let job: Job | null = null;

const patch = (j: Job, change: Partial<HostingRunView>) => {
  const run = getState().hostingRun;
  if (job === j && run?.id === j.id) setState({ hostingRun: { ...run, ...change } });
};

/** A publish is under way here, from any start, until it ends or is let go. */
export const hostingRunBusy = (): boolean => !!job;

/** Where a run stops before anything is built, for the dialog to open there instead (Publish changes). */
export type RunStop = { stop: PublishFocus };

export interface RunOptions {
  source: HostingRunView['source'];
  opening: string;
  mode: HostingPublishMode;
  /** The host to name before the target is read. */
  host: string;
  /**
   * The target, read once the run is held: a binding to publish to, with the name of the account it publishes with when
   * that is known (#2653), or where the dialog opens instead.
   */
  target(): Promise<(HostingBinding & { accountName?: string }) | RunStop>;
  /**
   * Asked once the edits are saved, just before the main process is: true to go, or what goes with the request (the
   * Public URL it is built with, #2641); false to end saying nothing, or where the dialog opens instead. `stopped` says
   * the run was called off while it was still asking, so it changes nothing for it.
   */
  ready(stopped: () => boolean): Promise<boolean | RunStop | Pick<HostingPublishRequest, 'publicUrl'>>;
  /** The pages and entries the publish is started on (HostingPublishRequest.published). */
  published(): string[] | undefined;
  /** The revision its checks ran on (HostingPublishRequest.checked), asked just before the main process is. */
  checked?(): number | undefined;
  /** The deployment live at the site that the author confirmed replacing (HostingPublishRequest.replaceLive, #2656). */
  replaceLive?: string;
  /** Publish anyway (HostingPublishRequest.force, #2651): sent even when the host already serves the website as it builds. */
  force?: boolean;
  /** A preview, or a preview published live (HostingPublishRequest.intent, #3882). */
  intent?: HostingPublishIntent;
  /** The author confirmed the host's own password protection is on (HostingPublishRequest.hostProtected, #2620). */
  hostProtected?: boolean;
  /** The author confirmed replacing the website in the web server folder, backed up first (HostingPublishRequest.replaceSite, #2659). */
  replaceSite?: true;
  /**
   * Restart the web server's Node.js app the last publish there went to, and check it again, in place of publishing
   * (hostingRestartApp, #3340): nothing is built or sent, so the way the website goes out now doesn't matter.
   */
  restart?: true;
  /**
   * The restart is of the target's first publish, whose steps (and the forms to send a test inquiry from) waited on
   * it: they show once it answers as that release.
   */
  firstPublish?: FirstPublishGuide;
  /**
   * Put one of the target's earlier deployments back live, and check it, in place of publishing (hostingRollback,
   * #3880): `expectedLive` is what the target served as it was chosen. Nothing is built or sent.
   */
  rollback?: { deployId: string; expectedLive: string | null };
  /** False once whoever asked is gone (the dialog): nothing more is asked for, and nothing it comes to is shown. */
  alive?(): boolean;
}

/** How a run ended: never started (another is under way), let go, stopped before building, or the main process's answer. */
export type RunEnd =
  | { kind: 'busy' }
  | { kind: 'gone' }
  | ({ kind: 'stopped' } & RunStop)
  | { kind: 'done'; binding: HostingBinding; result: HostingPublishOutcome };

/** Publish to the project's host, as the dialog and Publish changes both do. Held at once, so a second start finds it busy. */
export async function startHostingRun(o: RunOptions): Promise<RunEnd> {
  // One for a project closed since (still reading its target, say) holds nothing here: the main process ends its own.
  if (job && job.opening !== getState().snapshot?.workspaceKey) letGo(job);
  // One publish at a time, a named destination's (#4559, lib/destination-run.ts) among them.
  if (job || getState().destinationRun?.busy) return { kind: 'busy' };
  const j: Job = {
    id: newPublishId(),
    opening: o.opening,
    designSeen: getState().snapshot?.designPuts,
    source: o.source,
    mode: o.mode,
    asked: false,
    stopAsked: false,
    finalizing: false,
    cancels: 0
  };
  job = j;
  // A restart (#3340) or a rollback (#3880) says so from the start: nothing of the website is prepared.
  const asIs = !!o.restart || !!o.rollback;
  setState({
    hostingRun: {
      id: j.id,
      opening: j.opening,
      source: j.source,
      ...(o.intent?.kind === 'preview' ? { preview: true as const } : {}),
      provider: null,
      host: o.host,
      busy: true,
      progress: o.restart ? { id: j.id, stage: 'restart' } : o.rollback ? { id: j.id, stage: 'rollback' } : null,
      stopping: false,
      finalizing: false,
      outcome: null
    }
  });
  kept = null;
  // Only this publish's stages: one that has ended, or another editor's, says nothing here.
  const off = api.on('hosting:progress', (p: HostingProgress) => {
    if (job !== j || !p || p.id !== j.id) return;
    // A rollback's checks before the host is asked are its own, not a website's being prepared: said as the rollback.
    if (o.rollback && p.stage === 'prepare') return void patch(j, { progress: { ...p, stage: 'rollback' } });
    // The host has it once its check there begins (a full site's) or it is recorded, or a rollback is asked of it: it
    // can no longer be called off.
    if (p.stage === 'finalize' || p.stage === 'smoke' || (o.rollback && p.stage === 'rollback')) {
      j.finalizing = true;
      patch(j, { finalizing: true, stopping: false, progress: p });
    } else if (p.stage === 'after-scripts') {
      // The project's own scripts run after publishing (#4560): Cancel publish stops them, and the site stays published.
      // A cancel asked before they began was not theirs (too late, as the host checked it), and whatever it is answered
      // is not heard: they can be asked to stop. One asked of them stays asked as the next one starts.
      if (!j.afterScripts) {
        j.afterScripts = true;
        j.cancels++;
        j.finalizing = false;
        j.stopAsked = false;
        patch(j, { finalizing: false, stopping: false, progress: p });
      } else patch(j, { progress: p });
    } else patch(j, { progress: p });
  });
  const current = () => job === j && getState().snapshot?.workspaceKey === j.opening && (o.alive?.() ?? true);
  const say = (outcome: PublishOutcome, report = nextReport()) =>
    void (current() && patch(j, { outcome: { ...outcome, mode: j.mode, report } as ShownOutcome }));
  const cancelled = (): HostingPublishResult => ({ ok: false, code: 'cancelled', message: HOSTING_CANCELLED, warnings: [] });
  let stopped: RunStop | null = null;
  try {
    const target = await o.target();
    if (!current()) return { kind: 'gone' };
    // Called off while the target was read: that is what it says, whatever the read found.
    if (j.stopAsked) {
      say({ kind: 'cancelled', message: HOSTING_CANCELLED });
      return { kind: 'gone' };
    }
    if ('stop' in target) return { kind: 'stopped', ...(stopped = target) };
    const { accountName, ...binding } = target;
    // “Cloudflare (Client Co)”: the account it publishes with, said as it publishes (#2653).
    const label = hostWithAccount(binding.provider, accountName);
    patch(j, { provider: binding.provider, host: label, site: binding.siteName, bindingId: binding.id });
    // What is still being typed is saved first, so what goes live is what is on screen. Called off meanwhile, the main
    // process is never asked for it.
    // A restart (#3340) sends nothing of the project: what is still being typed has nothing to do with it.
    const started = await afterEditsSettle(
      () => (asIs ? Promise.resolve({ problems: [], refused: null, finish: () => undefined }) : settleEdits()),
      async (): Promise<HostingPublishOutcome | RunStop | null> => {
        if (!current()) return null;
        if (j.stopAsked) return cancelled();
        const go = await o.ready(() => j.stopAsked);
        if (j.stopAsked) return cancelled();
        if (!current()) return null;
        // Set the other way while its edits were saved or its checks ran (an undo, Site settings): nothing goes out,
        // and that is what it says, whatever its checks found for the way it was asked.
        if (!asIs && publishModeOf(getState().snapshot) !== j.mode)
          return { ok: false, code: 'unsupported-target', message: MODE_CHANGED, warnings: [] };
        if (go === false) return null;
        if (go !== true && 'stop' in go) return go;
        j.asked = true;
        if (o.restart) return await api.project.hostingRestartApp({ bindingId: binding.id, id: j.id });
        if (o.rollback)
          return await api.project.hostingRollback({
            bindingId: binding.id,
            deployId: o.rollback.deployId,
            expectedLive: o.rollback.expectedLive,
            id: j.id
          });
        const checked = o.checked?.();
        return await api.project.hostingPublish({
          bindingId: binding.id,
          mode: j.mode,
          id: j.id,
          published: o.published(),
          ...(checked !== undefined ? { checked } : {}),
          ...(o.replaceLive ? { replaceLive: o.replaceLive } : {}),
          ...(o.force ? { force: true } : {}),
          ...(o.replaceSite ? { replaceSite: true as const } : {}),
          ...(o.hostProtected ? { hostProtected: true } : {}),
          ...(o.intent ? { intent: o.intent } : {}),
          ...(j.designSeen !== undefined ? { designSeen: j.designSeen } : {}),
          ...(go === true ? {} : go)
        });
      }
    );
    if (!started.ok) {
      if (j.stopAsked)
        say({ kind: 'cancelled', message: `${HOSTING_CANCELLED} A change isn’t saved yet. ${started.problems.join(' ')}`.trim() });
      else
        say({
          kind: 'failed',
          code: 'not-started',
          message: 'Publishing didn’t start, because a change isn’t saved yet. Save or discard it, then publish again.',
          warnings: started.problems
        });
      return { kind: 'gone' };
    }
    const r = started.value;
    if (!r) return { kind: 'gone' };
    if ('stop' in r) return { kind: 'stopped', ...(stopped = r) };
    // A destination's (#4559) is never asked for here: lib/destination-run.ts publishes to one.
    if (r.ok && 'destination' in r) {
      say({ kind: 'failed', code: 'failed', message: UNEXPECTED, warnings: [] });
      return { kind: 'gone' };
    }
    // A preview (#3882): nothing went live, so nothing is said to be online.
    if (r.ok && 'preview' in r) {
      say({
        kind: 'preview',
        preview: r.preview,
        previewSaved: r.previewSaved,
        host: label,
        siteName: binding.siteName,
        warnings: r.warnings,
        notes: r.notes,
        laterEdits: !!r.laterEdits,
        mode: j.mode,
        bindingId: binding.id
      });
      return current() ? { kind: 'done', binding, result: r } : { kind: 'gone' };
    }
    // Live is online, whether or not anything is still there to say so. Not one that didn't answer visitors as it should
    // when checked (#2815): it may be private to the host's team.
    if (r.ok) noteSitePublished(j.opening, 'live');
    const receiptOutcome = (l: Extract<HostingPublishResult, { receipt: HostingReceipt }>) => ({
      kind: 'live' as const,
      receipt: l.receipt,
      host: label,
      siteName: binding.siteName,
      warnings: l.warnings,
      notes: l.notes,
      firstPublish: l.firstPublish || !!o.firstPublish,
      formTests: o.firstPublish?.formTests ?? l.formTests ?? [],
      formPage: o.firstPublish ? o.firstPublish.formPage : (l.formPage ?? null),
      laterEdits: !!l.laterEdits,
      mode: j.mode,
      bindingId: binding.id,
      ...('backup' in l && l.backup ? { backup: l.backup } : {}),
      ...(l.afterPublishIssue ? { afterPublishIssue: l.afterPublishIssue } : {}),
      ...(o.rollback ? { rolledBack: true as const } : {})
    });
    if (r.ok) say({ ...receiptOutcome(r), ...(r.upToDate ? { upToDate: true as const } : {}) });
    // Live at the host and recorded, but it did not answer as it should when checked there (#2524): its receipt, and why.
    else if (r.code === 'smoke-failed')
      say({ ...receiptOutcome(r), unverified: r.message, ...(r.upToDate ? { upToDate: true as const } : {}) });
    else if (r.code === 'cancelled') say({ kind: 'cancelled', message: r.message || HOSTING_CANCELLED });
    // The site serves what this project did not put there: the author is asked before it is replaced (#2656).
    else if (r.code === 'live-changed' || r.code === 'live-elsewhere')
      say({
        kind: 'replace',
        live: r.live,
        siteName: r.siteName,
        message: r.message,
        bindingId: binding.id,
        ...(o.intent ? { intent: o.intent } : {})
      });
    // A web server asks first: its identity to accept, or what to do about the website in its folder (#2659).
    else if (r.code === 'untrusted-server' && 'identity' in r)
      say({
        kind: 'trust',
        identity: r.identity,
        message: r.message,
        bindingId: binding.id,
        ...(r.backup ? { backup: r.backup } : {}),
        ...(o.restart ? { restart: o.firstPublish ? { firstPublish: o.firstPublish } : {} } : {})
      });
    else if (r.code === 'existing-site' && 'found' in r)
      say({ kind: 'existing-site', found: r.found, message: r.message, bindingId: binding.id, ...(r.backup ? { backup: r.backup } : {}) });
    else {
      const report = nextReport();
      // The host no longer has the target, or the token can't reach it (#3073): held, whoever sees it next, until a list
      // of its sites read since says which. A web server's folder is corrected in its own controls (#2659).
      if (r.code === 'not-found' && binding.provider !== 'web-server' && current())
        goneTargets.set(binding.id, { bindingId: binding.id, mode: j.mode, provider: binding.provider, report, deleted: false });
      say(
        {
          kind: 'failed',
          code: r.code,
          message: r.message,
          warnings: r.warnings,
          bindingId: binding.id,
          ...('details' in r && r.details ? { details: r.details } : {}),
          ...('backup' in r && r.backup ? { backup: r.backup } : {}),
          ...(r.code === 'permission-required' && 'permission' in r && r.permission ? { permission: r.permission } : {})
        },
        report
      );
    }
    return current() ? { kind: 'done', binding, result: r } : { kind: 'gone' };
  } catch (e) {
    say({ kind: 'failed', code: 'failed', message: UNEXPECTED, warnings: [], details: (e as Error).message });
    return { kind: 'gone' };
  } finally {
    off();
    // One let go as it went has nothing left here to put back. One stopped before it built leaves nothing to show.
    if (job === j) {
      job = null;
      const run = getState().hostingRun;
      if (run?.id === j.id)
        setState({
          hostingRun: stopped || !run.outcome ? null : { ...run, busy: false, progress: null, stopping: false, finalizing: false }
        });
    }
  }
}

/**
 * Cancel publish, or Escape: asked of the main process once, by its ID, until the host has confirmed it. One whose
 * edits are still being saved has not been asked for yet, and never will be.
 */
export function cancelHostingRun(): void {
  const j = job;
  if (!j || j.stopAsked || j.finalizing) return;
  j.stopAsked = true;
  patch(j, { stopping: true });
  if (!j.asked) return;
  const asked = ++j.cancels;
  // Not heard: Cancel publish can be used again, while this is still the publish under way.
  const again = () => {
    if (job !== j || asked !== j.cancels || j.finalizing) return;
    j.stopAsked = false;
    patch(j, { stopping: false });
  };
  void api.project
    .hostingCancel(j.id)
    .then((r) => {
      if (job !== j || asked !== j.cancels) return;
      if (r === 'too-late') {
        j.finalizing = true;
        // Asked of the scripts after publishing just as the last of them finished: what is left is the host's recording.
        patch(j, { finalizing: true, stopping: false, ...(j.afterScripts ? { progress: { id: j.id, stage: 'finalize' as const } } : {}) });
      } else if (r === 'not-found') again();
    })
    .catch(again);
}

/**
 * Let go of the dialog's own publish as the dialog goes (its error screen, say) or another project opens: one handed
 * to the main process is called off, one still saving its edits is never asked for, and nothing it says lands here
 * any more. A publish from the toolbar keeps going, and so does what it came to.
 */
export function releaseDialogRun(): void {
  const j = job;
  // What the dialog's own last publish came to went with it.
  const run = getState().hostingRun;
  if (!j && run?.source === 'dialog') return void setState({ hostingRun: null });
  if (j?.source === 'dialog') letGo(j);
}

/** Let go of `j`: called off at the main process if it was asked for, and nothing it says lands here any more. */
function letGo(j: Job): void {
  if (job !== j) return;
  job = null;
  j.stopAsked = true;
  if (j.asked && !j.finalizing) void api.project.hostingCancel(j.id).catch(() => undefined);
  if (getState().hostingRun?.id === j.id) setState({ hostingRun: null });
}

/** What the last run came to is no longer wanted: it was seen, or the target it was said of changed. */
export function forgetHostingOutcome(): void {
  const run = getState().hostingRun;
  if (run && !run.busy) setState({ hostingRun: null });
}

/**
 * The receipt or failure a button left the dialog with, or Open details opens it on, for that opening's next dialog,
 * with the host it was said of: one that refused its token is shown refused there, as if the dialog had seen it.
 */
let kept: { opening: string; outcome: ShownOutcome; provider: HostingProviderId | null } | null = null;

/** Keep `outcome` for the dialog's next opening on `opening` (null: none). */
export const keepOutcome = (opening: string | undefined, outcome: ShownOutcome | null, provider: HostingProviderId | null = null): void =>
  void (kept = opening && outcome ? { opening, outcome, provider } : null);

/** What was kept for a dialog opening on `opening`: the dialog takes it once (keepOutcome(.., null) after). */
export const keptOutcome = (opening: string | undefined): ShownOutcome | null => (kept && kept.opening === opening ? kept.outcome : null);

/**
 * The host a kept outcome says refused its token, for which way of publishing, and that outcome's report (put away once
 * the host takes the token again, #3073), for the dialog opening on `opening`.
 */
export const keptRefusal = (
  opening: string | undefined
): { provider: HostingProviderId; report: string; mode?: HostingPublishMode } | null =>
  // A web server has no saved token to refuse: a refused password is corrected in its own controls (#2659).
  kept &&
  kept.opening === opening &&
  kept.provider &&
  kept.provider !== 'web-server' &&
  kept.outcome.kind === 'failed' &&
  kept.outcome.code === 'auth-rejected'
    ? { provider: kept.provider, report: kept.outcome.report, ...(kept.outcome.mode ? { mode: kept.outcome.mode } : {}) }
    : null;

/** Which of the project's publish scripts is running, counted (#4560). */
const scriptCount = (p: Pick<HostingProgress, 'done' | 'total'>): { count?: string } =>
  p.total !== undefined && p.total > 1 ? { count: `Script ${(p.done ?? 0) + 1} of ${p.total}` } : {};

/** What the banner says a publish is doing: the stage the main process last said, or that it is being called off. */
export function hostingStageText(
  progress: Pick<HostingProgress, 'stage' | 'done' | 'total'> | null,
  host: string,
  stopping: boolean,
  /** A preview (#3882), which never goes live. */ preview = false
): { title: string; hint: string; count?: string } {
  if (progress?.stage === 'finalize') return { title: 'Recording the new version…', hint: `${host} has it. It can no longer be canceled.` };
  // A full site, live at the host, asked for as a visitor would (#2524): it can no longer be called off either.
  if (progress?.stage === 'smoke')
    return {
      title: 'Checking the live website…',
      hint: `${host} has it, so it can no longer be canceled. A few of its pages and endpoints are opened as a visitor would.`
    };
  // The project's own scripts run after publishing (#4560): the host has it, whatever they do.
  if (progress?.stage === 'after-scripts')
    return stopping
      ? { title: 'Stopping the scripts…', hint: `${host} has the new version, which stays published.` }
      : {
          title: 'Running the scripts for after publishing…',
          hint: `${host} has the new version. Canceling stops these scripts, and the site stays published.`,
          ...scriptCount(progress)
        };
  if (stopping)
    return { title: 'Canceling the publish…', hint: 'The site at the host stays as it is, unless the upload has already finished.' };
  switch (progress?.stage) {
    // A host's build tools, added once, before the site's first build for that host (#3820).
    case 'tools':
      return {
        title: `Adding the build tools for ${host}…`,
        hint: `The packages that build a site with a server for ${host} are downloaded and added to the project. This happens once.`
      };
    case 'build':
      return {
        title: 'Building your website…',
        hint: 'Every page is made from the project. This can take a few minutes for a large site.'
      };
    // The project's own scripts run before publishing (#4560): one that fails stops it, with nothing sent.
    case 'before-scripts':
      return {
        title: 'Running the scripts for before publishing…',
        hint: 'Each script runs in a copy of the project. Nothing is sent unless every one of them succeeds.',
        ...scriptCount(progress)
      };
    case 'verify':
      if (progress.total === undefined)
        return { title: 'Checking the built files…', hint: 'Every page must be there, with nothing of the editor left in.' };
      return {
        title: 'Checking each page in a browser…',
        hint: 'Each page is opened as a visitor’s browser opens it.',
        count: `${progress.done ?? 0} of ${progress.total} ${progress.total === 1 ? 'page' : 'pages'} done`
      };
    // An earlier deployment put back live (#3880): nothing is built or sent.
    case 'rollback':
      return {
        title: 'Rolling back…',
        hint: `Nothing is built or sent: ${host} is asked to serve the earlier deployment again, then its home page is checked.`
      };
    // A web server's Node.js app restarted again (#3340): nothing is built or sent.
    case 'restart':
      return {
        title: 'Restarting the app…',
        hint: 'Nothing is built or sent: the app is asked to restart, then checked once it runs the new version.'
      };
    case 'upload':
      return {
        title: 'Uploading files…',
        hint: preview
          ? 'The preview gets an address of its own once the host has every file. The live site stays as it is.'
          : 'It goes live once the host has every file and confirms it.',
        ...(progress.total !== undefined
          ? { count: `${progress.done ?? 0} of ${progress.total} ${progress.total === 1 ? 'file' : 'files'} sent` }
          : {})
      };
    default:
      return {
        title: 'Preparing your website…',
        hint: 'Copying the project and its images to build from. This can take a few minutes for a large site.'
      };
  }
}
