import './SharePopover.css';
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Copy,
  FileImage,
  FileText,
  Lock,
  PenLine,
  Radio,
  RefreshCw,
  StickyNote,
  TriangleAlert,
  UserMinus,
  UserPlus,
  Users,
  WifiOff,
  X
} from 'lucide-react';
import type { LiveHostState, LiveRun, PublishStatus } from '@shared/api';
import type { GuestRole } from '@shared/live/limits';
import { SESSION_DURATIONS, type SessionDuration } from '@shared/live/expiry';
import { LIVE_AI_TURN_LIMITS } from '@shared/live/ai';
import { api, confirmDialog, getState, setState, useStore, type State } from '../store';
import { quietFocus, Tooltip } from '../components/Tooltip';
import { InfoTip, openMenus, Segmented, Spinner, SwitchRow, useDialogOpen, useMenu } from '../components/ui';
import { cancelStart, copiedAtStart, copyInvite, liveCommand, onStartCopied, shownLive, startLive } from '../lib/live-host';
import { selectPage } from '../lib/actions';
import { openNotes } from '../lib/notes';
import { refreshNotes } from '../lib/notes-feed';
import { showProjectNotes } from '../lib/project-tasks';
import { shareMode, type ShareMode } from '../lib/share-mode';
import { openPublishDialog } from '../lib/publish-changes';
import { openContributors } from './ContributorsDialog';
import { CopiedAddress, useCopyAddress } from './CopyAddress';
import { madeOn, VERCEL_PREVIEW_SIGN_IN } from './PublishPreview';
import { livePeers, peerColor } from '../lib/live-marks';
import { initialsOf } from '../lib/initials';
import { presenceWhere } from '../lib/remote-view';
import {
  freshPress,
  JoinAnswers,
  namesOf,
  OUTCOME_WORDS,
  outcomeOf,
  sendAnswer,
  SETTLE_AFTER_MS,
  SETTLE_MS,
  unanswered,
  useAnswers,
  useBusy,
  useJoined,
  type Answer,
  type Outcome
} from '../components/JoinRequests';
import {
  admittedGuests,
  clockDay,
  clockTime,
  DURATION_CHOICES,
  extendChoices,
  formatSpan,
  guestExpiryChoices,
  guestTimeLeft,
  hasRoom,
  hostAiProblem,
  livePill,
  liveRun,
  OFFERED_ROLES,
  relayNow,
  remainingMs,
  ROLE_LABELS,
  ROLES_HINT,
  spanWords,
  tickMs,
  waitingGuests,
  type AdmittedGuest,
  type LiveRoomState,
  type WaitingGuest
} from '../lib/live-session';

/** The pill's words after its name, as the tooltip's own sentence. */
const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/**
 * The relay's time now, redrawn as the time left changes: every minute, and every second in the session's last one.
 * Nothing ticks while there is no room.
 */
function useRelayNow(live: LiveHostState): number {
  const clock = useStore((s) => s.liveClock);
  const [, tick] = useState(0);
  const at = clock ? relayNow(clock) : Date.now();
  const room = hasRoom(live) ? live : null;
  useEffect(() => {
    if (!room || !clock) return;
    const timer = setTimeout(() => tick((n) => n + 1), tickMs(room, relayNow(clock)));
    return () => clearTimeout(timer);
  });
  return at;
}

/** The Share button in the toolbar, its pill while a session runs, and the popover it opens. */
export function ShareControl({ compact }: { compact?: boolean }) {
  const live = useStore(shownLive);
  const open = useStore((s) => s.shareOpen);
  const at = useRelayNow(live);
  // Those still to be answered: a request answered (here or from the notice) is off the count until it is offered again.
  const answers = useAnswers();
  const waiting = unanswered(waitingGuests(live), answers).length;
  const pill = livePill(live, at, waiting);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const people = hasRoom(live) ? admittedGuests(live).length : 0;
  return (
    <>
      <Tooltip
        label={pill.kind === 'idle' ? 'Share this project' : sentence(pill.label.replace(/^Share: /, ''))}
        state={pill.kind === 'idle' ? 'A live session, client review pages or contributor links' : undefined}
      >
        <button
          ref={trigger}
          type="button"
          className={`btn btn-sm share-btn ${pill.kind}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={pill.label}
          onClick={() => setState({ shareOpen: !open })}
        >
          {pill.kind === 'busy' ? (
            <Spinner decorative />
          ) : pill.kind === 'idle' ? (
            <Users aria-hidden="true" />
          ) : pill.kind === 'reconnecting' ? (
            <RefreshCw aria-hidden="true" className="live-glyph" />
          ) : (
            <Radio aria-hidden="true" className="live-glyph" />
          )}
          {/* While someone waits, that is what the pill says in words; the time left stays in the popover's head and the
              tooltip. */}
          {(!compact || pill.kind !== 'idle') && (
            <span className="share-text">{waiting > 0 && pill.kind === 'live' ? 'Live' : pill.text}</span>
          )}
          {hasRoom(live) && live.locked && <Lock aria-hidden="true" className="share-lock" />}
          {(pill.kind === 'live' || pill.kind === 'reconnecting') && people > 0 && (
            <span className="share-count" aria-hidden="true">
              <Users />
              {people}
            </span>
          )}
          {waiting > 0 && (
            // Who needs an answer, in words; compact, as the notice draws them: a person asking, with how many.
            <span className="share-badge" aria-hidden="true">
              {compact ? (
                <>
                  <UserPlus />
                  {waiting}
                </>
              ) : (
                `${waiting} waiting`
              )}
            </span>
          )}
        </button>
      </Tooltip>
      {open && <SharePopover id={id} live={live} at={at} trigger={trigger} />}
    </>
  );
}

type Box = { left: number; top: number };

/**
 * Whether the host's last press was a key rather than the pointer, read while the popover is open. Focus handed on as
 * a row goes is brought into view for the keyboard only: scrolling the lists under a pointer would put another row
 * beneath it. (`:focus-visible` cannot tell after a chain of focus moves made by script.)
 */
const lastPress = { key: false };
const intoView = (el: HTMLElement) => lastPress.key && el.scrollIntoView?.({ block: 'nearest' });

function SharePopover({
  id,
  live,
  at,
  trigger
}: {
  id: string;
  live: LiveHostState;
  at: number;
  trigger: React.RefObject<HTMLButtonElement | null>;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Box | null>(null);
  // A question it asks (End session, Remove) opens the app's dialog over it: it waits under the scrim, inert, and stops
  // holding the editor's keys as a menu would, so the dialog has them all; `askFrom` puts focus back on the button.
  const asking = useDialogOpen();
  useEffect(() => {
    if (!asking) return;
    openMenus.count--;
    return () => void openMenus.count++;
  }, [asking]);
  const close = (back: boolean) => {
    setState({ shareOpen: false });
    // Back where the person was: their button's tooltip has nothing new to say.
    if (back) requestAnimationFrame(() => trigger.current && quietFocus(trigger.current));
  };
  // The editor's own shortcuts stay out of the way while it is open, as for a menu; focus starts on its first control.
  useEffect(() => {
    openMenus.count++;
    // Idle, the way to share chosen (#5313), so the three ways are where the keyboard starts.
    const first =
      box.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ??
      box.current?.querySelector<HTMLElement>('[data-autofocus]') ??
      box.current?.querySelector<HTMLElement>('button, input, select');
    // Where the popover puts focus, not where the person moved: its first control's tooltip has nothing new to say.
    if (first) quietFocus(first, { preventScroll: true });
    lastPress.key = false;
    const key = () => (lastPress.key = true);
    const pointer = () => (lastPress.key = false);
    document.addEventListener('keydown', key, true);
    document.addEventListener('pointerdown', pointer, true);
    return () => {
      openMenus.count--;
      document.removeEventListener('keydown', key, true);
      document.removeEventListener('pointerdown', pointer, true);
      // A start's failure was said here: it goes as Share does.
      setState({ shareStartFailure: null });
    };
  }, []);
  // A press anywhere else puts it away and goes where it was meant to; the Share button toggles it itself.
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const t = e.target instanceof Node ? e.target : null;
      if (!t || box.current?.contains(t) || trigger.current?.contains(t)) return;
      // A menu it opened (Extend) is part of it, and so is a question it asked.
      if (t instanceof Element && t.closest('[role="menu"], .overlay-backdrop')) return;
      setState({ shareOpen: false });
    };
    // A press in the preview frame never reaches this document: focus going into it puts the popover away too.
    const intoFrame = () => setTimeout(() => document.activeElement instanceof HTMLIFrameElement && setState({ shareOpen: false }));
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('blur', intoFrame);
    return () => {
      document.removeEventListener('pointerdown', away, true);
      window.removeEventListener('blur', intoFrame);
    };
  }, [trigger]);
  // Below the Share button, its right edge with the button's, kept 8px inside the window.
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
  // A row that goes while focus is in it (a guest let in, declined, or gone) hands focus to the next thing in the popover.
  const hadFocus = useRef(false);
  // Published website's button goes as a publish starts or finishes: drawn again with it, so its focus is handed on too.
  useStore((s) => s.snapshot?.publishStatus);
  useStore(publishingSite);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (!hadFocus.current || (active && active !== document.body)) return;
    const el = box.current;
    if (!el) return;
    // The next guest waiting, else the roster, else the way to share chosen or the popover's first control: in that
    // order, brought into view.
    const next =
      [
        '.live-waiting .live-answers button:not(:disabled)',
        '.live-roster select:not(:disabled)',
        '[role="tab"][aria-selected="true"]',
        '[data-autofocus]'
      ]
        .map((q) => el.querySelector<HTMLElement>(q))
        .find(Boolean) ?? el;
    next.focus({ preventScroll: true });
    intoView(next);
  });
  return createPortal(
    <div
      ref={box}
      id={id}
      className={`share-popover live-share${asking ? ' behind' : ''}`}
      inert={asking}
      role="dialog"
      aria-labelledby={`${id}-title`}
      tabIndex={-1}
      style={pos ?? { right: 8, top: 52, opacity: 0 }}
      onFocus={() => (hadFocus.current = true)}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        // Focus that went nowhere (a row removed under it) stays the popover's to place.
        if (!to || e.currentTarget.contains(to)) return;
        hadFocus.current = false;
        // Tabbing or clicking away into the editor puts it away, so the editor's shortcuts work again; the Share button
        // and the Extend menu it opened are part of it.
        if (!trigger.current?.contains(to) && !(to instanceof Element && to.closest('[role="menu"], .overlay-backdrop')))
          setState({ shareOpen: false });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }}
    >
      <div className="share-head">
        {/* The session's state is its title's glyph (a change of shape, not only of hue), so the pill is not said again. */}
        <h2 id={`${id}-title`} className={hasRoom(live) ? `share-title ${live.phase}` : undefined}>
          {hasRoom(live) &&
            (live.phase === 'reconnecting' ? (
              <RefreshCw aria-hidden="true" className="live-glyph" />
            ) : (
              <Radio aria-hidden="true" className="live-glyph" />
            ))}
          {live.phase === 'idle' ? 'Share' : 'Live session'}
        </h2>
        {/* The room's way back to requests scrolled out of sight sits here, in the fixed head, over nothing. */}
        <span className="share-head-slot" />
        <Tooltip label="Close">
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => close(true)}>
            <X />
          </button>
        </Tooltip>
      </div>
      {live.phase === 'idle' ? (
        <StartView trigger={trigger} />
      ) : hasRoom(live) ? (
        <RoomView live={live} at={at} />
      ) : (
        <BusyView live={live} />
      )}
    </div>,
    document.body
  );
}

/**
 * Ask a question in the app's dialog from a button in the popover, and put focus back on that button when it is
 * answered with No (the popover is inert under the dialog, so the dialog's own return cannot reach it).
 */
async function askFrom(button: HTMLElement | null, ask: () => Promise<boolean | null>): Promise<boolean> {
  const ok = (await ask()) === true;
  if (!ok && button)
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (button.isConnected && !button.closest('[inert]') && !button.closest('.share-popover')?.contains(document.activeElement))
          button.focus();
      })
    );
  return ok;
}

const SHARE_MODES: Array<{ value: ShareMode; label: string; icon: ReactNode }> = [
  { value: 'live', label: 'Live session', icon: <Radio aria-hidden="true" /> },
  { value: 'review', label: 'Client review', icon: <FileImage aria-hidden="true" /> },
  { value: 'contributors', label: 'Contributors', icon: <PenLine aria-hidden="true" /> }
];

/** The idle popover (#5313): the three ways to share as peers, a tab each, and the chosen one's words and action. */
function StartView({ trigger }: { trigger: React.RefObject<HTMLButtonElement | null> }) {
  const [mode, setMode] = useState<ShareMode>(shareMode.last);
  // Kept here, so a length chosen stays chosen, and a start under way stays under way, while another way is looked at.
  const [duration, setDuration] = useState<SessionDuration>('2h');
  const [starting, setStarting] = useState(false);
  const failure = useStore((s) => s.shareStartFailure);
  const base = useId();
  const choose = (m: ShareMode) => {
    shareMode.last = m;
    setMode(m);
  };
  // A start that fails is said beside Start: Live session comes back to say it, whichever way was being looked at.
  // Focus in a panel the failure took away (its action) goes to Live session's tab once it shows, so the popover keeps
  // the keyboard.
  const refocus = useRef(false);
  useEffect(() => {
    if (!failure) return;
    refocus.current = shareMode.last !== 'live';
    shareMode.last = 'live';
    setMode('live');
  }, [failure]);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>('.share-popover [role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  }, [mode]);
  // Focus goes back to Share first, so the dialog a mode opens returns there when it closes, not to a button that is gone.
  const handOff = () => {
    if (trigger.current) quietFocus(trigger.current, { preventScroll: true });
    setState({ shareOpen: false });
  };
  const panel = (m: ShareMode) =>
    m === 'live' ? (
      <LiveStart
        duration={duration}
        setDuration={setDuration}
        starting={starting}
        reviewNotes={() => {
          handOff();
          showProjectNotes();
        }}
        start={() => {
          setStarting(true);
          void startLive(duration).finally(() => setStarting(false));
        }}
      />
    ) : m === 'review' ? (
      <>
        <p className="share-lead">
          Show a client the site without a live session: save pictures of the pages you choose, at the widths you choose, as one file they
          open in any browser.
        </p>
        <p className="share-hint">The file works on its own, so SiteOrigin Studio needn’t stay open.</p>
        <button
          type="button"
          className="btn btn-primary share-start"
          data-autofocus
          onClick={() => {
            const opening = getState().snapshot?.workspaceKey;
            handOff();
            if (opening) setState({ modal: { kind: 'client-review', opening } });
          }}
        >
          <FileImage aria-hidden="true" /> Choose review pages…
        </button>
      </>
    ) : (
      <>
        <p className="share-lead">
          Give writers a personal link to draft posts and pages in their browser. What they send comes to you to review, unless you trust
          their link to apply it.
        </p>
        <p className="share-hint">While SiteOrigin Studio is closed, what they send waits at the relay, encrypted, for up to 30 days.</p>
        <button
          type="button"
          className="btn btn-primary share-start"
          data-autofocus
          onClick={() => {
            handOff();
            openContributors();
          }}
        >
          <PenLine aria-hidden="true" /> Contributor links…
        </button>
      </>
    );
  return (
    <div className="share-body">
      <Segmented
        tabs
        full
        label="Ways to share"
        value={mode}
        options={SHARE_MODES.map((m) => ({ ...m, controls: `${base}-${m.value}` }))}
        onChange={choose}
      />
      {/* A panel for every tab, so each tab's aria-controls names one; only the chosen one shows, and holds anything. */}
      {SHARE_MODES.map(({ value }) => (
        <div
          key={value}
          className="share-mode"
          role="tabpanel"
          id={`${base}-${value}`}
          aria-labelledby={`${base}-${value}-tab`}
          hidden={value !== mode}
        >
          {value === mode && panel(value)}
        </div>
      ))}
      <PublishedWebsite
        publish={() => {
          handOff();
          openPublishDialog();
        }}
      />
      <HostedPreview />
    </div>
  );
}

/**
 * The other link someone comes to Share for (#6848): the website's own address, under the ways to share the project.
 * Only the address the host gave for a publish that reached it, never the Public URL typed in Site details. With none,
 * a way to Publish; a Git repository published to has an address only its host knows, which is said instead.
 */
function PublishedWebsite({ publish }: { publish: () => void }) {
  const status = useStore((s) => s.snapshot?.publishStatus ?? null);
  // Opened read-only, where the project publishes to isn't read: nothing is known to say, and nothing can be published.
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const publishing = useStore(publishingSite);
  const titleId = useId();
  const site = status?.hostTarget;
  const url = site?.publishedAt ? site.url : undefined;
  if (!url && readOnly) return null;
  return (
    <section className="share-published" aria-labelledby={titleId} data-testid="share-published">
      <h3 id={titleId}>Published website</h3>
      {site && url ? (
        <PublishedAddress key={`${site.bindingId} ${url}`} url={url} said={visitorsSee(site, publishing)} />
      ) : publishing ? (
        <p className="share-hint">Your website is being published. Its address shows here once it is live.</p>
      ) : status?.by === 'git' && status.state !== 'never' ? (
        <p className="share-hint">
          This project publishes to a Git repository. If a host builds your website from it, copy the address there.
        </p>
      ) : (
        <div className="share-publish-row">
          <p className="share-hint">For a link that keeps working after you close SiteOrigin Studio, publish your website.</p>
          <button type="button" className="btn btn-sm" onClick={publish}>
            Publish…
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * The preview the project's host keeps (#6991, #3882), under the published website: when it was made and its own
 * address, to copy for someone to sign off, set apart from the live site and from a live session. Only read from what
 * the last publish left: opening Share publishes nothing. None without one.
 */
function HostedPreview() {
  const target = useStore((s) => s.snapshot?.publishStatus?.hostTarget);
  const replacing = useStore(previewingSite);
  const preview = target?.preview;
  if (!target || !preview) return null;
  // Its own copy state for each preview: one copied, or one that couldn't be, says nothing of the next.
  return <PreviewAddress key={preview.url} preview={preview} vercel={target.provider === 'vercel'} replacing={replacing} />;
}

function PreviewAddress({
  preview,
  vercel,
  replacing
}: {
  preview: { url: string; createdAt: string };
  vercel: boolean;
  replacing: boolean;
}) {
  const titleId = useId();
  const addressId = useId();
  const saidId = useId();
  const signInId = useId();
  const [copied, copy] = useCopyAddress();
  const made = madeOn(preview.createdAt);
  return (
    <section className="share-published" aria-labelledby={titleId} data-testid="share-hosted-preview">
      <h3 id={titleId}>Website preview</h3>
      <span className="share-address" id={addressId} data-testid="share-hosted-preview-url">
        <bdi dir="ltr">{preview.url}</bdi>
      </span>
      <p className="share-hint" id={saidId}>
        {made ? `Published as a preview ${made}. ` : ''}
        It has an address of its own, apart from your live site, which doesn’t show it. It keeps working after you close SiteOrigin Studio.
        {replacing ? ' A new preview is being published, with a new address once it is ready.' : ''}
      </p>
      {vercel && (
        <p className="share-hint" id={signInId} data-testid="share-hosted-preview-vercel">
          {VERCEL_PREVIEW_SIGN_IN}
        </p>
      )}
      <button
        type="button"
        className="btn btn-sm"
        aria-describedby={`${addressId} ${saidId}${vercel ? ` ${signInId}` : ''}`}
        onClick={() => copy(preview.url)}
      >
        <Copy aria-hidden="true" /> {copied === 'yes' ? 'Copied' : 'Copy preview address'}
      </button>
      <CopiedAddress copied={copied} quietSuccess />
    </section>
  );
}

/** Whether a preview of the open project's website is being published now (#3882), to take the place of the one kept. */
const previewingSite = (s: Pick<State, 'hostingRun' | 'snapshot'>): boolean =>
  !!s.hostingRun?.busy && !!s.hostingRun.preview && s.hostingRun.opening === s.snapshot?.workspaceKey;

/** Whether the open project's website is being published now. A preview puts nothing live, so it is none. */
const publishingSite = (s: Pick<State, 'hostingRun' | 'snapshot'>): boolean =>
  !!s.hostingRun?.busy && !s.hostingRun.preview && s.hostingRun.opening === s.snapshot?.workspaceKey;

/** What someone sent the published address finds there, as far as the last publish says. */
function visitorsSee(site: NonNullable<PublishStatus['hostTarget']>, publishing: boolean): string {
  if (publishing) return 'Your website is being published. Open it once that finishes, before you send the link.';
  const waiting = site.changes ? ' Your edits since the last publish aren’t live yet.' : '';
  // What visitors get is in doubt (a sign-in page, an error), so no version is said to be what they see.
  if (site.checkFailed)
    return `The check after the last publish found a problem. Open the website in a private window before you send the link.${waiting}`;
  // Changed with nothing known to wait: a publish never heard to finish, or an earlier version put back at the host.
  if (site.state !== 'live' && !site.changes)
    return 'SiteOrigin Studio can’t tell which version visitors see. Open the website to check before you send the link.';
  // The address is the one typed for the server, which an upload doesn't open.
  const typed =
    site.provider === 'web-server' ? ' It is the address you gave for your web server, so open it to check before you send it.' : '';
  return site.changes
    ? `Visitors see the last published version.${waiting}${typed}`
    : `This link keeps working after you close SiteOrigin Studio.${typed}`;
}

function PublishedAddress({ url, said }: { url: string; said: string }) {
  const addressId = useId();
  const saidId = useId();
  const [copied, copy] = useCopyAddress();
  return (
    <>
      <span className="share-address" id={addressId}>
        <bdi dir="ltr">{url}</bdi>
      </span>
      <p className="share-hint" id={saidId}>
        {said}
      </p>
      <button type="button" className="btn btn-sm" aria-describedby={`${addressId} ${saidId}`} onClick={() => copy(url)}>
        <Copy aria-hidden="true" /> {copied === 'yes' ? 'Copied' : 'Copy published address'}
      </button>
      <CopiedAddress copied={copied} quietSuccess />
    </>
  );
}

/** Live session's part of the idle popover: its length, the notes it carries over, and Start. */
function LiveStart({
  duration,
  setDuration,
  starting,
  reviewNotes,
  start
}: {
  duration: SessionDuration;
  setDuration: (d: SessionDuration) => void;
  starting: boolean;
  reviewNotes: () => void;
  start: () => void;
}) {
  const failure = useStore((s) => s.shareStartFailure);
  const labelId = useId();
  const hintId = useId();
  const notesId = useId();
  // The project's notes outlast a session (#5824): every guest of the next one reads them, resolved ones too.
  const open = useStore((s) => (s.notes && s.notes.opening === s.snapshot?.workspaceKey ? openNotes(s.notes.notes).length : 0));
  const kept = useStore((s) => (s.notes && s.notes.opening === s.snapshot?.workspaceKey ? s.notes.notes.length : 0));
  // What is left open, or with none of those, what is resolved and still there to read.
  const carried = open || kept;
  const carriedNotes = `${open ? 'open' : 'resolved'} note${carried === 1 ? '' : 's'}`;
  useEffect(() => refreshNotes(), []);
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  // A session started now ends then: read again as each minute turns, so it is never an earlier minute's answer.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), 60_000 - (now % 60_000) + 50);
    return () => clearTimeout(timer);
  }, [now]);
  const ends = new Date(now + SESSION_DURATIONS[duration]).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return (
    <>
      <p className="share-lead">
        Invite people to watch this project live in their browser, or to help edit it. They join from a link, and you admit each one.
      </p>
      <p className="share-hint">The link works only while SiteOrigin Studio stays open on this computer.</p>
      <div className="share-field">
        <span className="share-label" id={labelId}>
          Session length
        </span>
        <Segmented
          radio
          full
          labelledBy={labelId}
          describedBy={hintId}
          value={duration}
          options={DURATION_CHOICES.map((d) => ({ value: d.id, label: d.label }))}
          onChange={setDuration}
        />
        <span className="share-hint" id={hintId}>
          {duration === 'project'
            ? 'Runs until you close the project, for 24 hours at most.'
            : `Ends at ${ends}. You can extend it while it runs.`}
        </span>
      </div>
      {carried > 0 && (
        <div className="share-notes">
          <p id={notesId}>
            <strong>
              {carried} {carriedNotes} {carried === 1 ? 'carries' : 'carry'} into this session.
            </strong>{' '}
            Everyone you admit can read the project’s notes, resolved ones too, and see who wrote them.{' '}
            {readOnly ? 'This project is open read-only, so none can be deleted here.' : 'Delete a note to keep it from them.'} Once the
            session starts, you can turn off Allow guest notes to stop guests adding new ones.
          </p>
          <button type="button" className="btn btn-sm" disabled={starting} onClick={reviewNotes}>
            <StickyNote aria-hidden="true" /> Review notes
          </button>
        </div>
      )}
      <button
        type="button"
        className="btn btn-primary share-start"
        data-autofocus
        disabled={starting}
        aria-describedby={carried > 0 ? notesId : undefined}
        onClick={start}
      >
        <Radio aria-hidden="true" /> Start live session
      </button>
      {failure && (
        <p className="share-error" role="alert">
          <CircleAlert aria-hidden="true" />
          <span>{failure}</span>
        </p>
      )}
    </>
  );
}

function BusyView({ live }: { live: Extract<LiveHostState, { phase: 'starting' | 'stopping' }> }) {
  const run = liveRun(live)!;
  return (
    <div className="share-body">
      <p className="share-lead share-busy" role="status">
        <Spinner decorative /> {live.phase === 'starting' ? 'Starting the live session…' : 'Ending the live session…'}
      </p>
      {live.phase === 'starting' && (
        <button type="button" className="btn btn-sm share-cancel" data-autofocus onClick={() => void cancelStart(run)}>
          Cancel
        </button>
      )}
    </div>
  );
}

/** How long a copied link's proof stays on the Copy button. */
const COPIED_MS = 2000;
/** A request that has left the queue (answered, or withdrawn), kept in its place in the queue for a moment. */
type Held = { guest: WaitingGuest; outcome: Outcome; at: number; goneAt: number };
type QueueRow = { guest: WaitingGuest; sent?: Answer; held?: Held };

/** Whether a scrolling list has more above or below what shows, for the fades that say so. */
function useScrollEdges(ref: React.RefObject<HTMLElement | null>) {
  const [edges, setEdges] = useState({ above: false, below: false });
  const measure = () => {
    const el = ref.current;
    if (!el) return;
    const above = el.scrollTop > 1;
    const below = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
    setEdges((e) => (e.above === above && e.below === below ? e : { above, below }));
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // The list's own box stops growing at its cap: what is in it (a guest's settings opening) is watched too.
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    for (const child of el.children) watch.observe(child);
    return () => watch.disconnect();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return { edges, measure };
}

function RoomView({ live, at }: { live: LiveRoomState; at: number }) {
  const run = liveRun(live)!;
  const { busy, run: go } = useBusy();
  const menu = useMenu();
  const reconnecting = live.phase === 'reconnecting';
  // An Extend menu open as the connection drops goes: its choices would be refused until it is back.
  useEffect(() => {
    if (reconnecting) menu.close();
  }, [reconnecting]); // eslint-disable-line react-hooks/exhaustive-deps
  const [held, setHeld] = useState<Held[]>([]);
  // The queue as last drawn, to see who has just left it, and whether focus was in the popover.
  const drawn = useRef<QueueRow[]>([]);
  // A request still on screen for a guest the roster has let go of keeps its name, so a guest waiting under the same
  // one is numbered apart from it (#1796).
  const present = new Set(live.participants.map((p) => p.guestId));
  const shown = [...held.map((h) => h.guest), ...drawn.current.map((r) => r.guest)]
    .filter((g) => !present.has(g.guestId))
    .map((g) => g.displayName);
  const waiting = waitingGuests(live, shown);
  const admitted = admittedGuests(live, shown);
  const timed = live.duration !== 'project';
  const left = remainingMs(live, at);
  const extend = extendChoices(live);
  const linkId = useId();
  const rolesHintId = useId();
  // A start that just copied this link shows that proof here too, whether the room opened before or after the copy.
  const [copied, setCopied] = useState(() => copiedAtStart(live.inviteUrl, COPIED_MS));
  useEffect(() => onStartCopied((url, when) => url === live.inviteUrl && setCopied(when)), [live.inviteUrl]);
  // Requests answered (here or from the notice) keep their slot from the press: "Admitting…" while the roster still
  // shows them waiting, then, for a moment after it lets them go, what became of them. One turned away (or gone) says
  // so in its slot. One let in is in the session now, and its row there says so (#1321): it is never listed twice, so
  // its slot here is kept empty, and only while a row below it would otherwise move up under the pointer. The queue keeps
  // the order it was drawn in through every hold (a request arriving meanwhile takes its place after the one before it
  // in the relay's order), and the slots close together once the last answer among them has settled, so a burst of
  // answers moves the queue once.
  const answers = useAnswers();
  // Those still to be answered: what the heading counts, and what Admit all and focus look for.
  const open = unanswered(waiting, answers);
  // Admit all acts as Enter is let go, as each Admit does, so a held key's repeats never press what takes its place.
  const [admitAllPress] = useState(freshPress);
  const scroller = useRef<HTMLDivElement>(null);
  const focusWasIn = useRef(false);
  // The place in the roster of the row that last had focus: removing that guest hands focus to the row now there.
  const rosterAt = useRef<number | null>(null);
  const heldGone = useHeldFocus(scroller);
  // The guest whose row last had focus: their result line is where focus goes after answering them.
  const focusedGuest = useRef<string | null>(null);
  // Whether Show (in the status line or the roster's heading) had focus when it moved.
  const showHadFocus = useRef(false);
  // Each request's height as last drawn with its answers, so its slot keeps that height through "Admitting…" and its
  // hold even when its name wrapped beside "wants to join".
  const heights = useRef(new Map<string, number>());
  // Requests the roster has let go of since the queue was last drawn, held from this very draw, so a row never blinks
  // out (and focus never drops) before the hold takes it. One withdrawn before anyone answered holds its place too, and
  // says so, so a guest giving up never moves the request below it under the pointer.
  const gone = drawn.current.flatMap((r): Held[] => {
    if (r.held || waiting.some((g) => g.guestId === r.guest.guestId) || held.some((h) => h.guest.guestId === r.guest.guestId)) return [];
    const inNow = admitted.some((g) => g.guestId === r.guest.guestId);
    return [
      {
        guest: r.guest,
        at: r.sent && !r.sent.unconfirmed ? r.sent.at : 0,
        goneAt: 0,
        outcome: r.sent ? outcomeOf(r.sent, inNow) : inNow ? 'admitted' : 'left'
      }
    ];
  });
  const holding = new Map([...held, ...gone].map((h) => [h.guest.guestId, h]));
  const queue: QueueRow[] = drawn.current.flatMap((r): QueueRow[] => {
    const still = waiting.find((g) => g.guestId === r.guest.guestId);
    const h = holding.get(r.guest.guestId);
    return still ? [{ guest: still, sent: answers.get(still.guestId) }] : h ? [{ guest: h.guest, held: h }] : [];
  });
  // A request that arrived since goes before the next one already shown in the relay's order, else at the foot: never
  // into a held slot, so nothing new appears under the pointer that answered.
  waiting.forEach((g, i) => {
    if (queue.some((r) => r.guest.guestId === g.guestId)) return;
    const after = waiting
      .slice(i + 1)
      .map((w) => queue.findIndex((r) => r.guest.guestId === w.guestId))
      .find((at) => at >= 0);
    queue.splice(after ?? queue.length, 0, { guest: g, sent: answers.get(g.guestId) });
  });
  const rows = queue.filter((r, i) => r.held?.outcome !== 'admitted' || queue.slice(i + 1).some((x) => x.held?.outcome !== 'admitted'));
  // Guests let in a moment ago, from here or the notice: their rows in the session say so (from this very draw for
  // those leaving the queue now).
  const joined = useJoined();
  const justIn = [...new Set([...joined.keys(), ...gone.filter((h) => h.outcome === 'admitted').map((h) => h.guest.guestId)])].filter(
    (id) => admitted.some((g) => g.guestId === id)
  );
  useLayoutEffect(() => {
    const now = Date.now();
    // Shown here; JoinRequests says it (and marks those let in), whichever surface answered.
    if (gone.length) setHeld((all) => [...all, ...gone.map((h) => ({ ...h, goneAt: now }))]);
    // An answer pressed replaces its buttons with a line saying so, and focus goes to that line rather than on to the
    // next request's Admit at once; once that line goes, on to the next request. A guest let in has no line here (it is
    // on their row in the session), so focus goes on to the next request, or, with nobody left to answer, to the role
    // of the guest just let in, where editing is given.
    const box = scroller.current?.closest<HTMLElement>('.share-popover');
    // Focus lost, or waiting on the popover for a control that went (a guest removed): on to the next thing.
    if (
      box &&
      focusWasIn.current &&
      (!document.activeElement || document.activeElement === document.body || (document.activeElement === box && heldGone()))
    ) {
      const mine = focusedGuest.current && CSS.escape(focusedGuest.current);
      // Show, moving between the status line and the roster's heading as the list scrolls, keeps focus with it.
      const show = showHadFocus.current && '.live-show-new, .share-show-new';
      showHadFocus.current = false;
      // The next request to answer is the first below the one just answered, and only failing that the first above it.
      const drawnAt = (id: string) => drawn.current.findIndex((r) => r.guest.guestId === id);
      const from = focusedGuest.current ? drawnAt(focusedGuest.current) : -1;
      const toAnswer = queue.filter((r) => !r.held && !(r.sent && !r.sent.unconfirmed)).map((r) => r.guest.guestId);
      const nextUp = toAnswer.find((id) => drawnAt(id) > from) ?? toAnswer[0];
      // A guest removed from the roster: on to the row now in their place (or the last), never back up to the queue.
      const rosterRows = box.querySelectorAll('.live-roster .live-row');
      const near = rosterAt.current !== null && rosterRows.length ? rosterRows[Math.min(rosterAt.current, rosterRows.length - 1)] : null;
      const neighbour = near && (near.querySelector<HTMLElement>('select:not(:disabled)') ?? near.querySelector<HTMLElement>('.live-more'));
      rosterAt.current = null;
      const next =
        neighbour ||
        ([
          show,
          mine && `.live-waiting .live-row.settled[data-guest="${mine}"]`,
          nextUp && `.live-waiting .live-row[data-guest="${CSS.escape(nextUp)}"] .live-answers button:not(:disabled)`,
          mine && `.live-roster .live-row[data-guest="${mine}"] select:not(:disabled)`,
          '.live-roster select:not(:disabled)',
          '[data-autofocus]'
        ]
          .map((q) => (q ? box.querySelector<HTMLElement>(q) : null))
          .find(Boolean) ??
          box);
      next.focus({ preventScroll: true });
      intoView(next);
    }
    focusWasIn.current = !!box?.contains(document.activeElement);
    // Focus gone on from the roster (and not waiting on the popover for a held control): its place there is old news.
    if (document.activeElement !== box && !document.activeElement?.closest('.live-roster')) rosterAt.current = null;
    drawn.current = queue;
    for (const li of scroller.current?.querySelectorAll<HTMLElement>('.live-waiting .live-row.waits[data-guest]') ?? [])
      heights.current.set(li.dataset.guest!, li.offsetHeight);
  });
  useEffect(() => {
    if (!held.length) return;
    const now = Date.now();
    const due = (h: Held) => Math.max(h.at + SETTLE_MS, h.goneAt + SETTLE_AFTER_MS);
    // From the foot of the queue up: a slot closes no sooner than any held below it, and not while an answer below it
    // is still on its way.
    const closes = new Map<Held, number>();
    let below = 0;
    for (const r of [...queue].reverse()) {
      if (r.sent && !r.sent.unconfirmed) below = Infinity;
      const h = r.held && held.find((x) => x.guest.guestId === r.guest.guestId);
      if (h) closes.set(h, (below = Math.max(below, due(h))));
    }
    const timers = [...closes]
      .filter(([, at]) => at !== Infinity)
      .map(([h, at]) => setTimeout(() => setHeld((all) => all.filter((x) => x !== h)), Math.max(0, at - now)));
    return () => timers.forEach(clearTimeout);
  }, [held, answers, live]); // eslint-disable-line react-hooks/exhaustive-deps
  // A guest just let in whose row is out of sight in the list is offered in the roster's heading, so the host can see
  // them without hunting; the list itself never scrolls under the pointer on its own.
  const [unseen, setUnseen] = useState<string[]>([]);
  const [unseenAbove, setUnseenAbove] = useState(false);
  // Whether the roster's heading (and its Show) is out of sight, above or below: Show waits in the foot, by End session
  // instead.
  const [rosterHidden, setRosterHidden] = useState(false);
  // Whether every request still to answer has scrolled out of sight above: a way back to them shows in the head.
  const [waitingAbove, setWaitingAbove] = useState(false);
  const findUnseen = () => {
    const el = scroller.current;
    if (!el) return;
    const view = el.getBoundingClientRect();
    const head = el.querySelector('.live-roster .share-group-head')?.getBoundingClientRect();
    // In sight means their name and the line that says they were just let in.
    const ids = justIn.filter((id) => {
      const row = el.querySelector(`.live-roster .live-row[data-guest="${CSS.escape(id)}"]`);
      const name = row?.querySelector('.live-name-line')?.getBoundingClientRect();
      const line = row?.querySelector('.live-where')?.getBoundingClientRect();
      return !!name && !!line && (name.top < view.top - 1 || line.bottom > view.bottom + 1);
    });
    setUnseen((u) => (u.join() === ids.join() ? u : ids));
    // Which way the first of them is, for Show's arrow in the foot.
    const first = ids[0] && el.querySelector(`.live-roster .live-row[data-guest="${CSS.escape(ids[0])}"]`)?.getBoundingClientRect();
    const up = !!first && first.top < view.top - 1;
    setUnseenAbove((b) => (b === up ? b : up));
    // Offered over the list until the whole heading, Show and all, is in sight.
    const hidden = !!head && (head.bottom > view.bottom + 1 || head.top < view.top - 1);
    setRosterHidden((b) => (b === hidden ? b : hidden));
    const asks = [...el.querySelectorAll('.live-waiting .live-row.waits')].map((r) => r.getBoundingClientRect());
    // Offered once the first of them, or the heading above them, has gone out of sight above.
    const above = asks.length > 0 && asks.some((r) => r.top < view.top - 1);
    setWaitingAbove((b) => (b === above ? b : above));
  };
  // The popover's head, where the way back to waiting requests goes.
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  useLayoutEffect(
    () => setHeadSlot(scroller.current?.closest('.share-popover')?.querySelector<HTMLElement>('.share-head-slot') ?? null),
    []
  );
  const showWaiting = () => {
    const el = scroller.current;
    const first = el?.querySelector<HTMLElement>('.live-waiting .live-row.waits');
    if (!el || !first) return;
    // From the top, with the heading, unless places still held for those just let in push the first one further down.
    el.scrollTo({ top: 0 });
    if (first.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom) first.scrollIntoView({ block: 'nearest' });
    // Its Admit, or the row itself while answering waits for the session to come back.
    const target = first.querySelector<HTMLElement>('.live-answers button:not(:disabled)') ?? first;
    if (target === first) first.tabIndex = -1;
    target.focus({ preventScroll: true });
  };
  useLayoutEffect(findUnseen);
  // The list keeps a scrollbar's room whether or not it scrolls, inside the inset it already has on the right, so its
  // rows line up with the link and the switches either way: the inset gives up what the scrollbar takes.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const bar = `${el.offsetWidth - el.clientWidth}px`;
    if (el.style.getPropertyValue('--bar') !== bar) el.style.setProperty('--bar', bar);
  });
  // The roster's place changes as the popover is resized, too.
  useEffect(() => {
    window.addEventListener('resize', findUnseen);
    return () => window.removeEventListener('resize', findUnseen);
  });
  const showUnseen = () => {
    const row = scroller.current?.querySelector<HTMLElement>(`.live-roster .live-row[data-guest="${CSS.escape(unseen[0])}"]`);
    if (!row) return;
    row.scrollIntoView({ block: 'nearest' });
    // The button goes once they are in sight: focus goes to their role, where editing is given.
    row.querySelector<HTMLElement>('select:not(:disabled), .live-more')?.focus({ preventScroll: true });
  };
  const { edges, measure } = useScrollEdges(scroller);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), Math.max(0, copied + COPIED_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [copied]);
  const end = async (button: HTMLElement) => {
    // Asked even with nobody in yet: the link may already be in someone's inbox, and ending retires it for good.
    const ok = await askFrom(button, () =>
      confirmDialog({
        title: 'End the live session?',
        body: 'The invite link stops working, and no one can join with it again.',
        details: [
          ...(admitted.length
            ? [
                {
                  kind: 'lose' as const,
                  text: `${admitted.length === 1 ? `${admitted[0].displayName} leaves` : `${admitted.length} guests leave`} the session now.`
                }
              ]
            : []),
          ...(waiting.length
            ? [
                {
                  kind: 'lose' as const,
                  text: `${waiting.length === 1 ? `${waiting[0].displayName}, who is waiting, is` : `${waiting.length} people waiting are`} turned away.`
                }
              ]
            : []),
          ...(admitted.length + waiting.length
            ? []
            : [{ kind: 'lose' as const, text: 'Anyone you’ve sent the link to will need a new one.' }]),
          { kind: 'keep', text: 'Your project stays as it is. You can start a new session with a new link.' }
        ],
        confirmLabel: 'End session',
        cancelLabel: 'Keep it running',
        tone: 'danger',
        icon: 'leave'
      })
    );
    if (!ok) return;
    // Yes: the room is going, so focus (which the hidden popover could not get back from the dialog) goes to its Close,
    // which stays through the ending and after.
    const box = button.closest<HTMLElement>('.share-popover');
    requestAnimationFrame(() =>
      requestAnimationFrame(
        () => box?.isConnected && !box.contains(document.activeElement) && box.querySelector<HTMLElement>('.share-head .icon-btn')?.focus()
      )
    );
    // Busy only once it is sent: the button stays enabled while it asks, so the question hands focus back to it.
    await go('end', () => liveCommand(run, (r) => api.live.stop(r)));
  };
  const lockedHint = live.locked ? 'No one new can ask to join. Everyone here stays.' : 'Anyone with the link can ask to join.';
  return (
    <div className={`share-body live-room${edges.above ? ' more-above' : ''}${edges.below ? ' more-below' : ''}`}>
      <div className="share-fixed">
        {reconnecting && (
          <p className="share-reconnect" role="status">
            <strong>Reconnecting…</strong> Guests keep their places. You can answer requests and change access once it’s back.
          </p>
        )}
        <div className="share-time">
          {timed ? (
            <span>
              Ends in{' '}
              <Tooltip label={spanWords(left)}>
                <strong>{formatSpan(left)}</strong>
              </Tooltip>{' '}
              <span className="share-quiet">at {clockTime(live, live.expiresAt)}</span>
            </span>
          ) : (
            <span className="share-time-open">
              Open until you close the project
              <span className="share-quiet">Ends {clockDay(live, live.expiresAt, at)} at the latest</span>
            </span>
          )}
          {live.locked && (
            <span className="share-locked">
              <Lock aria-hidden="true" /> Locked
            </span>
          )}
          {extend.length > 0 && (
            <button
              type="button"
              className="btn btn-sm btn-ghost share-extend"
              {...menu.triggerProps()}
              disabled={reconnecting || busy.has('extend')}
              onClick={(e) =>
                menu.openAt(
                  e.currentTarget,
                  extend.map((c) => ({
                    label: c.label,
                    hint: `Until ${clockTime(live, c.expiresAt!)}`,
                    onSelect: () => void go('extend', () => liveCommand(run, (r) => api.live.extend(r, c.expiresAt!)))
                  })),
                  'Extend the session'
                )
              }
            >
              Extend <ChevronDown aria-hidden="true" />
            </button>
          )}
        </div>
        <div className="share-link">
          <label className="sr-only" htmlFor={linkId}>
            Invite link
          </label>
          <input id={linkId} className="input sm" readOnly value={live.inviteUrl} onFocus={(e) => e.currentTarget.select()} />
          {/* With nobody in or waiting, sending the link is the one thing to do: Copy is the primary action then. */}
          <button
            type="button"
            className={`btn btn-sm share-copy${copied ? ' copied' : ''}${!admitted.length && !waiting.length && !reconnecting && !live.locked ? ' btn-primary' : ''}`}
            data-autofocus={open.length === 0 || reconnecting || undefined}
            onClick={() => void copyInvite(live.inviteUrl).then((ok) => ok && setCopied(Date.now()))}
          >
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />} {copied ? 'Copied' : 'Copy link'}
          </button>
          <span className="sr-only" role="status">
            {copied ? 'Invite link copied' : ''}
          </span>
        </div>
        {live.lastError && (
          <p className="share-error" role="alert">
            <CircleAlert aria-hidden="true" />
            <span>{live.lastError}</span>
          </p>
        )}
      </div>
      <div
        ref={scroller}
        className="share-scroll"
        onFocus={(e) => {
          const row = (e.target as HTMLElement).closest('.live-roster .live-row');
          rosterAt.current = row ? [...row.parentElement!.children].indexOf(row) : null;
          if (row) focusedGuest.current = null;
        }}
        onScroll={() => {
          measure();
          findUnseen();
        }}
      >
        {/* Requests still to answer, scrolled out of sight above: a way back to them in the popover's fixed head, beside
            its title, so it never sits over a row. */}
        {waitingAbove &&
          open.length > 0 &&
          headSlot &&
          createPortal(
            <button type="button" className="btn btn-sm share-jump" onClick={showWaiting}>
              <ArrowUp aria-hidden="true" /> {open.length} waiting to join
            </button>,
            headSlot
          )}
        {rows.length > 0 && (
          <Group
            title="Waiting to join"
            count={open.length}
            zero
            className="live-waiting"
            action={
              open.length > 1 && (
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  disabled={reconnecting || busy.has('admit-all')}
                  {...admitAllPress}
                  onClick={() =>
                    void go('admit-all', async () => {
                      // Not those already being answered.
                      for (const g of unanswered(waiting, answers)) await sendAnswer(run, g, 'admitted');
                    })
                  }
                >
                  Admit all as viewers
                </button>
              )
            }
          >
            {rows.map(({ guest: g, sent, held: h }, i) => {
              const letIn = (r: QueueRow | undefined) => r?.held?.outcome === 'admitted';
              if (letIn(rows[i]) && letIn(rows[i - 1])) return null;
              // How many let in together from here (not `run`, which is the session's and every answer's).
              let together = 0;
              while (letIn(rows[i + together])) together++;
              const slots = rows.slice(i, i + together);
              return h?.outcome === 'admitted' ? (
                // Let in: they are in the session now, and their names are never shown here again (each is on their
                // roster row, saying so). Their slots stay a moment, at their height (those let in together as one), with
                // a quiet line that says where they went, so the row below keeps its place. A new element, not the
                // answered row restyled, so focus in that row is handed on rather than left in it.
                <li
                  key={`gap-${g.guestId}`}
                  className="live-row live-gap"
                  aria-hidden="true"
                  style={{
                    minHeight: slots.reduce((sum, r) => sum + (heights.current.get(r.guest.guestId) ?? 38), 0) + (together - 1) * 2
                  }}
                >
                  <span className="live-gap-line">
                    <ArrowDown aria-hidden="true" /> {together === 1 ? 'Moved to the session' : `${together} moved to the session`}
                  </span>
                </li>
              ) : h || (sent && !sent.unconfirmed) ? (
                <li
                  key={g.guestId}
                  data-guest={g.guestId}
                  className="live-row settled"
                  style={{ minHeight: heights.current.get(g.guestId) }}
                  tabIndex={-1}
                  aria-label={`${g.displayName}: ${h ? OUTCOME_WORDS[h.outcome] : sent!.answer === 'admitted' ? 'admitting' : 'declining'}`}
                >
                  <span className="live-name">
                    <strong>{g.displayName}</strong>
                  </span>
                  {h ? (
                    // Turned away, or gone before an answer reached them: a closed request, never a check.
                    <span className={`live-settled done ${h.outcome}`}>
                      <X aria-hidden="true" /> {OUTCOME_WORDS[h.outcome]}
                    </span>
                  ) : (
                    <span className="live-settled">
                      <Spinner decorative /> {sent!.answer === 'admitted' ? 'Admitting…' : 'Declining…'}
                    </span>
                  )}
                </li>
              ) : (
                <li
                  key={g.guestId}
                  data-guest={g.guestId}
                  className="live-row waits"
                  aria-label={reconnecting ? `${g.displayName}, waiting to join: answer once the session reconnects` : undefined}
                  onFocus={() => (focusedGuest.current = g.guestId)}
                >
                  {/* The heading already says they are waiting: the row is who, and the answer. */}
                  <span className="live-name">
                    <strong>{g.displayName}</strong>
                    {sent?.unconfirmed && <span className="share-quiet live-retry">Not confirmed yet. Try again.</span>}
                  </span>
                  <JoinAnswers
                    run={run}
                    guest={g}
                    disabled={reconnecting || busy.has('admit-all')}
                    autoFocus={g.guestId === open[0]?.guestId && !reconnecting}
                  />
                </li>
              );
            })}
          </Group>
        )}
        <Group
          title="In the session"
          count={admitted.length}
          className="live-roster"
          info={admitted.length > 0 && <InfoTip label="What each role can do">{ROLES_HINT}</InfoTip>}
          action={
            unseen.length > 0 &&
            !rosterHidden && (
              <ShowNew
                className="btn btn-sm btn-ghost live-show-new"
                ids={unseen}
                guests={admitted}
                onShow={showUnseen}
                focused={showHadFocus}
              />
            )
          }
        >
          {admitted.length === 0 ? (
            <li className="share-quiet share-empty">
              {rows.length > 0
                ? 'No one admitted yet.'
                : live.locked
                  ? 'No one has joined yet. Unlock the session to let someone new ask to join.'
                  : 'No one has joined yet. Send them the invite link.'}
            </li>
          ) : (
            admitted.map((g) => (
              <GuestRow
                key={g.guestId}
                run={run}
                live={live}
                guest={g}
                at={at}
                disabled={reconnecting}
                joined={justIn.includes(g.guestId)}
                rolesHint={rolesHintId}
              />
            ))
          )}
        </Group>
        {/* What each role may do, heard with every role field without opening the info button. */}
        <span id={rolesHintId} hidden>
          {ROLES_HINT}
        </span>
      </div>
      <div className="share-fixed share-end">
        <SwitchRow
          label="Lock session"
          hint={lockedHint}
          checked={live.locked}
          disabled={reconnecting || busy.has('lock')}
          onChange={(locked) => void go('lock', () => liveCommand(run, (r) => api.live.setLocked(r, locked)))}
        />
        <SwitchRow
          label="Allow guest notes"
          info="Guests can pin short notes to pages for you."
          checked={live.guestNotes}
          disabled={busy.has('notes')}
          onChange={(allowed) => void go('notes', () => liveCommand(run, (r) => api.live.setGuestNotes(r, allowed)))}
        />
        <div className="share-foot">
          {/* A guest just let in whose row is out of sight while the roster's heading is too: Show waits here, fixed,
              rather than over the list. */}
          {unseen.length > 0 && rosterHidden && (
            <ShowNew
              className="btn btn-sm btn-ghost share-show-new"
              ids={unseen}
              guests={admitted}
              onShow={showUnseen}
              focused={showHadFocus}
              glyph={unseenAbove ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
            />
          )}
          <button type="button" className="btn btn-sm btn-danger" disabled={busy.has('end')} onClick={(e) => void end(e.currentTarget)}>
            End session
          </button>
        </div>
      </div>
      {menu.node}
    </div>
  );
}

/** A group of people; `zero` counts it even when none are left (a queue still showing what became of its last answers). */
function Group({
  title,
  count,
  zero,
  className,
  action,
  info,
  children
}: {
  title: string;
  count: number;
  zero?: boolean;
  className: string;
  action?: ReactNode;
  /** An info button beside the title. */ info?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={`share-group ${className}`} aria-labelledby={id}>
      <div className="share-group-head">
        <span className="share-group-title">
          <h3 id={id}>{count > 0 || zero ? `${title} (${count})` : title}</h3>
          {info}
        </span>
        {action}
      </div>
      <ul>{children}</ul>
    </section>
  );
}

/**
 * Show the guests just let in whose rows are out of sight (#1321): one by name, several by count, each press the next.
 * Its accessible name starts with what it says, then names them all.
 */
function ShowNew({
  className,
  ids,
  guests,
  onShow,
  focused,
  glyph
}: {
  className: string;
  ids: string[];
  guests: AdmittedGuest[];
  onShow: () => void;
  focused: React.MutableRefObject<boolean>;
  /** Which way they are, when it is not beside them. */ glyph?: ReactNode;
}) {
  const names = ids.map((id) => guests.find((g) => g.guestId === id)?.displayName ?? '');
  const text = names.length === 1 ? `Show ${names[0]}` : `Show ${names.length} new guests`;
  return (
    <button
      type="button"
      className={className}
      aria-label={names.length === 1 ? `${text}, just admitted` : `${text}: ${namesOf(names, names.length)}`}
      onClick={onShow}
      onFocus={() => (focused.current = true)}
      onBlur={(e) => e.relatedTarget && (focused.current = false)}
    >
      {glyph}
      <span>{text}</span>
    </button>
  );
}

function GuestRow({
  run,
  live,
  guest,
  at,
  disabled,
  joined,
  rolesHint
}: {
  run: LiveRun;
  live: LiveRoomState;
  guest: AdmittedGuest;
  at: number;
  disabled: boolean;
  joined: boolean;
  /** What each role may do, said under the roster. */ rolesHint: string;
}) {
  const { busy, run: go } = useBusy();
  const off = disabled || busy.size > 0;
  const choices = guestExpiryChoices(live, at);
  // Any end of its own shows as one, so Whole session can always be chosen to clear it.
  const own = guest.guestExpiresAt !== null;
  // A role asked for shows until the roster confirms it (or the command fails), so it is never offered back as a no-op;
  // until then the row says it is still being changed.
  const [asked, setAsked] = useState<GuestRole | null>(null);
  useEffect(() => {
    if (!asked) return;
    // Confirmed, or the connection dropped before it may have arrived: the roster's role is what holds.
    if (guest.role === asked || disabled) return setAsked(null);
    // One the relay refused never arrives: the roster's role shows again after a while.
    const timer = setTimeout(() => setAsked(null), 10_000);
    return () => clearTimeout(timer);
  }, [asked, guest.role, disabled]);
  const timeLeft = guestTimeLeft(live, guest, at);
  const providers = useStore((s) => s.providers);
  const settings = useStore((s) => s.settings);
  // Access, AI and Remove wait behind the row's own disclosure, so a full room reads as its people and their roles.
  const [expanded, setExpanded] = useState(false);
  const rowRef = useRef<HTMLLIElement>(null);
  // Opened at the foot of a list that scrolls, its settings come into sight rather than opening below the edge.
  useLayoutEffect(() => {
    if (expanded) rowRef.current?.scrollIntoView({ block: 'nearest' });
  }, [expanded]);
  const [confirming, setConfirming] = useState(false);
  const detailsId = useId();
  const removeBtn = useRef<HTMLButtonElement>(null);
  const cancelBtn = useRef<HTMLButtonElement>(null);
  // Asked in the row (it leaves the session now, and the guest can ask again): Cancel is where focus starts.
  useEffect(() => {
    if (confirming) cancelBtn.current?.focus();
  }, [confirming]);
  // The session reconnecting can't remove anyone: a question already asked is withdrawn rather than left promising it.
  useEffect(() => {
    if (disabled && confirming) cancelRemove();
  }, [disabled]); // eslint-disable-line react-hooks/exhaustive-deps
  // Back to Remove, or to More when Remove is held (the session reconnecting), so focus is never left nowhere.
  const backToRemove = () =>
    requestAnimationFrame(() => (removeBtn.current && !removeBtn.current.disabled ? removeBtn.current : moreBtn.current)?.focus());
  const cancelRemove = () => {
    setConfirming(false);
    backToRemove();
  };
  const remove = async () => {
    await go('kick', () => liveCommand(run, (r) => api.live.kick(r, guest.guestId)));
    // Still here (refused, or the session reconnecting): the question goes and Remove has focus again.
    setConfirming(false);
    if (removeBtn.current?.isConnected || moreBtn.current?.isConnected) backToRemove();
  };
  const moreBtn = useRef<HTMLButtonElement>(null);
  // A collaborator's AI at a glance (#769): its count while closed (the open row says it beside the limit), and when a
  // grant is on but this computer has no AI ready, that every request fails, so a closed row never says "on" alone.
  const ai = live.ai[guest.guestId];
  const aiBlocked = !!ai?.allowed && !!hostAiProblem(providers, settings);
  // With AI features off here (#3385), a collaborator's row says nothing about AI and offers none.
  const aiOn = settings?.ai?.enabled !== false;
  const aiSummary: ReactNode =
    // Open, the AI's switch, its problem and its count are said in the settings below, so not here as well.
    guest.role !== 'collaborator' || expanded || !aiOn ? null : aiBlocked ? (
      <span className="live-ai-down">
        <TriangleAlert aria-hidden="true" /> AI unavailable
      </span>
    ) : !ai?.allowed ? (
      'AI off'
    ) : ai.turnLimit === null ? (
      `AI on, ${ai.turnsUsed} used`
    ) : (
      `AI on, ${ai.turnsUsed} of ${ai.turnLimit} used`
    );
  return (
    <li ref={rowRef} className={`live-row${joined ? ' joined' : ''}${expanded ? ' expanded' : ''}`} data-guest={guest.guestId}>
      <span className="live-name-line">
        <span className="peer-avatar" style={{ '--peer': peerColor(guest.colorSlot) } as CSSProperties} aria-hidden="true">
          {initialsOf(guest.displayName)}
        </span>
        <span className="live-name">
          <strong>{guest.displayName}</strong>
          {asked && asked !== guest.role && (
            <span className="share-quiet live-left">
              <span className="sr-only">,</span> Updating…
            </span>
          )}
        </span>
        {/* While the session reconnects a role can't change: it is said as a fact in the role's column, not offered as a
            field that won't open. */}
        {disabled ? (
          <span className="live-role live-role-fact">
            <span className="sr-only">Role: </span>
            {ROLE_LABELS[guest.role]}
          </span>
        ) : (
          <select
            className="select sm live-role"
            aria-label={`Role for ${guest.displayName}`}
            aria-describedby={rolesHint}
            value={asked ?? guest.role}
            disabled={off}
            onChange={(e) => {
              const role = e.target.value as GuestRole;
              setAsked(role);
              void go('role', async () => {
                if (!(await liveCommand(run, (r) => api.live.setRole(r, guest.guestId, role)))) setAsked(null);
              });
            }}
          >
            {OFFERED_ROLES.map((role) => (
              <option key={role} value={role}>
                {ROLE_LABELS[role]}
              </option>
            ))}
          </select>
        )}
        <Tooltip label={expanded ? 'Fewer settings' : guest.role === 'collaborator' ? 'Access, AI and Remove' : 'Access and Remove'}>
          <button
            ref={moreBtn}
            type="button"
            className="icon-btn live-more"
            aria-expanded={expanded}
            aria-controls={expanded ? detailsId : undefined}
            aria-label={`More for ${guest.displayName}`}
            onClick={() => {
              // Closing the row withdraws a question it was asking: reopened, it asks afresh.
              setExpanded((x) => !x);
              setConfirming(false);
            }}
          >
            <ChevronRight aria-hidden="true" />
          </button>
        </Tooltip>
      </span>
      {/* Where they are, on a line of its own under the name and role, so it holds a page, a link and the AI at once. */}
      <GuestWhere guest={guest} joined={joined} left={timeLeft} suffix={aiSummary} />
      {expanded && (
        <div className="live-details" id={detailsId} role="group" aria-label={`More for ${guest.displayName}`}>
          {/* While Remove asks, the question is all the settings show: nothing else in the row can change under it. */}
          {!confirming && (
            <>
              <label className="live-detail">
                <span className="live-detail-label">Access</span>
                <select
                  className="select sm"
                  aria-label={`Access for ${guest.displayName}`}
                  value={own ? 'own' : 'session'}
                  disabled={off}
                  onChange={(e) => {
                    // Read again as it is picked, so "for 15 minutes" is from now.
                    const clock = getState().liveClock;
                    const picked = guestExpiryChoices(live, clock ? relayNow(clock) : at).find((c) => c.id === e.target.value);
                    if (picked)
                      void go('expiry', () => liveCommand(run, (r) => api.live.setGuestExpiry(r, guest.guestId, picked.expiresAt)));
                  }}
                >
                  {own && <option value="own">Until {clockTime(live, guest.guestExpiresAt!)}</option>}
                  {choices.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              {guest.role === 'collaborator' && aiOn && <GuestAi run={run} live={live} guest={guest} disabled={off} go={go} />}
            </>
          )}
          {confirming ? (
            <div
              className="share-confirm"
              role="group"
              aria-labelledby={`${detailsId}-ask`}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                // Escape answers this question, not the popover.
                e.preventDefault();
                e.stopPropagation();
                cancelRemove();
              }}
            >
              <p id={`${detailsId}-ask`}>
                <TriangleAlert aria-hidden="true" />
                <strong>Remove {guest.displayName}?</strong>{' '}
                {live.locked
                  ? 'They leave now, and can’t ask to join again while the session is locked.'
                  : 'They leave now. While the link works, they can ask to join again.'}
              </p>
              <span className="share-confirm-actions">
                <button
                  ref={cancelBtn}
                  type="button"
                  className="btn btn-sm share-confirm-safe"
                  disabled={busy.has('kick')}
                  onClick={cancelRemove}
                >
                  Cancel
                </button>
                <button type="button" className="btn btn-sm btn-danger-fill" disabled={off} onClick={() => void remove()}>
                  {busy.has('kick') ? 'Removing…' : 'Remove'}
                </button>
              </span>
            </div>
          ) : (
            <button
              ref={removeBtn}
              type="button"
              className="btn btn-sm btn-ghost btn-danger live-remove"
              aria-label={`Remove from session, ${guest.displayName}`}
              disabled={off}
              onClick={() => setConfirming(true)}
            >
              <UserMinus aria-hidden="true" /> Remove from session
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * A control held while its change is sent (a role, Lock, a switch, Access) is disabled, which drops focus. Focus waits
 * on the popover meanwhile and goes back to that control when it is released, so Tab and Escape keep working and focus
 * never jumps to someone else's row.
 */
function useHeldFocus(inside: React.RefObject<HTMLElement | null>): () => boolean {
  const waiting = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const box = inside.current?.closest<HTMLElement>('.share-popover');
    if (!box) return;
    let last: HTMLElement | null = null;
    let parked: HTMLElement | null = null;
    const onFocus = (e: FocusEvent) => {
      if (e.target !== box) {
        last = e.target as HTMLElement;
        parked = waiting.current = null;
      }
    };
    const held = (el: Node) => (el as HTMLButtonElement).disabled;
    const watch = new MutationObserver((changes) => {
      for (const { target } of changes) {
        const lost = !document.activeElement || document.activeElement === document.body;
        if (target === last && held(target) && lost && !last.closest('.live-waiting')) {
          parked = waiting.current = last;
          box.focus({ preventScroll: true });
        } else if (target === parked && !held(target) && document.activeElement === box) {
          parked.focus({ preventScroll: true });
          parked = waiting.current = null;
        }
      }
    });
    box.addEventListener('focusin', onFocus);
    watch.observe(box, { attributes: true, attributeFilter: ['disabled'], subtree: true });
    return () => {
      box.removeEventListener('focusin', onFocus);
      watch.disconnect();
    };
  }, [inside]);
  return () => {
    const gone = !!waiting.current && !waiting.current.isConnected;
    if (gone) waiting.current = null;
    return gone;
  };
}

/**
 * Where a guest is now (#768): a connection that dropped, a viewer watching, or the page and element a collaborator is
 * on (and that it is editing), with a way to that page when it is another one. What is said follows the guest as it
 * moves; Go to page reads where they are when it is pressed.
 */
function GuestWhere({
  guest,
  joined,
  left,
  suffix
}: {
  guest: AdmittedGuest;
  joined: boolean;
  /** How long their own access has left ("14m left"). */ left?: string | null;
  /** Said last (a collaborator's AI). */ suffix?: ReactNode;
}) {
  // Read whole, so the row follows the session without a new object on every look.
  const live = useStore((s) => s.live);
  const livePresence = useStore((s) => s.livePresence);
  const snapshot = useStore((s) => s.snapshot);
  const pageId = useStore((s) => s.pageId);
  const state = snapshot?.state ?? null;
  const peer =
    livePeers({ live, livePresence, snapshot, remote: getState().remote, remotePresence: null }).find((p) => p.key === guest.guestId) ??
    null;
  // Each fact is kept whole and the line breaks only between them, never inside "AI off". Space tells them apart, with a
  // comma only a screen reader hears.
  const line = (...parts: ReactNode[]) => {
    const shown = parts.filter(Boolean);
    return (
      <span className="live-where">
        {shown.map((part, i) => (
          <span key={i} className="live-part">
            {part}
            {i < shown.length - 1 && <span className="sr-only">, </span>}
          </span>
        ))}
      </span>
    );
  };
  const time = left && <span className="live-left">{left}</span>;
  if (!guest.connected)
    return line(
      <span className="live-dropped">
        <WifiOff aria-hidden="true" /> Connection dropped
      </span>,
      time
    );
  // Let in a moment ago (#1321): said here, where they now are, with a check and words, until it is old news.
  if (joined)
    return line(
      <span className="live-joined">
        <Check aria-hidden="true" /> Just admitted
      </span>,
      time,
      suffix
    );
  // Only collaborators share where they are: a copy editor's edits say who made them in History.
  if (guest.role === 'copy-editor') return line('Can edit copy', time);
  if (guest.role !== 'collaborator') return line('Watching', time);
  const presence = peer?.presence ?? null;
  if (!state || !presence) return line('Not on a page yet', time, suffix);
  const there = presence.pageId && Object.hasOwn(state.pages, presence.pageId) ? presence.pageId : null;
  const goTo = () => {
    const now = livePeers(getState()).find((p) => p.key === guest.guestId)?.presence?.pageId;
    if (now && Object.hasOwn(getState().snapshot?.state.pages ?? {}, now)) selectPage(now);
  };
  return line(
    // A page alone reads "On Contact", like "Not on a page yet"; an element already says where ("Heading on Contact").
    <span className="live-place">
      {presence.selection ? presenceWhere(state, presence) : there ? `On ${state.pages[there].title}` : presenceWhere(state, presence)}
    </span>,
    peer?.activity ? 'Editing' : null,
    there && there !== pageId ? (
      <button type="button" className="link-btn" onClick={goTo} aria-label={`Go to page, ${guest.displayName}’s`}>
        <FileText aria-hidden="true" /> Go to page
      </button>
    ) : there ? (
      'Same page as you'
    ) : null,
    time,
    suffix
  );
}

/**
 * Whether a collaborator may ask this computer's AI to edit (#769): off when it is let in, until the host turns it on,
 * with how many requests it may make. Its requests run here, with the host's provider and quota, which the row says.
 */
export function GuestAi({
  run,
  live,
  guest,
  disabled,
  go
}: {
  run: LiveRun;
  live: LiveRoomState;
  guest: AdmittedGuest;
  disabled: boolean;
  go: (key: string, fn: () => Promise<unknown>) => Promise<unknown>;
}) {
  const grant = live.ai[guest.guestId] ?? { allowed: false, turnLimit: null, turnsUsed: 0 };
  const providers = useStore((s) => s.providers);
  const settings = useStore((s) => s.settings);
  // With no AI ready here, a collaborator's every request would fail (#1805): it can't be turned on, and the row says
  // why. Turned on already, it can still be turned off and its limit changed.
  const problem = hostAiProblem(providers, settings);
  const blocked = !!problem && !grant.allowed;
  const openSettings = () => setState({ shareOpen: false, modal: { kind: 'settings', tab: 'ai' } });
  const set = (allowed: boolean, turnLimit: number | null) =>
    void go('ai', () => liveCommand(run, (r) => api.live.setAi(r, guest.guestId, { allowed, turnLimit })));
  const limits: Array<number | null> = [null, ...LIVE_AI_TURN_LIMITS];
  if (grant.turnLimit !== null && !limits.includes(grant.turnLimit)) limits.push(grant.turnLimit);
  return (
    <div className="live-ai">
      <SwitchRow
        checked={grant.allowed}
        disabled={disabled || blocked}
        onChange={(on) => set(on, grant.turnLimit)}
        label="Allow AI editing"
        info="Their AI requests run on this computer, using your AI provider and its quota."
      />
      {/* Said where the switch is, as a line rather than a box: one fact about this computer, with the way to fix it. */}
      {problem && (
        <p className="live-ai-problem" role="status">
          <TriangleAlert aria-hidden="true" />
          <span>
            {grant.allowed && 'Their requests fail for now. '}
            {problem}{' '}
            <button type="button" className="link-btn" onClick={openSettings}>
              Open AI settings
            </button>
          </span>
        </p>
      )}
      {/* The limit can be chosen before AI is turned on, so a guest never has more requests than the host meant. */}
      <label className="live-detail">
        <span className="live-detail-label">Requests</span>
        <select
          className="select sm"
          aria-label={`AI requests for ${guest.displayName}`}
          value={grant.turnLimit === null ? 'none' : String(grant.turnLimit)}
          disabled={disabled}
          onChange={(e) => set(grant.allowed, e.target.value === 'none' ? null : Number(e.target.value))}
        >
          {limits.map((n) => (
            <option key={n ?? 'none'} value={n === null ? 'none' : String(n)}>
              {n === null ? 'No limit' : n === 1 ? 'Up to 1' : `Up to ${n}`}
            </option>
          ))}
        </select>
        <span className="share-quiet live-ai-used">{grant.turnsUsed === 1 ? '1 used' : `${grant.turnsUsed} used`}</span>
      </label>
    </div>
  );
}
