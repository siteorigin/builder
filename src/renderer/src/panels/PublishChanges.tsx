/**
 * The toolbar's Publish button (#2497) and, once the project publishes to a host, its Publish changes (#2650): one
 * click publishes to the bound site, with its stages, Cancel publish and the result in a compact popover under it.
 * Without a host to publish to, it opens the Publish dialog as before. Beside it, whether the live site is up to date
 * (#2649); with a host, that and Published (#2898) open the same popover without publishing: where the site is, when it
 * was last published, what is worth checking, Publish changes and Publish settings.
 */
import './PublishChanges.css';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ChevronDown,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Copy,
  ExternalLink,
  Info,
  LoaderCircle,
  TriangleAlert,
  Upload,
  X
} from 'lucide-react';
import { api, getState, setState, useStore, type State } from '../store';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { ignoreHeldKey } from '../components/ui';
import { cancelHostingRun, forgetHostingOutcome, hostingStageText, keepOutcome, type HostingRunView } from '../lib/hosting-run';
import { openPublishDialog, publishChanges, publishesInOneClick } from '../lib/publish-changes';
import { useNewEntryFormShown } from '../lib/new-entry';
import { cancelDestinationRun, forgetDestinationOutcome, publishToDestination } from '../lib/destination-run';
import type { PublishDestinationStatus } from '@shared/api';
import { publishStopsNow, worthChecking } from '../lib/publish-readiness';
import {
  publishButtonLabel,
  publishedAgo,
  publishedDay,
  publishedWhen,
  publishStateDetail,
  publishStateWords,
  worthCheckingText
} from '../lib/publish-state';
// The publish dialog's code loads the first time it shows (Deferred.tsx); the stylesheets this reached through it keep
// their place in the editor's, so the cascade is the same before and after it loads.
import './WebServerPanel.css';
import '../components/PasswordHostGuides.css';

import { formTestLine } from '../lib/form-tests';
import { PublishedChangesList } from '../components/PublishedChangesList';
import { branchName } from '../lib/canvas-branch';
import { useCanvasBranch } from './CanvasBranchStatus';
import { CopiedAddress, useCopyAddress } from './CopyAddress';

/** The publish under way for the shown project, or the last one's outcome, whoever started it. */
// A preview's result (#3882) is the Publish dialog's alone: the toolbar speaks of the live site.
const shownRun = (s: Pick<State, 'hostingRun' | 'snapshot'>): HostingRunView | null =>
  s.hostingRun && s.hostingRun.opening === s.snapshot?.workspaceKey && !(s.hostingRun.preview && !s.hostingRun.busy) ? s.hostingRun : null;

/**
 * What the popover shows, if it shows: a publish under way or what it came to, or, asked for from the state or from
 * Published, the site as it stands. Never over a dialog: one opened over a result shown on its own (no focus in it to
 * lose) would leave it in reach.
 */
const popoverView = (s: Pick<State, 'hostingRun' | 'snapshot' | 'publishOpen' | 'modal'>): 'run' | 'site' | null => {
  if (!s.publishOpen || s.modal) return null;
  if (shownRun(s)) return 'run';
  return s.publishOpen === 'inspect' && s.snapshot?.publishStatus?.hostTarget ? 'site' : null;
};

/** The state's icon: its shape says it as well as its colour. */
function StateMark({ state, checkFailed }: { state: 'live' | 'changes' | 'never'; checkFailed?: boolean }) {
  if (state !== 'never' && checkFailed) return <TriangleAlert aria-hidden className="is-warn" />;
  if (state === 'live') return <CircleCheck aria-hidden className="is-live" />;
  if (state === 'changes') return <CircleDot aria-hidden />;
  return <CircleDashed aria-hidden />;
}

/**
 * The state beside the main button, and the main button. The state says where the live site stands, and when and where
 * it was last published (#2649); the button says only what to do next: Publish, Publish changes or Publishing… (#2898),
 * and is gone while the site is up to date, when the state alone is the control. With a host, the state opens the
 * popover on the site as it stands, and the button publishes.
 */
export function PublishControls({
  keys,
  unpublished,
  unpublishedNote,
  compact
}: {
  keys: (shortcut: string) => string;
  unpublished: boolean;
  unpublishedNote: string;
  /** Too little room for the state's two lines: its word alone. */ compact: boolean;
}) {
  const known = useStore((s) => s.snapshot?.publishStatus ?? null);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const oneClick = useStore(publishesInOneClick);
  // With a host published to in one click, the state is that host's, as the button beside it and the popover are: a Git
  // repository published to since is the dialog's to speak of.
  const status = useMemo<typeof known>(() => {
    const host = known?.hostTarget;
    if (!known || !host || !oneClick) return known;
    return {
      ...known,
      state: host.state,
      by: 'host',
      host: host.host,
      site: host.site,
      address: host.url ?? host.site,
      branch: undefined,
      publishedAt: host.publishedAt,
      checkFailed: host.checkFailed
    };
  }, [known, oneClick]);
  const site = status?.hostTarget?.site ?? '';
  const running = useStore((s) => !!shownRun(s)?.busy);
  const view = useStore(popoverView);
  const open = !!view;
  const trigger = useRef<HTMLButtonElement>(null);
  const stateButton = useRef<HTMLButtonElement>(null);
  // Where the popover hangs: under the main button, or under the state while it is the only control.
  const anchor = useMemo<React.RefObject<HTMLButtonElement | null>>(
    () => ({
      get current() {
        return trigger.current ?? stateButton.current;
      }
    }),
    []
  );
  // The button that opened the popover, which focus goes back to when it is put away.
  const opener = useRef<HTMLButtonElement | null>(null);
  // Whether that press came from the keyboard (a click with no pointer behind it).
  const byKey = useRef(false);
  const id = useId();
  // The site as it stands is asked for in this project only, and while nothing covers it: another project opened since,
  // a dialog opened over it (⌘E) or the toolbar gone (a live session joined) put it away for good.
  const covered = useStore((s) => !!s.modal);
  useEffect(() => {
    if (getState().publishOpen === 'inspect') setState({ publishOpen: false });
  }, [opening, covered]);
  useEffect(() => () => void (getState().publishOpen === 'inspect' && setState({ publishOpen: false })), []);
  const label = publishButtonLabel(status, running);
  const changes = oneClick || running;
  // What the button does, in words; its shortcut is the tooltip's keycaps (Publish changes has a key of its own).
  const what = running
    ? 'Show the publish under way'
    : changes
      ? `${status?.hostTarget?.state === 'never' ? 'Publish your website' : 'Publish every saved change'} to ${site}.\n${keys('⌘E')} opens the Publish dialog`
      : 'Publish your website';
  // A forked conversation's design on the canvas (#5406): Publish opens the dialog, which names it, first.
  const branch = useCanvasBranch();
  const branchNote = branch ? `The canvas shows the design branch ${branchName(branch)}, so the Publish dialog opens first` : null;
  const shortcut = running ? undefined : changes ? 'publishChanges' : 'publish';
  /** Put away from its button: what a publish came to is seen, as when it is closed, so the next opening starts clean. */
  const putAway = () => {
    setState({ publishOpen: false });
    forgetHostingOutcome();
  };
  /** Show the site as it stands, or the publish under way; again, put it away. */
  const toggle = (from: HTMLButtonElement | null) => {
    if (open) return putAway();
    opener.current = from;
    setState({ publishOpen: running ? 'focus' : 'inspect' });
  };
  // Publish and Publish changes always publish, whatever the popover shows: a result left open is replaced by the run.
  const press = () => {
    if (!changes) return openPublishDialog();
    if (running) return toggle(trigger.current);
    opener.current = trigger.current;
    publishChanges();
  };
  // The post writer's own action comes first (Add to next publish, or reviewing text saved elsewhere), a new entry's
  // Create draft while its form shows, and placing the image Assets shows: Publish stays, outlined, so one button is
  // filled at a time. Publishing… keeps its fill, since it is the progress.
  const naming = useNewEntryFormShown();
  const deferred = (useStore((s) => s.writerPrimary || s.assetPrimary) || naming) && !running;
  const checkFailed = !!status && status.state !== 'never' && !!status.checkFailed;
  // While it publishes, the button is the progress and the state waits.
  const stateShown = !!status && !running;
  return (
    <>
      {/* The bound target's state (#2649): its word and when and where where there is room, else its word alone. */}
      {stateShown && (
        // Named by its full words (the aria-label), so the bubble repeats them for the eye alone.
        <Tooltip label={publishStateDetail(status)}>
          <button
            ref={stateButton}
            className="publish-state"
            data-testid="publish-state"
            data-state={status.state}
            data-check-failed={checkFailed || undefined}
            data-compact={compact || undefined}
            data-menu={oneClick || undefined}
            aria-label={publishStateDetail(status)}
            aria-haspopup={oneClick ? 'dialog' : undefined}
            aria-expanded={oneClick ? view === 'site' || (open && !label) : undefined}
            aria-controls={open ? id : undefined}
            // A Git repository is published from the dialog.
            onClick={(e) => (
              (byKey.current = e.detail === 0),
              oneClick ? toggle(stateButton.current) : setState({ modal: { kind: 'export' } })
            )}
          >
            <StateMark state={status.state} checkFailed={checkFailed} />
            <span className="publish-state-words">
              <strong>{publishStateWords({ state: status.state, checkFailed }, compact)}</strong>
              {/* Edits over a failed check: the second line says why the chip is amber. */}
              {!compact && (
                <small>
                  {status.state === 'changes' && checkFailed
                    ? `Check failed on ${status.host}`
                    : status.publishedAt
                      ? `${publishedWhen(status.publishedAt)} on ${status.host}`
                      : status.host}
                </small>
              )}
            </span>
            {oneClick && <ChevronDown aria-hidden className="publish-state-more" />}
          </button>
        </Tooltip>
      )}
      {label && (
        <Tooltip
          shortcut={shortcut}
          state={[unpublished && !status ? `${what}\n${unpublishedNote}` : what, !running && changes ? branchNote : null]
            .filter(Boolean)
            .join('\n')}
        >
          <button
            ref={trigger}
            className={`btn btn-sm${deferred ? '' : ' btn-primary'} export-btn`}
            data-testid="publish-button"
            data-one-click={changes || undefined}
            aria-haspopup={changes ? 'dialog' : undefined}
            aria-expanded={changes ? view === 'run' : undefined}
            aria-controls={open ? id : undefined}
            data-unexported={unpublished || undefined}
            onClick={(e) => ((byKey.current = e.detail === 0), press())}
            {...ignoreHeldKey}
          >
            {running ? <LoaderCircle className="spin" /> : <Upload />} {label}
            {/* The export's own mark (#2137): with a target, the state beside the button says it in words. */}
            {unpublished && !status && !running && <span className="export-unexported-dot" aria-hidden />}
          </button>
        </Tooltip>
      )}
      {/* Always mounted, so a toolbar publish is heard from its first stage to its result, whether or not the popover
          is open or has focus: once per stage, once with the verdict; what needs the author, as an alert. */}
      <PublishAnnouncer quiet={covered} />
      {view && <PublishPopover id={id} trigger={anchor} triggers={[trigger, stateButton]} opener={opener} openedByKey={byKey} />}
    </>
  );
}

/**
 * What a toolbar publish says to a screen reader, from always-mounted regions: each stage as it starts, then the verdict
 * once, and what needs the author (a failure, a failed check, a question) as an alert. File counts are never in it.
 */
function PublishAnnouncer({ quiet }: { /** The Publish dialog is open and says the run itself. */ quiet: boolean }) {
  const run = useStore(shownRun);
  const said = run?.busy
    ? hostingStageText(
        run.finalizing && run.progress?.stage !== 'smoke' && run.progress?.stage !== 'after-scripts' ? { stage: 'finalize' } : run.progress,
        run.host,
        run.stopping,
        !!run.preview
      ).title
    : '';
  const outcome = run && !run.busy ? run.outcome : null;
  const status = quiet
    ? ''
    : outcome?.kind === 'live' && !outcome.unverified
      ? outcome.upToDate
        ? `The live site on ${outcome.host} is already up to date.`
        : `Your changes are live on ${outcome.host}.`
      : outcome?.kind === 'cancelled' || outcome?.kind === 'replace' || outcome?.kind === 'trust' || outcome?.kind === 'existing-site'
        ? outcome.message
        : said;
  const alert = quiet
    ? ''
    : outcome?.kind === 'live' && outcome.unverified
      ? `Published to ${outcome.host}, but a check found a problem. ${outcome.unverified}${outcome.afterPublishIssue ? ` ${outcome.afterPublishIssue}` : ''}`
      : outcome?.kind === 'live' && outcome.afterPublishIssue
        ? outcome.afterPublishIssue
        : outcome?.kind === 'failed'
          ? outcome.message
          : '';
  return (
    <>
      <span className="sr-only" role="status" data-testid="publish-toolbar-status">
        {status}
      </span>
      <span className="sr-only" role="alert" data-testid="publish-toolbar-alert">
        {alert}
      </span>
    </>
  );
}

/** A live address in the popover, once, with what to do with it: open it, copy it. */
function SiteAddress({
  url,
  primary,
  copy: copyShown = true,
  open = 'Open live site',
  children
}: {
  url: string;
  primary: boolean;
  /** What the open button says: a named destination's own (#4559), never the live site's. */ open?: string;
  /** Copy address, beside Open live site: left out where another action needs its place. */ copy?: boolean;
  /** More actions, after Copy address. */ children?: React.ReactNode;
}) {
  const addressId = useId();
  const [copied, copy] = useCopyAddress();
  return (
    <div className="publish-popover-site">
      <span className="publish-popover-address" id={addressId} data-testid="publish-receipt-url">
        <bdi dir="ltr">{url}</bdi>
      </span>
      <div className="publish-popover-actions">
        <button
          type="button"
          className={`btn btn-sm${primary ? ' btn-primary' : ''}`}
          aria-describedby={addressId}
          onClick={() => void api.app.openExternal(url)}
        >
          <ExternalLink aria-hidden /> {open}
        </button>
        {copyShown && (
          <button type="button" className="btn btn-sm" aria-describedby={addressId} onClick={() => copy(url)}>
            <Copy aria-hidden /> {copied === 'yes' ? 'Copied' : 'Copy address'}
          </button>
        )}
        {children}
      </div>
      <CopiedAddress copied={copied} quietSuccess />
    </div>
  );
}

/** What a destination's row says of it: its own publish under way or come to, else its state from its own receipt. */
function destinationLine(row: PublishDestinationStatus, run: State['destinationRun']): string {
  const mine = run?.destinationId === row.id ? run : null;
  if (mine?.busy) return mine.stopping ? 'Canceling the publish…' : 'Publishing…';
  if (mine?.outcome?.kind === 'published') return mine.outcome.upToDate ? 'Already up to date' : 'Published just now';
  if (mine?.outcome) return mine.outcome.message;
  const when = row.publishedAt ? publishedDay(row.publishedAt) : null;
  if (row.state === 'never') return `Not published yet, publishes to ${row.site} on ${row.host}`;
  if (row.state === 'live') return when ? `Up to date, published ${when}` : 'Up to date';
  return when ? `Has edits that aren’t published to it, last published ${when}` : 'Has edits that aren’t published to it';
}

/**
 * The named destinations (#4559), after Production in the Publish menu: each with its own state, address and time of
 * its last publish, and its own Publish. Publishing to one never changes what the live site serves.
 */
function DestinationRows({ rows, readOnly }: { rows: readonly PublishDestinationStatus[]; readOnly: boolean }) {
  const run = useStore((s) => s.destinationRun);
  const hosting = useStore((s) => !!s.hostingRun?.busy);
  const busy = hosting || !!run?.busy;
  useEffect(() => () => forgetDestinationOutcome(), []);
  return (
    <div className="publish-popover-destinations" data-testid="publish-popover-destinations">
      <h3 className="publish-popover-section">Destinations</h3>
      <ul>
        {rows.map((row) => {
          const mine = run?.destinationId === row.id ? run : null;
          const failed = mine?.outcome?.kind === 'failed';
          const url = mine?.outcome?.kind === 'published' && mine.outcome.url ? mine.outcome.url : row.url;
          return (
            <li key={row.id} className="publish-popover-destination" data-testid="publish-popover-destination" data-state={row.state}>
              <span className="publish-popover-when-row">
                <strong>{row.name}</strong>
                {mine?.busy ? (
                  <button
                    type="button"
                    className="link-btn"
                    disabled={mine.finalizing || mine.stopping}
                    onClick={cancelDestinationRun}
                    {...ignoreHeldKey}
                  >
                    Cancel publish
                  </button>
                ) : (
                  !readOnly && (
                    <button
                      type="button"
                      className="link-btn"
                      aria-disabled={busy || undefined}
                      onClick={() => !busy && void publishToDestination(row.id, row.name)}
                      {...ignoreHeldKey}
                    >
                      Publish to {row.name}
                    </button>
                  )
                )}
              </span>
              <span
                className={failed ? 'scope-note danger publish-popover-note' : 'share-quiet publish-popover-line'}
                role={failed ? 'alert' : undefined}
              >
                {destinationLine(row, run)}
              </span>
              {url && <SiteAddress url={url} primary={false} open={`Open ${row.name}`} />}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function PublishPopover({
  id,
  trigger,
  triggers,
  opener,
  openedByKey
}: {
  id: string;
  /** Opened from the keyboard: focus goes to a control, where it is seen. */ openedByKey: React.RefObject<boolean>;
  /** The main button, which it is placed under. */ trigger: React.RefObject<HTMLButtonElement | null>;
  /** The buttons that open and close it: a press on one is theirs. */ triggers: ReadonlyArray<React.RefObject<HTMLButtonElement | null>>;
  opener: React.RefObject<HTMLButtonElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const run = useStore(shownRun);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const status = useStore((s) => s.snapshot?.publishStatus ?? null);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const destinations = status?.destinations ?? [];
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const onTrigger = (t: Node) => triggers.some((r) => r.current?.contains(t));
  const close = (back: boolean) => {
    setState({ publishOpen: false });
    // What it came to is seen: the next click publishes again, from a clean popover. A failure or a question the host
    // asked outlives a click elsewhere, which may not have been to read it: the state opens on it again until it is
    // closed, or the next publish replaces it.
    // Read as it is now: the press elsewhere is heard by a listener set up when the popover first opened.
    const now = shownRun(getState());
    const settled = !now || now.busy || !now.outcome || now.outcome.kind === 'live' || now.outcome.kind === 'cancelled';
    if (back || settled) forgetHostingOutcome();
    // Back where the person was: their button's tooltip has nothing new to say.
    // Back where the person was, or, put away by a press on nothing that takes focus, back on its button.
    requestAnimationFrame(() => {
      if (!back && document.activeElement !== document.body) return;
      const to = opener.current?.isConnected ? opener.current : trigger.current;
      if (to) quietFocus(to);
    });
  };
  // Opened, focus goes into it so Escape and Cancel publish are a key away, unless it came back on its own with a
  // result. A press anywhere else puts it away.
  const mode = useStore((s) => s.publishOpen);
  // Opened, or turned from the site as it stands into a publish started from the toolbar's button: focus comes in.
  useEffect(() => {
    if (mode !== 'focus' && mode !== 'inspect') return;
    const first = openedByKey.current
      ? box.current?.querySelector<HTMLElement>(
          '.publish-popover-body button:not(:disabled):not(.publish-popover-quiet):not(.publish-popover-details), .publish-popover-row'
        )
      : null;
    (first ?? box.current)?.focus({ preventScroll: true });
  }, [mode]);
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target instanceof Node ? e.target : null;
      if (!t || box.current?.contains(t) || onTrigger(t)) return;
      close(false);
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // Below the button, its right edge with the button's, kept 8px inside the window.
  useLayoutEffect(() => {
    const place = () => {
      const el = box.current;
      const a = trigger.current?.getBoundingClientRect();
      if (!el || !a) return;
      const w = el.offsetWidth;
      const left = Math.max(8, Math.min(a.right - w, window.innerWidth - w - 8));
      const top = a.bottom + 6;
      setPos((p) => (p && p.left === left && p.top === top ? p : { left, top }));
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  });
  // Cancel publish goes once the publish ends: focus that was on it stays in the popover rather than on the page.
  const busy = !!run?.busy;
  useLayoutEffect(() => {
    if (!busy && document.activeElement === document.body && getState().publishOpen === 'focus')
      box.current?.focus({ preventScroll: true });
  }, [busy]);
  // What is worth checking on the website (#2898), one per kind, as the dialog lists it: worked out while nothing is
  // under way, for the host it went to when that is known.
  const project = useStore((s) => s.snapshot?.state);
  const kept = useStore((s) => s.keptSamples);
  const syncs = useStore((s) => s.snapshot?.sourceSyncStatus);
  const provider = run?.provider ?? status?.hostTarget?.provider;
  const review = useMemo(
    () => (busy || !project ? [] : worthChecking(publishStopsNow(getState(), provider))),
    [busy, project, kept, syncs, provider]
  ); // eslint-disable-line react-hooks/exhaustive-deps
  const target = status?.hostTarget;
  if (!run && !target) return null;
  const said = run?.busy
    ? hostingStageText(
        run.finalizing && run.progress?.stage !== 'smoke' && run.progress?.stage !== 'after-scripts' ? { stage: 'finalize' } : run.progress,
        run.host,
        run.stopping,
        !!run.preview
      )
    : null;
  const outcome = run && !run.busy ? run.outcome : null;
  const details = () => {
    keepOutcome(opening, outcome, run?.provider ?? null);
    forgetHostingOutcome();
    openPublishDialog('outcome');
  };
  /**
   * The dialog, at `focus` when given, with what the last publish came to there too while it is still to be settled (a
   * failure, an outcome unknown, a question the host asked). A receipt stays behind View details: edits saved since
   * would make it read as what is live now.
   */
  const dialog = (focus?: Parameters<typeof openPublishDialog>[0]) => {
    if (outcome && outcome.kind !== 'live' && outcome.kind !== 'cancelled') keepOutcome(opening, outcome, run?.provider ?? null);
    forgetHostingOutcome();
    openPublishDialog(focus);
  };
  const live = outcome?.kind === 'live' ? outcome : null;
  const failed = outcome?.kind === 'failed' ? outcome : null;
  // A problem shown: what is worth checking on the website (starter details, say) waits, so Review is never read as the
  // way to fix it.
  const asks = outcome?.kind === 'replace' || outcome?.kind === 'trust' || outcome?.kind === 'existing-site';
  // The site as it stands, nothing under way or come to: the host's own, whatever a Git repository published to since.
  const site = !run && target ? target : null;
  const when = (iso: string | undefined) => (iso ? publishedAgo(iso) : null);
  const liveAt = live ? when(live.receipt.publishedAt) : null;
  const siteAt = site?.publishedAt ? publishedDay(site.publishedAt) : null;
  // The site's address, as the toolbar says it.
  const where = target?.site ?? run?.site ?? run?.host ?? '';
  const host = target?.host ?? run?.host ?? '';
  const siteCheckFailed = !!site && site.state !== 'never' && !!site.checkFailed;
  const problem = !!failed || !!live?.unverified || !!live?.afterPublishIssue || asks || siteCheckFailed;
  // The site to look at is what to do next: live as published, with nothing newer waiting to go.
  const lookFirst = siteCheckFailed && site?.state === 'live';
  // Once it was ever published, a publish that didn't go out left what visitors see as it was.
  const untouched = status?.hostTarget?.publishedAt ? ' Your live site hasn’t changed.' : '';
  // The verdict, with the mark that says it as well as its colour: the head of every view.
  const [title, mark]: [string, React.ReactNode] = run?.busy
    ? [`Publishing to ${where}`, null]
    : live
      ? live.unverified
        ? ['Published, but a check found a problem', <TriangleAlert key="m" aria-hidden className="is-warn" />]
        : live.afterPublishIssue
          ? ['Published, but a script after it failed', <TriangleAlert key="m" aria-hidden className="is-warn" />]
          : live.upToDate
            ? ['Already up to date', <CircleCheck key="m" aria-hidden className="is-live" />]
            : ['Your changes are live', <CircleCheck key="m" aria-hidden className="is-live" />]
      : outcome?.kind === 'cancelled'
        ? ['Publish canceled', <Info key="m" aria-hidden />]
        : outcome?.kind === 'replace' || outcome?.kind === 'trust' || outcome?.kind === 'existing-site'
          ? ['Not published yet', <TriangleAlert key="m" aria-hidden className="is-warn" />]
          : failed
            ? failed.code === 'outcome-unknown'
              ? ['We couldn’t confirm your changes are live', <TriangleAlert key="m" aria-hidden className="is-warn" />]
              : ['Publishing failed', <CircleAlert key="m" aria-hidden className="is-danger" />]
            : site
              ? siteCheckFailed && site.state === 'live'
                ? ['Published, but a check found a problem', <TriangleAlert key="m" aria-hidden className="is-warn" />]
                : site.state === 'live'
                  ? ['Your website is up to date', <CircleCheck key="m" aria-hidden className="is-live" />]
                  : site.state === 'changes'
                    ? ['You have edits that aren’t live yet', <CircleDot key="m" aria-hidden className="is-changes" />]
                    : ['Your website isn’t live yet', <CircleDashed key="m" aria-hidden className="is-never" />]
              : [where, null];
  return createPortal(
    <div
      ref={box}
      id={id}
      className="share-popover publish-popover"
      role="dialog"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      data-testid="publish-popover"
      data-view={run ? (run.busy ? 'running' : 'outcome') : 'site'}
      data-outcome={
        outcome
          ? outcome.kind === 'failed'
            ? outcome.code
            : live?.unverified
              ? 'smoke-failed'
              : live?.upToDate
                ? 'up-to-date'
                : outcome.kind
          : undefined
      }
      style={pos ?? { right: 8, top: 52, opacity: 0 }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        // Focus that went nowhere (Cancel publish gone once the publish ended) is put back on the popover itself.
        if (!to)
          return void requestAnimationFrame(
            () => box.current && document.activeElement === document.body && box.current.focus({ preventScroll: true })
          );
        // Tabbed away: put away as a click elsewhere puts it, its result seen.
        if (!e.currentTarget.contains(to) && !onTrigger(to)) close(false);
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }}
    >
      <div className="share-head">
        <h2 id={`${id}-title`} className="publish-popover-title">
          {mark}
          <span>{title}</span>
        </h2>
        <Tooltip label="Close">
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => close(true)}>
            <X />
          </button>
        </Tooltip>
      </div>
      <div className="share-body publish-popover-body">
        {said && run && (
          <>
            <div className="publish-popover-stage" data-testid="publish-popover-stage" data-bar={run.progress?.total ? '' : undefined}>
              {!run.progress?.total && <LoaderCircle className="spin" aria-hidden />}
              <span>
                {/* Announced by the toolbar's announcer as each stage starts; the count, file by file, is read when reached. */}
                <span className="publish-popover-said">
                  <strong>{said.title}</strong>
                  <span className="share-quiet">{said.hint}</span>
                </span>
                {said.count && <span className="publish-popover-count">{said.count}</span>}
                {run.progress?.total ? (
                  <progress className="publish-popover-bar" max={run.progress.total} value={run.progress.done ?? 0} aria-hidden />
                ) : null}
              </span>
            </div>
            <div className="publish-popover-actions is-end">
              <button
                type="button"
                className="btn btn-sm"
                disabled={run.finalizing || run.stopping}
                onClick={cancelHostingRun}
                {...ignoreHeldKey}
              >
                {run.stopping ? 'Canceling…' : 'Cancel publish'}
              </button>
            </div>
          </>
        )}
        {live && (
          <div className="publish-popover-outcome">
            <span className="publish-popover-when-row">
              <span className="share-quiet publish-popover-when">
                {liveAt ? `Published ${liveAt} on ${host || live.host}` : host || live.host}
              </span>
              {(live.unverified ||
                live.afterPublishIssue ||
                live.upToDate ||
                live.notes.length > 0 ||
                live.firstPublish ||
                live.formTests.length > 0 ||
                live.backup) && (
                <button
                  type="button"
                  className="link-btn publish-popover-details"
                  onClick={details}
                  aria-label={
                    live.notes.length > 0 ? `View details: ${live.notes.length} ${live.notes.length === 1 ? 'note' : 'notes'}` : undefined
                  }
                >
                  {live.notes.length > 0 ? `View details (${live.notes.length})` : 'View details'}
                </button>
              )}
            </span>
            {live.unverified && (
              <p className="scope-note site publish-popover-note" data-testid="publish-unverified">
                {live.unverified}
              </p>
            )}
            {/* A script run after publishing that failed (#4560): the site is published all the same. */}
            {live.afterPublishIssue && (
              <p className="scope-note site publish-popover-note" data-testid="publish-scripts-failed">
                {live.afterPublishIssue}
              </p>
            )}
            {live.laterEdits && (
              <p className="scope-note site publish-popover-note" data-testid="publish-later-edits">
                {!live.unverified && <TriangleAlert aria-hidden />}
                <span>Changes saved while it was being built aren’t live yet. Publish again to put them online.</span>
              </p>
            )}
            {/* Nothing sent (#2651): Publish anyway is in the dialog, behind View details. */}
            {live.upToDate && (
              <span className="publish-popover-line share-quiet" data-testid="publish-up-to-date">
                Nothing was sent: the website builds the same as what {live.host} serves.
              </span>
            )}
            {/* The forms new or changed in it (#2657): a test sent from them, as the dialog's receipt asks. */}
            {live.formTests.length > 0 && (
              <span className="publish-popover-line" data-testid="publish-form-tests">
                {formTestLine(live.formTests)}
              </span>
            )}
            {/* What a publish to a web server replaced was backed up first (#2659): shown, with Show backup, in the dialog. */}
            {live.backup && (
              <span className="publish-popover-line" data-testid="publish-popover-backup">
                {live.backup.files === 1 ? 'The file it replaced was' : `The ${live.backup.files} files it replaced were`} backed up first.
              </span>
            )}
            {/* The one accent: the live site to look at, unless later edits wait (Publish changes, above, is then the one). */}
            {live.unverified && !live.laterEdits ? (
              // Look, then publish again: the note's two steps, as the site view offers them when reopened.
              <SiteAddress url={live.receipt.url} primary copy={false}>
                <button type="button" className="btn btn-sm" onClick={publishChanges} {...ignoreHeldKey}>
                  Publish again
                </button>
              </SiteAddress>
            ) : (
              <SiteAddress url={live.receipt.url} primary={!live.laterEdits && !live.upToDate} />
            )}
          </div>
        )}
        {outcome?.kind === 'cancelled' && <p className="publish-popover-outcome publish-popover-line">{outcome.message}</p>}
        {failed && (
          <div className="publish-popover-outcome">
            <p className={`scope-note ${failed.code === 'outcome-unknown' ? 'site' : 'danger'} publish-popover-note`}>
              {failed.message}
              {failed.code === 'outcome-unknown' ? '' : untouched}
            </p>
            <div className="publish-popover-actions">
              <button type="button" className="btn btn-sm" onClick={details}>
                View details
              </button>
            </div>
          </div>
        )}
        {/* The site serves what this project did not put there (#2656): never replaced from here, only once the author
            confirms it in the dialog, where Replace live site, Keep live site and Open live site are. A web server's
            question (#2659): its identity to accept, or the website already in its folder, answered only in the dialog. */}
        {asks && (
          <div className="publish-popover-outcome">
            <p className="scope-note site publish-popover-note">{outcome.message}</p>
            <div className="publish-popover-actions">
              <button type="button" className="btn btn-sm" onClick={details}>
                {outcome.kind === 'replace' ? 'Review live site' : outcome.kind === 'trust' ? 'Check the server' : 'Choose what to do'}
              </button>
            </div>
          </div>
        )}
        {run && !said && !outcome && <p className="share-quiet publish-popover-line">Nothing to show.</p>}
        {/* The site as it stands (#2898): from the state, without publishing. */}
        {site && destinations.length > 0 && <h3 className="publish-popover-section">Production</h3>}
        {site && (
          <div className="publish-popover-outcome" data-testid="publish-popover-site">
            <span className="publish-popover-when-row">
              <span className="share-quiet publish-popover-when">
                {siteAt ? `Last published to ${site.host} ${siteAt}` : `Publishes to ${site.site} on ${site.host}`}
              </span>
              {/* Up to date, there is nothing to send: publishing again is still a click away, quietly. */}
              {site.state === 'live' && !lookFirst && (
                <button type="button" className="link-btn publish-popover-quiet" onClick={publishChanges} {...ignoreHeldKey}>
                  Publish again
                </button>
              )}
            </span>
            {/* What the check after the last publish found, until the next publish checks again. */}
            {siteCheckFailed && (
              <p className="scope-note site publish-popover-note" data-testid="publish-popover-check-failed">
                {!lookFirst && <TriangleAlert aria-hidden />}
                <span>{site.checkFailed}</span>
              </p>
            )}
            {/* Publish and Publish changes are the toolbar's button, beside the state: the popover doesn't repeat them. Up
                to date with a failed check there is none, so Publish again is a button here, after the look. */}
            {site.url &&
              site.publishedAt &&
              (lookFirst ? (
                <SiteAddress url={site.url} primary copy={false}>
                  <button type="button" className="btn btn-sm" onClick={publishChanges} {...ignoreHeldKey}>
                    Publish again
                  </button>
                </SiteAddress>
              ) : (
                <SiteAddress url={site.url} primary={false} />
              ))}
          </div>
        )}
        {/* What changed since the last publish there (#5310), each page and post a click away: with the site as it stands,
            and after a publish that didn't go out, which left those edits waiting. */}
        {target?.state === 'changes' && target.changes && (site || failed || outcome?.kind === 'cancelled') && (
          <PublishedChangesList changes={target.changes} onOpen={() => close(false)} className="publish-popover-changes" />
        )}
        {/* Named destinations (#4559), after Production, each tracked on its own. */}
        {site && destinations.length > 0 && <DestinationRows rows={destinations} readOnly={readOnly} />}
      </div>
      {/* What the dialog lists as worth checking (#2898), counted by kind; Review opens it at the first. */}
      {review.length > 0 && !problem && (
        <button
          type="button"
          className="publish-popover-row publish-popover-review"
          data-testid="publish-worth-checking"
          onClick={() => dialog(review[0].at)}
        >
          <span>{worthCheckingText(review.length)}</span>
          <span className="publish-popover-review-go">Review</span>
        </button>
      )}
      {/* The host, its account, the domain and the site type: the whole dialog, in every state. */}
      <button
        type="button"
        className="publish-popover-row publish-popover-settings"
        data-testid="publish-settings"
        onClick={() => dialog()}
      >
        <span>Publish settings</span>
        <ChevronRight aria-hidden />
      </button>
    </div>,
    document.body
  );
}
