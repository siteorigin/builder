/**
 * The toolbar's Publish button (#2497) and, once the project publishes to a host, its Publish changes (#2650): one
 * click publishes to the bound site, with its stages, Cancel publish and the result in a compact popover under it.
 * Without a host to publish to, it opens the Publish dialog as before.
 */
import './PublishChanges.css';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleAlert, CircleCheck, Info, LoaderCircle, TriangleAlert, Upload, X } from 'lucide-react';
import { getState, setState, useStore, type State } from '../store';
import { cancelHostingRun, forgetHostingOutcome, keepOutcome, type HostingRunView } from '../lib/hosting-run';
import { openPublishDialog, publishChanges, publishesInOneClick } from '../lib/publish-changes';
import { hostingStageText, LiveReceipt, liveTitle } from './PublishPanel';
import { listedPages } from '../lib/form-tests';

/** The publish under way for the shown project, or the last one's outcome, whoever started it. */
const shownRun = (s: Pick<State, 'hostingRun' | 'snapshot'>): HostingRunView | null => (s.hostingRun && s.hostingRun.opening === s.snapshot?.workspaceKey ? s.hostingRun : null);

/** When it went live, for the popover's line: the time today, else the date and time. */
function liveWhen(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? `today at ${time}` : `on ${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} at ${time}`;
}

export function PublishButton({ keys, unpublished, unpublishedNote }: { keys: (shortcut: string) => string; unpublished: boolean; unpublishedNote: string }) {
  const oneClick = useStore(publishesInOneClick);
  const site = useStore((s) => s.snapshot?.publishStatus?.hostTarget?.site ?? '');
  const running = useStore((s) => !!shownRun(s)?.busy);
  // Never over a dialog: one opened over a result shown on its own (no focus in it to lose) would leave it in reach.
  const open = useStore((s) => !!s.publishOpen && !!shownRun(s) && !s.modal);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const changes = oneClick || running;
  const label = running ? 'Publishing…' : changes ? 'Publish changes' : 'Publish';
  const what = running ? 'Show the publish under way' : changes ? `Publish your changes to ${site} (${keys('⇧⌘E')}). Open the Publish dialog with ${keys('⌘E')}` : `Publish your website (${keys('⌘E')})`;
  return (
    <>
      <button
        ref={trigger}
        className="btn btn-primary btn-sm export-btn"
        data-testid="publish-button"
        data-one-click={changes || undefined}
        title={unpublished ? `${unpublishedNote}. ${what}` : what}
        aria-description={unpublished ? unpublishedNote : undefined}
        aria-haspopup={changes ? 'dialog' : undefined}
        aria-expanded={changes ? open : undefined}
        aria-controls={open ? id : undefined}
        data-unexported={unpublished || undefined}
        onClick={() => (!changes ? openPublishDialog() : open ? setState({ publishOpen: false }) : publishChanges())}
      >
        {running ? <LoaderCircle className="spin" /> : <Upload />} {label}
        {unpublished && !running && <span className="export-unexported-dot" aria-hidden />}
      </button>
      {open && <PublishPopover id={id} trigger={trigger} />}
    </>
  );
}

function PublishPopover({ id, trigger }: { id: string; trigger: React.RefObject<HTMLButtonElement | null> }) {
  const box = useRef<HTMLDivElement>(null);
  const run = useStore(shownRun);
  const opening = useStore((s) => s.snapshot?.workspaceKey);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const close = (back: boolean) => {
    setState({ publishOpen: false });
    // What it came to is seen: the next click publishes again, from a clean popover.
    forgetHostingOutcome();
    if (back) requestAnimationFrame(() => trigger.current?.focus());
  };
  // Opened, focus goes into it so Escape and Cancel publish are a key away, unless it came back on its own with a
  // result. A press anywhere else puts it away.
  useEffect(() => {
    if (getState().publishOpen === 'focus') box.current?.focus({ preventScroll: true });
    const away = (e: PointerEvent) => {
      const t = e.target instanceof Node ? e.target : null;
      if (!t || box.current?.contains(t) || trigger.current?.contains(t)) return;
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
  if (!run) return null;
  const said = run.busy ? hostingStageText(run.finalizing && run.progress?.stage !== 'smoke' ? { stage: 'finalize' } : run.progress, run.host, run.stopping) : null;
  const outcome = run.busy ? null : run.outcome;
  const details = () => {
    keepOutcome(opening, outcome, run.provider);
    forgetHostingOutcome();
    openPublishDialog('outcome');
  };
  const live = outcome?.kind === 'live' ? outcome : null;
  return createPortal(
    <div
      ref={box}
      id={id}
      className="share-popover publish-popover"
      role="dialog"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      data-testid="publish-popover"
      data-outcome={outcome ? (outcome.kind === 'failed' ? outcome.code : live?.unverified ? 'smoke-failed' : live?.upToDate ? 'up-to-date' : outcome.kind) : undefined}
      style={pos ?? { right: 8, top: 52, opacity: 0 }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        // Focus that went nowhere (Cancel publish gone once the publish ended) is put back on the popover itself.
        if (!to) return void requestAnimationFrame(() => box.current && document.activeElement === document.body && box.current.focus({ preventScroll: true }));
        if (!e.currentTarget.contains(to) && !trigger.current?.contains(to)) setState({ publishOpen: false });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }}
    >
      <div className="share-head">
        <h2 id={`${id}-title`}>{run.busy ? (run.site ? `Publishing to ${run.site} on ${run.host}` : `Publishing to ${run.host}`) : live?.upToDate && !live.unverified ? 'Already up to date' : live ? 'Published' : outcome?.kind === 'cancelled' ? 'Publish canceled' : outcome?.kind === 'replace' || outcome?.kind === 'trust' || outcome?.kind === 'existing-site' ? 'Not published yet' : 'Publish failed'}</h2>
        <button type="button" className="icon-btn" aria-label="Close" title="Close" onClick={() => close(true)}>
          <X />
        </button>
      </div>
      <div className="share-body publish-popover-body">
        {said && (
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
            <LiveReceipt receipt={live.receipt} title={live.upToDate && !live.unverified ? `The live site on ${live.host} is already up to date.` : liveTitle(live)} line={`${live.siteName} · published ${liveWhen(live.receipt.publishedAt)}`} />
            {/* Nothing sent (#2651): Publish anyway is in the dialog, behind Open details. */}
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
                {live.notes.length > 0 ? `Open details (${live.notes.length} ${live.notes.length === 1 ? 'note' : 'notes'})` : 'Open details'}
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
        {outcome?.kind === 'failed' && (
          <div role="alert" className="publish-popover-outcome">
            <p className="publish-popover-line danger">
              {outcome.code === 'outcome-unknown' ? <TriangleAlert aria-hidden /> : <CircleAlert aria-hidden />}
              <strong>{outcome.message}</strong>
            </p>
            <div className="publish-popover-actions">
              <button type="button" className="btn btn-sm btn-primary" onClick={details}>
                Open details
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
        {!said && !outcome && (
          <p className="share-quiet publish-popover-line">
            <CircleCheck aria-hidden /> Nothing to show.
          </p>
        )}
      </div>
    </div>,
    document.body
  );
}
