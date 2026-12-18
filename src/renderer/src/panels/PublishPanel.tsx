/**
 * The Publish dialog's Publish to web tab (#2497): the hosts a website goes to straight from the editor, the site the
 * project publishes to, and the one publish path every host's own controls (#2499, #2500, #2501) share: the run and its
 * stages, calling it off, and the receipt of what went live. A host's controls connect it and choose the site; the
 * shell publishes to whatever site is chosen, the same way for every host. Under them, the way the website goes out
 * (#2525): a static site, or a site with a server that runs its own server code, picked from what the site contains
 * and chosen only in Developer mode (#2798), the same setting as Site settings › Deployment.
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
  type Ref
} from 'react';
import { formTestLine } from '../lib/form-tests';
import { confirmVisitorAction, routeFor } from '../lib/visitor-route';
import { visitorConfirmable, visitorLivePage } from '@pipeline/visitor-action';
import { VISITOR_WORDS } from './VisitorRoute';
import { PublishLinks } from './PublishLinks';
import { dueEntries, dueEntriesNotice } from '../lib/posts';
import { useScheduleTick } from '../lib/schedule-tick';
import {
  CircleAlert,
  CircleCheck,
  Clock,
  Copy,
  ExternalLink,
  GitBranch,
  Info,
  LoaderCircle,
  QrCode as QrCodeIcon,
  TriangleAlert
} from 'lucide-react';
import {
  accountLabels,
  appRestartPending,
  connectedAccount,
  targetAccountName,
  hostingKindNoun,
  hostingSummary,
  RECOMMENDED_HOST_NOTE,
  HOSTING_KIND_MODES,
  HOSTING_PROVIDER_KINDS,
  CLOUD_HOSTING_PROVIDERS,
  HOSTING_PROVIDERS,
  HOSTING_PROVIDER_LABELS,
  HOSTING_PUBLISH_MODES,
  hostingCan,
  hostingCanPreview,
  hostWithAccount,
  type HostingBinding,
  type HostingBindingResult,
  type HostingBindings,
  type HostingConnection,
  type HostingFormPage,
  type HostingLiveDeployment,
  type HostingProgress,
  type HostingProviderId,
  type HostingPublishIntent,
  type HostingPublishMode,
  type HostingPublishRequest,
  type HostingReceipt,
  type HostingSetBindingOptions,
  type HostingTarget,
  type WebServerBackup
} from '@shared/hosting';
import { DEPLOY_TARGET_DETAILS, DEPLOY_TARGET_LABELS, pickedDeployTarget, type ServerCode } from '@shared/deploy-target';
import type { ExportNote } from '@shared/api';
import { handoverPublication } from '@shared/handover-note';
import { websiteFormNotes, websiteTrees } from '@pipeline/validate';
import { publishedState } from '@engine/published-state';
import { api, getState, setState, toast, useStore } from '../store';
import { publicUrlUnset } from '@shared/public-url';
import { contentMode } from '../lib/content-mode';
import { DESIGN_CHANGED } from '../lib/canvas-branch';
import {
  hostingStageText,
  cancelHostingRun,
  forgetHostingOutcome,
  heldGone,
  hostingRunBusy,
  keepOutcome,
  keptOutcome,
  keptRefusal,
  nextReport,
  releaseHeldGone,
  settleHeldGone,
  publishModeOf,
  releaseDialogRun,
  startHostingRun,
  targetChanges,
  targetPublishable,
  type GoneTarget,
  type HostingRunView,
  type PublishOutcome,
  type ShownOutcome
} from '../lib/hosting-run';
import { ignoreHeldKey, Segmented } from '../components/ui';
import { Disclosure } from '../components/Disclosure';
import { QrCode } from '../components/QrCode';
import { HostAllowMore } from '../components/HostSignIn';
import { BuildDetails } from './BuildDetails';
import { CloudflarePanel } from './CloudflarePanel';
import { HostMark } from '../components/HostMark';
import { OptionSelect, type OptionSelectOption } from '../components/OptionSelect';
import { HostPlan } from '../components/HostPlan';
import { hostBoundForms, hostFitLines, recommendedHost } from '../lib/host-choice';
import { HostStateId } from './HostPanelParts';
import { NetlifyPanel } from './NetlifyPanel';
import { VercelHost } from './VercelHost';
import { WebServerPanel } from './WebServerPanel';
import { WebServerHostReport } from './WebServerHostReport';
import { WebServerAppCard } from './WebServerAppSetup';
import { webServerAppAwaitsSetup } from '@shared/web-server-app';
import { ExportNoteLine } from './ExportNoteLine';
import { PasswordHostGuides } from '../components/PasswordHostGuides';
import type { PasswordHost } from '@shared/site-visibility';
import { PublishEnvSection, keptText, type HostingEnvState } from './PublishEnv';
import { PublishScripts } from './PublishScripts';
import { PublishVisitorAccess } from './PublishVisitorAccess';
import { PublishPreview } from './PublishPreview';
import { PublishDestinations } from './PublishDestinations';
import { pagesRouteGated } from '@shared/route-protection';
import { CopiedAddress, useCopyAddress } from './CopyAddress';
import { passwordProtected } from '@shared/site-visibility';
import { PublishDomainsSection, type PublishDomainsProps } from './PublishDomains';
import { PublishRollback } from './PublishRollback';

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
  /**
   * How many times the author asked to try the website in a subfolder of the web server folder first, beside a site
   * already there (#2659): the web server's controls open on one each time it goes up.
   */
  subfolder?: number;
  /** The web server's controls opened on the subfolder asked for: it isn't opened again until asked again. */
  subfolderTaken?(): void;
  /**
   * How many times the author asked, from Publish, to change the web server folder's Website address (#4728): the web
   * server's controls open on it each time it goes up.
   */
  changeAddress?: number;
  /** The web server's controls opened on Website address: it isn't opened again until asked again. */
  changeAddressTaken?(): void;
  /** A site chosen here waits on the author's answer (it serves something else, #2656): that answer is the one primary. */
  asking?: boolean;
  /**
   * The target a publish found this host no longer has (#3073), by that publish's report: the sites are read again, and
   * `deleted` once a list read since leaves it out. Never marked as where it publishes meanwhile.
   */
  gone?: GoneTarget | null;
  /** Say what a list read since the publish found of the target it stopped at: deleted, or still there. */
  settleGone?(report: string, deleted: boolean, bindingId: string): void;
}

export type { GoneTarget };

/**
 * Each host's own controls, by host: connecting it, and choosing its account and site (#2499, #2500, #2501). A host with
 * none here yet is listed with its connection, and a site already chosen for it still publishes.
 */
export const HOST_PANELS: Partial<Record<HostingProviderId, ComponentType<HostPanelProps>>> = {
  cloudflare: CloudflarePanel,
  netlify: NetlifyPanel,
  vercel: VercelHost,
  'web-server': WebServerPanel
};

/**
 * The ways of publishing each host's own controls choose a target for: Cloudflare's a Pages project for a static site
 * and a Worker for a full site (#2530); Netlify's and Vercel's a site that takes either way (#2526); a web server's a
 * folder for a static site and a Node.js app for a full site (#3339).
 */
export const HOST_PANEL_MODES: Partial<Record<HostingProviderId, readonly HostingPublishMode[]>> = {
  cloudflare: ['static', 'full'],
  netlify: ['static', 'full'],
  vercel: ['static', 'full'],
  'web-server': ['static', 'full']
};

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

/** Where Publish to web sends the website: a host, or a branch of a Git repository a host builds from. */
type Destination = HostingProviderId | 'git';

/** Each way of publishing as the dialog names it: Site settings › Deployment's own names (shared/deploy-target.ts). */
export const PUBLISH_MODE_LABELS: Record<HostingPublishMode, string> = {
  static: DEPLOY_TARGET_LABELS.static,
  full: DEPLOY_TARGET_LABELS.node
};

export { publishModeOf };

/** The routes of a few endpoints, for a line: three named, and how many more. */
export function listEndpointRoutes(routes: string[]): string {
  const shown = routes.slice(0, 3);
  if (routes.length > shown.length) return `${shown.join(', ')} and ${routes.length - shown.length} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`;
}

/**
 * Why the site publishes the way SiteOrigin Studio picked for it (#2798), in one line from what it contains: its API
 * endpoints, page modules and server hook. `chosen`, in Developer mode, where the developer
 * chooses: the pick is then said as the recommendation, first, whichever way is chosen. It is said only here, in
 * words under the choice, never as a tag on a segment (#4003).
 */
export function pickedModeText(code: ServerCode, chosen?: HostingPublishMode): string {
  const picked: HostingPublishMode = pickedDeployTarget(code) === 'node' ? 'full' : 'static';
  const n = code.routes.length;
  const endpoints = n ? `${n} API ${n === 1 ? 'endpoint' : 'endpoints'}, ${listEndpointRoutes([...code.routes])},` : '';
  const hook = code.hook ? `its own server hook, ${code.hook},` : '';
  const forms = code.forms ? 'a form that sends with the built-in form handler,' : '';
  const pages = code.pageModules?.length ? `live page code in ${listEndpointRoutes([...code.pageModules])},` : '';
  const parts = [endpoints, pages, hook, forms].filter(Boolean);
  const has = parts.length < 2 ? (parts[0] ?? '') : `${parts.slice(0, -1).join(' ')} and ${parts[parts.length - 1]}`;
  const what = has ? `your site has ${has.replace(/,$/, '')}` : 'your site has no code of its own that runs on each visit';
  if (chosen) return `${PUBLISH_MODE_LABELS[picked]} is recommended because ${what}.`;
  return `${what[0].toUpperCase()}${what.slice(1)}, so it publishes ${picked === 'full' ? 'with a server' : 'as a static site'}.`;
}

/** Why Static site is unavailable: the live pages and endpoints that need a server. */
export const staticBlockedText = (routes: string[], code?: ServerCode | null): string =>
  code?.pageModules?.length
    ? `Static site isn’t available because ${listEndpointRoutes(routes)} ${routes.length === 1 ? 'needs' : 'need'} a server. Other pages can still be built ahead of time.`
    : `Static site isn’t available: the API ${routes.length === 1 ? 'endpoint' : 'endpoints'} ${listEndpointRoutes(routes)} ${routes.length === 1 ? 'isn’t' : 'aren’t'} set to prerender, so ${routes.length === 1 ? 'it needs' : 'they need'} a server.`;

/**
 * Why a host cannot take a site with a server from here, or null when it can: one of its kinds of target takes one, as the app's
 * adapter for it declares (main/controller.ts, hostingCapabilities). Not until that is known: `problem` is why the
 * hosts could not be read, when they could not.
 */
export function fullSiteUnavailable(
  provider: HostingProviderId,
  connection: HostingConnection | null | undefined,
  problem = ''
): string | null {
  const host = HOSTING_PROVIDER_LABELS[provider];
  if (!connection)
    return problem
      ? `Site with server isn’t available at ${host} now: what it can take couldn’t be read.`
      : `Checking whether ${host} takes a site with a server…`;
  if (!connection.available) return `Site with server isn’t available at ${host}: publishing to ${host} isn’t available in this version.`;
  if (!HOSTING_PROVIDER_KINDS[provider].some((kind) => hostingCan(connection.capabilities, kind, 'full')))
    return `Site with server isn’t available at ${host}: it takes a static site only from SiteOrigin Studio for now.`;
  return null;
}

export type { PublishOutcome };

/**
 * How Publish was pressed: over the deployment the author confirmed replacing (`replaceLive`, #2656), Publish anyway
 * (`force`, #2651), or over the website already in a web server folder, backed up first (`replaceSite`, #2659).
 */
export interface PublishPress {
  replaceLive?: string;
  force?: boolean;
  replaceSite?: true;
  /** A preview, or a preview published live (#3882). */
  intent?: HostingPublishIntent;
}

/** A site chosen that serves a deployment this project did not put there, waiting on the author (#2656). */
export interface PendingTarget {
  target: HostingTarget;
  live: HostingLiveDeployment;
  message: string;
  /** Chosen from a link file in the project (#4561), as this opening: saved only while the way it is for has no target. */
  onlyUnboundIn?: string;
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
   * `ready` is asked once the edits are saved, just before the main process is: null stops it there, and what it
   * answers goes with the request. Its `stopped` says the publish was called off while it was still asking, so it
   * changes nothing for it. `replaceLive`: the deployment live at the site that the author confirmed replacing (#2656).
   * `force`: Publish anyway, sent even when the host already serves the website as it builds (#2651).
   */
  publish(
    opts: {
      published: () => string[] | undefined;
      ready: (stopped: () => boolean) => Promise<Pick<HostingPublishRequest, 'publicUrl'> | null>;
      hostProtected?: boolean;
    } & PublishPress
  ): Promise<void>;
  /** Accept the identity the web server showed (the `trust` outcome, #2659): true once it is kept, to publish again. */
  trustServer(): Promise<boolean>;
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
  /**
   * Restart the web server's Node.js app the last publish went to, and check it again (#3340): for a receipt whose app
   * didn't answer as the release that publish put there. Nothing is built or sent.
   */
  restartApp(): Promise<void>;
  /**
   * Put the target's earlier deployment `deployId` back live in place of what it serves, and check it (#3880):
   * `expectedLive` is what it served as the deployment was chosen. Nothing is built or sent.
   */
  rollback(deployId: string, expectedLive: string | null): Promise<void>;
  /** Put the last outcome away: the author kept the live site as it is. */
  dismiss(): void;
  /** Discard the target's preview with `deployId` (#3882): removed at the host, then no longer kept. */
  discardPreview(deployId: string): Promise<void>;
  /** A preview is being discarded: nothing is published meanwhile. */
  discarding: boolean;
  /** The target of the way the website goes out, when a publish found its host no longer has it (#3073): Publish waits. */
  gone: GoneTarget | null;
  settleGone(report: string, deleted: boolean, bindingId: string): void;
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
  // The publish under way (or just ended) for this project, from this dialog or the toolbar's Publish changes (#2650).
  const run = useStore((s) => (s.hostingRun && s.hostingRun.opening === opening ? s.hostingRun : null));
  const busy = !!run?.busy;
  const [outcome, setOutcome] = useState<ShownOutcome | null>(() => keptOutcome(opening));
  // A host that refused its token in the publish kept for this opening (Publish changes' Open details): shown refused.
  const keptRefused = useRef(keptRefusal(opening));
  // Taken once: a dialog closed any other way opens without it, as before.
  useEffect(() => keepOutcome(undefined, null), []);
  // Targets being chosen: no publish starts meanwhile, which would go to the site being replaced.
  const [choosing, setChoosing] = useState(0);
  // By way of publishing: a token may be refused for a full site's target and not a static site's (Cloudflare's Workers).
  const [refusedBy, setRefusedHosts] = useState<Record<HostingPublishMode, readonly HostingProviderId[]>>(NOT_REFUSED);
  const refused = refusedBy[mode];
  // The publish whose refusal the host's account row says (#3073): its outcome is put away once the host takes the token
  // again, so nothing of the refusal is left.
  const refusalSaid = useRef<{ provider: HostingProviderId; report: string; mode?: HostingPublishMode } | null>(null);
  const setRefused = useCallback((provider: HostingProviderId, is: boolean, only?: HostingPublishMode) => {
    // A web server has no saved token to refuse: a refused password is said, and corrected in its own controls (#2659).
    if (provider === 'web-server') return;
    const said = refusalSaid.current;
    if (!is && said?.provider === provider && (!only || !said.mode || said.mode === only)) {
      refusalSaid.current = null;
      setOutcome((o) => (o?.report === said.report ? null : o));
      forgetHostingOutcome();
    }
    setRefusedHosts((now) => {
      const next = { ...now };
      for (const m of only ? [only] : HOSTING_PUBLISH_MODES)
        next[m] = now[m].includes(provider) === is ? now[m] : is ? [...now[m], provider] : now[m].filter((p) => p !== provider);
      return HOSTING_PUBLISH_MODES.every((m) => next[m] === now[m]) ? now : next;
    });
  }, []);
  // Drawn again once a list says what became of a target a publish found gone (#3073), which hosting-run keeps.
  const [, regone] = useState(0);
  const [pendingTarget, setPendingTarget] = useState<PendingTarget | null>(null);
  const [checking, setChecking] = useState(false);
  // A preview being discarded (#3882).
  const [discarding, setDiscarding] = useState(false);
  // The targets have been read for this opening: until then, what a kept outcome was said of is not checked against them.
  const [targetsRead, setTargetsRead] = useState(false);
  const holds = useRef(0);
  const [held, setHeld] = useState(false);
  const hold = useCallback(() => {
    holds.current++;
    setHeld(true);
    let done!: () => void;
    const change = new Promise<void>((resolve) => (done = resolve));
    targetChanges.add(change);
    return () => {
      if (!targetChanges.delete(change)) return;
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
    const read: Promise<void> = Promise.all([
      api.project.hostingStatus().catch(() => null),
      ...HOSTING_PUBLISH_MODES.map((m) => api.project.hostingBinding(m).catch(() => null))
    ]).then(([status, ...bound]) => {
      // Overtaken by a later read: done once that one is.
      if (n !== reads.current) return latest.current === read ? undefined : latest.current;
      if (live.current !== at) return;
      const listed = status?.ok === true && Array.isArray(status.connections);
      const answers = bound as (HostingBindingResult | null)[];
      // Each way's target stands on its own: one that cannot be read is none, and the other is still shown.
      const readOk = (b: HostingBindingResult | null): b is Extract<HostingBindingResult, { ok: true }> =>
        b?.ok === true && (b.binding === null || typeof b.binding?.id === 'string');
      const ok = answers.every(readOk);
      const said = (r: unknown) =>
        r && typeof (r as { message?: unknown }).message === 'string' ? (r as { message: string }).message : '';
      setConnections(listed ? (status as { connections: HostingConnection[] }).connections : null);
      setBindings(bindingsOf(HOSTING_PUBLISH_MODES.map((m, i) => [m, readOk(answers[i]) ? answers[i].binding : null])));
      setProblem(
        !listed
          ? said(status) || 'The hosts could not be read.'
          : !ok
            ? said(answers.find((b) => !readOk(b))) || 'Where this project publishes to could not be read.'
            : ''
      );
      setTargetsRead(true);
    });
    return (latest.current = read);
  }, []);

  useEffect(() => {
    setConnections(null);
    setBindings(NO_BINDINGS);
    setProblem('');
    setTargetsRead(false);
    const was = keptRefused.current;
    keptRefused.current = null;
    // Only where the host has controls here to replace the token or try again with, for the way it was refused.
    const refusedThen = was && HOST_PANELS[was.provider] ? was : null;
    refusalSaid.current = refusedThen;
    setRefusedHosts(refusedThen ? { ...NOT_REFUSED, [refusedThen.mode ?? mode]: [refusedThen.provider] } : NOT_REFUSED);
    setPendingTarget(null);
    setChecking(false);
    void refresh();
    // A change still under way as the dialog opens holds it too, until what it came to is read.
    let here = true;
    if (targetChanges.size) {
      const pending = [...targetChanges];
      const release = hold();
      void Promise.all(pending)
        .then(() => (here ? refresh() : undefined))
        .finally(release);
    }
    return () => {
      here = false;
      reads.current++;
    };
  }, [opening, refresh, hold]); // eslint-disable-line react-hooks/exhaustive-deps

  // The dialog gone (its error screen, say) or another project opened while its own publish runs: one handed to the
  // main process is called off, one still saving its edits is never asked for. One from the toolbar keeps going.
  useEffect(() => () => releaseDialogRun(), [opening]);

  // What a publish this dialog saw under way came to, whoever started it: shown here in the same render it ends in (so
  // focus can go to it), and the target read again.
  const [seen, setSeen] = useState<string | null>(null);
  const [ended, setEnded] = useState<HostingRunView | null>(null);
  if (run?.busy && seen !== run.id) {
    setSeen(run.id);
    setOutcome(null);
  } else if (seen && (!run || (!run.busy && run.id === seen))) {
    setSeen(null);
    if (run?.outcome) {
      setEnded(run);
      setOutcome(run.outcome);
      // Said in the same render, so the host's controls show it as the outcome is shown (and focus can go to them):
      // only where the host has controls here, and for this way of publishing (the other way's target may take the
      // token: a Pages project, where a Worker did not).
      const said = run.outcome;
      // A target the host no longer has is held by hosting-run, whoever started the publish (#3073).
      if (
        said.kind === 'failed' &&
        said.code === 'auth-rejected' &&
        run.provider &&
        run.provider !== 'web-server' &&
        HOST_PANELS[run.provider]
      ) {
        refusalSaid.current = { provider: run.provider, report: said.report, ...(said.mode ? { mode: said.mode } : {}) };
        setRefused(run.provider, true, said.mode);
      }
    }
  }
  useEffect(() => {
    const said = ended?.outcome;
    if (!said) return;
    // The receipt kept with the target, or a target that changed meanwhile, read again: what the next publish goes to.
    // A preview (#3882) is kept with the target too.
    if (said.kind === 'live' || said.kind === 'preview' || (said.kind === 'failed' && said.code === 'not-bound')) void refresh();
  }, [ended, refresh]);

  const setTarget = useCallback(
    async (target: HostingTarget | null, options?: HostingSetBindingOptions): Promise<HostingBindingResult> => {
      const at = live.current;
      setChoosing((n) => n + 1);
      // Held as any change of the target is: a dialog opened again meanwhile reads the target once it lands.
      const release = hold();
      try {
        const r = options ? await api.project.hostingSetBinding(target, options) : await api.project.hostingSetBinding(target);
        if (live.current !== at) return r;
        // A site serving what this project did not put there waits on the author, named with what it serves (#2656).
        if (!r.ok && r.code === 'live-elsewhere' && target)
          setPendingTarget({
            target,
            live: r.live,
            message: r.message,
            ...(options?.onlyUnboundIn ? { onlyUnboundIn: options.onlyUnboundIn } : {})
          });
        else setPendingTarget(null);
        if (r.ok) {
          // Only the way it was chosen for changes: none (null) is none for either.
          setBindings((now) =>
            target ? { ...now, [target.mode]: r.binding && r.binding.mode === target.mode ? r.binding : null } : NO_BINDINGS
          );
          // What the last publish this way came to was said of the target as it was, and so was a refusal there: a new
          // target is tried afresh (its host's controls say again when they know it will be refused). A publish the other
          // way is still that way's to say.
          setOutcome((o) => (o?.mode && target && o.mode !== target.mode ? o : null));
          forgetHostingOutcome();
          if (target) setRefused(target.provider, false, target.mode);
          // Chosen again, a target a publish found gone (re-created under the same name, say) is published to (#3073).
          if (r.binding && releaseHeldGone(r.binding.id)) regone((n) => n + 1);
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
        const r = await setTarget(pending.target, {
          replaceLive: pending.live.deployId,
          ...(pending.onlyUnboundIn ? { onlyUnboundIn: pending.onlyUnboundIn } : {})
        });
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
  // Only while it is the target of the way the website goes out: another chosen since is published to.
  const goneHeld = heldGone(binding?.id);
  const gone = goneHeld && goneHeld.mode === mode && HOST_PANELS[goneHeld.provider] ? goneHeld : null;
  const publishable = !choosing && targetPublishable(binding, bound, mode, refused) && !gone;
  /**
   * What a list of the host's sites read since a publish stopped at `report`'s target found: still there, and Publish
   * goes to it again; or deleted, said on the target card where another is chosen, in place of the stop's own message,
   * which could only say it was gone or out of reach.
   */
  const settleGone = useCallback((report: string, deleted: boolean, bindingId: string) => {
    if (!settleHeldGone(report, deleted, bindingId)) return;
    regone((n) => n + 1);
    if (!deleted) return;
    setOutcome((o) => (o?.report === report ? null : o));
    forgetHostingOutcome();
  }, []);

  const publish = useCallback(
    async ({ published, ready, replaceLive, force, replaceSite, hostProtected, intent }: Parameters<HostingState['publish']>[0]) => {
      const at = live.current;
      // Only this project's publish holds it: one still being checked for a project closed since is let go as this starts.
      if (busy || holds.current || !at || !binding || !publishable || discarding) return;
      // Named with the account it publishes with (#2653): “Publishing to client-site on Cloudflare (Client Co)”.
      const accountName = targetAccountName(bound, binding);
      await startHostingRun({
        source: 'dialog',
        opening: at,
        mode,
        host: hostWithAccount(binding.provider, accountName),
        target: async () => ({ ...binding, ...(accountName ? { accountName } : {}) }),
        ready: async (stopped) => (await ready(stopped)) ?? false,
        published,
        ...(replaceLive ? { replaceLive } : {}),
        ...(force ? { force: true } : {}),
        ...(replaceSite ? { replaceSite } : {}),
        ...(hostProtected ? { hostProtected: true } : {}),
        ...(intent ? { intent } : {}),
        alive: () => mounted.current && live.current === at
      });
    },
    [binding, bound, mode, publishable, busy, discarding]
  );

  // Restart app and check again (#3340): a run of its own in the publish's place, named and called off as a publish is.
  const restartApp = useCallback(async () => {
    const at = live.current;
    if (busy || holds.current || !at || !binding || !publishable || binding.provider !== 'web-server' || binding.kind !== 'app') return;
    const accountName = targetAccountName(bound, binding);
    // The first publish's steps, and the forms to send a test inquiry from, held back while the app hadn't restarted,
    // show once it has.
    // Through a server identity trusted on the way, too.
    const first =
      outcome?.kind === 'live' && outcome.bindingId === binding.id && outcome.firstPublish
        ? { formTests: outcome.formTests, formPage: outcome.formPage }
        : outcome?.kind === 'trust' && outcome.bindingId === binding.id
          ? outcome.restart?.firstPublish
          : undefined;
    await startHostingRun({
      source: 'dialog',
      opening: at,
      mode,
      host: hostWithAccount(binding.provider, accountName),
      target: async () => ({ ...binding, ...(accountName ? { accountName } : {}) }),
      ready: async () => true,
      published: () => undefined,
      restart: true,
      ...(first ? { firstPublish: first } : {}),
      alive: () => mounted.current && live.current === at
    });
  }, [binding, bound, mode, publishable, busy, outcome]);

  // Roll back to an earlier deployment (#3880): a run of its own in the publish's place, named and called off as a
  // publish is until the host is asked. Nothing of the project is built or sent.
  const rollback = useCallback(
    async (deployId: string, expectedLive: string | null) => {
      const at = live.current;
      if (busy || holds.current || !at || !binding || binding.server) return;
      const accountName = targetAccountName(bound, binding);
      await startHostingRun({
        source: 'dialog',
        opening: at,
        mode: binding.mode,
        host: hostWithAccount(binding.provider, accountName),
        target: async () => ({ ...binding, ...(accountName ? { accountName } : {}) }),
        ready: async () => true,
        published: () => undefined,
        rollback: { deployId, expectedLive },
        alive: () => mounted.current && live.current === at
      });
    },
    [binding, bound, busy]
  );

  const keep = () => keepOutcome(opening, outcome?.kind === 'live' ? outcome : null);

  // Check what's live (#2656): after an upload whose outcome was unknown, what the site serves now, recorded as the
  // last publish when it is that publish.
  // Only for the target the outcome was for: a target chosen since, or another project, takes its answer nowhere. One
  // that could not be checked keeps Check what's live, to try again.
  const checkLive = useCallback(async () => {
    const at = live.current;
    const id = binding?.id;
    const asked = mode;
    if (!at || !id || hostingRunBusy() || checking) return;
    const current = () => live.current === at && boundId.current === id;
    setChecking(true);
    try {
      const r = await api.project.hostingCheckLive(id);
      if (!current()) return;
      if (r.ok) {
        setOutcome({
          kind: 'checked',
          status: r.status,
          message: r.message,
          live: r.live,
          bindingId: id,
          mode: asked,
          report: nextReport()
        });
        // Kept only under the way it was chosen for (#2530).
        if (r.status === 'recorded') setBindings((now) => ({ ...now, [r.binding.mode]: r.binding }));
      } else
        setOutcome({
          kind: 'failed',
          code: 'outcome-unknown',
          message: r.message,
          warnings: [],
          bindingId: id,
          mode: asked,
          report: nextReport()
        });
      void refresh();
    } catch (e) {
      if (current())
        setOutcome({
          kind: 'failed',
          code: 'outcome-unknown',
          message: 'What the site serves could not be checked. Try again.',
          warnings: [],
          details: (e as Error).message,
          bindingId: id,
          mode: asked,
          report: nextReport()
        });
    } finally {
      if (live.current === at) setChecking(false);
    }
  }, [binding, checking, mode, refresh]);

  // What a publish said of one target never stays to act on another (#2656): Replace live site and Check what's live
  // are for the target they were said of.
  const boundId = useRef(binding?.id);
  boundId.current = binding?.id;
  // Once the targets are read: an outcome kept from the toolbar's Publish changes (Open details) is still for its target.
  useEffect(() => {
    if (!targetsRead) return;
    setOutcome((o) =>
      o &&
      (o.kind === 'replace' ||
        o.kind === 'checked' ||
        o.kind === 'trust' ||
        o.kind === 'existing-site' ||
        (o.kind === 'failed' && o.code === 'outcome-unknown')) &&
      o.bindingId &&
      o.bindingId !== binding?.id
        ? null
        : o
    );
  }, [binding?.id, targetsRead]);

  // Discard preview (#3882): only the preview the card showed, for the target it showed it on. The target is read again
  // whatever came of it, as it may have been discarded meanwhile.
  const discardPreview = useCallback(
    async (deployId: string) => {
      const at = live.current;
      const id = binding?.id;
      if (!at || !id || busy || hostingRunBusy() || discarding) return;
      setDiscarding(true);
      const release = hold();
      try {
        const r = await api.project.hostingDiscardPreview({ bindingId: id, deployId });
        if (live.current !== at) return;
        if (r.ok) {
          if (r.binding?.mode === 'static' && r.binding.id === id) setBindings((now) => ({ ...now, static: r.binding }));
          // What was said of it goes with it: its result, and a question about publishing it live.
          setOutcome((o) =>
            o?.kind === 'preview' || (o?.kind === 'replace' && o.intent?.kind === 'promote' && o.intent.deployId === deployId) ? null : o
          );
          forgetHostingOutcome();
        } else setOutcome({ kind: 'failed', code: r.code, message: r.message, warnings: [], bindingId: id, mode, report: nextReport() });
        void refresh();
      } catch (e) {
        if (live.current === at)
          setOutcome({
            kind: 'failed',
            code: 'failed',
            message: 'The preview could not be discarded. Try again.',
            warnings: [],
            details: (e as Error).message,
            bindingId: id,
            mode,
            report: nextReport()
          });
      } finally {
        release();
        if (live.current === at) setDiscarding(false);
      }
    },
    [binding?.id, busy, discarding, hold, mode, refresh]
  );

  // Each Trust this server and publish, by number: one the author called off (Don't publish, another outcome) publishes nothing.
  const trustAttempt = useRef(0);
  const dismiss = useCallback(() => {
    trustAttempt.current++;
    setOutcome(null);
    forgetHostingOutcome();
  }, []);
  // A web server's target saved to sign in another way keeps its ID (#3294): what a publish said over the way before (an
  // identity to accept, the website it found to replace, a refused sign-in) is not said of the way it signs in now.
  const connection = binding?.server ? `${binding.server.protocol}:${binding.server.port}:${binding.server.auth}` : '';
  const lastConnection = useRef({ id: binding?.id, connection });
  useEffect(() => {
    const was = lastConnection.current;
    lastConnection.current = { id: binding?.id, connection };
    const id = binding?.id;
    if (!id || was.id !== id || was.connection === connection) return;
    const said = (o: PublishOutcome | null | undefined) => !!o && o.kind !== 'live' && o.kind !== 'cancelled' && o.bindingId === id;
    trustAttempt.current++;
    setOutcome((o) => (said(o) ? null : o));
    if (said(getState().hostingRun?.outcome)) forgetHostingOutcome();
  }, [binding?.id, connection]);

  // Accept the identity the web server showed, for the target it was shown for (#2659): what stops it is said.
  const trustServer = useCallback(async (): Promise<boolean> => {
    const at = live.current;
    const o = outcome;
    if (!at || !o || o.kind !== 'trust' || o.bindingId !== binding?.id) return false;
    const attempt = ++trustAttempt.current;
    const release = hold();
    try {
      const r = await api.project.hostingTrustServer(o.bindingId, o.identity.fingerprint);
      if (live.current !== at || attempt !== trustAttempt.current || !mounted.current) return false;
      if (!r.ok) {
        setOutcome({
          kind: 'failed',
          code: r.code,
          message: r.message,
          warnings: [],
          bindingId: o.bindingId,
          mode: o.mode,
          report: nextReport()
        });
        return false;
      }
      setOutcome(null);
      forgetHostingOutcome();
      await refresh();
      // Still this attempt, for the same target, once the target is read again; and not an app whose server is now
      // another, which waits for the author's word that it is set up there (#3343): its card asks for it.
      return (
        live.current === at &&
        attempt === trustAttempt.current &&
        mounted.current &&
        boundId.current === o.bindingId &&
        !webServerAppAwaitsSetup(r.binding)
      );
    } catch {
      if (live.current === at) setProblem('The server could not be trusted. Try again.');
      return false;
    } finally {
      release();
    }
  }, [binding?.id, hold, outcome, refresh]);

  return {
    connections,
    binding,
    bindings,
    publishable,
    problem,
    busy,
    host: run?.host ?? '',
    progress: run?.progress ?? null,
    stopping: !!run?.stopping,
    finalizing: !!run?.finalizing,
    outcome,
    publish,
    cancel: cancelHostingRun,
    keep,
    refresh,
    setTarget,
    held,
    hold,
    refused,
    setRefused,
    pendingTarget,
    confirmTarget,
    checking,
    checkLive,
    restartApp,
    rollback,
    dismiss,
    trustServer,
    gone,
    settleGone,
    discardPreview,
    discarding
  };
}

/** Where the files a publish to a web server replaced were backed up (#2659), with a way to show them. */
function BackupLine({ backup }: { backup: WebServerBackup }) {
  return (
    <span className="export-note-line" data-testid="publish-backup">
      <Info aria-hidden />
      <span>
        {backup.files === 1 ? 'The file it replaced was' : `The ${backup.files} files it replaced were`} backed up first, to {backup.path}.{' '}
        <button type="button" className="link-btn" onClick={() => void api.projects.reveal(backup.path)}>
          Show backup
        </button>
      </span>
    </span>
  );
}

/** When a publish went live, for a line: "today at 10:42", or "on 14 Sept 2026 at 10:42". */
function publishedOn(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? `today at ${time}`
    : `on ${d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })} at ${time}`;
}

/** Open what a site serves now, at its address, to see it before replacing it (#2656). */
function OpenLive({ url, describedBy }: { url: string; describedBy: string }) {
  return (
    <button data-external-link type="button" className="btn" aria-describedby={describedBy} onClick={() => void api.app.openExternal(url)}>
      <ExternalLink size={13} aria-hidden /> Open live site
    </button>
  );
}

/**
 * What a publish that went to the host is titled (#2815): live, unless its check at the host didn't pass, when it is only
 * said to have gone there, with what the check found under it.
 */
/** Restart a web server's Node.js app and check it again (#3340), as a receipt whose app hadn't restarted offers it. */
function RestartAppButton({
  describedBy,
  disabled,
  primary = true,
  onRestart
}: {
  describedBy: string;
  disabled: boolean;
  /** The card's one accent, unless edits wait to be published, which restarts it too. */ primary?: boolean;
  onRestart: () => Promise<void>;
}) {
  return (
    <button
      type="button"
      className={`btn${primary ? ' btn-primary' : ''}`}
      data-testid="publish-restart-app"
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      onClick={() => !disabled && void onRestart()}
    >
      Restart app and check again
    </button>
  );
}

/** What a preview published says (#3882). */
export const previewTitle = (host: string) => `Preview published on ${host}. The live site is unchanged.`;

export const liveTitle = (live: { host: string; unverified?: string; rolledBack?: true }) =>
  live.rolledBack
    ? live.unverified
      ? `Rolled back on ${live.host}, but a check found a problem.`
      : `Rolled back on ${live.host}: it serves the earlier deployment again.`
    : live.unverified
      ? `Published to ${live.host}, but a check found a problem.`
      : `Your website is live on ${live.host}.`;

/** The address a publish went live at, with the two things to do with it: open it, and copy it. */
export function LiveReceipt({
  receipt,
  title,
  line,
  primary = !!title,
  children
}: {
  receipt: HostingReceipt;
  /** With none, the address alone, under the target that already names it. */ title?: string;
  line?: string;
  /** Open live site is the one accent: not when the check failed, or when later edits wait to be published. */ primary?: boolean;
  /** What the title needs said with it, before the address: what the check at the host found. */ children?: ReactNode;
}) {
  const urlId = useId();
  const [copied, copy] = useCopyAddress();
  return (
    <div className={`publish-receipt${title ? '' : ' is-quiet'}`} data-testid="publish-receipt">
      {title && <strong className="publish-receipt-title">{title}</strong>}
      {children}
      <span className="publish-receipt-url" id={urlId} data-testid="publish-receipt-url">
        <bdi dir="ltr">{receipt.url}</bdi>
      </span>
      {line && <span className="publish-receipt-line">{line}</span>}
      <span className="publish-receipt-actions">
        {/* The one primary action of a fresh receipt; under the target, Publish is. A finished publish hands focus here,
            so a key still held from Publish never opens the browser. */}
        <button
          data-external-link
          type="button"
          className={`btn${primary ? ' btn-primary' : ''}`}
          aria-describedby={urlId}
          onClick={() => void api.app.openExternal(receipt.url)}
          {...ignoreHeldKey}
        >
          <ExternalLink size={13} aria-hidden /> Open live site
        </button>
        <button type="button" className="btn" aria-describedby={urlId} onClick={() => copy(receipt.url)} {...ignoreHeldKey}>
          <Copy size={13} aria-hidden /> Copy address
        </button>
        <CopiedAddress copied={copied} />
      </span>
    </div>
  );
}

/**
 * A preview the host made that the project couldn't keep: the card below doesn't offer it, so this is the one chance to
 * keep its address. It is shown as a receipt's address is, to select, and copied as one is, a refusal said in view.
 */
function UnkeptPreview({ url, id }: { url: string; id: string }) {
  const [copied, copy] = useCopyAddress();
  return (
    <>
      <span className="export-note-line warn" data-testid="publish-preview-unsaved">
        <TriangleAlert aria-hidden />
        <span id={id}>The project couldn’t keep this preview, so it can’t be published live from here. Publish a new preview.</span>
      </span>
      <span className="publish-receipt-url" id={`${id}-url`} data-testid="publish-preview-unsaved-url">
        <bdi dir="ltr">{url}</bdi>
      </span>
      <span className="publish-receipt-actions">
        <button
          data-external-link
          type="button"
          className="btn"
          aria-describedby={`${id}-url ${id}`}
          onClick={() => void api.app.openExternal(url)}
          {...ignoreHeldKey}
        >
          <ExternalLink size={13} aria-hidden /> Open preview
        </button>
        <button type="button" className="btn" aria-describedby={`${id}-url ${id}`} onClick={() => copy(url)}>
          <Copy size={13} aria-hidden /> Copy address
        </button>
        <CopiedAddress copied={copied} />
      </span>
    </>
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
        <ExportNoteLine
          key={i}
          note={note}
          project={project}
          forms={forms}
          trees={trees}
          disabled={disabled}
          by="publish"
          onLeave={onLeave}
        />
      ))}
    </div>
  );
}

/**
 * What to do after a website's first publish, under its receipt, whose buttons open the site and copy its address
 * (#3526): each step a short label with the one button that does it, and at most a line of why.
 */
function FirstPublishSteps({
  url,
  host,
  formPage,
  unverified,
  disabled,
  revealDomain,
  domainsHere
}: {
  /** The address the website went live at, which the QR code opens. */ url: string;
  /** The host by name alone, without the account. */ host: string;
  /** The page of a form that can send there, to test it from (#2657). */ formPage: HostingFormPage | null;
  /** Its check at the host failed: a test waits for the site to answer. */ unverified: boolean;
  disabled: boolean;
  /** Opens Use your own domain, below, at its field: null when it offers none to add (a web server's, #3287). */ revealDomain:
    (() => void) | null;
  /** Domains are added and checked there, rather than in the host's own settings. */ domainsHere: boolean;
}) {
  const titleId = useId();
  const qrId = useId();
  const [qr, setQr] = useState(false);
  // The goal Get started follows (#5878): its form's page is the one to test from (never the other kind of form in its
  // place), and the owner's word that it arrived is kept there, for the destination that page's form sends to. A list
  // put away, or none, leaves the form the publish chose.
  const record = useStore((s) => s.firstSteps);
  const state = useStore((s) => s.snapshot?.state);
  const provider = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.provider);
  const hostUrl = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.url);
  const checkFailed = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.checkFailed);
  const exported = useStore((s) => s.snapshot?.exportedForms);
  const clock = useScheduleTick();
  const route = useMemo(
    () =>
      record && state && !record.visitor?.dismissed
        ? routeFor(state, record.visitor, record.outcome, provider ? { provider, url: hostUrl, checkFailed } : null, exported)
        : null,
    [record, state, provider, hostUrl, checkFailed, exported, clock]
  );
  const goal = route?.goal ?? null;
  const goalPage =
    route && goal && state && visitorConfirmable(route.stage)
      ? visitorLivePage(goal, route.places, url, state.site, record?.visitor)
      : null;
  const page = goal ? goalPage : formPage;
  const confirmable = !!goalPage && !!route && visitorConfirmable(route.stage);
  const tested = !!goalPage && Object.hasOwn(record?.visitor?.confirmed ?? {}, goalPage.print);
  const formRef = useRef<HTMLLIElement>(null);
  const confirm = () => {
    if (!goalPage) return;
    const opening = getState().snapshot?.workspaceKey;
    const done = confirmVisitorAction(opening, goalPage.print);
    if (!done) return;
    // The button goes with the test it confirmed: focus stays on the step.
    requestAnimationFrame(() => formRef.current?.focus({ preventScroll: true }));
    toast('Recorded. A change of where it sends will ask for a fresh test.', 'info', {
      label: 'Undo',
      opening,
      run: done.undo
    });
  };
  const test = page?.form === 'signup' ? 'Sign up and check that it reaches you.' : 'Send one and check that it reaches you.';
  return (
    <div className="publish-next" data-testid="publish-next">
      <strong id={titleId}>Next steps</strong>
      <ul aria-labelledby={titleId}>
        <li data-testid="publish-next-phone">
          <span className="publish-next-row">
            <strong>Check it on your phone</strong>
            <button type="button" className="btn btn-sm" aria-expanded={qr} aria-controls={qrId} onClick={() => setQr((on) => !on)}>
              <QrCodeIcon size={13} aria-hidden /> {qr ? 'Hide QR code' : 'Show QR code'}
            </button>
          </span>
          <span className="publish-next-hint">Scan it to open the live site.</span>
          <span id={qrId} className="publish-next-qr" hidden={!qr}>
            {qr && <QrCode text={url} label={`QR code for ${url}`} testId="publish-next-qr" />}
          </span>
        </li>
        {/* The goal's form can't send from every place yet: said, rather than a test of the other kind of form (#5878). */}
        {goal && route?.stage === 'setup' && (
          <li data-testid="publish-next-setup">
            <span className="publish-next-row">
              <strong>Connect your {VISITOR_WORDS[goal].form}</strong>
            </span>
            <span className="publish-next-hint">
              It can’t send from every place it appears yet. Get started, above your pages, lists each one.
            </span>
          </li>
        )}
        {/* Only a form that can send there: one with no service yet, or Netlify's elsewhere, reaches no one (#2657). */}
        {page && (
          <li data-testid="publish-next-form" ref={formRef} tabIndex={-1}>
            <span className="publish-next-row">
              <strong>{page.form === 'signup' ? 'Test your signup form' : 'Test your contact form'}</strong>
              <button data-external-link type="button" className="btn btn-sm" onClick={() => void api.app.openExternal(page.url)}>
                <ExternalLink size={13} aria-hidden /> <span className="label">Open the {page.title} page</span>
              </button>
            </span>
            <span className="publish-next-hint">
              {unverified ? `Once the live site answers, ${test[0].toLowerCase()}${test.slice(1)}` : test}
            </span>
            {/* The owner's word, never a send of the editor's: kept in Get started, against where it sends now (#5878). */}
            {confirmable &&
              (tested ? (
                <span className="publish-next-hint" data-testid="publish-next-confirmed">
                  Recorded: it arrived. A change of where it sends will ask for a fresh test.
                </span>
              ) : (
                <span className="publish-next-row">
                  <button type="button" className="btn btn-sm" disabled={disabled} onClick={confirm} data-testid="publish-next-arrived">
                    {VISITOR_WORDS[page.form].arrived}
                  </button>
                </span>
              ))}
          </li>
        )}
        {revealDomain && (
          <li data-testid="publish-next-domain">
            <span className="publish-next-row">
              <strong>Connect your own domain</strong>
              <button type="button" className="btn btn-sm" disabled={disabled} onClick={revealDomain}>
                Add a domain
              </button>
            </span>
            <span className="publish-next-hint">
              So people find you at yourname.com, not {host}’s address.{' '}
              {domainsHere
                ? 'If your domain shows another website now, add it here too. You’ll see what it needs, and when it works.'
                : `If your domain shows another website now, ${host}’s domain settings say how to move it.`}
            </span>
          </li>
        )}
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
  /** The live routes a static build would stop at (main/project/endpoints.ts): Static site is unavailable while there are any. */
  staticRoutes: string[];
  /** Developer mode is on: the choice shows, the way SiteOrigin Studio picks marked on it (#2798). Otherwise it is only said. */
  developer: boolean;
  /** The site's own server code, once a scan could look everywhere: what the pick, and the line saying why, are made from. */
  code: ServerCode | null;
  /** The way the site publishes now that Deployment doesn't say yet (an undo of it, Content mode): Publish waits for it. */
  pending: HostingPublishMode | null;
  /** Bring Deployment into line with `pending`, while it can be changed here. */
  onFollow: (() => void) | null;
  /** The way the site was set to publish before this dialog followed the pick to `mode`, said with where Publish goes now. */
  flipped: HostingPublishMode | null;
}

/**
 * The Publish to web tab. `unavailable` while a shared readiness note stops the website being built, `describedBy`
 * naming those notes for the Publish button; `locked` while any job runs.
 */
/**
 * What a Password protected site needs before it is published to a host that checks the password (#2620): the author's
 * word that the host's own protection is on.
 */
export interface HostPasswordConfirmation {
  provider: PasswordHost;
  confirmed: boolean;
  onConfirm(confirmed: boolean): void;
}

export function PublishPanel({
  hosting,
  env,
  envDisabled,
  domains,
  choice,
  unavailable,
  describedBy,
  locked,
  hostPassword,
  onPublish,
  publishRef,
  outcomeRef,
  git,
  gitBusy,
  afterTarget,
  address,
  urlSet,
  changeAddress,
  changeAddressTaken
}: {
  /** The target's address as its host gave it (PublicAddress's live read), or null while unknown: never guessed. */ address?:
    string | null;
  /** The Public URL the publish whose receipt shows just set, said with that receipt. */ urlSet?: string | null;
  /** What the dialog says under the target card once there is one to publish to (#2866): the address question and the checks. */ afterTarget?: ReactNode;
  /** Asked from the address question to change the web server folder's Website address (#4728): goes up each time. */ changeAddress?: number;
  /** The web server's controls opened on it. */ changeAddressTaken?: () => void;
  hostPassword?: HostPasswordConfirmation | null;
  hosting: HostingState;
  env: HostingEnvState;
  envDisabled: boolean;
  /** The author's own domain on the target (#2645). */ domains: PublishDomainsProps;
  choice: PublishModeChoice;
  unavailable: boolean;
  describedBy: string[];
  locked: boolean;
  onPublish: (press?: PublishPress) => void;
  publishRef: Ref<HTMLButtonElement>;
  outcomeRef: Ref<HTMLDivElement>;
  /** Publishing to a Git repository (#2289): a destination beside the hosts, drawn for whether it is chosen and on show. */ git?: (
    shown: boolean,
    onConnected: (connected: boolean) => void
  ) => ReactNode;
  /** It is at work: it stays shown. */ gitBusy?: boolean;
}) {
  const { connections, binding, problem } = hosting;
  const { mode } = choice;
  // A publish that went live is said while its way of publishing is chosen, and the target it went to still is: the
  // other way's target, or one chosen in its place, is another site.
  const outcome =
    (hosting.outcome?.kind === 'live' || hosting.outcome?.kind === 'preview') &&
    (hosting.outcome.mode !== mode || hosting.outcome.bindingId !== binding?.id)
      ? null
      : hosting.outcome;
  // The other way of publishing's target, when this way has none yet: named, so the author knows it is kept.
  const otherMode: HostingPublishMode = mode === 'full' ? 'static' : 'full';
  const other = binding ? null : hosting.bindings[otherMode];
  const handedOver = handoverPublication(useStore((s) => s.snapshot?.state.handover))?.provider;
  // Whether the project is known to publish somewhere already, whichever way the website goes out: it opens there.
  const publishesTo = !!binding || !!other || !!handedOver;
  // The destination chosen the last time Publish was open, while the project had nowhere to publish yet (#6835). This
  // panel is keyed by the project's opening, so what is read here is this project's for as long as the panel is shown.
  const [openedWith] = useState(() => {
    const { snapshot, publishChoice } = getState();
    const key = snapshot?.workspaceKey;
    return { key, destination: key && !publishesTo && publishChoice?.workspaceKey === key ? publishChoice.destination : null };
  });
  // Still only what was remembered: nothing here has been used since, so where the project publishes comes before it.
  const restored = useRef(!!openedWith.destination);
  const [chosen, setChosen] = useState<HostingProviderId | null>(openedWith.destination === 'git' ? null : openedWith.destination);
  // A Git repository chosen as the destination in place of a host.
  const [gitChosen, setGitChosen] = useState(openedWith.destination === 'git');
  // Whether a repository is connected, once the Git destination has read it: a project that publishes there (and to no
  // host) opens on it, once, until another destination is chosen.
  const [gitConnected, setGitConnected] = useState<boolean | undefined>(undefined);
  const gitDefaulted = useRef(false);
  useEffect(() => {
    if (gitDefaulted.current || gitConnected === undefined || !connections) return;
    gitDefaulted.current = true;
    if (gitConnected && !binding && (!chosen || restored.current)) {
      setChosen(null);
      setGitChosen(true);
    }
  }, [gitConnected, connections, binding, chosen]);
  // A target the project turns out to have comes before the destination remembered; with one only for the other way, a
  // connected repository still does too, whichever of them is read first.
  useEffect(() => {
    if (!publishesTo || !restored.current) return;
    restored.current = false;
    setChosen(null);
    setGitChosen(!binding && !!gitConnected);
  }, [publishesTo, binding, gitConnected]);
  useEffect(() => {
    if (!openedWith.key) return;
    const destination = publishesTo || gitConnected ? null : gitChosen ? 'git' : chosen;
    setState({ publishChoice: destination ? { workspaceKey: openedWith.key, destination } : null });
  }, [openedWith, publishesTo, gitConnected, gitChosen, chosen]);
  const [working, setWorking] = useState(false);
  // Each time the author asks to try the website in a subfolder of the web server folder first (#2659).
  const [subfolder, setSubfolder] = useState(0);
  const targetId = useId();
  const connection = (p: HostingProviderId) => connections?.find((c) => c.provider === p) ?? null;
  // A full site goes only to a host that takes one: one that can't is never shown for it, unless the target is there.
  const hostOff = (p: HostingProviderId) =>
    mode === 'full' &&
    binding?.provider !== p &&
    !!connections &&
    !!fullSiteUnavailable(
      p,
      connections.find((c) => c.provider === p)
    );
  // A host connected with a token first: the author's own web server needs none, so it is always ready, and is shown
  // first only once it is chosen (#2659), or when the handover note names it (#2655).
  const wanted: HostingProviderId =
    chosen ??
    binding?.provider ??
    other?.provider ??
    handedOver ??
    connections?.find((c) => c.connected && c.provider !== 'web-server')?.provider ??
    HOSTING_PROVIDERS[0];
  const shown: HostingProviderId = hostOff(wanted) ? (HOSTING_PROVIDERS.find((p) => !hostOff(p)) ?? wanted) : wanted;
  const bound = binding ? connection(binding.provider) : null;
  // The account the target publishes with, while it is connected (#2653): “client-site on Cloudflare (Client Co)”.
  const boundAccount = binding ? connectedAccount(bound, binding.connectionId) : undefined;
  const targetAccount = binding ? targetAccountName(bound, binding) : undefined;
  const label = binding ? hostWithAccount(binding.provider, targetAccount) : '';
  const live = outcome?.kind === 'live' ? outcome : null;
  // The publish's app didn't answer as the release it put there (#3340): not live yet, so nothing says it is.
  const restartPending = !!live && appRestartPending(live.receipt);
  // Use your own domain, below, opened at its field from a first publish's next steps while it offers one to add (#3526).
  const [revealDomain, setRevealDomain] = useState<(() => void) | null>(null);
  const onRevealDomain = useCallback((reveal: (() => void) | null) => setRevealDomain(() => reveal), []);
  // While a first publish's receipt offers the domain step, it is the one way to a domain: Use your own domain, below,
  // waits until the step opens it, so the receipt and the card never offer the same thing twice.
  const [domainAsked, setDomainAsked] = useState(false);
  const domainStep = !!live?.firstPublish && !restartPending && !!revealDomain;
  const askDomain = useMemo(
    () =>
      revealDomain &&
      (() => {
        setDomainAsked(true);
        requestAnimationFrame(() => revealDomain());
      }),
    [revealDomain]
  );
  const hostTarget = useStore((s) => s.snapshot?.publishStatus?.hostTarget);
  // Scheduled entries whose time has come and the last publish can't have carried (#5504), said beside Publish.
  // As the destination shown knows them: the host's, or Git's; and again once another scheduled entry's time comes.
  const dueVia = gitChosen ? 'git' : 'host';
  const scheduleClock = useScheduleTick();
  const dueNotice = useStore((s) =>
    s.snapshot ? dueEntriesNotice(dueEntries(s.snapshot.state, s.snapshot.publishStatus, Date.now(), dueVia)) : null
  );
  // Password protected makes no preview (#3882).
  const project = useStore((s) => s.snapshot?.state);
  const siteSettings = project?.site;
  // A Pages project's website with password protected pages (#5516): no preview is made of it.
  const pagesProtected = useStore((s) => !!s.snapshot && pagesRouteGated(s.snapshot.state, binding?.kind));
  // Publish steps aside while it publishes (the card shows how far it is): focus it held goes to Cancel publish.
  useLayoutEffect(() => {
    if (hosting.busy && document.activeElement === document.body) document.querySelector<HTMLElement>('.modal .export-cancel')?.focus();
  }, [hosting.busy]);
  const tone = !outcome
    ? ''
    : outcome.kind === 'preview'
      ? 'shared'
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
            : outcome.kind === 'replace' ||
                outcome.kind === 'trust' ||
                outcome.kind === 'existing-site' ||
                outcome.code === 'outcome-unknown'
              ? 'site'
              : 'danger';
  const { pendingTarget } = hosting;
  const Panel = HOST_PANELS[shown];
  const shownConnection = connection(shown);
  // Static site: unavailable while a route of the site's own needs a server. Full site: only at a host that takes one,
  // the host shown below (a target already chosen at another still says for itself whether it can be published to).
  const staticBlocked = choice.staticRoutes.length > 0;
  // Why Static site is unavailable is said when the author tries to choose it, not as a standing line.
  const [staticTried, setStaticTried] = useState(false);
  useEffect(() => setStaticTried(false), [mode]);
  // Once the author fixes a route, a later, unrelated route shouldn't open the explanation again.
  useEffect(() => {
    if (!staticBlocked) setStaticTried(false);
  }, [staticBlocked]);
  // Full site is unavailable only when no destination takes one: choosing it moves the hosts shown to one that does.
  // A Git repository takes either: the host builds it.
  const fullOff =
    !gitChosen && HOSTING_PROVIDERS.every((p) => !!fullSiteUnavailable(p, connection(p), connections ? '' : problem))
      ? fullSiteUnavailable(shown, shownConnection, connections ? '' : problem)
      : null;
  // The host asked for (or the target's) can't take a full site, so another is shown: said under Site type.
  const movedFrom = !gitChosen && wanted !== shown && (!!chosen || !!binding || !!other) ? wanted : null;
  // A target of the right kind is chosen with a host's own controls, for the way the website goes out; a host without
  // them yet here can't be (#2499–#2501). Cloudflare's choose a Pages project or a Worker (#2530), Netlify's and
  // Vercel's a site that takes either way (#2526).
  const pickable = (p: HostingProviderId) => !!HOST_PANELS[p] && !!HOST_PANEL_MODES[p]?.includes(mode);
  // Each way of publishing in a sentence: “a static site”, “the site with a server”.
  const modeSite = (m: HostingPublishMode) => (m === 'full' ? 'site with a server' : 'static site');
  // The kind of target this host keeps a site of this way in: Cloudflare's Worker for a full site, its Pages project for a static one.
  const kindFor = (p: HostingProviderId, m: HostingPublishMode) =>
    hostingKindNoun(HOSTING_PROVIDER_KINDS[p].find((k) => HOSTING_KIND_MODES[k].includes(m)) ?? HOSTING_PROVIDER_KINDS[p][0]);
  // Where the site at this target stands, as the toolbar says it (#2649): only while it is the one Publish changes goes to.
  const siteNow =
    hostTarget && binding && hostTarget.bindingId === binding.id
      ? hostTarget.state === 'live' && hostTarget.checkFailed
        ? 'check-failed'
        : hostTarget.state
      : null;
  // Whether the website has changed since the preview the target keeps was built (#6977): only ever of that very one.
  const previewSince =
    hostTarget?.bindingId === binding?.id && hostTarget?.preview && hostTarget.preview.deployId === binding?.preview?.deployId
      ? hostTarget.preview.state
      : undefined;
  // Edits the preview just published is missing, until the website is as it was built from again.
  const previewMissing =
    outcome?.kind === 'preview' &&
    outcome.laterEdits &&
    !(previewSince === 'same' && outcome.preview.deployId === binding?.preview?.deployId);
  // While it publishes, the card says how far along it is, under its own head, in place of where it stands.
  const previewing = useStore((s) => !!s.hostingRun?.busy && !!s.hostingRun.preview);
  // With named destinations beside it, the card that publishes the live site is called Production, as they call it.
  const hasDestinations = useStore((s) => (s.snapshot?.publishStatus?.destinations?.length ?? 0) > 0);
  const stageSaid = hosting.busy
    ? hostingStageText(
        hosting.finalizing &&
          hosting.progress?.stage !== 'smoke' &&
          hosting.progress?.stage !== 'rollback' &&
          hosting.progress?.stage !== 'after-scripts'
          ? { stage: 'finalize' }
          : hosting.progress,
        hosting.host || label,
        hosting.stopping,
        previewing
      )
    : null;
  // Where the site stands, before when it was last published (said whole, beside it).
  const receiptPrefix =
    live?.bindingId === binding?.id
      ? ''
      : siteNow === 'changes'
        ? 'You have edits that aren’t live yet. '
        : siteNow === 'live'
          ? 'Up to date. '
          : '';
  const targetState = !binding
    ? ''
    : !bound?.available
      ? `Publishing to ${label} isn’t available in this version.`
      : !bound.connected
        ? `Connect ${label} below to publish to this site.`
        : !boundAccount && !binding.server
          ? `The ${label} account this website published with is no longer connected. Choose a connected account below, then choose the site again.`
          : hosting.gone
            ? // Said once, here, with the sites to choose from open below it (#3073).
              hosting.gone.deleted
              ? `${binding.siteName} was deleted on ${HOSTING_PROVIDER_LABELS[binding.provider]}. Choose another site or create one.`
              : 'Choose another site or create one.'
            : hosting.refused.includes(binding.provider)
              ? // The refusal itself is said once, in the host's account row, with what fixes it (#3073).
                `Publishing waits until ${HOSTING_PROVIDER_LABELS[binding.provider]} accepts the account again.`
              : !hostingCan(bound.capabilities, binding.kind, mode)
                ? `${label} can’t take a ${modeSite(mode)} in a ${hostingKindNoun(binding.kind)} from SiteOrigin Studio yet.`
                : binding.app?.nodeUnavailable
                  ? // Said with why on the card, below (#3343).
                    'This server runs no Node.js apps, so the site with a server can’t be published there.'
                  : webServerAppAwaitsSetup(binding)
                    ? 'Set up its Node.js app in cPanel first, with the values below.'
                    : mode === 'static' && staticBlocked
                      ? 'Static site isn’t available for this website: it publishes with a server.'
                      : binding.receipt
                        ? receiptPrefix
                        : binding.replaces
                          ? // Live already, from elsewhere or the project's author before a handover (#3070): replaced by the first publish.
                            'Ready. Publishing replaces what’s live there now.'
                          : 'Ready. Nothing is live until you publish.';
  // The state line is the last publish's: its time follows, kept whole.
  const stateIsReceipt = !!binding?.receipt && targetState === receiptPrefix;
  const unconfirmed = !!hostPassword && !hostPassword.confirmed;
  // A web server's Node.js app its server can't run, or one the author hasn't said is set up in cPanel yet (#3343).
  const appWaits = !!binding?.app && (!!binding.app.nodeUnavailable || webServerAppAwaitsSetup(binding));
  // A publish to a named destination under way (#4559): one publish at a time.
  const destinationBusy = useStore((s) => !!s.destinationRun?.busy);
  const publishOff =
    locked ||
    destinationBusy ||
    unavailable ||
    choice.saving ||
    hosting.held ||
    !hosting.publishable ||
    !!env.saving ||
    (mode === 'static' && staticBlocked) ||
    !!choice.pending ||
    unconfirmed ||
    appWaits;
  // The way the website goes out now, for a host's choice that lands after it changed (a project made, then chosen).
  const modeNow = useRef(mode);
  modeNow.current = mode;
  // The project open, and whom each host is connected as: the link files are read again when either changes (#4561).
  const workspaceKey = useStore((s) => s.snapshot?.workspaceKey);
  // A host's token refused, then replaced in place (the same connection), reads them again too.
  // So does a host's controls reading the hosts again (a token replaced in the same connection, a permission allowed).
  const [hostsRead, setHostsRead] = useState(0);
  const connectionsKey = connections
    ? `${connections.map((c) => `${c.provider}:${c.connected ? c.accounts.map((a) => a.id).join(',') : ''}`).join(';')}/${hosting.refused.join(',')}/${hostsRead}`
    : null;
  /** A connection as a choice names it: as the host's own controls do, numbered when two share a name. */
  const connectionLabel = (id: string): string | undefined => {
    const host = connections?.find((c) => c.accounts.some((a) => a.id === id));
    return host ? accountLabels(host.accounts).get(id) : undefined;
  };
  const wrongMode = (p: HostingProviderId) =>
    `Choosing a ${kindFor(p, mode)} for the ${modeSite(mode)} at ${HOSTING_PROVIDER_LABELS[p]} isn’t available in this version yet: export it under Export files to put it online by hand.`;
  // The other way's target, kept for when the website goes out that way again, and how this way gets one of its own.
  const otherText = other
    ? `Your ${modeSite(otherMode)} publishes to ${other.siteName} on ${HOSTING_PROVIDER_LABELS[other.provider]}, kept for when you publish it that way. ${pickable(other.provider) ? (mode === 'full' ? `Choose a ${kindFor(other.provider, mode)} below to publish it with a server.` : `Choose a ${kindFor(other.provider, mode)} for the static site below to publish it.`) : wrongMode(other.provider)}`
    : '';
  // Where the website goes once a target is chosen that can be published to: said with Publish at the top, and the
  // destinations folded behind Change, so the one to inspect is never mistaken for the one Publish goes to. Open while
  // there is nothing to publish to yet, while it can't be published to (connect, replace a token), and while a
  // destination's controls are at work or waiting on the author.
  const [changing, setChanging] = useState(false);
  // A first publish's own result, just said above the card with its address and host: the card then names the site and
  // when it was published, without repeating the host and the account. The whole target is named again once the tab is
  // opened again (the result kept from before), or the way of publishing or the destination changes.
  const namedInFull = useRef(new Set<string>());
  useEffect(() => {
    if (hosting.outcome) namedInFull.current.add(hosting.outcome.report);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, changing]);
  const briefTarget = !!live?.firstPublish && live.bindingId === binding?.id && !changing && !namedInFull.current.has(live.report);
  // Asked to change the web server folder's Website address (#4728): its controls are opened from behind Change, as for a
  // subfolder, and they take the ask once they show.
  useEffect(() => {
    if (!changeAddress || locked || binding?.provider !== 'web-server' || !binding.server) return;
    setGitChosen(false);
    setChosen('web-server');
    setChanging(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [changeAddress]);
  // A web server's target is the same one over another protocol, port or way of signing in (#3294): saving that is
  // choosing it again, so the picker folds as for a new target.
  const boundKey = binding
    ? `${binding.provider}:${binding.id}${binding.server ? `:${binding.server.protocol}:${binding.server.port}:${binding.server.auth}` : ''}`
    : '';
  const lastBound = useRef(boundKey);
  const targetRef = useRef<HTMLElement>(null);
  // A site that serves something else, asked about beside the sites it was chosen from: focus goes to the question, and
  // back to the destination's controls (or the target's Publish) once it is answered.
  const pendingRef = useRef<HTMLDivElement>(null);
  const destRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!pendingTarget) return;
    pendingRef.current?.focus();
    pendingRef.current?.scrollIntoView({ block: 'nearest' });
  }, [pendingTarget]);
  // Asked of one host's site for one way of publishing: another host or site type chosen meanwhile answers it, keep.
  useEffect(() => {
    if (pendingTarget && (gitChosen || pendingTarget.target.provider !== shown || pendingTarget.target.mode !== mode))
      void hosting.confirmTarget(false);
  }, [pendingTarget, gitChosen, shown, mode]);
  const backToDestination = () =>
    requestAnimationFrame(() => {
      const at = document.activeElement;
      if (at && at !== document.body && (at as HTMLElement).offsetParent) return;
      (
        targetRef.current?.querySelector<HTMLElement>('.publish-go') ?? destRef.current?.querySelector<HTMLElement>('.option-select-button')
      )?.focus();
    });
  useEffect(() => {
    // A new target chosen while changing: the change is done.
    if (lastBound.current !== boundKey && boundKey) setChanging(false);
    lastBound.current = boundKey;
  }, [boundKey]);
  // The picker folds away once a target is chosen: focus that went with it moves to the target's Publish, the next step.
  const wasOpen = useRef(false);
  useEffect(() => {
    const open = !(!!binding && hosting.publishable && !pendingTarget && !working && !hosting.held) || changing;
    if (wasOpen.current && !open) {
      const at = document.activeElement;
      if (!at || at === document.body || !(at as HTMLElement).offsetParent)
        targetRef.current?.querySelector<HTMLElement>('.publish-go')?.focus();
    }
    wasOpen.current = open;
  });
  // A publish the host refused the token for, while its account row says so with Replace token and Try again (#3073):
  // said there alone, not again above it. It is put away once the host takes the token again.
  const refusalInRow =
    outcome?.kind === 'failed' &&
    outcome.code === 'auth-rejected' &&
    !!binding &&
    outcome.bindingId === binding.id &&
    hosting.refused.includes(binding.provider);
  // A target found deleted, said on the card in place of the stop that found it: the focus that stop had goes to the
  // sites to choose from, unless the author has moved it.
  const goneDeleted = hosting.gone?.deleted ? hosting.gone.report : null;
  useEffect(() => {
    if (!goneDeleted) return;
    const at = document.activeElement;
    if (at && at !== document.body && (at as HTMLElement).offsetParent) return;
    destRef.current
      ?.querySelector<HTMLElement>(
        '.publish-host .host-panel-create input, .publish-host .host-panel-sites button:not([aria-disabled="true"])'
      )
      ?.focus();
  }, [goneDeleted]);
  // A decision a publish or a choice left to make (replace what a site serves, check what is live): it alone is primary.
  const recovering =
    !!pendingTarget ||
    outcome?.kind === 'replace' ||
    outcome?.kind === 'trust' ||
    outcome?.kind === 'existing-site' ||
    (outcome?.kind === 'failed' && outcome.code === 'outcome-unknown');
  const settled = !!binding && hosting.publishable && !pendingTarget && !working && !hosting.held;
  // A target that can be published to: the target card offers Change (or Cancel), whatever is being asked below it.
  const boundReady = !!binding && hosting.publishable;
  const destinationsOpen = !settled || changing || (gitChosen && !!gitBusy);
  /** The web server's own controls are on show, with what Test and connect found the server can run (#3336). */
  const webServerShown = destinationsOpen && !gitChosen && shown === 'web-server' && !!Panel && !!shownConnection;
  const notesFirst = !!binding && settled && !changing;
  // Ready for its first publish: every reason above to wait is clear, and nothing has been published there yet. The card
  // then says where the website will go and what the host's plan allows, before Publish is pressed.
  const firstReady =
    !!binding &&
    !binding.receipt &&
    targetState.startsWith('Ready.') &&
    !stageSaid &&
    !live &&
    !(changing && boundReady) &&
    binding.provider !== 'web-server';
  const shownDest: Destination = gitChosen ? 'git' : shown;
  // What each destination's row says at its end: only what changes the choice (it is the target, it is connected, it
  // can't take this site), never “Not connected”, which every destination is at first.
  const hostState = (p: HostingProviderId): string | undefined => {
    const c = connection(p);
    // Its saved token refused (#3073): it isn't publishing anywhere until that is fixed, below.
    if (binding?.provider === p) return hosting.refused.includes(p) ? 'Refused' : 'Publishing here';
    if (hostOff(p)) return 'Static sites only';
    if (p === 'web-server') return undefined;
    return !connections ? 'Checking…' : c?.connected ? 'Connected' : undefined;
  };
  // The way SiteOrigin Studio picks from what the site contains (#2798), and why, in one line; the change since the
  // site was last set, with where Publish goes now.
  const picked: HostingPublishMode | null = choice.code ? (pickedDeployTarget(choice.code) === 'node' ? 'full' : 'static') : null;
  const pickedText = choice.code ? pickedModeText(choice.code, choice.developer ? mode : undefined) : null;
  const flippedText = choice.flipped
    ? `Until now it was set to publish ${choice.flipped === 'full' ? 'with a server' : 'as a static site'}. ${binding ? `Publish now goes to ${binding.siteName} on ${label}.` : `Choose where to publish the ${modeSite(mode)} below.`}`
    : null;
  // The forms of the website that work only on some hosts, and the host recommended with them in mind (#5745).
  // Read again once a scheduled entry's time comes, whose form the next publish then includes.
  const hostForms = useMemo(() => (project ? hostBoundForms(project) : []), [project, scheduleClock]);
  // A static site on its way to a server is said to need one already, whatever Deployment says until it follows.
  const needsServer = (choice.pending ?? mode) === 'full' || staticBlocked;
  const recommended = (p: HostingProviderId) => !needsServer && !!siteSettings && recommendedHost(p, siteSettings, hostForms);
  const destinations: Array<OptionSelectOption<Destination>> = (
    [
      ...HOSTING_PROVIDERS.map((p) => ({
        value: p as Destination,
        label: HOSTING_PROVIDER_LABELS[p],
        icon: <HostMark provider={p} size={16} decorative />,
        // The host recommended for the way it publishes is said so in words, first in its line (#4003).
        detail: hostOff(p)
          ? 'Takes a static site only from SiteOrigin Studio for now.'
          : recommended(p)
            ? `${RECOMMENDED_HOST_NOTE} ${hostingSummary(p, mode)}`
            : hostingSummary(p, mode),
        status: hostState(p),
        // What can't take this site is listed last, under its own name, so the choices that work are read first.
        group: hostOff(p) ? 'Not for a site with a server' : p === 'web-server' ? 'Your own setup' : 'Hosting services',
        disabled: hostOff(p)
      })),
      ...(git
        ? [
            {
              value: 'git' as Destination,
              label: 'Git repository',
              icon: <GitBranch aria-hidden />,
              detail: 'For developers: push your website to a branch that a host builds from.',
              ...(gitConnected ? { status: 'Connected' } : {}),
              group: 'Your own setup'
            }
          ]
        : [])
    ] as Array<OptionSelectOption<Destination>>
  ).sort((a, b) => Number(!!a.disabled) - Number(!!b.disabled));
  // Before anything is connected, the two ways to host a website are set side by side above the list (#5745), so nobody
  // has to open it to learn that the hosting they already have is one of them.
  // The web server needs nothing connected, so it always counts as connected: it doesn't make a first run a later one.
  const firstRun = !binding && !other && !connections?.some((c) => c.connected && c.provider !== 'web-server') && !gitConnected;
  // Once the hosts and the repository are read, and the site type is settled, so no choice is offered that changes under it.
  const hostChoice = firstRun && !!connections && !problem && (mode === 'full' || !needsServer) && (!git || gitConnected !== undefined);
  const hostKind = gitChosen ? null : shown === 'web-server' ? 'own' : 'free';
  const freeHost = CLOUD_HOSTING_PROVIDERS.find((p) => !hostOff(p));
  const chooseDestination = (v: Destination) => {
    if (locked || working || hosting.held) return;
    restored.current = false;
    if (v === 'git') setGitChosen(true);
    else {
      setGitChosen(false);
      setChosen(v);
    }
  };
  // What the host shown does with this website, once the way it publishes is settled.
  const fitLines =
    hostChoice && !gitChosen && siteSettings && choice.code && !choice.pending && !choice.saving && !(mode === 'static' && staticBlocked)
      ? hostFitLines(shown, siteSettings, hostForms)
      : [];
  // Before a first publish to a hosting service, with no Public URL to keep: the host's own address is enough to start
  // with (#6835), and is set as the Public URL by the publish (usePublicAddress), but never in Content mode.
  const startsAtHost =
    !publishesTo &&
    !gitChosen &&
    shown !== 'web-server' &&
    // Not while where it publishes is still being read, or couldn't be: it may be online already.
    !!connections &&
    !problem &&
    (!git || gitConnected === false) &&
    !!siteSettings &&
    publicUrlUnset(siteSettings.baseUrl);
  const addressSettable = useStore((s) => !contentMode(s.snapshot));
  // What the way it publishes now means; the way SiteOrigin Studio picks is said under it, as the recommendation.
  const modeAbout = DEPLOY_TARGET_DETAILS[mode === 'full' ? 'node' : 'static'];
  // Only a developer can add server code, so only a developer has a choice to make (#2798). Outside Developer mode the
  // way it publishes is picked from what the site contains and Deployment follows it: a static site says nothing, and
  // one with a server (or a change of the pick, or one Deployment can't follow yet) says so in one line.
  const modeChoice = choice.developer;
  const shownMode = choice.pending ?? mode;
  const modeShown = modeChoice || shownMode === 'full' || picked === 'full' || !!flippedText || staticBlocked;
  // The site type, compact (#2866): in Developer mode a choice, the chosen one explained under it, and placed above the
  // host picker, since the host it can go to follows from it; otherwise picked from what the site contains, and only
  // said when there is something to say (#2798).
  const modeSection = modeShown ? (
    <section
      className="publish-mode"
      data-testid="publish-mode"
      data-mode={mode}
      data-developer={choice.developer || undefined}
      aria-labelledby={`${targetId}-mode`}
    >
      {modeChoice ? (
        <div className="publish-mode-row">
          <h3 id={`${targetId}-mode`}>Site type</h3>
          {/* Not while a host's controls change the target: one they choose is chosen for the way it goes out now (#2526). */}
          <fieldset className="publish-mode-control" role="presentation" disabled={choice.disabled || locked || working || hosting.held}>
            <Segmented<HostingPublishMode>
              radio
              onRefused={(m) => m === 'static' && staticBlocked && setStaticTried(true)}
              labelledBy={`${targetId}-mode`}
              describedBy={`${targetId}-mode-hint`}
              value={mode}
              onChange={(m) => {
                // Pressing Static site is the moment to say why it is unavailable, once live routes are known to block it.
                setStaticTried(m === 'static');
                if (choice.disabled || choice.saving || locked || working || hosting.held || (m === 'static' ? staticBlocked : fullOff))
                  return;
                // The host shown is the one the author is looking at: if this way of publishing moves it, that is said.
                if (!chosen && !gitChosen) setChosen(shown);
                choice.onChange(m);
              }}
              options={[
                {
                  value: 'static',
                  label: PUBLISH_MODE_LABELS.static,
                  disabled: staticBlocked,
                  ...(staticBlocked ? { title: staticBlockedText(choice.staticRoutes, choice.code) } : {})
                },
                { value: 'full', label: PUBLISH_MODE_LABELS.full, disabled: !!fullOff, ...(fullOff ? { title: fullOff } : {}) }
              ]}
            />
          </fieldset>
        </div>
      ) : (
        <>
          <h3 className="sr-only" id={`${targetId}-mode`}>
            Site type
          </h3>
          <p className="publish-mode-shown" data-testid="publish-mode-shown">
            <strong>{PUBLISH_MODE_LABELS[shownMode]}</strong>{' '}
            <span className="faint">{DEPLOY_TARGET_DETAILS[shownMode === 'full' ? 'node' : 'static']}</span>
          </p>
        </>
      )}
      <div className="field-hint publish-mode-hint" id={`${targetId}-mode-hint`}>
        {modeChoice && <span data-testid="publish-mode-about">{modeAbout}</span>}
        {pickedText ? (
          <span className="publish-mode-reason" id={`${targetId}-picked`} data-testid="publish-mode-picked" tabIndex={-1}>
            {pickedText}
          </span>
        ) : (
          !modeChoice && <span className="publish-mode-reason">Checking whether your site has code that runs on each visit…</span>
        )}
        {flippedText && (
          <span className="publish-mode-reason" data-testid="publish-mode-flipped" role="status">
            {flippedText}
          </span>
        )}
        {choice.pending && (
          <span className="publish-mode-reason" data-testid="publish-mode-pending">
            Its Deployment setting in Site settings still says {PUBLISH_MODE_LABELS[mode]}, so it isn’t published until that changes.{' '}
            {choice.onFollow && (
              <button
                type="button"
                className="link-btn"
                disabled={choice.saving || locked || working || hosting.held}
                onClick={() => choice.onFollow?.()}
              >
                Set Deployment to {PUBLISH_MODE_LABELS[choice.pending]}
              </button>
            )}
          </span>
        )}
        {modeChoice && staticBlocked && (staticTried || mode === 'static') && (
          <span className="publish-mode-reason" id={`${targetId}-static`} data-testid="publish-static-blocked" tabIndex={-1}>
            {staticBlockedText(choice.staticRoutes, choice.code)}{' '}
            {choice.code?.pageModules?.length ? (
              'Choose Site with server.'
            ) : (
              <>
                Choose Site with server, or add <code>export const prerender = true</code> to an endpoint that answers the same every time.
              </>
            )}
          </span>
        )}
        {fullOff && (modeChoice || shownMode === 'full') && (
          <span className="publish-mode-reason" data-testid="publish-full-unavailable">
            {fullOff}
          </span>
        )}
        {choice.reason && <span className="publish-mode-reason">{choice.reason}</span>}
      </div>
    </section>
  ) : null;
  return (
    <div className="publish-panel">
      {/* Always mounted, so what a publish came to is announced when it is said: the result below holds its details. */}
      <div className="sr-only" role="status" data-testid="publish-announce">
        {outcome?.kind === 'preview'
          ? previewTitle(outcome.host)
          : outcome?.kind === 'live' && outcome.upToDate && !outcome.unverified
            ? `The live site on ${outcome.host} is already up to date.`
            : outcome?.kind === 'live' && !outcome.unverified
              ? liveTitle(outcome)
              : outcome?.kind === 'cancelled' ||
                  outcome?.kind === 'replace' ||
                  outcome?.kind === 'trust' ||
                  outcome?.kind === 'existing-site'
                ? outcome.message
                : outcome?.kind === 'checked' && outcome.status !== 'other'
                  ? outcome.message
                  : ''}
      </div>
      {/* And what needs the author: a failure, or a decision to make, said at once. */}
      <div className="sr-only" role="alert" data-testid="publish-alert">
        {outcome?.kind === 'failed'
          ? outcome.message
          : outcome?.kind === 'live' && outcome.unverified
            ? `${liveTitle(outcome)} ${outcome.unverified}${outcome.afterPublishIssue ? ` ${outcome.afterPublishIssue}` : ''}`
            : outcome?.kind === 'live' && outcome.afterPublishIssue
              ? outcome.afterPublishIssue
              : outcome?.kind === 'checked' && outcome.status === 'other'
                ? outcome.message
                : ''}
      </div>
      {outcome && !refusalInRow && (
        <div
          ref={outcomeRef}
          tabIndex={-1}
          className={`scope-note publish-outcome ${tone}`}
          data-report={outcome.report}
          data-testid="publish-outcome"
          data-outcome={
            outcome.kind === 'failed'
              ? outcome.code
              : outcome.kind === 'live' && outcome.unverified
                ? 'smoke-failed'
                : outcome.kind === 'live' && outcome.upToDate
                  ? 'up-to-date'
                  : outcome.kind === 'checked'
                    ? `checked-${outcome.status}`
                    : outcome.kind
          }
        >
          {outcome.kind === 'preview' ? (
            <CircleCheck />
          ) : outcome.kind === 'live' ? (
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
          ) : outcome.kind === 'replace' ||
            outcome.kind === 'checked' ||
            outcome.kind === 'trust' ||
            outcome.kind === 'existing-site' ||
            outcome.code === 'outcome-unknown' ? (
            <TriangleAlert />
          ) : (
            <CircleAlert />
          )}
          <div className="export-note-body">
            {outcome.kind === 'preview' ? (
              <>
                <strong className="publish-receipt-title" data-testid="publish-preview-done">
                  {previewTitle(outcome.host)}
                </strong>
                {!outcome.previewSaved && <UnkeptPreview url={outcome.preview.url} id={`${targetId}-preview-unsaved`} />}
                {/* A domain waits for the first live publish, whose next steps lead to it (#5745). */}
                {binding && !binding.receipt && !revealDomain && (
                  <span className="export-note-line" data-testid="publish-preview-domain">
                    <Info aria-hidden />
                    <span>To use your own domain, publish the website live first. You can then add the domain here.</span>
                  </span>
                )}
                {previewMissing && (
                  <span className="export-note-line warn" id={`${targetId}-later-edits`} data-testid="publish-later-edits">
                    <TriangleAlert aria-hidden />
                    <strong>Later edits are missing.</strong> Changes saved while the website was being built aren’t in the preview. Publish
                    a new preview to include them.
                  </span>
                )}
              </>
            ) : outcome.kind === 'live' && outcome.upToDate ? (
              <>
                <LiveReceipt
                  receipt={outcome.receipt}
                  primary={!!outcome.unverified && !outcome.laterEdits}
                  title={outcome.unverified ? liveTitle(outcome) : `The live site on ${outcome.host} is already up to date.`}
                  line={
                    binding?.id === outcome.bindingId
                      ? undefined
                      : `${outcome.siteName} was published ${publishedOn(outcome.receipt.publishedAt)}`
                  }
                >
                  {outcome.unverified && (
                    <span className="publish-unverified" data-testid="publish-unverified">
                      {outcome.unverified}
                    </span>
                  )}
                </LiveReceipt>
                <span className="export-note-line publish-up-to-date" data-testid="publish-up-to-date">
                  <span>
                    Nothing was sent: the website builds the same as what {outcome.host} serves. After a change made at {outcome.host}, such
                    as turning on form detection or setting a variable, publish anyway to deploy it again.
                  </span>
                  {/* Shown only while its target is still the one chosen (outcome, above): Publish anyway goes there. */}
                  <button
                    type="button"
                    className="btn"
                    aria-describedby={unconfirmed ? `${targetId}-password` : undefined}
                    aria-disabled={publishOff || undefined}
                    {...ignoreHeldKey}
                    onClick={() => !publishOff && onPublish({ force: true })}
                    data-testid="publish-anyway"
                  >
                    Publish anyway
                  </button>
                </span>
                {outcome.laterEdits && (
                  <span className="export-note-line warn" data-testid="publish-later-edits">
                    <TriangleAlert aria-hidden />
                    <strong>Later edits are missing.</strong> Changes saved while the website was being built aren’t live yet. Publish again
                    to put them online.
                  </span>
                )}
              </>
            ) : outcome.kind === 'live' ? (
              <>
                <LiveReceipt
                  receipt={outcome.receipt}
                  primary={!outcome.laterEdits && !restartPending}
                  title={liveTitle(outcome)}
                  line={
                    binding?.id === outcome.bindingId
                      ? undefined
                      : `${outcome.siteName} was published ${publishedOn(outcome.receipt.publishedAt)}`
                  }
                >
                  {outcome.unverified && (
                    <span className="publish-unverified" id={`${targetId}-unverified`} data-testid="publish-unverified">
                      {outcome.unverified}
                    </span>
                  )}
                  {/* A script run after publishing that failed (#4560): said with the receipt, the site published all the same. */}
                  {outcome.afterPublishIssue && (
                    <span className="publish-unverified" data-testid="publish-scripts-failed">
                      {outcome.afterPublishIssue}
                    </span>
                  )}
                </LiveReceipt>
                {/* What the publish changed in the project, with it: search and sharing links now use the live address. */}
                {urlSet && (
                  <span className="export-note-line publish-url-set" data-testid="publish-url-set">
                    {/* The address just shown above is not read out a second time. */}
                    {urlSet.replace(/\/$/, '') === outcome.receipt.url.replace(/\/$/, '') ? (
                      'Search and sharing links now use this address.'
                    ) : (
                      <>
                        Search and sharing links now use <bdi dir="ltr">{urlSet}</bdi>.
                      </>
                    )}{' '}
                    Change it in Site settings.
                  </span>
                )}
                {/* A web server's app still running the release before (#3340): restarted, and checked again, with nothing sent. */}
                {restartPending && binding?.id === outcome.bindingId && (
                  <span className="publish-receipt-actions">
                    <RestartAppButton
                      describedBy={`${targetId}-unverified`}
                      disabled={locked || !hosting.publishable}
                      primary={!outcome.laterEdits}
                      onRestart={hosting.restartApp}
                    />
                  </span>
                )}
                {!outcome.firstPublish && !restartPending && outcome.formTests.length > 0 && (
                  <span className="export-note-line" data-testid="publish-form-test">
                    <Info aria-hidden />
                    {formTestLine(outcome.formTests, !!outcome.unverified)}
                  </span>
                )}
                {outcome.laterEdits && (
                  <span className="export-note-line warn" data-testid="publish-later-edits">
                    <TriangleAlert aria-hidden />
                    <strong>Later edits are missing.</strong> Changes saved while the website was being built aren’t live yet. Publish again
                    to put them online.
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
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-describedby={[`${targetId}-replace`, ...(unconfirmed ? [`${targetId}-password`] : [])].join(' ')}
                    aria-disabled={locked || destinationBusy || unavailable || !hosting.publishable || unconfirmed || undefined}
                    {...ignoreHeldKey}
                    onClick={() =>
                      !(locked || destinationBusy || unavailable || !hosting.publishable || unconfirmed) &&
                      onPublish({ replaceLive: outcome.live.deployId, ...(outcome.intent ? { intent: outcome.intent } : {}) })
                    }
                  >
                    Replace live site
                  </button>
                  {/* The safe answer takes focus when the question comes (ExportModal's settle effect). */}
                  <button
                    type="button"
                    className="btn"
                    data-autofocus
                    aria-describedby={`${targetId}-replace`}
                    onClick={() => (hosting.dismiss(), backToDestination())}
                  >
                    Keep live site
                  </button>
                  {outcome.live.url && <OpenLive url={outcome.live.url} describedBy={`${targetId}-replace`} />}
                </span>
              </>
            ) : outcome.kind === 'trust' ? (
              <>
                <strong id={`${targetId}-trust`}>
                  {outcome.identity.changed ? 'The server’s identity has changed.' : 'Check the server’s identity before publishing.'}
                </strong>
                <span id={`${targetId}-trust-message`}>{outcome.message}</span>
                <span className="export-note-line" id={`${targetId}-fingerprint`} data-testid="publish-fingerprint">
                  {outcome.identity.kind === 'host-key' ? 'Host key fingerprint' : 'Certificate fingerprint'}:{' '}
                  <code>{outcome.identity.fingerprint}</code>
                </span>
                <span className="publish-receipt-actions">
                  {/* Asked as the app was restarted (#3340): trusted, it is restarted again, and nothing is published, so
                      nothing in the draft that would stop a publish holds it back. */}
                  <button
                    type="button"
                    className="btn btn-primary"
                    aria-describedby={`${targetId}-trust ${targetId}-trust-message ${targetId}-fingerprint`}
                    aria-disabled={locked || (unavailable && !outcome.restart) || !hosting.publishable || undefined}
                    {...ignoreHeldKey}
                    onClick={() => {
                      if (locked || (unavailable && !outcome.restart) || !hosting.publishable) return;
                      // The design it was pressed on (#5406): another put on the canvas while the server is trusted
                      // publishes nothing.
                      const seen = getState().snapshot?.designPuts;
                      void hosting.trustServer().then((ok) => {
                        if (!ok) return;
                        if (outcome.restart) return void hosting.restartApp();
                        if (getState().snapshot?.designPuts !== seen) return void toast(DESIGN_CHANGED, 'info');
                        onPublish();
                      });
                    }}
                  >
                    {outcome.restart
                      ? outcome.identity.changed
                        ? 'Trust the new identity and restart the app'
                        : 'Trust this server and restart the app'
                      : outcome.identity.changed
                        ? 'Trust the new identity and publish'
                        : 'Trust this server and publish'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    data-autofocus
                    aria-describedby={`${targetId}-trust ${targetId}-trust-message`}
                    onClick={() => (hosting.dismiss(), backToDestination())}
                  >
                    {outcome.restart ? 'Don’t restart' : 'Don’t publish'}
                  </button>
                </span>
              </>
            ) : outcome.kind === 'existing-site' ? (
              <>
                <strong id={`${targetId}-existing`}>{outcome.message}</strong>
                <span className="publish-receipt-actions">
                  {/* A Node.js app's folder is the app's own (#3339): there is no subfolder to try it in. */}
                  {binding?.kind !== 'app' && (
                    <button
                      type="button"
                      className="btn btn-primary"
                      aria-describedby={`${targetId}-existing`}
                      aria-disabled={locked || !binding?.server || undefined}
                      onClick={() => {
                        if (locked || !binding?.server) return;
                        // The web server's controls, opened from behind Change on the subfolder to try.
                        setGitChosen(false);
                        setChosen('web-server');
                        setChanging(true);
                        setSubfolder((n) => n + 1);
                        hosting.dismiss();
                      }}
                    >
                      Try it in a subfolder
                    </button>
                  )}
                  <button
                    type="button"
                    className={binding?.kind === 'app' ? 'btn btn-primary' : 'btn'}
                    aria-describedby={`${targetId}-existing`}
                    aria-disabled={locked || unavailable || !hosting.publishable || appWaits || undefined}
                    // An Enter still held from the question before never answers this one: only a fresh press does.
                    {...ignoreHeldKey}
                    onClick={() => !(locked || unavailable || !hosting.publishable || appWaits) && onPublish({ replaceSite: true })}
                  >
                    Back up and replace the site
                  </button>
                  {/* The safe answer takes focus when the question comes, as it does for the live site and the server's
                      identity, so Enter never replaces what is already in the folder. */}
                  <button
                    type="button"
                    className="btn"
                    data-autofocus
                    aria-describedby={`${targetId}-existing`}
                    onClick={() => (hosting.dismiss(), backToDestination())}
                  >
                    Keep existing site
                  </button>
                </span>
              </>
            ) : (
              <>
                <strong className="publish-receipt-title">
                  {outcome.code === 'outcome-unknown' ? 'We couldn’t confirm your changes are live.' : 'Publishing failed.'}
                </strong>
                <span id={`${targetId}-failed`}>
                  {outcome.message}
                  {outcome.code !== 'outcome-unknown' && binding?.receipt ? ' Your live site hasn’t changed.' : ''}
                </span>
                {outcome.code === 'outcome-unknown' && binding && !binding.server && (
                  <span className="publish-receipt-actions">
                    <button
                      type="button"
                      className="btn btn-primary"
                      aria-describedby={`${targetId}-failed`}
                      aria-disabled={locked || hosting.checking || undefined}
                      onClick={() => !locked && !hosting.checking && void hosting.checkLive()}
                    >
                      {hosting.checking ? 'Checking…' : 'Check what’s live'}
                    </button>
                  </span>
                )}
              </>
            )}
            {/* A publish that didn't go live leaves the variables set or removed from this dialog as they are (#2526, #3202). */}
            {outcome.kind !== 'live' && (env.changed.length > 0 || env.removed.length > 0) && (
              <span className="export-note-line" data-testid="publish-env-kept">
                {keptText(env.changed, env.host, env.removed)}
              </span>
            )}
            {/* A browser sign-in that doesn't allow publishing there: allowed from here, then published again (#2637). */}
            {outcome.kind === 'failed' &&
              outcome.code === 'permission-required' &&
              outcome.permission &&
              binding &&
              outcome.bindingId === binding.id && (
                <HostAllowMore
                  key={hosting.outcome?.report}
                  provider={binding.provider}
                  need={outcome.permission}
                  disabled={locked}
                  done="Allowed. Publish again."
                />
              )}
            {outcome.kind === 'failed' &&
              outcome.warnings.map((w, i) => (
                <span className="export-note-line" key={i}>
                  {w}
                </span>
              ))}
            {(outcome.kind === 'live' || outcome.kind === 'failed' || outcome.kind === 'trust' || outcome.kind === 'existing-site') &&
              outcome.backup && <BackupLine backup={outcome.backup} />}
            {/* A first publish's steps show open, under the receipt: they show once, and the notes fold. */}
            {live?.firstPublish && !restartPending && (
              <FirstPublishSteps
                url={live.receipt.url}
                host={binding ? HOSTING_PROVIDER_LABELS[binding.provider] : live.host}
                formPage={live.formPage}
                unverified={!!live.unverified}
                disabled={locked}
                revealDomain={askDomain}
                domainsHere={!!binding && !!bound?.capabilities.targets[binding.kind]?.domains}
              />
            )}
            {live && live.notes.length > 0 && (
              <Disclosure
                className="publish-more"
                summary={live.notes.length === 1 ? '1 note about this publish' : `${live.notes.length} notes about this publish`}
                testId="publish-more"
              >
                <ReceiptNotes notes={live.notes} disabled={locked} onLeave={hosting.keep} />
              </Disclosure>
            )}
            {/* A preview's notes (#3882), an earlier preview the host still has among them. */}
            {outcome.kind === 'preview' && outcome.notes.length > 0 && (
              <Disclosure
                className="publish-more"
                summary={outcome.notes.length === 1 ? '1 note about this preview' : `${outcome.notes.length} notes about this preview`}
                testId="publish-preview-notes"
              >
                <ReceiptNotes notes={outcome.notes} disabled={locked} onLeave={hosting.keep} />
              </Disclosure>
            )}
          </div>
        </div>
      )}
      {outcome?.kind === 'failed' && outcome.details && <BuildDetails text={outcome.details} />}
      {problem && (
        <p className="scope-note danger publish-problem" role="alert">
          <CircleAlert aria-hidden /> <span>{problem}</span>
        </p>
      )}
      {/* Scheduled entries whose time has come since the last publish (#5504): this publish puts them on the website. */}
      {dueNotice && (
        <p className="scope-note publish-due" role="status" data-testid="publish-due">
          <Clock aria-hidden /> <span>{dueNotice}</span>
        </p>
      )}
      {binding && (
        <section className="publish-target" aria-labelledby={`${targetId}-title`} data-testid="publish-target" ref={targetRef}>
          <div className="publish-target-head">
            <HostMark provider={binding.provider} size={20} decorative className="host-panel-mark" />
            <span className="publish-target-text">
              {/* Where it publishes, apart from whose account: the destination select is described by it while another is
                  chosen, before its own head names the account (#4003). */}
              <strong id={`${targetId}-title`}>
                {hasDestinations && <span className="badge publish-target-production">Production</span>}
                {briefTarget ? (
                  <span id={`${targetId}-where`}>{binding.siteName}</span>
                ) : (
                  <>
                    <span id={`${targetId}-where`}>
                      Publishes to {binding.siteName} on {HOSTING_PROVIDER_LABELS[binding.provider]}
                    </span>
                    {targetAccount ? ` (${targetAccount})` : ''}
                  </>
                )}
              </strong>
              <span id={`${targetId}-state`}>
                {stageSaid && !binding.receipt ? '' : targetState}
                {/* When, kept whole: it never breaks to an orphaned time. */}
                {stateIsReceipt && <span className="publish-target-when">Last published {publishedOn(binding.receipt!.publishedAt)}.</span>}
              </span>
            </span>
            {/* While another destination is being chosen, the card only names where it publishes now, with Cancel in
                Publish's place: Publish waits. Otherwise Publish is the card's one button on this row (#2866). */}
            {changing && boundReady ? (
              <button
                type="button"
                className="btn publish-change"
                aria-expanded
                aria-controls={`${targetId}-dest`}
                disabled={locked}
                onClick={() => (
                  pendingTarget && void hosting.confirmTarget(false),
                  setChosen(null),
                  setGitChosen(false),
                  setChanging(false)
                )}
              >
                Cancel
              </button>
            ) : stageSaid ? null : (
              <button
                ref={publishRef}
                type="button"
                className={`btn ${(live && !live.laterEdits) || (!live && (siteNow === 'live' || siteNow === 'check-failed')) || changing || recovering || hosting.gone ? '' : 'btn-primary '}publish-go`}
                aria-disabled={publishOff || hosting.checking || !!pendingTarget || undefined}
                aria-describedby={[
                  `${targetId}-state`,
                  ...(mode === 'static' && staticBlocked && choice.developer ? [`${targetId}-static`] : []),
                  ...((mode === 'static' && staticBlocked) || choice.pending ? [`${targetId}-picked`] : []),
                  ...(unconfirmed ? [`${targetId}-password`] : []),
                  ...(appWaits ? [`${targetId}-app`] : []),
                  // Before a first publish, where the website will be and what its plan means, said with the button.
                  ...(firstReady ? [...(address ? [`${targetId}-address`] : []), `${targetId}-plan`] : []),
                  ...describedBy
                ].join(' ')}
                // Focus comes here as the picker folds away: an Enter still held from choosing or creating the site
                // never publishes, only a fresh press does.
                {...ignoreHeldKey}
                onClick={() => !publishOff && !hosting.checking && !pendingTarget && onPublish()}
              >
                {(live && !live.laterEdits) || (!live && (siteNow === 'live' || siteNow === 'check-failed'))
                  ? 'Publish again'
                  : (siteNow === 'changes' && binding.receipt) || live?.laterEdits
                    ? 'Publish changes'
                    : 'Publish'}
              </button>
            )}
          </div>
          {/* Before a first publish: the address it will be at, when the host has said it, and what its plan means for
              publishing, with the link to its plans, so an account connected earlier still hears what its plan allows.
              Whose account is in the head. */}
          {firstReady && (
            <div className="publish-target-first" data-testid="publish-target-first">
              {address && (
                <p className="publish-target-address" id={`${targetId}-address`}>
                  Your website will be at <bdi dir="ltr">{address.replace(/\/$/, '')}</bdi>.
                </p>
              )}
              <HostPlan provider={binding.provider} mode={binding.mode} brief id={`${targetId}-plan`} />
            </div>
          )}
          {/* The check after the last publish found a problem, and edits wait too: both stand, so both are said. */}
          {!live && !stageSaid && (siteNow === 'changes' || siteNow === 'check-failed') && hostTarget?.checkFailed && (
            <div className="scope-note site publish-target-check" id={`${targetId}-check`} data-testid="publish-target-check-failed">
              <TriangleAlert aria-hidden />
              <span className="export-note-body">
                <strong>The check after the last publish found a problem.</strong>
                <span id={`${targetId}-check-said`}>{hostTarget.checkFailed}</span>
                {/* Its app still ran the release before when checked (#3340): restarted, and checked again, with nothing sent. */}
                {appRestartPending(binding?.receipt) && (
                  <span className="publish-receipt-actions">
                    <RestartAppButton
                      describedBy={`${targetId}-check-said`}
                      disabled={locked || !hosting.publishable}
                      primary={siteNow !== 'changes'}
                      onRestart={hosting.restartApp}
                    />
                  </span>
                )}
              </span>
            </div>
          )}
          {/* How far the publish is, with where it goes: the dialog's banner only announces it (#2898). */}
          {stageSaid && (
            <div
              className={`publish-target-progress${hosting.progress?.total ? ' is-counted' : ''}`}
              data-testid="publish-target-progress"
              data-publish-stage={hosting.progress?.stage ?? 'prepare'}
            >
              {!hosting.progress?.total && <LoaderCircle className="spin" aria-hidden />}
              <span>
                <strong>{stageSaid.title}</strong>
                <span className="faint">{stageSaid.hint}</span>
                {stageSaid.count && <span className="publish-target-count">{stageSaid.count}</span>}
                {hosting.progress?.total ? (
                  <progress className="publish-target-bar" max={hosting.progress.total} value={hosting.progress.done ?? 0} aria-hidden />
                ) : null}
              </span>
            </div>
          )}
          {!(changing && boundReady) && hostPassword && (
            <div className="publish-host-password" data-testid="publish-host-password">
              <p id={`${targetId}-password`}>
                <strong>Password protected is on.</strong> Only {HOSTING_PROVIDER_LABELS[hostPassword.provider]}’s own protection can check
                a password for this website. Turn it on first, then confirm it here to publish.
              </p>
              <PasswordHostGuides hosts={[hostPassword.provider]} />
              <label className="publish-host-password-confirm">
                <input
                  type="checkbox"
                  checked={hostPassword.confirmed}
                  disabled={locked || hosting.busy}
                  onChange={(e) => hostPassword.onConfirm(e.target.checked)}
                />
                <span>
                  {HOSTING_PROVIDER_LABELS[hostPassword.provider]}’s protection is turned on for {binding.siteName}, including its live
                  address
                </span>
              </label>
            </div>
          )}
          {/* A preview first (#3882): a static site's, at a host that makes them. */}
          {!(changing && boundReady) && hostingCanPreview(bound?.capabilities, binding.kind, mode) && (
            <PublishPreview
              binding={binding}
              since={previewSince}
              // Said already by the result above, for the preview just published, unless that can’t be told any more.
              missingSaidBy={
                previewMissing && previewSince !== 'unknown' && outcome.preview.deployId === binding.preview?.deployId
                  ? `${targetId}-later-edits`
                  : undefined
              }
              host={label}
              disabled={publishOff || hosting.busy || hosting.checking || !!pendingTarget}
              // Discarding builds nothing: only what holds the target, never a setting the next publish needs first.
              discardDisabled={locked || domains.readOnly || hosting.busy || hosting.checking || !!pendingTarget || hosting.held}
              protectedSite={!!siteSettings && passwordProtected(siteSettings)}
              protectedPages={pagesProtected}
              discarding={hosting.discarding}
              onPreview={() => onPublish({ intent: { kind: 'preview' } })}
              onPromote={(deployId) => onPublish({ intent: { kind: 'promote', deployId } })}
              onDiscard={(deployId) => void hosting.discardPreview(deployId)}
            />
          )}
          <PublishVisitorAccess
            key={binding.id}
            binding={binding}
            disabled={locked || hosting.busy}
            published={
              live?.bindingId === binding.id ? `${live.receipt.deployId} ${live.receipt.publishedAt} ${live.unverified ?? ''}` : undefined
            }
          />
          {/* The last publish the project recorded, unless this dialog's own result is already showing it. */}
          {!(changing && boundReady) &&
            binding.receipt &&
            !(live?.bindingId === binding.id && live.receipt.deployId === binding.receipt.deployId) && (
              <LiveReceipt receipt={binding.receipt} primary={siteNow === 'check-failed' && !appRestartPending(binding.receipt)} />
            )}
          {/* Behind the host's own password (#2620), and not seen to ask for one: still said once the result is gone. */}
          {binding.receipt?.hostProtected && binding.receipt.smoke?.status !== 'passed' && !live && (
            <p className="publish-host-unverified" data-testid="publish-host-unverified">
              <TriangleAlert aria-hidden />
              <span>
                When it was last published, {label} wasn’t seen to ask for a password. Open the site in a private window to check that it
                does.
              </span>
            </p>
          )}
          {/* Where the author's own web server target uploads, and what Test and connect found it can run (#3336), to copy and
              send: here, unless the web server's own controls are open below, which say and offer both then. */}
          {!(changing && boundReady) && binding.provider === 'web-server' && !webServerShown && (
            <WebServerHostReport binding={binding} where />
          )}
          {/* Its Node.js app (#3343): the Setup Node.js App step until the author says it is done, then its values to hand. */}
          {!(changing && boundReady) && binding.provider === 'web-server' && (
            <WebServerAppCard
              binding={binding}
              disabled={locked || domains.readOnly || hosting.busy || hosting.held}
              refresh={hosting.refresh}
              describedId={`${targetId}-app`}
              smoke={live?.bindingId === binding.id ? (live.receipt.smoke ?? null) : undefined}
            />
          )}
          {!(changing && boundReady) && (
            <>
              <PublishEnvSection env={env} disabled={locked || envDisabled || hosting.held} />
              {/* The project's own scripts its publish runs (#4560), in Developer mode. */}
              <PublishScripts
                key={`${binding.id}-scripts`}
                binding={binding}
                disabled={locked || domains.readOnly || hosting.busy || hosting.held}
                refresh={hosting.refresh}
              />
              <div className="publish-domains-slot" hidden={domainStep && !domainAsked}>
                <PublishDomainsSection
                  hosting={hosting}
                  {...domains}
                  disabled={locked || hosting.held}
                  onRevealable={onRevealDomain}
                  publishedAddress={live?.bindingId === binding.id ? live.receipt.url : undefined}
                />
              </div>
              {bound?.capabilities.targets[binding.kind]?.rollback && !binding.server && (
                <PublishRollback
                  key={binding.id}
                  binding={binding}
                  host={label}
                  disabled={locked || domains.readOnly || hosting.busy || hosting.held || hosting.checking}
                  published={live?.bindingId === binding.id ? `${live.receipt.deployId} ${live.receipt.publishedAt}` : undefined}
                  onRollback={hosting.rollback}
                />
              )}
            </>
          )}
          {/* Where it publishes is settled: choosing another is the card's last, quiet line (#2866). */}
          {settled && !changing && !locked && (
            <div className="publish-target-foot">
              <button
                type="button"
                className="link-btn publish-change"
                aria-expanded={false}
                aria-controls={`${targetId}-dest`}
                disabled={locked}
                onClick={() => {
                  setChanging(true);
                  requestAnimationFrame(() => destRef.current?.querySelector<HTMLElement>('.option-select-button')?.focus());
                }}
              >
                Change where it publishes
              </button>
            </div>
          )}
        </section>
      )}
      {/* The address question and the checks: under the card that publishes, once there is one and it isn't being
          changed; otherwise after the task at hand, so they never come before it (#2866). */}
      {notesFirst && afterTarget && <div className="publish-after-target">{afterTarget}</div>}
      {other && (
        <p className="scope-note info publish-other-target" data-testid="publish-other-target">
          <Info aria-hidden /> <span>{otherText}</span>
        </p>
      )}
      {/* In Developer mode the site type is chosen first: which hosts can take the site, and the one shown, follow from it. */}
      {modeChoice && modeSection}
      <section
        className="publish-hosts"
        aria-labelledby={`${targetId}-hosts`}
        data-testid="publish-hosts"
        id={`${targetId}-dest`}
        hidden={!destinationsOpen}
        ref={destRef}
        onFocusCapture={() => void (restored.current = false)}
      >
        <h3 id={`${targetId}-hosts`}>{boundReady ? 'Publish somewhere else' : 'Where to publish'}</h3>
        {/* The site a link file in the project names (#4561), while this way has no target: chosen as a listed site is. */}
        <PublishLinks
          opening={workspaceKey}
          mode={mode}
          bound={!!binding}
          connectionsKey={connectionsKey}
          // Not while what a site serves is being asked about: that answer is the one being waited on.
          disabled={locked || working || hosting.held || choice.saving || !!pendingTarget}
          connectionName={connectionLabel}
          onImport={(t) => {
            if (t.mode !== modeNow.current || !workspaceKey)
              return Promise.resolve({ ok: false, code: 'unsupported-target', message: wrongMode(t.provider) });
            // Its host shown, so what it serves is asked about where its controls are.
            setGitChosen(false);
            setChosen(t.provider);
            return hosting.setTarget(t, { onlyUnboundIn: workspaceKey });
          }}
          onShowHost={(p) => {
            setGitChosen(false);
            setChosen(p);
          }}
        />
        {/* Not while a destination's controls are at work (a project being made and chosen): its answer would be lost. */}
        <div className="publish-dest">
          {hostChoice && (
            <fieldset
              className="publish-mode-control publish-host-choice"
              role="presentation"
              data-testid="publish-host-choice"
              disabled={locked || working || hosting.held}
            >
              {/* Which one is chosen follows the destination shown below, so the two never disagree: neither, for Git. */}
              <Segmented<'free' | 'own'>
                radio
                cards
                full
                label="Free hosting service or your existing web host"
                value={hostKind}
                onChange={(v) => {
                  // Home and End choose again what is chosen: the service picked below stays.
                  if (v === hostKind) return;
                  if (v === 'own') chooseDestination('web-server');
                  else if (freeHost) chooseDestination(freeHost);
                }}
                options={[
                  {
                    value: 'free',
                    label: 'Use a free hosting service',
                    detail:
                      'Cloudflare, Netlify or Vercel. Choose this if you have no web host, or want to leave yours. Vercel’s free plan is for personal, non-commercial sites only.',
                    disabled: !freeHost
                  },
                  {
                    value: 'own',
                    label: 'Keep your existing web host',
                    detail: hostOff('web-server')
                      ? 'Takes a static site only from SiteOrigin Studio for now.'
                      : needsServer
                        ? 'cPanel, SFTP or FTPS. Your host has to run Node.js apps, as this website needs a server.'
                        : 'cPanel, SFTP or FTPS. Choose this if you already pay for hosting and want to stay there.',
                    disabled: hostOff('web-server')
                  }
                ]}
              />
            </fieldset>
          )}
          <OptionSelect<Destination>
            labelledBy={`${targetId}-hosts`}
            // Where it publishes now, while another is being chosen; what is said under it; then whom the destination
            // shown is connected as, from its head (#4003).
            describedBy={`${boundReady ? `${targetId}-where ` : ''}${targetId}-dest-about ${targetId}-${gitChosen ? 'git' : 'host'}-state`}
            testId="publish-destination"
            value={shownDest}
            disabled={locked || working || hosting.held}
            onChange={chooseDestination}
            options={destinations}
          />
          <div className="publish-dest-about" id={`${targetId}-dest-about`}>
            {/* What choosing it costs (#2663), until it is connected. The author's own web server has nothing to connect:
                what it is stays said (#2659). A Git repository says what it is here too, until it is connected. */}
            {!gitChosen && (chosen || connections || problem) && (!shownConnection?.connected || shown === 'web-server') && (
              <HostPlan provider={shown} mode={mode} recommended={recommended(shown)} />
            )}
            {startsAtHost && (
              <p className="publish-dest-fit" data-testid="publish-host-address">
                No web address yet? Your website can start at one {HOSTING_PROVIDER_LABELS[shown]} gives it, and use a domain you own later.
                {addressSettable && ' SiteOrigin Studio can fill in the Public URL when you publish.'}
              </p>
            )}
            {gitChosen && gitConnected === false && (
              <p className="host-plan" data-testid="git-plan">
                <span>
                  Sends your website’s SvelteKit source to a branch of a Git repository, for a host that builds from it: Cloudflare,
                  Netlify, Vercel, GitLab Pages or your own server.
                </span>
              </p>
            )}
            {movedFrom && mode === 'full' && (
              <p className="publish-dest-note" data-testid="publish-host-moved">
                <Info aria-hidden />{' '}
                <span>
                  {HOSTING_PROVIDER_LABELS[movedFrom]} takes a static site only from SiteOrigin Studio for now, so{' '}
                  {HOSTING_PROVIDER_LABELS[shown]} is shown instead.
                </span>
              </p>
            )}
            {fitLines.length > 0 && (
              <p className="publish-dest-fit" data-testid="publish-host-fit">
                {fitLines.join(' ')}
              </p>
            )}
          </div>
        </div>
        {/* A host whose controls are used stays shown, though disconnecting it would leave another to show by default. */}
        <div
          className="publish-host"
          data-testid="publish-host"
          data-host={shownDest}
          hidden={gitChosen}
          onFocusCapture={() => !movedFrom && setChosen(shown)}
        >
          {/* Above the host's controls, so it is said when the connections couldn't be read. Not before which host is shown
              is settled: the line would change under its reader, and focus on its link would keep the wrong host shown. */}
          {Panel && shownConnection ? (
            <HostStateId.Provider value={`${targetId}-host-state`}>
              <Panel
                connection={shownConnection}
                mode={mode}
                binding={binding?.provider === shown ? binding : null}
                bindings={{
                  static: hosting.bindings.static?.provider === shown ? hosting.bindings.static : null,
                  full: hosting.bindings.full?.provider === shown ? hosting.bindings.full : null
                }}
                disabled={locked || hosting.held || choice.saving}
                refresh={() => {
                  setChosen(shown);
                  setHostsRead((n) => n + 1);
                  return hosting.refresh();
                }}
                // Only a target for the way the website goes out now: a choice that lands after it changed (a project made,
                // then chosen) is the other way's, and changes nothing, so the other way's kept target never changes unseen.
                setTarget={(t) =>
                  t && t.mode !== modeNow.current
                    ? Promise.resolve({ ok: false, code: 'unsupported-target', message: wrongMode(t.provider) })
                    : hosting.setTarget(t)
                }
                // The host being worked on stays the one shown, whichever else is connected once it changes.
                hold={() => {
                  setChosen(shown);
                  return hosting.hold();
                }}
                refused={hosting.refused.includes(shown)}
                setRefused={(is, m) => hosting.setRefused(shown, is, m)}
                setWorking={setWorking}
                subfolder={subfolder}
                subfolderTaken={() => setSubfolder(0)}
                changeAddress={changeAddress}
                changeAddressTaken={changeAddressTaken}
                asking={!!pendingTarget}
                gone={hosting.gone?.provider === shown ? hosting.gone : null}
                settleGone={hosting.settleGone}
              />
            </HostStateId.Provider>
          ) : (
            <p className="publish-host-status">
              <strong>{HOSTING_PROVIDER_LABELS[shown]}</strong>{' '}
              <span>{!connections ? 'Checking the connection…' : shownConnection?.connected ? 'Connected.' : 'Not connected.'}</span>{' '}
              <span className="faint">
                Connecting {HOSTING_PROVIDER_LABELS[shown]} and choosing its site from here isn’t available in this version yet.
              </span>
            </p>
          )}
        </div>
        {pendingTarget && (
          <div
            ref={pendingRef}
            tabIndex={-1}
            className="scope-note site publish-outcome publish-replace"
            role="alert"
            data-testid="publish-replace-target"
            onKeyDown={(e) => {
              if (e.key !== 'Escape') return;
              e.stopPropagation();
              void hosting.confirmTarget(false);
              requestAnimationFrame(() => destRef.current?.querySelector<HTMLElement>('.option-select-button')?.focus());
            }}
          >
            <TriangleAlert />
            <div className="export-note-body">
              {/* What choosing it would replace, with its address, before anything is chosen (#2866). */}
              <strong id={`${targetId}-pending`}>
                Publishing will replace what’s live at{' '}
                {pendingTarget.live.url ? <bdi dir="ltr">{pendingTarget.live.url.replace(/\/$/, '')}</bdi> : pendingTarget.target.siteName}.
              </strong>
              <span>Nothing changes there until you publish.</span>
              <span className="publish-receipt-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  aria-describedby={`${targetId}-pending`}
                  disabled={locked}
                  // An Enter held from choosing the site never answers this: only a fresh press does.
                  {...ignoreHeldKey}
                  onClick={() => void hosting.confirmTarget(true)}
                >
                  Replace on next publish
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => (
                    void hosting.confirmTarget(false),
                    requestAnimationFrame(() => destRef.current?.querySelector<HTMLElement>('.option-select-button')?.focus())
                  )}
                >
                  {binding ? 'Keep current site' : 'Cancel'}
                </button>
                {pendingTarget.live.url && <OpenLive url={pendingTarget.live.url} describedBy={`${targetId}-pending`} />}
              </span>
            </div>
          </div>
        )}
        {/* Always mounted, so a repository being connected or published to keeps its work while another destination shows. */}
        {git && (
          <div className="publish-host" data-host="git" hidden={!gitChosen}>
            <HostStateId.Provider value={`${targetId}-git-state`}>
              {git(gitChosen && destinationsOpen, setGitConnected)}
            </HostStateId.Provider>
          </div>
        )}
      </section>
      {/* While another destination is chosen, the current one's notes wait: they are about the site being left. */}
      {(!!binding || !!hosting.connections) && !notesFirst && !(changing && boundReady) && afterTarget && (
        <div className="publish-after-target">{afterTarget}</div>
      )}
      {/* Named destinations (#4559): Staging and the like, published apart from Production, with or without a
          Production target: an alias on it is offered only once it is a static Pages project or Netlify site. After the
          task at hand and its checks, so a first publish never reads them as a step it needs. */}
      {!(changing && boundReady) &&
        ((binding && binding.provider !== 'web-server') || connections?.some((c) => c.provider !== 'web-server' && c.connected)) && (
          <PublishDestinations
            binding={binding && binding.provider !== 'web-server' ? binding : null}
            mode={mode}
            connections={connections ?? null}
            disabled={locked || domains.readOnly || hosting.busy || hosting.checking || !!pendingTarget}
            uploading={!!stageSaid}
          />
        )}
      {/* Outside Developer mode the site type is picked for the author, so it is said last, only when there is something
          to say. */}
      {!modeChoice && modeSection}
      <p className="publish-lock-in" data-testid="publish-lock-in" hidden={hosting.busy}>
        Your published website keeps working if you stop using or uninstall SiteOrigin Studio.
      </p>
    </div>
  );
}
