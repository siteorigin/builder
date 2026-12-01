/**
 * The Publish dialog's Publish to web tab (#2497): the hosts a website goes to straight from the editor, the site the
 * project publishes to, and the one publish path every host's own controls (#2499, #2500, #2501) share: the run and its
 * stages, calling it off, and the receipt of what went live. A host's controls connect it and choose the site; the
 * shell publishes to whatever site is chosen, the same way for every host. Above them, the way the website goes out
 * (#2525): a static site, or a full site with its own server code, the same setting as Site settings › Deployment.
 */
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type Ref } from 'react';
import { formTestLine, listedPages } from '../lib/form-tests';
import { CircleAlert, CircleCheck, Copy, ExternalLink, Info, TriangleAlert } from 'lucide-react';
import { HOSTING_CANCELLED, HOSTING_KIND_LABELS, HOSTING_KIND_MODES, HOSTING_PROVIDER_KINDS, HOSTING_PROVIDERS, HOSTING_PROVIDER_LABELS, HOSTING_PUBLISH_MODES, hostingCan, type HostingBinding, type HostingBindingResult, type HostingBindings, type HostingCheckLiveResult, type HostingConnection, type HostingLiveDeployment, type HostingProgress, type HostingProviderId, type HostingPublishMode, type HostingPublishResult, type HostingReceipt, type HostingSetBindingOptions, type HostingTarget } from '@shared/hosting';
import { DEPLOY_TARGET_LABELS, runsOnNode } from '@shared/deploy-target';
import type { ExportNote } from '@shared/api';
import { handoverPublication } from '@shared/handover-note';
import { websiteFormNotes, websiteTrees } from '@engine/validate';
import { publishedState } from '@generator/index';
import { api, getState, useStore } from '../store';
import { openEditorDestination } from '../lib/open-destination';
import { ChoiceField, Segmented } from '../components/ui';
import { settleEdits } from '../lib/leave';
import { announceHostingTarget } from '../lib/hosting-target-event';
import { afterEditsSettle } from '../lib/pending';
import { BuildDetails } from './BuildDetails';
import { CloudflarePanel } from './CloudflarePanel';
import { HostMark } from '../components/HostMark';
import { HostPlan } from '../components/HostPlan';
import { NetlifyPanel } from './NetlifyPanel';
import { VercelHost } from './VercelHost';
import { ExportNoteLine } from './ExportNoteLine';
import { noteSiteOnline } from './FirstSteps';
import { PublishEnvSection, keptText, type HostingEnvState } from './PublishEnv';

/** What a host's own controls are given: its connection, the project's target when it is at this host, and the ways to change them. */
export interface HostPanelProps {
  connection: HostingConnection;
  /**
   * The project's target, when it is a site at this host: the one for the way the website goes out, or else the other
   * way's, which these controls never choose for this way.
   */
  binding: HostingBinding | null;
  /** The project's target for each way of publishing, where it is at this host (null otherwise). */
  bindings: HostingBindings;
  /** The way the website goes out (Site settings › Deployment): a target chosen here is chosen for it. */
  mode: HostingPublishMode;
  /** Nothing may change while a publish or an export runs. */
  disabled: boolean;
  /** Read the connections and the target again, after connecting or disconnecting: done once they are shown. */
  refresh(): Promise<void>;
  /**
   * Choose the site the project publishes to (null: none), for the project the dialog was opened on. A site serving a
   * deployment this project did not put there is asked about in the dialog first (#2656), and chosen once confirmed.
   */
  setTarget(target: HostingTarget | null): Promise<HostingBindingResult>;
  /** Hold Publish back while the connection or the target is being changed, until the returned release is called. */
  hold(): () => void;
  /** The host refused the saved token for the way the website goes out, as these controls or a publish found. */
  refused: boolean;
  /**
   * Say whether the host refuses the saved token: a publish there waits until it is replaced, rather than build for
   * nothing. With `mode`, for that way of publishing alone (a Cloudflare token without Workers may still publish to Pages).
   */
  setRefused(refused: boolean, mode?: HostingPublishMode): void;
  /** A change these controls asked for is on its way: the host stays shown until it lands, so its answer is not lost. */
  setWorking(working: boolean): void;
}

/**
 * Each host's own controls, by host: connecting it, and choosing its account and site (#2499, #2500, #2501). A host with
 * none here yet is listed with its connection, and a site already chosen for it still publishes.
 */
export const HOST_PANELS: Partial<Record<HostingProviderId, ComponentType<HostPanelProps>>> = { cloudflare: CloudflarePanel, netlify: NetlifyPanel, vercel: VercelHost };

/**
 * The ways of publishing each host's own controls choose a target for: Cloudflare's a Pages project for a static site
 * and a Worker for a full site (#2530); Netlify's and Vercel's a site that takes either way (#2526).
 */
export const HOST_PANEL_MODES: Partial<Record<HostingProviderId, readonly HostingPublishMode[]>> = { cloudflare: ['static', 'full'], netlify: ['static', 'full'], vercel: ['static', 'full'] };

/** No target for either way of publishing. */
const NO_BINDINGS: HostingBindings = { static: null, full: null };
/** No host refused its token, for either way. */
const NOT_REFUSED: Record<HostingPublishMode, readonly HostingProviderId[]> = { static: [], full: [] };
/** The targets read for each way, each kept only under the way it was chosen for. */
const bindingsOf = (read: [HostingPublishMode, HostingBinding | null][]): HostingBindings => {
  const out: HostingBindings = { ...NO_BINDINGS };
  for (const [m, b] of read) out[m] = b && b.mode === m ? b : null;
  return out;
};

let runs = 0;
/** A new publish's ID: its stages are said with it, and it is called off by it. */
const newPublishId = () => `pub-${Date.now().toString(36)}-${++runs}`;
let reports = 0;
/** Connections and targets being changed, by a dialog open now or one closed since. */
const changes = new Set<Promise<void>>();
/** The live receipt a button in it left the dialog with, for the same opening's next dialog (HostingState.keep). */
let kept: { opening: string; outcome: PublishOutcome & { report: string } } | null = null;

const UNEXPECTED = 'The website could not be published.';
/** What a publish says when the way the website goes out changed between asking for it and its start. */
const MODE_CHANGED = 'How the website is published changed before publishing started, so nothing was published. Check it, then publish again.';

/** Each way of publishing as the dialog names it: Site settings › Deployment's own names (shared/deploy-target.ts). */
export const PUBLISH_MODE_LABELS: Record<HostingPublishMode, string> = { static: DEPLOY_TARGET_LABELS.static, full: DEPLOY_TARGET_LABELS.node };

/** The way the open project's website goes out, as Site settings › Deployment has it: a site set to run as a server is a full site. */
export const publishModeOf = (snapshot: { state: { site: Parameters<typeof runsOnNode>[0] } } | null | undefined): HostingPublishMode | null => (snapshot ? (runsOnNode(snapshot.state.site) ? 'full' : 'static') : null);

/** The routes of a few endpoints, for a line: three named, and how many more. */
export function listEndpointRoutes(routes: string[]): string {
  const shown = routes.slice(0, 3);
  if (routes.length > shown.length) return `${shown.join(', ')} and ${routes.length - shown.length} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/** Why Static site is unavailable: the endpoints of the site's own a static site's build would stop at, named. */
export const staticBlockedText = (routes: string[]): string =>
  `Static site isn’t available: the API ${routes.length === 1 ? 'endpoint' : 'endpoints'} ${listEndpointRoutes(routes)} ${routes.length === 1 ? 'isn’t' : 'aren’t'} set to prerender, so ${routes.length === 1 ? 'it needs' : 'they need'} a server.`;

/**
 * Why a host cannot take a full site from here, or null when it can: one of its kinds of target takes one, as the app's
 * adapter for it declares (main/controller.ts, hostingCapabilities). Not until that is known: `problem` is why the
 * hosts could not be read, when they could not.
 */
export function fullSiteUnavailable(provider: HostingProviderId, connection: HostingConnection | null | undefined, problem = ''): string | null {
  const host = HOSTING_PROVIDER_LABELS[provider];
  if (!connection) return problem ? `Full site isn’t available at ${host} now: what it can take couldn’t be read.` : `Checking whether ${host} takes a full site…`;
  if (!connection.available) return `Full site isn’t available at ${host}: publishing to ${host} isn’t available in this version.`;
  if (!HOSTING_PROVIDER_KINDS[provider].some((kind) => hostingCan(connection.capabilities, kind, 'full'))) return `Full site isn’t available at ${host}: it takes a static site only from SiteOrigin Builder for now.`;
  return null;
}

/** What the banner says a publish is doing: the stage the main process last said, or that it is being called off. */
export function hostingStageText(progress: Pick<HostingProgress, 'stage' | 'done' | 'total'> | null, host: string, stopping: boolean): { title: string; hint: string; count?: string } {
  if (progress?.stage === 'finalize') return { title: 'Recording the new version…', hint: `${host} has it. It can no longer be canceled.` };
  // A full site, live at the host, asked for as a visitor would (#2524): it can no longer be called off either.
  if (progress?.stage === 'smoke') return { title: 'Checking the live website…', hint: `${host} has it, so it can no longer be canceled. A few of its pages and endpoints are opened as a visitor would.` };
  if (stopping) return { title: 'Canceling the publish…', hint: 'The site at the host stays as it is, unless the upload has already finished.' };
  switch (progress?.stage) {
    case 'build':
      return { title: 'Building your website…', hint: 'Every page is made from the project. This can take a few minutes for a large site.' };
    case 'verify':
      if (progress.total === undefined) return { title: 'Checking the built files…', hint: 'Every page must be there, with nothing of the editor left in.' };
      return { title: 'Checking each page in a browser…', hint: 'Each page is opened as a visitor’s browser opens it.', count: `${progress.done ?? 0} of ${progress.total} ${progress.total === 1 ? 'page' : 'pages'} done` };
    case 'upload':
      return { title: `Uploading to ${host}…`, hint: 'The new version goes live once the host has every file.', ...(progress.total !== undefined ? { count: `${progress.done ?? 0} of ${progress.total} ${progress.total === 1 ? 'file' : 'files'} sent` } : {}) };
    default:
      return { title: 'Preparing your website…', hint: 'Copying the project and its images to build from. This can take a few minutes for a large site.' };
  }
}

/**
 * What the last publish from this dialog came to. `replace`: the site serves a deployment this project did not put
 * there, and the author is asked whether to replace it (#2656); `checked`: what Check what's live found after an
 * upload whose outcome was unknown.
 */
export type PublishOutcome =
  | { kind: 'live'; receipt: HostingReceipt; host: string; siteName: string; warnings: string[]; notes: ExportNote[]; firstPublish: boolean; form: 'contact' | 'signup' | null; laterEdits: boolean; unverified?: string; /** The pages to send a test inquiry from: those of the forms new or changed since the last publish (#2657). */ formTests: string[]; /** The way it went out, and the target it went to: shown only while that way is chosen. */ mode: HostingPublishMode; bindingId: string }
  | { kind: 'failed'; code: string; message: string; warnings: string[]; details?: string; bindingId?: string; mode?: HostingPublishMode }
  | { kind: 'cancelled'; message: string; mode?: HostingPublishMode }
  | { kind: 'replace'; live: HostingLiveDeployment; siteName: string; message: string; bindingId: string; mode?: HostingPublishMode }
  | { kind: 'checked'; status: Extract<HostingCheckLiveResult, { ok: true }>['status']; message: string; live: HostingLiveDeployment | null; bindingId: string; mode?: HostingPublishMode };

/** A site chosen that serves a deployment this project did not put there, waiting on the author (#2656). */
export interface PendingTarget {
  target: HostingTarget;
  live: HostingLiveDeployment;
  message: string;
}

interface PublishJob {
  id: string;
  bindingId: string;
  /** The way of publishing chosen when it was asked for: a project set the other way since is never published this way. */
  mode: HostingPublishMode;
  siteName: string;
  /** The main process has been asked for it (its edits are saved first). */
  asked: boolean;
  stopAsked: boolean;
  /** The host confirmed it: it is being recorded, and can no longer be called off. */
  finalizing: boolean;
}

export interface HostingState {
  /** Each host's connection, once read: null until then, or when it could not be read. */
  connections: HostingConnection[] | null;
  /** The target for the way the website goes out (`mode`): the other way's is never shown or published to as it. */
  binding: HostingBinding | null;
  /** The project's target for each way of publishing, kept apart (#2530). */
  bindings: HostingBindings;
  /**
   * Whether the target can be published to from here: its host available and connected, and the target one chosen for
   * the way the website goes out (`mode`) that the host takes it in. A target chosen for one way of publishing is never
   * published to the other way.
   */
  publishable: boolean;
  /** Why the connections or the target could not be read. */
  problem: string;
  /** A publish is under way, from saving its edits to its result. */
  busy: boolean;
  /** The host of the publish under way, as the banner names it. */
  host: string;
  progress: HostingProgress | null;
  stopping: boolean;
  /** The host confirmed it: Cancel publish can no longer stop it. */
  finalizing: boolean;
  outcome: (PublishOutcome & { report: string }) | null;
  /**
   * Keep the live receipt shown for the dialog's next opening, said before one of its buttons takes the author to a
   * setting: coming back, its other notes and next steps are still there.
   */
  keep(): void;
  /**
   * `ready` is asked once the edits are saved, just before the main process is; false stops it there. `replaceLive`:
   * the deployment live at the site that the author confirmed replacing (#2656).
   */
  publish(opts: { published: () => string[] | undefined; ready: () => Promise<boolean>; replaceLive?: string }): Promise<void>;
  cancel(): void;
  refresh(): Promise<void>;
  setTarget(target: HostingTarget | null, options?: HostingSetBindingOptions): Promise<HostingBindingResult>;
  /** A host's controls are changing the connection or the target: nothing is published meanwhile. */
  held: boolean;
  hold(): () => void;
  /** The hosts that refused their saved token for the way the website goes out, as their own controls or a publish found. */
  refused: readonly HostingProviderId[];
  /** Say whether `provider` refuses its saved token: for the way of publishing `only`, or (left out) for either way. */
  setRefused(provider: HostingProviderId, refused: boolean, only?: HostingPublishMode): void;
  /** A site chosen that is waiting on the author to agree to replace what it serves. */
  pendingTarget: PendingTarget | null;
  /** Choose the pending site after all (true), replacing what it serves, or keep the target as it is (false). */
  confirmTarget(replace: boolean): Promise<void>;
  /** Asking the host what the site serves now, after an upload whose outcome was unknown. */
  checking: boolean;
  checkLive(): Promise<void>;
  /** Put the last outcome away: the author kept the live site as it is. */
  dismiss(): void;
}

/**
 * The open project's hosts and target, and its publish run, for the dialog opened on `opening`, publishing the way
 * Site settings › Deployment has it (`mode`). Everything that comes back is checked against the project and the run it
 * was asked for: an answer for a project closed meanwhile, or for an earlier run, changes nothing here.
 */
export function useHostingPublish(opening: string | undefined, mode: HostingPublishMode): HostingState {
  const [connections, setConnections] = useState<HostingConnection[] | null>(null);
  const [bindings, setBindings] = useState<HostingBindings>(NO_BINDINGS);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const [host, setHost] = useState('');
  const [progress, setProgress] = useState<HostingProgress | null>(null);
  const [stopping, setStopping] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  const [outcome, setOutcome] = useState<(PublishOutcome & { report: string }) | null>(() => (kept && kept.opening === opening ? kept.outcome : null));
  // Taken once: a dialog closed any other way opens without it, as before.
  useEffect(() => void (kept = null), []);
  // Targets being chosen: no publish starts meanwhile, which would go to the site being replaced.
  const [choosing, setChoosing] = useState(0);
  // By way of publishing: a token may be refused for a full site's target and not a static site's (Cloudflare's Workers).
  const [refusedBy, setRefusedHosts] = useState<Record<HostingPublishMode, readonly HostingProviderId[]>>(NOT_REFUSED);
  const refused = refusedBy[mode];
  const setRefused = useCallback(
    (provider: HostingProviderId, is: boolean, only?: HostingPublishMode) =>
      setRefusedHosts((now) => {
        const next = { ...now };
        for (const m of only ? [only] : HOSTING_PUBLISH_MODES) next[m] = now[m].includes(provider) === is ? now[m] : is ? [...now[m], provider] : now[m].filter((p) => p !== provider);
        return HOSTING_PUBLISH_MODES.every((m) => next[m] === now[m]) ? now : next;
      }),
    []
  );
  const [pendingTarget, setPendingTarget] = useState<PendingTarget | null>(null);
  const [checking, setChecking] = useState(false);
  const job = useRef<PublishJob | null>(null);
  const holds = useRef(0);
  const [held, setHeld] = useState(false);
  const hold = useCallback(() => {
    holds.current++;
    setHeld(true);
    let done!: () => void;
    const change = new Promise<void>((resolve) => (done = resolve));
    changes.add(change);
    return () => {
      if (!changes.delete(change)) return;
      done();
      if (--holds.current === 0) setHeld(false);
    };
  }, []);
  // Each read's number: an answer to one asked before a later read, a target chosen since, or another project, is dropped.
  const reads = useRef(0);
  const latest = useRef<Promise<void>>(undefined);
  const live = useRef(opening);
  live.current = opening;
  // False from the moment the dialog goes, in the same commit: a publish whose edits or checks finish after that, but
  // before the cleanup below calls it off, is never asked for.
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const refresh = useCallback((): Promise<void> => {
    const at = live.current;
    if (!at) return Promise.resolve();
    const n = ++reads.current;
    // Each way of publishing's target, read on its own: a full site's never stands in for a static site's.
    const read: Promise<void> = Promise.all([api.project.hostingStatus().catch(() => null), ...HOSTING_PUBLISH_MODES.map((m) => api.project.hostingBinding(m).catch(() => null))]).then(([status, ...bound]) => {
      // Overtaken by a later read: done once that one is.
      if (n !== reads.current) return latest.current === read ? undefined : latest.current;
      if (live.current !== at) return;
      const listed = status?.ok === true && Array.isArray(status.connections);
      const answers = bound as (HostingBindingResult | null)[];
      // Each way's target stands on its own: one that cannot be read is none, and the other is still shown.
      const readOk = (b: HostingBindingResult | null): b is Extract<HostingBindingResult, { ok: true }> => b?.ok === true && (b.binding === null || typeof b.binding?.id === 'string');
      const ok = answers.every(readOk);
      const said = (r: unknown) => (r && typeof (r as { message?: unknown }).message === 'string' ? (r as { message: string }).message : '');
      setConnections(listed ? (status as { connections: HostingConnection[] }).connections : null);
      setBindings(bindingsOf(HOSTING_PUBLISH_MODES.map((m, i) => [m, readOk(answers[i]) ? answers[i].binding : null])));
      setProblem(!listed ? said(status) || 'The hosts could not be read.' : !ok ? said(answers.find((b) => !readOk(b))) || 'Where this project publishes to could not be read.' : '');
    });
    return (latest.current = read);
  }, []);

  useEffect(() => {
    setConnections(null);
    setBindings(NO_BINDINGS);
    setProblem('');
    setRefusedHosts(NOT_REFUSED);
    setPendingTarget(null);
    setChecking(false);
    void refresh();
    // A change still under way as the dialog opens holds it too, until what it came to is read.
    let here = true;
    if (changes.size) {
      const pending = [...changes];
      const release = hold();
      void Promise.all(pending).then(() => (here ? refresh() : undefined)).finally(release);
    }
    return () => {
      here = false;
      reads.current++;
    };
  }, [opening, refresh, hold]);

  // The dialog gone (its error screen, say) or another project opened while a publish runs: one handed to the main
  // process is called off, one still saving its edits is never asked for, and nothing it says lands here any more.
  useEffect(
    () => () => {
      const j = job.current;
      if (!j) return;
      job.current = null;
      j.stopAsked = true;
      if (j.asked && !j.finalizing) void api.project.hostingCancel(j.id).catch(() => undefined);
      setBusy(false);
      setProgress(null);
      setStopping(false);
      setFinalizing(false);
    },
    [opening]
  );

  // Only the publish under way's stages: one that has ended, or another editor's, says nothing here.
  useEffect(
    () =>
      api.on('hosting:progress', (p: HostingProgress) => {
        const j = job.current;
        if (!j || !p || p.id !== j.id) return;
        // The host has it once its check there begins (a full site's) or it is recorded: it can no longer be called off.
        if (p.stage === 'finalize' || p.stage === 'smoke') {
          j.finalizing = true;
          setFinalizing(true);
          setStopping(false);
        }
        setProgress(p);
      }),
    []
  );

  const setTarget = useCallback(
    async (target: HostingTarget | null, options?: HostingSetBindingOptions): Promise<HostingBindingResult> => {
      const at = live.current;
      setChoosing((n) => n + 1);
      // Held as any change of the target is: a dialog opened again meanwhile reads the target once it lands.
      const release = hold();
      try {
        const r = options ? await api.project.hostingSetBinding(target, options) : await api.project.hostingSetBinding(target);
        if (r.ok) announceHostingTarget();
        if (live.current !== at) return r;
        // A site serving what this project did not put there waits on the author, named with what it serves (#2656).
        if (!r.ok && r.code === 'live-elsewhere' && target) setPendingTarget({ target, live: r.live, message: r.message });
        else setPendingTarget(null);
        if (r.ok) {
          // Only the way it was chosen for changes: none (null) is none for either.
          setBindings((now) => (target ? { ...now, [target.mode]: r.binding && r.binding.mode === target.mode ? r.binding : null } : NO_BINDINGS));
          // What the last publish this way came to was said of the target as it was, and so was a refusal there: a new
          // target is tried afresh (its host's controls say again when they know it will be refused). A publish the other
          // way is still that way's to say.
          setOutcome((o) => (o?.mode && target && o.mode !== target.mode ? o : null));
          if (target) setRefused(target.provider, false, target.mode);
          // Read again, in place of any read still on its way, which would bring the target as it was.
          void refresh();
        }
        return r;
      } finally {
        release();
        setChoosing((n) => n - 1);
      }
    },
    [hold, refresh, setRefused]
  );

  const confirmTarget = useCallback(
    async (replace: boolean) => {
      const pending = pendingTarget;
      if (!pending) return;
      setPendingTarget(null);
      // Asked of a target for the way the website went out then: set the other way since, it is chosen again from there.
      if (!replace || publishModeOf(getState().snapshot) !== pending.target.mode) return;
      // Publish held until it is chosen, as a host's own controls hold it; what stops it (the host refused the token, it
      // could not be saved) is said, never dropped with the prompt.
      const release = hold();
      try {
        const r = await setTarget(pending.target, { replaceLive: pending.live.deployId });
        if (!r.ok && r.code !== 'live-elsewhere') setProblem(r.message);
      } catch {
        setProblem('The site could not be chosen. Try again.');
      } finally {
        release();
      }
    },
    [pendingTarget, setTarget, hold]
  );

  const binding = bindings[mode];
  const bound = binding ? connections?.find((c) => c.provider === binding.provider) : undefined;
  const publishable = !!binding && !choosing && !!bound?.available && bound.connected && !refused.includes(binding.provider) && binding.mode === mode && hostingCan(bound.capabilities, binding.kind, mode);

  const publish = useCallback(
    async ({ published, ready, replaceLive }: { published: () => string[] | undefined; ready: () => Promise<boolean>; replaceLive?: string }) => {
      const at = live.current;
      if (job.current || holds.current || !at || !binding || !publishable) return;
      const label = HOSTING_PROVIDER_LABELS[binding.provider];
      const j: PublishJob = { id: newPublishId(), bindingId: binding.id, mode, siteName: binding.siteName, asked: false, stopAsked: false, finalizing: false };
      job.current = j;
      setBusy(true);
      setHost(label);
      setProgress(null);
      setStopping(false);
      setFinalizing(false);
      setOutcome(null);
      kept = null;
      const cancelled = (): HostingPublishResult => ({ ok: false, code: 'cancelled', message: HOSTING_CANCELLED, warnings: [] });
      // Said only while this is still the dialog's publish: one called off by the dialog going says nothing.
      const say = (o: PublishOutcome) => {
        if (live.current === at && job.current === j) setOutcome({ ...o, mode: j.mode, report: `publish-${++reports}` });
      };
      try {
        // What is still being typed is saved first, so what goes live is what is on screen. Called off meanwhile, the
        // main process is never asked for it.
        const started = await afterEditsSettle(
          () => settleEdits(),
          async (): Promise<HostingPublishResult | null> => {
            if (!mounted.current || getState().snapshot?.workspaceKey !== at || job.current !== j) return null;
            if (j.stopAsked) return cancelled();
            const go = await ready();
            if (j.stopAsked) return cancelled();
            if (!mounted.current || getState().snapshot?.workspaceKey !== at || job.current !== j) return null;
            // Set the other way while its edits were saved or its checks ran (an undo, Site settings): nothing goes out,
            // and that is what it says, whatever its checks found for the way it was asked.
            if (publishModeOf(getState().snapshot) !== j.mode) return { ok: false, code: 'unsupported-target', message: MODE_CHANGED, warnings: [] };
            if (!go) return null;
            j.asked = true;
            return await api.project.hostingPublish({ bindingId: j.bindingId, mode: j.mode, id: j.id, published: published(), ...(replaceLive ? { replaceLive } : {}) });
          }
        );
        if (!started.ok) {
          if (j.stopAsked) say({ kind: 'cancelled', message: `${HOSTING_CANCELLED} A change isn’t saved yet. ${started.problems.join(' ')}`.trim() });
          else say({ kind: 'failed', code: 'not-started', message: 'Publishing didn’t start, because a change isn’t saved yet. Save or discard it, then publish again.', warnings: started.problems });
          return;
        }
        const r = started.value;
        if (!r) return;
        // Live is online, whether or not this dialog is still there to say so.
        if (r.ok || r.code === 'smoke-failed') noteSiteOnline(at);
        const receiptOutcome = (l: Extract<HostingPublishResult, { receipt: HostingReceipt }>) => ({ kind: 'live' as const, receipt: l.receipt, host: label, siteName: j.siteName, warnings: l.warnings, notes: l.notes, firstPublish: l.firstPublish, form: l.form, formTests: l.formTests ?? [], laterEdits: !!l.laterEdits, mode: j.mode, bindingId: j.bindingId });
        if (r.ok) say(receiptOutcome(r));
        // Live at the host and recorded, but it did not answer as it should when checked there (#2524): its receipt, and why.
        else if (r.code === 'smoke-failed') say({ ...receiptOutcome(r), unverified: r.message });
        else if (r.code === 'cancelled') say({ kind: 'cancelled', message: r.message || HOSTING_CANCELLED });
        // The site serves what this project did not put there: the author is asked before it is replaced (#2656).
        else if (r.code === 'live-changed' || r.code === 'live-elsewhere') say({ kind: 'replace', live: r.live, siteName: r.siteName, message: r.message, bindingId: j.bindingId });
        else say({ kind: 'failed', code: r.code, message: r.message, warnings: r.warnings, bindingId: j.bindingId, ...('details' in r && r.details ? { details: r.details } : {}) });
        // Only where the host has controls here to replace the token or try again with.
        // For this way of publishing: the other way's target may take the token (a Pages project, where a Worker did not).
        if (!r.ok && r.code === 'auth-rejected' && HOST_PANELS[binding.provider] && live.current === at && job.current === j) setRefused(binding.provider, true, j.mode);
        // The receipt kept with the target, or a target that changed meanwhile, read again: what the next publish goes to.
        if (live.current === at && job.current === j && (r.ok || r.code === 'smoke-failed' || r.code === 'not-bound')) void refresh();
      } catch (e) {
        say({ kind: 'failed', code: 'failed', message: UNEXPECTED, warnings: [], details: (e as Error).message });
      } finally {
        // One the dialog called off as it went has nothing left here to put back.
        if (job.current === j) {
          job.current = null;
          setBusy(false);
          setProgress(null);
          setStopping(false);
          setFinalizing(false);
        }
      }
    },
    [binding, mode, publishable, refresh, setRefused]
  );

  // Cancel publish, or Escape: asked of the main process once, by its ID, until the host has confirmed it. One whose
  // edits are still being saved has not been asked for yet, and never will be.
  const cancel = useCallback(() => {
    const j = job.current;
    if (!j || j.stopAsked || j.finalizing) return;
    j.stopAsked = true;
    setStopping(true);
    if (!j.asked) return;
    // Not heard: Cancel publish can be used again, while this is still the publish under way.
    const again = () => {
      if (job.current !== j || j.finalizing) return;
      j.stopAsked = false;
      setStopping(false);
    };
    void api.project
      .hostingCancel(j.id)
      .then((r) => {
        if (job.current !== j) return;
        if (r === 'too-late') {
          j.finalizing = true;
          setFinalizing(true);
          setStopping(false);
        } else if (r === 'not-found') again();
      })
      .catch(again);
  }, []);

  const keep = () => void (kept = opening && outcome?.kind === 'live' ? { opening, outcome } : null);

  // Check what's live (#2656): after an upload whose outcome was unknown, what the site serves now, recorded as the
  // last publish when it is that publish.
  // Only for the target the outcome was for: a target chosen since, or another project, takes its answer nowhere. One
  // that could not be checked keeps Check what's live, to try again.
  const checkLive = useCallback(async () => {
    const at = live.current;
    const id = binding?.id;
    const asked = mode;
    if (!at || !id || job.current || checking) return;
    const current = () => live.current === at && boundId.current === id;
    setChecking(true);
    try {
      const r = await api.project.hostingCheckLive(id);
      if (!current()) return;
      if (r.ok) {
        setOutcome({ kind: 'checked', status: r.status, message: r.message, live: r.live, bindingId: id, mode: asked, report: `publish-${++reports}` });
        // Kept only under the way it was chosen for (#2530).
        if (r.status === 'recorded') setBindings((now) => ({ ...now, [r.binding.mode]: r.binding }));
      } else setOutcome({ kind: 'failed', code: 'outcome-unknown', message: r.message, warnings: [], bindingId: id, mode: asked, report: `publish-${++reports}` });
      void refresh();
    } catch (e) {
      if (current()) setOutcome({ kind: 'failed', code: 'outcome-unknown', message: 'What the site serves could not be checked. Try again.', warnings: [], details: (e as Error).message, bindingId: id, mode: asked, report: `publish-${++reports}` });
    } finally {
      if (live.current === at) setChecking(false);
    }
  }, [binding, checking, mode, refresh]);

  // What a publish said of one target never stays to act on another (#2656): Replace live site and Check what's live
  // are for the target they were said of.
  const boundId = useRef(binding?.id);
  boundId.current = binding?.id;
  useEffect(() => {
    setOutcome((o) => (o && (o.kind === 'replace' || o.kind === 'checked' || (o.kind === 'failed' && o.code === 'outcome-unknown')) && o.bindingId && o.bindingId !== binding?.id ? null : o));
  }, [binding?.id]);

  const dismiss = useCallback(() => setOutcome(null), []);

  return { connections, binding, bindings, publishable, problem, busy, host, progress, stopping, finalizing, outcome, publish, cancel, keep, refresh, setTarget, held, hold, refused, setRefused, pendingTarget, confirmTarget, checking, checkLive, dismiss };
}

/** When a publish went live, for a line: "today at 10:42", or "on 14 Sept 2026 at 10:42". */
function publishedOn(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `today at ${time}` : `on ${d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })} at ${time}`;
}

/** Open what a site serves now, at its address, to see it before replacing it (#2656). */
function OpenLive({ url, describedBy }: { url: string; describedBy: string }) {
  return (
    <button type="button" className="btn btn-sm" aria-describedby={describedBy} onClick={() => void api.app.openExternal(url)}>
      <ExternalLink size={13} aria-hidden /> Open live site
    </button>
  );
}

/** The address a publish went live at, with the two things to do with it: open it, and copy it. */
export function LiveReceipt({ receipt, title, line }: { receipt: HostingReceipt; title: string; line: string }) {
  const urlId = useId();
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(receipt.url);
      setCopied('copied');
    } catch {
      setCopied('failed');
    }
  };
  return (
    <div className="publish-receipt" data-testid="publish-receipt">
      <strong className="publish-receipt-title">{title}</strong>
      <span className="publish-receipt-url" id={urlId} data-testid="publish-receipt-url">
        <bdi dir="ltr">{receipt.url}</bdi>
      </span>
      <span className="publish-receipt-line">{line}</span>
      <span className="publish-receipt-actions">
        <button type="button" className="btn btn-sm btn-primary" aria-describedby={urlId} onClick={() => void api.app.openExternal(receipt.url)}>
          <ExternalLink size={13} aria-hidden /> Open live site
        </button>
        <button type="button" className="btn btn-sm" aria-describedby={urlId} onClick={() => void copy()}>
          <Copy size={13} aria-hidden /> Copy URL
        </button>
        <span className="faint publish-receipt-copied" role="status">
          {copied === 'copied' ? 'Copied to the clipboard.' : copied === 'failed' ? 'Could not copy. Select the address and copy it.' : ''}
        </span>
      </span>
    </div>
  );
}

/** What a live receipt says about the website, each fixable note leading to its setting. */
function ReceiptNotes({ notes, disabled, onLeave }: { notes: ExportNote[]; disabled: boolean; onLeave: () => void }) {
  const project = useStore((s) => s.snapshot?.state);
  const forms = useMemo(() => (project ? websiteFormNotes(project) : []), [project]);
  const trees = useMemo(() => (project ? websiteTrees(publishedState(project)) : []), [project]);
  return (
    <div className="publish-notes" data-testid="publish-notes">
      {notes.map((note, i) => (
        <ExportNoteLine key={i} note={note} project={project} forms={forms} trees={trees} disabled={disabled} by="publish" onLeave={onLeave} />
      ))}
    </div>
  );
}

/** What to do after a website's first publish, under its receipt, whose buttons open the site and copy its address. */
function FirstPublishSteps({ host, form, formTests, disabled, onLeave }: { host: string; form: 'contact' | 'signup' | null; /** The pages of the forms that can send there (#2657). */ formTests: readonly string[]; disabled: boolean; onLeave: () => void }) {
  const titleId = useId();
  const domainId = useId();
  return (
    <div className="publish-next" data-testid="publish-next">
      <strong id={titleId}>Next steps</strong>
      <ul aria-labelledby={titleId}>
        <li>
          <strong>Open the live site</strong> and look through its pages, on a phone too.
        </li>
        {/* Only from a form that can send there: one with no service yet, or Netlify's elsewhere, reaches no one. */}
        {form && formTests.length > 0 && (
          <li>
            <strong>{form === 'contact' ? 'Send a test inquiry' : 'Send a test signup'}</strong> from {listedPages(formTests)} on the live site, and check that it reaches you.
          </li>
        )}
        <li>
          <span id={domainId}>
            <strong>Use your own domain</strong> by adding it to the site in {host}’s dashboard. Then set it as the Public URL and publish again.
          </span>{' '}
          <button
            type="button"
            className="link-btn export-note-go"
            disabled={disabled}
            aria-describedby={domainId}
            onClick={() => {
              onLeave();
              openEditorDestination({ kind: 'site', field: 'baseUrl' });
            }}
          >
            Go to Public URL
          </button>
        </li>
        <li>
          <strong>Share the address</strong>: Copy URL puts it on the clipboard.
        </li>
      </ul>
    </div>
  );
}

/** The way the website goes out, and changing it: Site settings › Deployment, which the panel changes as an edit (#2525). */
export interface PublishModeChoice {
  mode: HostingPublishMode;
  /** Change it; asked only for an option shown available. */
  onChange(mode: HostingPublishMode): void;
  /** It can't be changed now: read-only, the assistant editing, Content mode. */
  disabled: boolean;
  /** Why, when the readiness notes above the tabs don't already say it (Content mode). */
  reason: string | null;
  /** A change of it is being saved, or Static site checked before it is chosen: Publish waits, and it is not changed again. */
  saving: boolean;
  /** The endpoints a static site's build would stop at (main/project/agent-endpoints.ts): Static site is unavailable while there are any. */
  staticRoutes: string[];
}

/**
 * The Publish to web tab. `unavailable` while a shared readiness note stops the website being built, `describedBy`
 * naming those notes for the Publish button; `locked` while any job runs.
 */
export function PublishPanel({ hosting, env, envDisabled, choice, unavailable, describedBy, locked, onPublish, publishRef, outcomeRef }: { hosting: HostingState; env: HostingEnvState; envDisabled: boolean; choice: PublishModeChoice; unavailable: boolean; describedBy: string[]; locked: boolean; onPublish: (replaceLive?: string) => void; publishRef: Ref<HTMLButtonElement>; outcomeRef: Ref<HTMLDivElement> }) {
  const { connections, binding, problem } = hosting;
  const { mode } = choice;
  // A publish that went live is said while its way of publishing is chosen, and the target it went to still is: the
  // other way's target, or one chosen in its place, is another site.
  const outcome = hosting.outcome?.kind === 'live' && (hosting.outcome.mode !== mode || hosting.outcome.bindingId !== binding?.id) ? null : hosting.outcome;
  // The other way of publishing's target, when this way has none yet: named, so the author knows it is kept.
  const otherMode: HostingPublishMode = mode === 'full' ? 'static' : 'full';
  const other = binding ? null : hosting.bindings[otherMode];
  const [chosen, setChosen] = useState<HostingProviderId | null>(null);
  const [working, setWorking] = useState(false);
  const targetId = useId();
  const connection = (p: HostingProviderId) => connections?.find((c) => c.provider === p) ?? null;
  const handedOver = handoverPublication(useStore((s) => s.snapshot?.state.handover))?.provider;
  const shown: HostingProviderId = chosen ?? binding?.provider ?? other?.provider ?? handedOver ?? connections?.find((c) => c.connected)?.provider ?? HOSTING_PROVIDERS[0];
  const bound = binding ? connection(binding.provider) : null;
  const label = binding ? HOSTING_PROVIDER_LABELS[binding.provider] : '';
  const live = outcome?.kind === 'live' ? outcome : null;
  const tone = !outcome
    ? ''
    : outcome.kind === 'live'
      ? outcome.unverified
        ? 'site'
        : 'shared'
      : outcome.kind === 'cancelled'
        ? 'info'
        : outcome.kind === 'checked'
          ? outcome.status === 'recorded'
            ? 'shared'
            : outcome.status === 'other'
              ? 'site'
              : 'info'
          : outcome.kind === 'replace'
            ? 'site'
            : 'danger';
  const { pendingTarget } = hosting;
  const Panel = HOST_PANELS[shown];
  const shownConnection = connection(shown);
  // Static site: unavailable while an endpoint of the site's own needs a server. Full site: only at a host that takes one,
  // the host shown below (a target already chosen at another still says for itself whether it can be published to).
  const staticBlocked = choice.staticRoutes.length > 0;
  const fullOff = fullSiteUnavailable(shown, shownConnection, connections ? '' : problem);
  // A target of the right kind is chosen with a host's own controls, for the way the website goes out; a host without
  // them yet here can't be (#2499–#2501). Cloudflare's choose a Pages project or a Worker (#2530), Netlify's and
  // Vercel's a site that takes either way (#2526).
  const pickable = (p: HostingProviderId) => !!HOST_PANELS[p] && !!HOST_PANEL_MODES[p]?.includes(mode);
  const modeWord = (m: HostingPublishMode) => (m === 'full' ? 'full' : 'static');
  // The kind of target this host keeps a site of this way in: Cloudflare's Worker for a full site, its Pages project for a static one.
  const kindFor = (p: HostingProviderId, m: HostingPublishMode) => HOSTING_KIND_LABELS[HOSTING_PROVIDER_KINDS[p].find((k) => HOSTING_KIND_MODES[k].includes(m)) ?? HOSTING_PROVIDER_KINDS[p][0]].toLowerCase();
  const targetState = !binding
    ? ''
    : !bound?.available
      ? `Publishing to ${label} isn’t available in this version.`
      : !bound.connected
        ? `Connect ${label} below to publish to this site.`
        : hosting.refused.includes(binding.provider)
          ? `${label} refused the saved token. Replace it below to publish to this site.`
          : !hostingCan(bound.capabilities, binding.kind, mode)
            ? `${label} can’t take a ${modeWord(mode)} site in a ${HOSTING_KIND_LABELS[binding.kind].toLowerCase()} from SiteOrigin Builder yet.`
            : mode === 'static' && staticBlocked
              ? 'Static site isn’t available for this website. Choose Full site to publish it.'
              : binding.receipt
                ? `Last published ${publishedOn(binding.receipt.publishedAt)}, revision ${binding.receipt.revision}.`
                : 'Not published from this project yet.';
  // The way the website goes out now, for a host's choice that lands after it changed (a project made, then chosen).
  const modeNow = useRef(mode);
  modeNow.current = mode;
  const wrongMode = (p: HostingProviderId) => `Choosing a ${kindFor(p, mode)} for the ${modeWord(mode)} site at ${HOSTING_PROVIDER_LABELS[p]} isn’t available in this version yet: export it under Export files to put it online by hand.`;
  // The other way's target, kept for when the website goes out that way again, and how this way gets one of its own.
  const otherText = other
    ? `Your ${modeWord(otherMode)} site publishes to ${other.siteName} on ${HOSTING_PROVIDER_LABELS[other.provider]}, kept for when you publish it that way. ${pickable(other.provider) ? `Choose a ${kindFor(other.provider, mode)} for the ${modeWord(mode)} site below to publish it.` : wrongMode(other.provider)}`
    : '';
  const modeHint = mode === 'full' ? 'Your site’s own server code (API endpoints, server hooks, forms that post to its own endpoints) goes live with its pages.' : 'Every page is prebuilt into plain files.';
  return (
    <div className="publish-panel">
      <p className="export-intro">Put your website online at a host, straight from SiteOrigin Builder. It runs there without SiteOrigin Builder.</p>
      <section className="publish-mode" data-testid="publish-mode" data-mode={mode}>
        {/* Not while a host's controls change the target: one they choose is chosen for the way it goes out now (#2526). */}
        <fieldset className="publish-mode-control" role="presentation" disabled={choice.disabled || locked || working || hosting.held}>
          <ChoiceField<HostingPublishMode>
            label="Publish as"
            full
            value={mode}
            onChange={(m) => !choice.disabled && !choice.saving && !locked && !working && !hosting.held && !(m === 'static' ? staticBlocked : fullOff) && choice.onChange(m)}
            options={[
              { value: 'static', label: PUBLISH_MODE_LABELS.static, disabled: staticBlocked, ...(staticBlocked ? { title: staticBlockedText(choice.staticRoutes) } : {}) },
              { value: 'full', label: PUBLISH_MODE_LABELS.full, disabled: !!fullOff, ...(fullOff ? { title: fullOff } : {}) }
            ]}
            hint={
              <>
                <span>{modeHint} The same setting as Deployment in Site settings.</span>
                {staticBlocked && (
                  <span className="publish-mode-reason" id={`${targetId}-static`} data-testid="publish-static-blocked" tabIndex={-1}>
                    {staticBlockedText(choice.staticRoutes)} Choose Full site, or add <code>export const prerender = true</code> to an endpoint that answers the same every time.
                  </span>
                )}
                {fullOff && (
                  <span className="publish-mode-reason" data-testid="publish-full-unavailable">
                    {fullOff}
                  </span>
                )}
                {choice.reason && <span className="publish-mode-reason">{choice.reason}</span>}
              </>
            }
          />
        </fieldset>
      </section>
      {pendingTarget && (
        <div className="scope-note site publish-outcome" role="alert" data-testid="publish-replace-target">
          <TriangleAlert />
          <div className="export-note-body">
            <strong id={`${targetId}-pending`}>{pendingTarget.message}</strong>
            <span className="publish-receipt-actions">
              <button type="button" className="btn btn-sm btn-primary" aria-describedby={`${targetId}-pending`} disabled={locked} onClick={() => void hosting.confirmTarget(true)}>
                Use and replace live site
              </button>
              <button type="button" className="btn btn-sm" onClick={() => void hosting.confirmTarget(false)}>
                Keep current site
              </button>
              {pendingTarget.live.url && <OpenLive url={pendingTarget.live.url} describedBy={`${targetId}-pending`} />}
            </span>
          </div>
        </div>
      )}
      {outcome && (
        <div
          ref={outcomeRef}
          tabIndex={-1}
          className={`scope-note publish-outcome ${tone}`}
          role={outcome.kind === 'failed' || outcome.kind === 'replace' || (outcome.kind === 'live' && outcome.unverified) || (outcome.kind === 'checked' && outcome.status === 'other') ? 'alert' : 'status'}
          data-report={outcome.report}
          data-testid="publish-outcome"
          data-outcome={outcome.kind === 'failed' ? outcome.code : outcome.kind === 'live' && outcome.unverified ? 'smoke-failed' : outcome.kind === 'checked' ? `checked-${outcome.status}` : outcome.kind}
        >
          {outcome.kind === 'live' ? (
            outcome.unverified ? (
              <TriangleAlert />
            ) : (
              <CircleCheck />
            )
          ) : outcome.kind === 'cancelled' || (outcome.kind === 'checked' && outcome.status !== 'other') ? (
            outcome.kind === 'checked' && outcome.status === 'recorded' ? (
              <CircleCheck />
            ) : (
              <Info />
            )
          ) : outcome.kind === 'replace' || outcome.kind === 'checked' || outcome.code === 'outcome-unknown' ? (
            <TriangleAlert />
          ) : (
            <CircleAlert />
          )}
          <div className="export-note-body">
            {outcome.kind === 'live' ? (
              <>
                <LiveReceipt receipt={outcome.receipt} title={`Your website is live on ${outcome.host}.`} line={`${outcome.siteName} · published ${publishedOn(outcome.receipt.publishedAt)} · revision ${outcome.receipt.revision}`} />
                {outcome.unverified && (
                  <span className="export-note-line warn" data-testid="publish-unverified">
                    <TriangleAlert aria-hidden />
                    {outcome.unverified}
                  </span>
                )}
                {!outcome.firstPublish && outcome.formTests.length > 0 && (
                  <span className="export-note-line" data-testid="publish-form-test">
                    <Info aria-hidden />
                    {formTestLine(outcome.formTests, outcome.form, !!outcome.unverified)}
                  </span>
                )}
                {outcome.laterEdits && (
                  <span className="export-note-line warn" data-testid="publish-later-edits">
                    <TriangleAlert aria-hidden />
                    <strong>Later edits are missing.</strong> Changes saved while the website was being built aren’t live yet. Publish again to put them online.
                  </span>
                )}
              </>
            ) : outcome.kind === 'checked' ? (
              <>
                <span id={`${targetId}-checked`}>{outcome.message}</span>
                {outcome.status === 'other' && outcome.live?.url && (
                  <span className="publish-receipt-actions">
                    <OpenLive url={outcome.live.url} describedBy={`${targetId}-checked`} />
                  </span>
                )}
              </>
            ) : outcome.kind === 'cancelled' ? (
              <span>{outcome.message}</span>
            ) : outcome.kind === 'replace' ? (
              <>
                <strong id={`${targetId}-replace`}>{outcome.message}</strong>
                <span className="publish-receipt-actions">
                  <button type="button" className="btn btn-sm btn-primary" aria-describedby={`${targetId}-replace`} aria-disabled={locked || unavailable || !hosting.publishable || undefined} onClick={() => onPublish(outcome.live.deployId)}>
                    Replace live site
                  </button>
                  <button type="button" className="btn btn-sm" onClick={hosting.dismiss}>
                    Keep live site
                  </button>
                  {outcome.live.url && <OpenLive url={outcome.live.url} describedBy={`${targetId}-replace`} />}
                </span>
              </>
            ) : (
              <>
                <strong id={`${targetId}-failed`}>{outcome.message}</strong>
                {outcome.code === 'outcome-unknown' && binding && (
                  <span className="publish-receipt-actions">
                    <button type="button" className="btn btn-sm btn-primary" aria-describedby={`${targetId}-failed`} aria-disabled={locked || hosting.checking || undefined} onClick={() => !locked && void hosting.checkLive()}>
                      {hosting.checking ? 'Checking…' : 'Check what’s live'}
                    </button>
                  </span>
                )}
              </>
            )}
            {/* A publish that didn't go live leaves the variables set from this dialog as they were set (#2526). */}
            {outcome.kind !== 'live' && env.changed.length > 0 && (
              <span className="export-note-line" data-testid="publish-env-kept">
                {keptText(env.changed, env.host)}
              </span>
            )}
            {outcome.kind === 'failed' &&
              outcome.warnings.map((w, i) => (
                <span className="export-note-line" key={i}>
                  {w}
                </span>
              ))}
            {live && live.notes.length > 0 && <ReceiptNotes notes={live.notes} disabled={locked} onLeave={hosting.keep} />}
            {live?.firstPublish && <FirstPublishSteps host={live.host} form={live.form} formTests={live.formTests} disabled={locked} onLeave={hosting.keep} />}
          </div>
        </div>
      )}
      {outcome?.kind === 'failed' && outcome.details && <BuildDetails text={outcome.details} />}
      {problem && (
        <p className="scope-note danger publish-problem" role="alert">
          <CircleAlert aria-hidden /> <span>{problem}</span>
        </p>
      )}
      {binding && (
        <section className="publish-target" aria-labelledby={`${targetId}-title`} data-testid="publish-target">
          <div className="publish-target-head">
            <span className="publish-target-text">
              <strong id={`${targetId}-title`}>
                Publishes to {binding.siteName} on {label}
              </strong>
              <span id={`${targetId}-state`}>{targetState}</span>
            </span>
            <button ref={publishRef} type="button" className="btn btn-primary publish-go" aria-disabled={locked || unavailable || choice.saving || hosting.held || !hosting.publishable || !!env.saving || (mode === 'static' && staticBlocked) || undefined} aria-describedby={[`${targetId}-state`, ...(mode === 'static' && staticBlocked ? [`${targetId}-static`] : []), ...describedBy].join(' ')} onClick={() => onPublish()}>
              {hosting.busy ? 'Publishing…' : 'Publish'}
            </button>
          </div>
          {/* The last publish the project recorded, unless this dialog's own result is already showing it. */}
          {binding.receipt && !(live?.bindingId === binding.id && live.receipt.deployId === binding.receipt.deployId) && <LiveReceipt receipt={binding.receipt} title="Last published from this project" line={`Published ${publishedOn(binding.receipt.publishedAt)}`} />}
          <PublishEnvSection env={env} disabled={locked || envDisabled} />
        </section>
      )}
      {other && (
        <p className="scope-note info publish-other-target" data-testid="publish-other-target">
          <Info aria-hidden /> <span>{otherText}</span>
        </p>
      )}
      <section className="publish-hosts" aria-labelledby={`${targetId}-hosts`} data-testid="publish-hosts">
        <div className="publish-hosts-head">
          <h3 id={`${targetId}-hosts`}>{binding ? 'Hosts' : 'Choose a host'}</h3>
          <fieldset className="publish-host-control" role="presentation" disabled={locked || working}>
            <Segmented radio label="Host" value={shown} onChange={(v) => !locked && !working && setChosen(v)} options={HOSTING_PROVIDERS.map((p) => ({ value: p, label: HOSTING_PROVIDER_LABELS[p], icon: <HostMark provider={p} size={14} decorative /> }))} />
          </fieldset>
        </div>
        {/* A host whose controls are used stays shown, though disconnecting it would leave another to show by default. */}
        <div className="publish-host" data-testid="publish-host" data-host={shown} onFocusCapture={() => setChosen(shown)}>
          {/* Above the host's controls, so it is said when the connections couldn't be read. Not before which host is shown
              is settled: the line would change under its reader, and focus on its link would keep the wrong host shown. */}
          {(chosen || connections || problem) && <HostPlan provider={shown} />}
          {Panel && shownConnection ? (
            <Panel
              connection={shownConnection}
              mode={mode}
              binding={binding?.provider === shown ? binding : null}
              bindings={{ static: hosting.bindings.static?.provider === shown ? hosting.bindings.static : null, full: hosting.bindings.full?.provider === shown ? hosting.bindings.full : null }}
              disabled={locked || hosting.held || choice.saving}
              refresh={() => {
                setChosen(shown);
                return hosting.refresh();
              }}
              // Only a target for the way the website goes out now: a choice that lands after it changed (a project made,
              // then chosen) is the other way's, and changes nothing, so the other way's kept target never changes unseen.
              setTarget={(t) => (t && t.mode !== modeNow.current ? Promise.resolve({ ok: false, code: 'unsupported-target', message: wrongMode(t.provider) }) : hosting.setTarget(t))}
              // The host being worked on stays the one shown, whichever else is connected once it changes.
              hold={() => {
                setChosen(shown);
                return hosting.hold();
              }}
              refused={hosting.refused.includes(shown)}
              setRefused={(is, m) => hosting.setRefused(shown, is, m)}
              setWorking={setWorking}
            />
          ) : (
            <p className="publish-host-status">
              <strong>{HOSTING_PROVIDER_LABELS[shown]}</strong> <span>{!connections ? 'Checking the connection…' : shownConnection?.connected ? 'Connected.' : 'Not connected.'}</span> <span className="faint">Connecting {HOSTING_PROVIDER_LABELS[shown]} and choosing its site from here isn’t available in this version yet.</span>
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
