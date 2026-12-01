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
import { ChevronRight, CircleAlert, CircleArrowUp, CircleCheck, CircleDashed, Info, LoaderCircle, TriangleAlert, Upload, X } from 'lucide-react';
import { getState, setState, useStore, type State } from '../store';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { cancelHostingRun, forgetHostingOutcome, keepOutcome, type HostingRunView } from '../lib/hosting-run';
import { openPublishDialog, publishChanges, publishesInOneClick } from '../lib/publish-changes';
import { publishStopsNow, worthChecking } from '../lib/publish-readiness';
import { PUBLISH_STATE_LABELS, publishButtonLabel, publishedAgo, publishedWhen, publishStateDetail, worthCheckingText } from '../lib/publish-state';
import { hostingStageText, LiveReceipt, liveTitle } from './PublishPanel';
import { listedPages } from '../lib/form-tests';

/** The publish under way for the shown project, or the last one's outcome, whoever started it. */
const shownRun = (s: Pick<State, 'hostingRun' | 'snapshot'>): HostingRunView | null => (s.hostingRun && s.hostingRun.opening === s.snapshot?.workspaceKey ? s.hostingRun : null);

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

/** An address as the toolbar says it: its host alone. */
const addressOf = (url: string): string => {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
};


/**
 * The state beside the main button, and the main button: Publish, Publish changes, Publishing… or Published. With a
 * host, the state and Published open the popover on the site as it stands; Publish changes publishes.
 */
export function PublishControls({ keys, unpublished, unpublishedNote, compact }: { keys: (shortcut: string) => string; unpublished: boolean; unpublishedNote: string; /** Too little room for the state's words: its icon alone. */ compact: boolean }) {
  const status = useStore((s) => s.snapshot?.publishStatus ?? null);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const oneClick = useStore(publishesInOneClick);
  const site = status?.hostTarget?.site ?? '';
  const running = useStore((s) => !!shownRun(s)?.busy);
  const view = useStore(popoverView);
  const open = !!view;
  const trigger = useRef<HTMLButtonElement>(null);
  const stateButton = useRef<HTMLButtonElement>(null);
  // The button that opened the popover, which focus goes back to when it is put away.
  const opener = useRef<HTMLButtonElement | null>(null);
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
  const what =
    label === 'Publishing…'
      ? 'Show the publish under way'
      : label === 'Published'
        ? `Your website on ${site} is up to date. Show where it is published (${keys('⌘E')} opens the Publish dialog)`
        : changes
          ? `Publish your changes to ${site}. ${keys('⌘E')} opens the Publish dialog`
          : 'Publish your website';
  // The key of what the button does: Published only shows the site's state, and ⌘E (named in its words) opens another dialog.
  const shortcut = label === 'Publishing…' || label === 'Published' ? undefined : changes ? 'publishChanges' : 'publish';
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
  const press = () => {
    if (!changes) return openPublishDialog();
    if (label !== 'Publish changes') return toggle(trigger.current);
    // A publish, or what one came to, is put away; the site as it stands gives way to the publish.
    if (view === 'run') return putAway();
    opener.current = trigger.current;
    publishChanges();
  };
  return (
    <>
      {/* The bound target's state (#2649): in words where there is room, else its icon, with the words on hover. */}
      {status && (
        // Named by its full words (the aria-label), so the bubble repeats them for the eye alone.
        <Tooltip label={publishStateDetail(status)}>
          <button
            ref={stateButton}
            className="publish-state"
            data-testid="publish-state"
            data-state={status.state}
            data-compact={compact || undefined}
            aria-label={publishStateDetail(status)}
            aria-haspopup={oneClick ? 'dialog' : undefined}
            aria-expanded={oneClick ? open : undefined}
            aria-controls={open ? id : undefined}
            // A Git repository is published from the dialog.
            onClick={() => (oneClick ? toggle(stateButton.current) : setState({ modal: { kind: 'export' } }))}
          >
            {status.state === 'live' ? <CircleCheck aria-hidden /> : status.state === 'changes' ? <CircleArrowUp aria-hidden /> : <CircleDashed aria-hidden />}
            {!compact && (
              <span className="publish-state-words">
                <strong>{PUBLISH_STATE_LABELS[status.state]}</strong>
                <small>{status.publishedAt ? `${publishedWhen(status.publishedAt)} · ${status.host}` : status.host}</small>
              </span>
            )}
          </button>
        </Tooltip>
      )}
      <Tooltip shortcut={shortcut} state={unpublished ? `${unpublishedNote}. ${what}` : what}>
        <button
          ref={trigger}
          className={`btn btn-sm export-btn ${label === 'Published' ? 'is-published' : 'btn-primary'}`}
          data-testid="publish-button"
          data-one-click={changes || undefined}
          aria-haspopup={changes ? 'dialog' : undefined}
          aria-expanded={changes ? open : undefined}
          aria-controls={open ? id : undefined}
          data-unexported={unpublished || undefined}
          onClick={press}
        >
          {running ? <LoaderCircle className="spin" /> : label === 'Published' ? <CircleCheck /> : <Upload />} {label}
          {unpublished && !running && label !== 'Published' && <span className="export-unexported-dot" aria-hidden />}
        </button>
      </Tooltip>
      {view && <PublishPopover id={id} trigger={trigger} triggers={[trigger, stateButton]} opener={opener} />}
    </>
  );
}

function PublishPopover({ id, trigger, triggers, opener }: { id: string; /** The main button, which it is placed under. */ trigger: React.RefObject<HTMLButtonElement | null>; /** The buttons that open and close it: a press on one is theirs. */ triggers: ReadonlyArray<React.RefObject<HTMLButtonElement | null>>; opener: React.RefObject<HTMLButtonElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const run = useStore(shownRun);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const status = useStore((s) => s.snapshot?.publishStatus ?? null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const onTrigger = (t: Node) => triggers.some((r) => r.current?.contains(t));
  const close = (back: boolean) => {
    setState({ publishOpen: false });
    // What it came to is seen: the next click publishes again, from a clean popover.
    forgetHostingOutcome();
    // Back where the person was: their button's tooltip has nothing new to say.
    if (back)
      requestAnimationFrame(() => {
        const to = opener.current?.isConnected ? opener.current : trigger.current;
        if (to) quietFocus(to);
      });
  };
  // Opened, focus goes into it so Escape and Cancel publish are a key away, unless it came back on its own with a
  // result. A press anywhere else puts it away.
  const mode = useStore((s) => s.publishOpen);
  // Opened, or turned from the site as it stands into a publish started from the toolbar's button: focus comes in.
  useEffect(() => {
    if (mode === 'focus' || mode === 'inspect') box.current?.focus({ preventScroll: true });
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
    if (!busy && document.activeElement === document.body && getState().publishOpen === 'focus') box.current?.focus({ preventScroll: true });
  }, [busy]);
  // What is worth checking on the website (#2898), one per kind, as the dialog lists it: worked out while nothing is
  // under way, for the host it went to when that is known.
  const project = useStore((s) => s.snapshot?.state);
  const kept = useStore((s) => s.keptSamples);
  const syncs = useStore((s) => s.snapshot?.sourceSyncStatus);
  const provider = run?.provider ?? status?.hostTarget?.provider;
  const review = useMemo(() => (busy || !project ? [] : worthChecking(publishStopsNow(getState(), provider))), [busy, project, kept, syncs, provider]); // eslint-disable-line react-hooks/exhaustive-deps
  const target = status?.hostTarget;
  if (!run && !target) return null;
  const said = run?.busy ? hostingStageText(run.finalizing && run.progress?.stage !== 'smoke' ? { stage: 'finalize' } : run.progress, run.host, run.stopping) : null;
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
  // The site as it stands, nothing under way or come to: the host's own, whatever a Git repository published to since.
  const site = !run && target ? target : null;
  const when = (iso: string | undefined) => (iso ? publishedAgo(iso) : null);
  const liveAt = live ? when(live.receipt.publishedAt) : null;
  const siteAt = when(site?.publishedAt);
  // The site's address, as the toolbar says it; once live, where the receipt says it went.
  const where = target?.site ?? run?.site ?? run?.host ?? '';
  const title = run?.busy
    ? `Publishing to ${where}`
    : live
      ? addressOf(live.receipt.url) || where
      : outcome?.kind === 'cancelled'
        ? 'Publish canceled'
        : outcome?.kind === 'replace' || outcome?.kind === 'trust' || outcome?.kind === 'existing-site'
          ? 'Not published yet'
          : failed
            ? failed.code === 'outcome-unknown'
              ? 'We couldn’t confirm your changes are live'
              : 'Publishing failed'
            : (site?.site ?? where);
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
      data-outcome={outcome ? (outcome.kind === 'failed' ? outcome.code : live?.unverified ? 'smoke-failed' : live?.upToDate ? 'up-to-date' : outcome.kind) : undefined}
      style={pos ?? { right: 8, top: 52, opacity: 0 }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        // Focus that went nowhere (Cancel publish gone once the publish ended) is put back on the popover itself.
        if (!to) return void requestAnimationFrame(() => box.current && document.activeElement === document.body && box.current.focus({ preventScroll: true }));
        if (!e.currentTarget.contains(to) && !onTrigger(to)) setState({ publishOpen: false });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }}
    >
      <div className="share-head">
        <h2 id={`${id}-title`}>{title}</h2>
        <Tooltip label="Close">
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => close(true)}>
            <X />
          </button>
        </Tooltip>
      </div>
      <div className="share-body publish-popover-body">
        {said && run && (
          <>
            <div className="publish-popover-stage" role="status" data-testid="publish-popover-stage">
              <LoaderCircle className="spin" aria-hidden />
              <span>
                <strong>{said.title}</strong>
                <span className="share-quiet">{said.hint}</span>
                {said.count && <span className="publish-popover-count">{said.count}</span>}
              </span>
            </div>
            <div className="publish-popover-actions">
              <button type="button" className="btn btn-sm" disabled={run.finalizing || run.stopping} onClick={cancelHostingRun}>
                {run.stopping ? 'Canceling…' : 'Cancel publish'}
              </button>
            </div>
          </>
        )}
        {live && (
          <div role="status" className="publish-popover-outcome">
            <LiveReceipt
              receipt={live.receipt}
              title={live.unverified ? liveTitle(live) : live.upToDate ? 'Already up to date' : 'Your changes are live.'}
              line={liveAt ? `Published ${liveAt} · ${live.host}` : live.host}
              openLabel="View website"
            />
            {/* Nothing sent (#2651): Publish anyway is in the dialog, behind View details. */}
            {live.upToDate && (
              <span className="export-note-line" data-testid="publish-up-to-date">
                Nothing was sent: the website builds the same as what {live.host} serves.
              </span>
            )}
            {live.unverified && (
              <span className="export-note-line warn" data-testid="publish-unverified">
                <TriangleAlert aria-hidden />
                {live.unverified}
              </span>
            )}
            {live.laterEdits && (
              <span className="export-note-line warn" data-testid="publish-later-edits">
                <TriangleAlert aria-hidden />
                Changes saved while it was being built aren’t live yet. Publish again to put them online.
              </span>
            )}
            {/* The forms new or changed in it (#2657): a test sent from them, as the dialog's receipt asks. */}
            {live.formTests.length > 0 && (
              <span className="export-note-line" data-testid="publish-form-tests">
                Send a {live.form === 'signup' ? 'test signup' : 'test inquiry'} from {listedPages(live.formTests)} on the live site, and check that it reaches you.
              </span>
            )}
            {/* What a publish to a web server replaced was backed up first (#2659): shown, with Show backup, in the dialog. */}
            {live.backup && (
              <span className="export-note-line" data-testid="publish-popover-backup">
                {live.backup.files === 1 ? 'The file it replaced was' : `The ${live.backup.files} files it replaced were`} backed up first.
              </span>
            )}
            {(live.unverified || live.upToDate || live.notes.length > 0 || live.firstPublish || live.formTests.length > 0 || live.backup) && (
              <button type="button" className="link-btn publish-popover-details" onClick={details}>
                {live.notes.length > 0 ? `View details (${live.notes.length} ${live.notes.length === 1 ? 'note' : 'notes'})` : 'View details'}
              </button>
            )}
          </div>
        )}
        {outcome?.kind === 'cancelled' && (
          <p role="status" className="publish-popover-outcome publish-popover-line">
            <Info aria-hidden />
            <span>{outcome.message}</span>
          </p>
        )}
        {failed && (
          <div role="alert" className="publish-popover-outcome">
            <p className="publish-popover-line danger">
              {failed.code === 'outcome-unknown' ? <TriangleAlert aria-hidden /> : <CircleAlert aria-hidden />}
              <strong>{failed.message}</strong>
            </p>
            <div className="publish-popover-actions">
              <button type="button" className="btn btn-sm btn-primary" onClick={details}>
                View details
              </button>
            </div>
          </div>
        )}
        {/* The site serves what this project did not put there (#2656): never replaced from here, only once the author
            confirms it in the dialog, where Replace live site, Keep live site and Open live site are. */}
        {outcome?.kind === 'replace' && (
          <div role="alert" className="publish-popover-outcome">
            <p className="publish-popover-line warn">
              <TriangleAlert aria-hidden />
              <strong>{outcome.message}</strong>
            </p>
            <div className="publish-popover-actions">
              <button type="button" className="btn btn-sm btn-primary" onClick={details}>
                Review live site
              </button>
            </div>
          </div>
        )}
        {/* A web server's question (#2659): its identity to accept, or the website already in its folder. Answered only in
            the dialog, where the fingerprint, the subfolder and the backup are shown. */}
        {(outcome?.kind === 'trust' || outcome?.kind === 'existing-site') && (
          <div role="alert" className="publish-popover-outcome">
            <p className="publish-popover-line warn">
              <TriangleAlert aria-hidden />
              <strong>{outcome.message}</strong>
            </p>
            <div className="publish-popover-actions">
              <button type="button" className="btn btn-sm btn-primary" onClick={details}>
                {outcome.kind === 'trust' ? 'Check the server' : 'Choose what to do'}
              </button>
            </div>
          </div>
        )}
        {run && !said && !outcome && (
          <p className="share-quiet publish-popover-line">
            <CircleCheck aria-hidden /> Nothing to show.
          </p>
        )}
        {/* The site as it stands (#2898): from the state beside the button, or Published, without publishing. */}
        {site && (
          <div className="publish-popover-outcome" data-testid="publish-popover-site">
            <p className="publish-popover-line">
              {site.state === 'live' ? <CircleCheck aria-hidden className="is-live" /> : site.state === 'changes' ? <CircleArrowUp aria-hidden /> : <CircleDashed aria-hidden />}
              <span>
                <strong>{site.state === 'live' ? 'Your changes are live.' : site.state === 'changes' ? 'Changes not published yet.' : 'Not published yet.'}</strong>
                <span className="share-quiet publish-popover-when">{siteAt ? `Published ${siteAt} · ${site.host}` : site.host}</span>
              </span>
            </p>
            <div className="publish-popover-actions">
              <button type="button" className={`btn btn-sm${site.state === 'live' ? '' : ' btn-primary'}`} onClick={publishChanges}>
                <Upload aria-hidden /> Publish changes
              </button>
            </div>
          </div>
        )}
      </div>
      {/* What the dialog lists as worth checking (#2898), counted by kind; Review opens it at the first. */}
      {review.length > 0 && (
        <div className="publish-popover-row" data-testid="publish-worth-checking">
          <span>{worthCheckingText(review.length)}</span>
          <button type="button" className="link-btn" onClick={() => dialog(review[0].at)}>
            Review
          </button>
        </div>
      )}
      {/* The host, its account, the domain and the site type: the whole dialog, in every state. */}
      <button type="button" className="publish-popover-row publish-popover-settings" data-testid="publish-settings" onClick={() => dialog()}>
        <span>Publish settings</span>
        <ChevronRight aria-hidden />
      </button>
    </div>,
    document.body
  );
}
