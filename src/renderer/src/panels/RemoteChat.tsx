import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  FileText,
  Globe,
  Info,
  Lock,
  MessageCircleQuestionMark,
  MousePointerClick,
  PanelBottom,
  PanelTop,
  Pencil,
  Sparkles,
  Square
} from 'lucide-react';
import {
  LIVE_AI_GROUP_MAX,
  LIVE_AI_LABEL_MAX,
  LIVE_AI_TEXT_MAX,
  LIVE_AI_TERMINAL,
  NO_AI_ACCESS,
  type LiveAiAbout,
  type LiveAiAnswerValue,
  type LiveAiChange,
  type LiveAiContext,
  type LiveAiLocation,
  type LiveAiTurn
} from '@shared/live/ai';
import { choiceDescription, type ChatChange, type ChatMode, type FieldLocation, type StopMode } from '@shared/api';
import type { ProjectState } from '@shared/types';
import type { GuestRole } from '@shared/live/limits';
import { isLocatedDestination } from '@engine/locate';
import { refKey } from '@shared/types';
import { api, getState, setState, toast, useStore, type RemoteAiDraft, type RemoteAiPin } from '../store';
import { sharedSelection } from '../lib/live-session';
import { admittedRemote, guestReaches, guestReachesOwner, isRemoteShell, sentDraftOutcome, shellRole } from '../lib/remote-session';
import { HOST_AI_BUSY_REASON } from '@shared/remote-snapshot';
import { refLabel } from '@shared/model';
import { groupName, liveGroup } from '../lib/actions';
import { isImeComposing } from '../lib/ime';
import { pastedImageFiles } from '../lib/chatDrafts';
import { questionHint } from '../lib/chatQuestions';
import { registerUnsent } from '../lib/pending';
import { Spinner, useMenu } from '../components/ui';
import { WorkingFor } from '../components/WorkingFor';
import { Tooltip } from '../components/Tooltip';
import { StopAndKeep } from './chat/StopAndKeep';
import { CopyText } from '../components/CopyText';
import { ImageChoices, MissingImageChoices } from '../components/ChatImages';
import { QuestionChoice } from '../components/QuestionChoice';
import {
  boundaryOf,
  FOLLOW_PX,
  markScrolled,
  measureQuestion,
  selectsPart,
  widenNoteFor,
  Locations,
  Md,
  openChange,
  outcome,
  PHASE,
  sizeToFit,
  StripParts
} from './Chat';
import './Chat.css';
import './RemoteChat.css';

type Scope = LiveAiContext['scope'];
type Pin = RemoteAiPin;
/**
 * Change the request being written in a join (#1841), and only while that join is the one shown: an answer to a request
 * an earlier join sent never writes into a later one's.
 */
function patchDraft(joinId: string | undefined, patch: Partial<Omit<RemoteAiDraft, 'joinId'>>): void {
  const s = getState();
  if (!joinId || admittedRemote(s)?.joinId !== joinId) return;
  const now: RemoteAiDraft = s.remoteAiDraft?.joinId === joinId ? s.remoteAiDraft : { joinId, text: '', pinned: null, mode: 'edit' };
  setState({ remoteAiDraft: { ...now, ...patch } });
}

/** What a sent request was about, in words, and the house hue of its reach. */
type About = { text: string; reach: 'site' | 'shared' | '' };

/** A sent request's target as its caption and run strip name it, from what the host says it was about. */
function aboutOf(turn: LiveAiTurn): About | null {
  const a: LiveAiAbout | undefined = turn.about;
  if (!a) return null;
  // Once the guest lets it change more, it may change the whole site.
  if (turn.widened || a.scope === 'site') return { text: a.page ? `Whole site, from ${a.page}` : 'Whole site', reach: 'site' };
  if (a.scope === 'page') return { text: turn.ask ? a.page : `This page: ${a.page}`, reach: '' };
  const where = a.shell === 'footer' ? 'Shared footer' : a.shell === 'header' ? 'Shared header' : a.page;
  return { text: `${where} → ${a.selection ?? 'Selection'}`, reach: a.shell && !turn.ask ? 'shared' : '' };
}

/** A Stop this guest pressed, and what it does to the request's changes. */
interface StopAsked {
  runId: string;
  how: StopMode;
}

/**
 * The AI panel in the remote shell (#769): a collaborator's own requests to the host's AI, in Chat's composer and
 * transcript (#1806). Off until the host allows it, which the panel says; once allowed, every request runs on the host's
 * computer with the host's AI provider, which the panel says too, and none of this computer's AI settings are used or
 * needed. An edit is about the selected element, the page shown or the whole site from it; a question (Ask) is about the
 * element or the page and changes nothing. Both count against the host's allowance. The collaborator can stop its own
 * request or answer its questions; the host can do both, and undo it, from its own window.
 */
export function RemoteChat() {
  const remote = useStore(admittedRemote);
  const shown = useStore(isRemoteShell);
  const ai = useStore((s) => s.remoteAi);
  const pageId = useStore((s) => s.pageId);
  const selection = useStore((s) => s.selection);
  // The layers selected together with it in Layers (#2064): a request about the selection is about them all.
  const layerSet = useStore((s) => s.layerSet);
  const viewport = useStore((s) => s.viewport);
  const snapshot = useStore((s) => s.snapshot);
  /**
   * The request being written, its words, mode and what it is about: in the store for this join (#1841), so the panel
   * going away with the guest's AI view (made a viewer) and coming back finds it as it was.
   */
  const draft = useStore((s) => (s.remoteAiDraft && remote && s.remoteAiDraft.joinId === remote.joinId ? s.remoteAiDraft : null));
  const text = draft?.text ?? '';
  const mode = draft?.mode ?? 'edit';
  const pinned = draft?.pinned ?? null;
  const setText = (next: string) => patchDraft(remote?.joinId, { text: next });
  const setMode = (next: ChatMode) => patchDraft(remote?.joinId, { mode: next });
  const setPinned = (next: Pin | null) => patchDraft(remote?.joinId, { pinned: next });
  /** The answer being written, to the question it is for (`run:question`): another question never inherits it. */
  const [answerDraft, setAnswerDraft] = useState<{ key: string; text: string }>({ key: '', text: '' });
  /** A request is on its way to the host: kept with the draft, so the panel coming back still knows (#1841). */
  const sending = !!draft?.sending;
  /**
   * How far the next edit may reach, as the guest last chose it: `selection` is the selected element when there is one
   * and the page otherwise, as Chat's scope menu has it. A question is about the element or the page.
   */
  const [reach, setReach] = useState<Scope>('selection');
  // A request being written, or being sent, when the session ends is offered back to copy from the store, panel or not
  // (remote-session's unsentIn). So is an answer being written to the host's AI, while the panel holds it.
  const unsentText = useRef({ text, answerText: answerDraft.text });
  unsentText.current = { text, answerText: answerDraft.text };
  useEffect(
    () =>
      registerUnsent(() =>
        unsentText.current.answerText.trim() ? { label: 'Answer to the AI', text: unsentText.current.answerText } : null
      ),
    []
  );
  // What the request being written is about is fixed when the guest starts writing or chooses again: the reach, and the
  // page and selection it was then. Until then, it follows what is chosen and selected. Clearing the box lets it go.
  const pinnedNow = useRef(pinned);
  pinnedNow.current = pinned;
  /**
   * The request last sent, its words, mode and what it was about, until its turn ends: one the host's AI setup stopped
   * is offered back to send again, into an empty box only, never over words written since (#1805).
   */
  const sentDraft = useRef<{ joinId: string; runId: string; text: string; pinned: Pin; mode: ChatMode } | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  /** The log follows new output while the reader is at its end; scrolled back, it stays put and Jump to latest shows. */
  const nearBottom = useRef(true);
  const [away, setAway] = useState(false);
  const scopeMenu = useMenu();
  const modeMenu = useMenu();
  /** The answer and the stop on their way to the host: a second press waits for the first, and the panel shows it. */
  const answering = useRef<string | null>(null);
  const stopSent = useRef<StopAsked[]>([]);
  const [answerPending, setAnswerPending] = useState<string | null>(null);
  /**
   * The stops this guest pressed for a request, but for one that did not reach it: its question closes at once, rather
   * than when the host's stop arrives. Stop and undo may follow Stop and keep, and either may fail alone.
   */
  const [stopsAsked, setStopsAsked] = useState<StopAsked[]>([]);
  const spentNote = useRef<HTMLDivElement>(null);
  const mine = ai && remote && ai.joinId === remote.joinId ? ai : null;
  const turns = mine?.turns ?? [];
  const last = turns[turns.length - 1];
  const sentTurns = mine?.turns;
  useEffect(() => {
    const held = sentDraft.current;
    if (!held || !sentTurns || mine?.joinId !== held.joinId) return;
    const outcome = sentDraftOutcome(sentTurns.find((t) => t.runId === held.runId));
    if (outcome === 'wait') return;
    sentDraft.current = null;
    if (outcome === 'restore' && !unsentText.current.text.trim()) {
      setText(held.text);
      setPinned(held.pinned);
      setMode(held.mode);
    }
  }, [sentTurns, mine?.joinId]);
  const running = mine?.activeRunId ? (turns.find((t) => t.runId === mine.activeRunId) ?? null) : null;
  const pressed = (how: StopMode) => !!running && stopsAsked.some((s) => s.runId === running.runId && s.how === how);
  const stoppingNow = !!running && (running.status === 'stopping' || pressed('undo'));
  // Stopped, what it finished being checked and kept (#6943): only Stop and undo is left to press.
  const keepingNow = !!running && !stoppingNow && (!!running.keeping || pressed('keep'));
  const asking =
    running && !running.result && running.question && !stoppingNow && !keepingNow ? { turn: running, question: running.question } : null;
  const answerKey = asking ? `${asking.turn.runId}:${asking.question.id}` : '';
  const answerText = answerDraft.key === answerKey ? answerDraft.text : '';
  // A page or whole-site choice holds while the guest stays where it was made; another page or another selection starts
  // again from the selection, as Chat's does (store.ts scopeFollows).
  const where = `${pageId ?? ''}|${selection ? `${refKey(selection)}|${selection.partId ?? ''}` : ''}`;
  const whereNow = useRef(where);
  useEffect(() => {
    if (whereNow.current === where) return;
    whereNow.current = where;
    setReach('selection');
  }, [where]);
  // What the strip and the question say is also said aloud, once each: the log reads out what is added to it, but the
  // strip and the question sit outside it.
  const [said, setSaid] = useState('');
  const announced = useRef(new Set<string>());
  /** The request last seen running, whose ending is said once it comes. */
  const lastRun = useRef<string | null>(null);
  useEffect(() => {
    const say = (key: string, words: string) => {
      if (announced.current.has(key)) return;
      announced.current.add(key);
      setSaid(words);
    };
    if (!running) {
      // The reply is read from the log once the run settles; how it ended is said here, once.
      const ended = lastRun.current ? turns.find((t) => t.runId === lastRun.current) : undefined;
      if (!ended?.result) return;
      lastRun.current = null;
      say(
        `${ended.runId}:end`,
        `${ended.ask ? 'Your question' : 'Your request'}: ${outcome({ status: ended.result.status, ask: !!ended.ask, incomplete: !!ended.result.incomplete }).label}.`
      );
      return;
    }
    lastRun.current = running.runId;
    if (asking)
      say(
        `${running.runId}:q:${asking.question.id}`,
        `The AI needs your answer. ${asking.question.text}${asking.question.widen ? ` ${widenNoteFor(asking.question, true)}` : ''}`
      );
    else if (stoppingNow)
      say(`${running.runId}:stopping`, running.ask ? 'Stopping the question.' : 'Stopping. Its changes are being undone.');
    else if (keepingNow) say(`${running.runId}:keeping`, 'Stopping. Its changes so far are being checked, then kept.');
    // Answered, it goes back to work, and says how far it may now reach when the answer widened it.
    else if (running.answers?.length) {
      // How far it may reach is said when it widens, once; any later answer only says the work goes on.
      const widens = running.widened && !announced.current.has(`${running.runId}:widened`);
      if (widens) announced.current.add(`${running.runId}:widened`);
      say(
        `${running.runId}:resume:${running.answers.length}`,
        widens ? 'Answer received. This request may now change the whole site.' : 'Answer received. The host’s AI is working again.'
      );
    } else say(`${running.runId}:start`, running.ask ? 'The host’s AI is reading the site.' : 'The host’s AI started on your request.');
  }, [running?.runId, stoppingNow, keepingNow, asking?.question.id, running?.answers?.length, running?.widened, last?.result]);
  // The last request ending takes the box away when nothing is written in it: focus goes to the note that says so.
  const spentIdle = !!mine?.access.allowed && mine.access.turnsLeft === 0 && !running && !text.trim();
  useLayoutEffect(() => {
    if (spentIdle && (!document.activeElement || document.activeElement === document.body)) spentNote.current?.focus();
  }, [spentIdle]);
  // A new request (this guest's own, sent just now) always comes into view; new output follows only at the end.
  const count = useRef(turns.length);
  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;
    if (turns.length > count.current) nearBottom.current = true;
    count.current = turns.length;
    if (nearBottom.current) log.scrollTop = log.scrollHeight;
  }, [turns.length, last?.reply, last?.status, last?.result, asking?.question.id]);
  useLayoutEffect(() => sizeToFit(taRef.current), [text, answerText, !!asking]);
  // The log and the box also change size without a keystroke: the dock is dragged wider or narrower, the composer grows,
  // a question arrives. A reader at the end stays there, one scrolled back keeps their place, and the box rewraps.
  const allowed = !!mine?.access.allowed;
  const spentNow = mine?.access.turnsLeft === 0;
  useEffect(() => {
    const el = logRef.current;
    const ta = taRef.current;
    if (typeof ResizeObserver === 'undefined') return;
    let width = ta?.clientWidth ?? 0;
    const ro = new ResizeObserver((entries) => {
      for (const e of entries) {
        if (e.target === ta) {
          if (ta.clientWidth !== width) sizeToFit(ta);
          width = ta.clientWidth;
        } else if (el && e.target === el) {
          const below = el.scrollHeight - el.scrollTop - el.clientHeight;
          if (nearBottom.current) {
            if (below > 1) el.scrollTop = el.scrollHeight;
          } else setAway(below >= FOLLOW_PX);
        }
      }
    });
    if (el) ro.observe(el);
    if (ta) ro.observe(ta);
    return () => ro.disconnect();
  }, [allowed, spentNow]);

  if (!remote || remote.role !== 'collaborator' || !shown) return null;
  const access = mine?.access ?? NO_AI_ACCESS;
  const log = (
    <TurnLog
      turns={turns}
      logRef={logRef}
      busy={!!running && !asking}
      empty={access.allowed ? <Empty ask={mode === 'ask'} /> : null}
      onContinue={
        // An unfinished request carries on from what the composer shows, as an edit, once the guest sends it: never
        // sent at once, so its target is seen first, and never over words already written.
        access.allowed && access.turnsLeft !== 0 && !running && !text.trim()
          ? () => {
              setMode('edit');
              setText('continue');
              setPinned(null);
              focusComposer();
            }
          : null
      }
      onScroll={(below) => {
        nearBottom.current = below < FOLLOW_PX;
        setAway(below >= FOLLOW_PX);
      }}
    />
  );
  const jumpRow = away && turns.length > 0 && (
    // Its own row under the log rather than over it, so it never covers the turn being read.
    <div className="chat-jump-row">
      <button
        className="chat-jump"
        onClick={() => {
          const el = logRef.current;
          if (!el) return;
          nearBottom.current = true;
          setAway(false);
          el.scrollTop = el.scrollHeight;
          // The button goes once used, so focus moves on to where the conversation continues.
          taRef.current ? taRef.current.focus() : el.focus();
        }}
      >
        <ArrowDown aria-hidden="true" /> Jump to latest
      </button>
    </div>
  );

  if (!access.allowed)
    return (
      <div className="chat remote-chat">
        <div className="chat-empty top remote-chat-off">
          <div className="chat-empty-head">
            <h3>
              <Lock aria-hidden="true" /> AI editing is off
            </h3>
            <p>
              The host hasn’t allowed you to use AI in this session. They can turn on <strong>Allow AI editing</strong> for you in their
              Share menu.
            </p>
          </div>
        </div>
        {turns.length > 0 && (
          <div className="chat-body">
            {log}
            {jumpRow}
          </div>
        )}
      </div>
    );

  const ask = mode === 'ask';
  const shared = sharedSelection(selection, pageId);
  // Layers of the page selected together with it, as Layers shows them now (#2064), each named by its ID.
  const together = shared && snapshot ? liveGroup({ snapshot, selection, layerSet, pageId, definitionMode: null }) : null;
  const others =
    together && shared?.owner.kind === 'page'
      ? together.ids
          .filter((id) => id !== shared.nodeId)
          .map((nodeId) => ({ owner: { kind: 'page' as const, id: shared.owner.id }, instancePath: [], nodeId }))
      : [];
  // The whole reference, part and all: another part of the same placement is another target. So is another set of
  // layers selected with it.
  const selectionKey = shared
    ? `${refKey(shared)}|${shared.partId ?? ''}${others.length ? `|${others.map((r) => r.nodeId).join(',')}` : ''}`
    : null;
  const page = pageId && snapshot?.state.pages[pageId] ? snapshot.state.pages[pageId] : null;
  const st = snapshot?.state;
  const selLabel = shared && st ? (together && others.length ? groupName(st, together) : refLabel(st, shared)) : null;
  // An edit is limited by the placed component that holds the element, or the part of it selected (agent/scope.ts),
  // so it is named by it; a question is about the element itself.
  const boundary = shared && st ? boundaryOf(st, shared) : null;
  const partOnly = !!shared && selectsPart(st, shared);
  const selName = ask ? selLabel : (boundary ?? selLabel);
  const shell = shared?.owner.kind === 'shell' ? (shared.owner.id === 'footer' ? 'shared footer' : 'shared header') : null;
  /** What the next request would be about, if the guest started writing now. */
  const liveScope: Scope = ask
    ? shared && reach === 'selection'
      ? 'selection'
      : 'page'
    : reach === 'selection'
      ? shared
        ? 'selection'
        : 'page'
      : reach;
  const pinNow = (scope: Scope): Pin => ({
    scope,
    pageId,
    selection: scope === 'selection' ? selectionKey : null,
    label: scope === 'selection' ? selName : null,
    pageTitle: page?.title ?? null,
    where: scope === 'selection' ? (shell ?? page?.title ?? null) : null,
    shell: scope === 'selection' && !!shell
  });
  const target: Scope = pinned?.scope ?? liveScope;
  // A selection chosen for the request that has gone (the host removed it, say) is never quietly taken for the page,
  // nor is a request written about one page or element sent about another the guest has moved to since. A request
  // about the whole site only starts from the page shown.
  const lostSelection = target === 'selection' && !shared;
  const moved =
    !lostSelection &&
    !!pinned &&
    pinned.scope !== 'site' &&
    (pinned.pageId !== pageId || (pinned.scope === 'selection' && pinned.selection !== selectionKey));
  // A whole-site request starts from the page it was written on: one the host has since removed is never quietly
  // swapped for the page shown now, which a request like "make the others match this one" depends on.
  const lostPage = target === 'site' && !!pinned?.pageId && !(st && Object.hasOwn(st.pages, pinned.pageId));
  const blocked = lostSelection || moved || lostPage;
  const left = access.turnsLeft;
  const spent = left === 0;
  // The host's AI takes one request at a time: another one of its own, or another guest's, holds this one back. The
  // remote shell hears of it as the reason editing waits (remote-snapshot.ts).
  const hostBusy = !running && snapshot?.readOnly?.reason === HOST_AI_BUSY_REASON;
  const hostAway = !remote.hostConnected;
  const choose = (scope: Scope) => {
    setReach(scope);
    // Words already written are now about what was chosen, as it stands now.
    if (text.trim()) setPinned(pinNow(scope === 'selection' && !shared ? 'page' : scope));
    else setPinned(null);
  };
  const pickMode = (next: ChatMode) => {
    setMode(next);
    if (!text.trim()) return setPinned(null);
    // Words keep the page and element they were written about; only what they may do changes. A question is never about
    // the whole site, so one written about it is about the page it started from, and asks again if the guest has moved.
    const base = pinned ?? pinNow(liveScope);
    const scope: Scope = next === 'ask' && base.scope === 'site' ? 'page' : base.scope;
    setPinned({ ...base, scope });
  };
  const focusComposer = () => requestAnimationFrame(() => taRef.current?.focus());
  /** The page a whole-site request starts from: the one it was written on, while the site still has it. */
  const fromPage =
    target === 'site' && pinned?.pageId && st && Object.hasOwn(st.pages, pinned.pageId)
      ? { id: pinned.pageId, title: st.pages[pinned.pageId].title }
      : page && pageId
        ? { id: pageId, title: page.title }
        : null;

  type Choice = { value: Scope; label: string; description: string; icon: ReactNode; title: string; chip: string; where?: string };
  const choices: Choice[] = page
    ? [
        ...(selName
          ? [
              {
                value: 'selection' as const,
                label: selName,
                description: partOnly
                  ? 'Only this part of the component'
                  : boundary
                    ? `The component that holds ${selLabel}`
                    : others.length
                      ? 'Only these layers'
                      : 'Only this element',
                icon: <MousePointerClick />,
                title: partOnly
                  ? `Only ${boundary}`
                  : boundary
                    ? `Only ${boundary}, the component containing ${selLabel}`
                    : `Only ${selLabel}`,
                chip: selName,
                where: shell ?? page.title
              }
            ]
          : []),
        {
          value: 'page' as const,
          label: 'This page',
          description: `${page.title}: its sections and settings`,
          icon: <FileText />,
          title: `This page: ${page.title}`,
          chip: page.title
        },
        {
          value: 'site' as const,
          label: 'Whole site',
          description: 'Any page, the header and footer, and styles',
          icon: <Globe />,
          title: `Whole site, from ${page.title}`,
          chip: 'Whole site',
          where: `from ${page.title}`
        }
      ]
    : [];
  let current = ask
    ? // A question changes nothing, so what it is about is shown, not chosen.
      target === 'selection' && selLabel && page
      ? {
          value: 'selection' as const,
          label: selLabel,
          description: '',
          icon: <MousePointerClick />,
          title: `${selLabel} on ${page.title}`,
          chip: selLabel,
          where: shell ?? page.title
        }
      : page
        ? {
            value: 'page' as const,
            label: 'This page',
            description: '',
            icon: <FileText />,
            title: `This page: ${page.title}`,
            chip: page.title
          }
        : null
    : (choices.find((c) => c.value === target) ?? choices.find((c) => c.value === 'page') ?? null);
  if (current?.value === 'site' && fromPage && fromPage.title !== page?.title)
    current = { ...current, title: `Whole site, from ${fromPage.title}`, where: `from ${fromPage.title}` };
  // Words that wait to be about something again still say what they were written about, never what is shown now, by
  // the names those things had when the guest started writing.
  const pinnedPage =
    pinned?.pageTitle ?? (pinned?.pageId && st && Object.hasOwn(st.pages, pinned.pageId) ? st.pages[pinned.pageId].title : null);
  if (blocked && pinned && pinnedPage)
    current =
      pinned.scope === 'site'
        ? {
            value: 'site' as const,
            label: 'Whole site',
            description: '',
            icon: <Globe />,
            title: `Whole site, from ${pinnedPage}`,
            chip: 'Whole site',
            where: `from ${pinnedPage}`
          }
        : pinned.scope === 'selection'
          ? {
              value: 'selection' as const,
              label: pinned.label ?? 'Selection',
              description: '',
              icon: <MousePointerClick />,
              title: `${pinned.label ?? 'The selection'} on ${pinnedPage}`,
              chip: pinned.label ?? 'Selection',
              where: pinned.where ?? pinnedPage
            }
          : {
              value: 'page' as const,
              label: 'This page',
              description: '',
              icon: <FileText />,
              title: `This page: ${pinnedPage}`,
              chip: pinnedPage
            };
  // The chip says how far an edit reaches in the house hues, always with its words: amber for the whole site, green
  // for the shared header or footer. A question changes nothing, so it stays neutral.
  // A draft waiting to be about something again takes its hue from what it was written about, not the canvas now.
  const shared_ = blocked && pinned ? pinned.shell : !!shell;
  const tone = ask || !current ? '' : current.value === 'site' ? ' site' : current.value === 'selection' && shared_ ? ' shared' : '';
  const scopeName = current
    ? `${ask ? 'Your question is about' : 'What the AI may change'}: ${current.chip}${current.where ? `, ${current.where}` : ''}`
    : '';
  const openScopeMenu = (el: HTMLElement, focusLast = false) =>
    scopeMenu.openAt(
      el,
      [
        { heading: 'What the AI may change' },
        ...choices.map((c) => ({
          label: c.label,
          description: c.description,
          ariaLabel: c.title,
          icon: c.icon,
          checked: c.value === current?.value,
          onSelect: () => {
            choose(c.value);
            focusComposer();
          }
        }))
      ],
      'What the AI may change',
      { focusLast, above: true }
    );
  const openModeMenu = (el: HTMLElement, focusLast = false) =>
    modeMenu.openAt(
      el,
      [
        {
          label: 'Edit',
          description: 'Makes the changes you describe',
          icon: <Pencil />,
          checked: !ask,
          onSelect: () => (pickMode('edit'), focusComposer())
        },
        {
          label: 'Ask',
          description: 'Answers without changing anything',
          icon: <MessageCircleQuestionMark />,
          checked: ask,
          onSelect: () => (pickMode('ask'), focusComposer())
        }
      ],
      'What your next request does',
      { focusLast, above: true }
    );

  const send = async () => {
    const request = text.trim();
    if (!request || !page || !pageId || sending || running || blocked || hostBusy || hostAway || spent) return;
    const scope: Scope = ask && target === 'site' ? 'page' : target;
    // More layers than a request carries are never sent as only some of them.
    if (scope === 'selection' && others.length > LIVE_AI_GROUP_MAX) {
      toast(`Select at most ${LIVE_AI_GROUP_MAX + 1} layers to ask the AI about them together.`, 'error');
      return;
    }
    const start = scope === 'site' && fromPage ? fromPage : { id: pageId, title: page.title };
    const context: LiveAiContext = {
      ...(ask ? { mode: 'ask' as const } : {}),
      scope,
      pageId: start.id,
      selection: scope === 'selection' ? shared : null,
      ...(scope === 'selection' && others.length ? { additionalSelections: others } : {}),
      viewport: Math.round(viewport),
      ...(scope === 'selection' && selLabel ? { selectionLabel: selLabel.slice(0, LIVE_AI_LABEL_MAX) } : {})
    };
    const sentPin = pinned ?? pinNow(scope);
    patchDraft(remote.joinId, { sending: text });
    try {
      const sent = await api.remote.aiSend(remote.joinId, request, context);
      if (sent.ok) {
        // Its turn may have ended before the answer came: one the host's AI setup stopped keeps its words in the box.
        const now = getState().remoteAi;
        const early = now?.joinId === remote.joinId ? now.turns.find((t) => t.runId === sent.runId) : undefined;
        const result = sentDraftOutcome(early);
        if (result !== 'restore') {
          sentDraft.current = result === 'wait' ? { joinId: remote.joinId, runId: sent.runId, text, pinned: sentPin, mode } : null;
          // Words written, or a choice of what they are about made, while it was on its way are not the request sent:
          // they stay in the box.
          // Read from the store, not this panel: it may have gone and come back meanwhile (#1841).
          const draftNow = getState().remoteAiDraft;
          if (draftNow?.joinId === remote.joinId && draftNow.text === text && draftNow.pinned === pinned)
            patchDraft(remote.joinId, { text: '', pinned: null });
        }
      } else toast(sent.message, 'error');
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      patchDraft(remote.joinId, { sending: null });
    }
  };
  /** Answer the waiting question in words, or with one of the images it offered (by its ID, which the host checks). */
  const answer = (body: LiveAiAnswerValue) => {
    if (!asking || (typeof body === 'string' && !body.trim()) || answering.current === answerKey) return;
    const { turn, question } = asking;
    const key = answerKey;
    answering.current = key;
    setAnswerPending(key);
    void api.remote
      .aiAnswer(remote.joinId, turn.runId, question.id, typeof body === 'string' ? body.trim() : { assetId: body.assetId })
      .catch(() => false)
      .then((ok) => {
        answering.current = null;
        setAnswerPending(null);
        // Answered, by a choice or in words: whatever was typed for that question goes with it. Not delivered, it stays.
        if (ok) return setAnswerDraft((d) => (d.key === key ? { key: '', text: '' } : d));
        // Worth trying again only while the question still waits: not once its request is stopping or has moved on.
        const now = getState().remoteAi?.turns.find((t) => t.runId === turn.runId);
        const waits =
          now?.question?.id === question.id &&
          !now.result &&
          now.status !== 'stopping' &&
          !now.keeping &&
          !stopSent.current.some((s) => s.runId === turn.runId);
        toast(
          waits ? 'Your answer couldn’t be sent. Try again.' : 'That question is no longer waiting for an answer.',
          waits ? 'error' : 'info'
        );
      });
  };

  // ---- The request at work: what it is doing, what it may change, and Stop ----
  const stop = (runId: string, how: StopMode) => {
    focusComposer();
    // A second press of the same Stop waits for the first; Stop and undo can still follow Stop and keep.
    const before = stopSent.current.filter((s) => s.runId === runId);
    if (before.some((s) => s.how === how || how === 'keep')) return;
    const asked: StopAsked = { runId, how };
    const stands = (stops: StopAsked[]) => {
      stopSent.current = stops;
      setStopsAsked(stops);
    };
    stands([...before, asked]);
    void (how === 'keep' ? api.remote.aiStop(remote.joinId, runId, how) : api.remote.aiStop(remote.joinId, runId))
      .catch(() => false)
      .then((ok) => {
        if (ok) return;
        // Not stopped by this one: without another, its question, if it has one, can be answered again.
        const others = stopSent.current.filter((s) => s !== asked);
        if (others.length !== stopSent.current.length) stands(others);
        if (getState().remoteAi?.activeRunId !== runId) return;
        // A Stop and keep that failed says nothing once Stop and undo was pressed: that one says how it went.
        if (others.some((s) => s.runId === runId && s.how === 'undo')) return;
        toast(
          others.some((s) => s.runId === runId) ? 'Its changes couldn’t be undone. Try again.' : 'It couldn’t be stopped. Try again.',
          'error'
        );
      });
  };
  let strip: ReactNode = null;
  if (running) {
    const runAsk = !!running.ask;
    const waiting = !!asking;
    const stopping = stoppingNow;
    const keeping = keepingNow;
    const step = [...running.activities].reverse().find((a) => a.status === 'running')?.label;
    const phase = stopping
      ? runAsk
        ? 'Stopping'
        : 'Stopping and undoing changes'
      : keeping
        ? 'Stopping and keeping changes'
        : waiting
          ? answerPending === answerKey
            ? 'Sending your answer…'
            : PHASE['awaiting-input']
          : runAsk
            ? (step ?? 'Reading the site')
            : (step ?? PHASE[running.status ?? ''] ?? 'Thinking');
    const about = aboutOf(running);
    strip = (
      <div className={`run-strip${waiting ? ' waiting' : ''}${stopping ? ' stopping' : ''}${runAsk ? '' : ' two-stops'}`}>
        <span className="run-icon" aria-hidden="true">
          {waiting ? <CircleHelp /> : <Spinner key={stopping ? 'stopping' : 'working'} decorative />}
        </span>
        <span className="run-phase">
          {phase}
          <WorkingFor since={stopping || keeping || waiting || hostAway ? undefined : ai?.workingSince} />
        </span>
        {about && (
          <span className={`run-target${about.reach ? ` ${about.reach}` : ''}`}>
            <span className="sr-only">{runAsk ? 'About: ' : 'May change: '}</span>
            <StripParts
              text={runAsk ? `Read-only question about ${about.text}` : about.text}
              lead={
                about.reach === 'site' ? (
                  <Globe aria-hidden="true" />
                ) : about.reach === 'shared' ? (
                  running.about?.shell === 'footer' ? (
                    <PanelBottom aria-hidden="true" />
                  ) : (
                    <PanelTop aria-hidden="true" />
                  )
                ) : null
              }
            />
          </span>
        )}
        {/* Stopping an edit puts the site back as it was before the request, so the button says so. */}
        {stopping ? (
          <span className="run-actions held" aria-hidden="true">
            <span className="btn btn-sm btn-ghost run-stop">
              <Square fill="currentColor" /> {runAsk ? 'Stop' : 'Stop and undo'}
            </span>
          </span>
        ) : (
          <span className="run-actions">
            {!runAsk && !keeping && <StopAndKeep onStop={() => stop(running.runId, 'keep')} />}
            <Tooltip state={runAsk ? 'Stops this question' : 'Stops this request and undoes its changes'}>
              <button className="btn btn-sm btn-ghost run-stop" onClick={() => stop(running.runId, 'undo')}>
                <Square fill="currentColor" aria-hidden="true" /> {runAsk ? 'Stop' : 'Stop and undo'}
              </button>
            </Tooltip>
          </span>
        )}
      </div>
    );
  }

  // ---- What holds the next request back, said above the composer ----
  const note = asking
    ? null
    : blocked
      ? lostSelection
        ? 'The element this request was about is no longer selected.'
        : lostPage
          ? 'The page this request started from is no longer in the site.'
          : 'You’ve moved since you started writing this request.'
      : hostAway
        ? 'The host is reconnecting. You can send once they’re back.'
        : hostBusy
          ? 'The host’s AI is busy with another request. You can send once it’s free.'
          : null;
  const composerText = asking ? answerText : text;
  const remoteHint = asking
    ? [
        questionHint({ choices: asking.question.choices, widen: asking.question.widen }),
        text.trim() ? 'Your unsent request is kept for afterwards.' : ''
      ]
        .filter(Boolean)
        .join(' ')
    : '';
  const canSend = !!text.trim() && !!page && !sending && !running && !blocked && !hostBusy && !hostAway && !spent;
  const sendTitle = running
    ? 'You can send once this request finishes'
    : hostBusy
      ? 'You can send once the host’s AI is free'
      : hostAway
        ? 'You can send once the host is back'
        : 'Send';
  const leftText =
    left === null ? 'No request limit' : spent ? 'No requests left' : left === 1 ? '1 request left' : `${left} requests left`;

  return (
    <div className="chat remote-chat">
      {/* Whose AI this is and how much of it is left, said once, quietly, above the requests. */}
      <Tooltip state="Your requests run on the host’s computer, using their AI provider and its quota.">
        <div className="remote-chat-head">
          <Sparkles aria-hidden="true" />
          <span className="remote-chat-owner">Runs on the host’s AI</span>
          <span className={`remote-chat-left${spent ? ' spent' : ''}`}>{leftText}</span>
        </div>
      </Tooltip>
      <div className="chat-body">
        {log}
        {jumpRow}
      </div>
      {strip}
      {asking && (
        // The question waiting for an answer sits by the composer, which answers it; a choice answers it in one click.
        <div className="question-card" role="group" aria-labelledby="remote-question-text" onScroll={markScrolled}>
          <div className="question-text" id="remote-question-text" ref={measureQuestion}>
            {asking.question.text}
          </div>
          {/* What yes allows is said right under the question, before how to answer it and before it is given. */}
          {asking.question.widen && (
            <p className="question-scope" id="remote-question-scope">
              <Globe aria-hidden="true" /> {widenNoteFor(asking.question, true)}
            </p>
          )}
          {(!!asking.question.images?.length || asking.question.choices.length > 0) && (
            <div className="question-options">
              {/* The pictures it offers come from the host's library as this guest's preview serves it; Choose answers
                  with the picture's ID, so two with the same name are never mistaken for each other. */}
              {!!asking.question.images?.length && (
                <ImageChoices
                  key={answerKey}
                  images={asking.question.images}
                  disabled={answerPending === answerKey}
                  onChoose={(img) => {
                    answer({ assetId: img.assetId });
                    focusComposer();
                  }}
                />
              )}
              {asking.question.choices.length > 0 && (
                <div className="choices">
                  {/* A widening question's first choice allows it. It is listed after the answer that keeps the request
                    where it was, so the quickest click never widens it, and it carries the site-wide globe. */}
                  {(asking.question.widen
                    ? asking.question.choices.map((c, i) => ({ c, i })).reverse()
                    : asking.question.choices.map((c, i) => ({ c, i }))
                  ).map(({ c, i }) => {
                    const widens = !!asking.question.widen && i === 0;
                    const keeps = !!asking.question.widen && i === asking.question.choices.length - 1;
                    return (
                      <QuestionChoice
                        key={`${i}:${c}`}
                        label={c}
                        description={asking.question.widen ? null : choiceDescription(asking.question, i)}
                        widens={widens}
                        keeps={keeps}
                        scopeId={asking.question.widen && !keeps ? 'remote-question-scope' : undefined}
                        disabled={answerPending === answerKey}
                        onChoose={() => (answer(c), focusComposer())}
                      />
                    );
                  })}
                </div>
              )}
              {!!asking.question.images?.length && <MissingImageChoices images={asking.question.images} />}
            </div>
          )}
          {/* What else to know about answering, after the answers: a typed "yes" allows a wider change, the unsent
              request is kept. A guest answers with a picture offered or in words; it has no image button of its own. */}
          {remoteHint && (
            <p className="question-hint" id="remote-question-hint">
              {remoteHint}
            </p>
          )}
        </div>
      )}
      {note && (
        <div className="scope-note instance" role="status">
          <Info aria-hidden="true" />
          <span>
            {note}
            {/* What it is about can be chosen again here, in either mode: the words stay, about what is shown now. */}
            {blocked && page && (
              <>
                {' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    setPinned(pinNow(lostPage ? 'site' : liveScope));
                    focusComposer();
                  }}
                >
                  {lostPage
                    ? 'Start it from this page'
                    : liveScope === 'selection' && selName
                      ? `Make it about ${selName}`
                      : 'Make it about this page'}
                </button>
              </>
            )}
          </span>
        </div>
      )}
      {spent && !asking && !running && (
        <div className="chat-connect remote-chat-spent" role="status" ref={spentNote} tabIndex={-1}>
          <Info aria-hidden="true" />
          <span>
            <strong>You’ve used all your AI requests.</strong> Ask the host for more, or keep editing by hand.
            {text.trim() ? ' Your words stay in the box to copy.' : ''}
          </span>
        </div>
      )}
      {/* Spent, the box goes once it is empty: words written in it stay, to copy, until they are cleared. */}
      {spent && !asking && !running && !text.trim() ? null : (
        <div
          className={`composer${asking ? ' answering' : ''}`}
          onMouseDown={(e) => {
            const t = e.target as HTMLElement;
            if (t === taRef.current || t.closest('button, a, input, textarea, [role="menu"]')) return;
            e.preventDefault();
            const ta = taRef.current;
            if (!ta) return;
            ta.focus();
            // A press beside or below the text lands at its end, where the next words go.
            ta.setSelectionRange(ta.value.length, ta.value.length);
          }}
        >
          <textarea
            ref={taRef}
            value={composerText}
            placeholder={
              asking
                ? 'Type your answer…'
                : running
                  ? spent
                    ? 'That was your last request'
                    : 'Draft your next request…'
                  : ask
                    ? 'What would you like to know?'
                    : 'What would you like to change?'
            }
            aria-label={asking ? 'Your answer' : ask ? 'Your question for the host’s AI' : 'Your request to the host’s AI'}
            aria-describedby={
              asking
                ? `remote-question-text${asking.question.widen ? ' remote-question-scope' : ''}${remoteHint ? ' remote-question-hint' : ''}`
                : undefined
            }
            maxLength={LIVE_AI_TEXT_MAX}
            rows={1}
            // An answer on its way stays as it was sent, to read, until the host takes it or it has to be sent again.
            readOnly={!!asking && answerPending === answerKey}
            onChange={(e) => {
              if (asking) return setAnswerDraft({ key: answerKey, text: e.target.value });
              const next = e.target.value;
              // What the request is about is the one shown as it was written, whatever is selected by the time it is
              // sent; an emptied box lets it go, so the next request starts from what is chosen and selected then.
              if (!next.trim()) setPinned(null);
              else if (!pinned) setPinned(pinNow(liveScope));
              setText(next);
            }}
            // A guest's request carries words only: an image pasted here says so, rather than vanishing (#1410).
            onPaste={(e) => {
              if (!pastedImageFiles(e.clipboardData).length) return;
              e.preventDefault();
              toast('Only the host can attach images to an AI request. Describe the image in words instead.', 'info');
            }}
            onKeyDown={(e) => {
              // ArrowUp in an empty box brings back the last request this guest sent, to edit and send again (#1806),
              // about what the composer shows now.
              if (
                e.key === 'ArrowUp' &&
                !asking &&
                !e.shiftKey &&
                !e.altKey &&
                !e.metaKey &&
                !e.ctrlKey &&
                !isImeComposing(e) &&
                e.currentTarget.value === ''
              ) {
                const before = [...turns].reverse().find((t) => t.request.trim())?.request;
                if (!before) return;
                e.preventDefault();
                setText(before);
                setPinned(pinNow(liveScope));
                requestAnimationFrame(() => {
                  const ta = taRef.current;
                  if (!ta || ta.value !== before) return;
                  ta.setSelectionRange(ta.value.length, ta.value.length);
                  sizeToFit(ta);
                });
                return;
              }
              if (e.key !== 'Enter' || e.shiftKey || isImeComposing(e)) return;
              e.preventDefault();
              if (e.repeat) return;
              if (asking) return answer(answerText);
              if (running && text.trim()) return toast('Your request is kept here. You can send it when the current one finishes.', 'info');
              void send();
            }}
          />
          {/* What the request is about, under its words. While a question waits, the composer only answers it. */}
          {!asking && current && (
            <div className="composer-context">
              {!ask && choices.length > 1 ? (
                <Tooltip label="Change what the AI may change" state={current.title}>
                  <button
                    type="button"
                    className={`chip scope-chip${tone}`}
                    aria-label={scopeName}
                    {...scopeMenu.triggerProps()}
                    onClick={(e) => openScopeMenu(e.currentTarget)}
                    onKeyDown={(e) => {
                      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                      e.preventDefault();
                      openScopeMenu(e.currentTarget, e.key === 'ArrowUp');
                    }}
                  >
                    {current.icon}
                    <span className="ellipsis">{current.chip}</span>
                    {current.where && <span className="scope-where ellipsis">{current.where}</span>}
                    <ChevronDown className="caret" aria-hidden="true" />
                  </button>
                </Tooltip>
              ) : (
                <Tooltip state={current.title}>
                  <span className={`chip scope-chip${tone}`}>
                    <span className="sr-only">{ask ? 'Your question is about: ' : 'What the AI may change: '}</span>
                    {current.icon}
                    <span className="ellipsis">{current.chip}</span>
                    {current.where && <span className="sr-only">, </span>}
                    {current.where && <span className="scope-where ellipsis">{current.where}</span>}
                  </span>
                </Tooltip>
              )}
            </div>
          )}
          <div className="composer-foot">
            {!asking && (
              // Edit or Ask, as one quiet menu button: the current mode is on it, the other one a click away.
              <Tooltip
                label="Change mode"
                state={
                  ask
                    ? 'Ask is a read-only question: the AI reads the site and changes nothing.'
                    : 'Edit: the AI makes the changes you describe.'
                }
              >
                <button
                  type="button"
                  className={`btn btn-sm btn-ghost composer-mode${ask ? ' ask' : ''}`}
                  aria-label={`What your next request does: ${ask ? 'Ask, a read-only question' : 'Edit'}`}
                  {...modeMenu.triggerProps()}
                  onClick={(e) => openModeMenu(e.currentTarget)}
                  onKeyDown={(e) => {
                    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                    e.preventDefault();
                    openModeMenu(e.currentTarget, e.key === 'ArrowUp');
                  }}
                >
                  {ask ? <MessageCircleQuestionMark /> : <Pencil />}
                  {ask ? 'Ask' : 'Edit'}
                  <ChevronDown className="caret" aria-hidden="true" />
                </button>
              </Tooltip>
            )}
            <span className="grow" />
            {asking ? (
              <Tooltip label={answerPending === answerKey ? 'Sending your answer…' : 'Send answer'}>
                <button
                  className="send-btn"
                  disabled={!answerText.trim() || answerPending === answerKey}
                  aria-label={answerPending === answerKey ? 'Sending your answer' : 'Send answer'}
                  onClick={(e) => e.detail <= 1 && (answer(answerText), focusComposer())}
                >
                  <ArrowUp aria-hidden="true" />
                </button>
              </Tooltip>
            ) : (
              <Tooltip label="Send" state={sendTitle === 'Send' ? undefined : sendTitle}>
                <button
                  className="send-btn"
                  disabled={!canSend}
                  aria-label={canSend || !running ? 'Send' : 'Send (available when the current request finishes)'}
                  onClick={(e) => e.detail <= 1 && (void send(), focusComposer())}
                >
                  <ArrowUp aria-hidden="true" />
                </button>
              </Tooltip>
            )}
          </div>
        </div>
      )}
      {/* Where requests run, said once under the box before the first one. */}
      {turns.length === 0 && !spent && (
        <p className="chat-privacy chat-footnote">Requests run on the host’s computer, with their AI provider and quota.</p>
      )}
      <div className="sr-only" role="status" aria-live="polite">
        {said}
      </div>
      {scopeMenu.node}
      {modeMenu.node}
    </div>
  );
}

/** What the panel offers before the first request: what a request does, in the mode chosen. */
function Empty({ ask }: { ask: boolean }) {
  return (
    <div className="chat-empty">
      <div className="chat-empty-head">
        <h3>
          <Sparkles aria-hidden="true" />
          {ask ? 'Ask how the site works' : 'Describe a change to the site'}
        </h3>
        <p>
          {ask
            ? 'It reads the site and answers without changing anything.'
            : 'The host’s AI makes it, and the host can undo anything it changes.'}
        </p>
      </div>
    </div>
  );
}

/** This guest's requests, oldest first, in one polite log that is there before the first one is sent. */
function TurnLog({
  turns,
  logRef,
  busy,
  empty,
  onScroll,
  onContinue
}: {
  turns: LiveAiTurn[];
  logRef: React.RefObject<HTMLDivElement | null>;
  busy: boolean;
  empty: ReactNode;
  onScroll: (below: number) => void;
  onContinue?: (() => void) | null;
}) {
  return (
    <div
      className="chat-log remote-chat-log"
      ref={logRef}
      role="log"
      aria-label="Your AI requests"
      // With requests in it, a Tab stop, so it scrolls from the keyboard (arrows, Page Up and Down); empty, it holds
      // nothing to read.
      tabIndex={turns.length ? 0 : -1}
      // Busy while the host's AI works, so its updates are read once they settle rather than piece by piece. A
      // question waiting is not busy: the guest is the one to act.
      aria-busy={busy || undefined}
      onScroll={(e) => {
        const el = e.currentTarget;
        onScroll(el.scrollHeight - el.scrollTop - el.clientHeight);
      }}
    >
      {turns.length
        ? turns.map((turn, i) => (
            <Turn key={turn.runId} turn={turn} latest={i === turns.length - 1} onContinue={i === turns.length - 1 ? onContinue : null} />
          ))
        : empty}
    </div>
  );
}

/**
 * One request: its words with what it was about under them (as Chat captions a request), the reply as far as it has
 * come, and once it has ended, how it ended.
 */
function Turn({ turn, latest, onContinue }: { turn: LiveAiTurn; latest: boolean; onContinue?: (() => void) | null }) {
  const ended = !!turn.result || (turn.status !== null && LIVE_AI_TERMINAL.includes(turn.status));
  const about = aboutOf(turn)?.text ?? '';
  const caption = turn.ask ? (about ? `Read-only question about ${about}` : 'Read-only question') : about;
  return (
    <>
      <div className="msg-user">
        <span className="sr-only">You: </span>
        {turn.request}
        {caption && <span className="ctx">{caption}</span>}
      </div>
      {(turn.reply || ended || !!turn.answers?.length) && (
        <div className="msg-ai">
          {turn.reply && (
            <div className="text">
              <Md text={turn.reply} />
            </div>
          )}
          {ended && turn.reply && <CopyText text={turn.reply} what="reply" className="result-copy" />}
          {/* Each question it asked stays with it, with its answer: the guest's, or the host's from its own window. */}
          {turn.answers?.map((a, i) => (
            <div key={i} className="answered">
              <span className="answered-q">{a.question}</span>
              <span>
                Answered: <strong>{a.answer}</strong>
              </span>
            </div>
          ))}
          {turn.result && <Outcome turn={turn} result={turn.result} latest={latest} onContinue={onContinue} />}
        </div>
      )}
    </>
  );
}

/** How a request ended, headed as Chat heads it: one icon and one word, never colour alone. */
function Outcome({
  turn,
  result: r,
  latest,
  onContinue
}: {
  turn: LiveAiTurn;
  result: NonNullable<LiveAiTurn['result']>;
  latest: boolean;
  onContinue?: (() => void) | null;
}) {
  const head = outcome({ status: r.status, ask: !!turn.ask, incomplete: !!r.incomplete });
  const words = r.summary.trim();
  // A stop the summary only names ("Stopped.") says what happened to the site instead; the host may have pressed it.
  // Nothing more is claimed about the site than the host said: a guest's change list cannot tell an undone failure from
  // one whose changes could not all be undone.
  const summary =
    r.status === 'cancelled' && /^stopped\.?$/i.test(words)
      ? turn.ask
        ? ''
        : 'Anything it changed was undone.'
      : r.setupFailure
        ? `${words} It didn’t use up one of your requests.`
        : words;
  // Where a change or a located field is, as this guest can go there now: its page, or the shared header or footer on
  // a page that shows it. Anything else of the host's is only words.
  const state = useStore((s) => s.snapshot?.state ?? null);
  const role = useStore(shellRole);
  const locations = state && role ? guestLocations(r.locations, role, state) : [];
  // The latest request leads, raised; an earlier one steps back, so a long history scans faster (as in Chat).
  return (
    <div className={`result-card${latest ? '' : ' settled'} ${r.status}`}>
      <div className="result-head">
        <span className="result-icon" aria-hidden="true">
          {head.icon}
        </span>
        <span className="result-heading">
          <span className="result-title">{head.label}</span>
        </span>
      </div>
      {(summary || r.error || r.changes.length > 0 || locations.length > 0 || (r.incomplete && onContinue)) && (
        <div className="result-body">
          {summary && (
            <div className="result-summary">
              <Md text={summary} />
            </div>
          )}
          {summary && <CopyText text={summary} what="summary" className="result-copy" />}
          {r.error && <p className="remote-chat-error">{r.error}</p>}
          {r.changes.length > 0 && (
            <ul className="changes" aria-label="What changed">
              {r.changes.map((c, i) => {
                // A change it made and then rolled back (a failure, a stop) is no longer anywhere to go.
                const at = state && role && r.status !== 'failed' && r.status !== 'cancelled' ? changeShown(c, state) : null;
                return (
                  <li key={i}>
                    {at ? (
                      <button type="button" className="change-link" onClick={() => openChange(at)}>
                        <span className="change-label">{c.label}</span>
                        <ChevronRight className="change-go" aria-hidden="true" />
                      </button>
                    ) : (
                      <span className="change-label">{c.label}</span>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {locations.length > 0 && <Locations list={locations} />}
          {/* An unfinished request carries on as an edit: Continue puts "continue" in the box, about what the composer
              shows, for the guest to send. */}
          {r.incomplete && onContinue && (
            <div className="remote-chat-continue">
              <button type="button" className="btn btn-sm" onClick={onContinue}>
                Continue
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A change as the editor opens it, when this guest reaches where it is now: a page of the site, or an element of the
 * shared header or footer while a page shows it. Opening it checks again, as Chat's does, and says so when it has gone.
 */
function changeShown(c: LiveAiChange, state: ProjectState): ChatChange | null {
  if (c.pageId)
    return guestReachesOwner(state, { kind: 'page', id: c.pageId })
      ? { label: c.label, pageId: c.pageId, ...(c.nodeId ? { nodeId: c.nodeId } : {}) }
      : null;
  if (c.shell && c.nodeId)
    return guestReachesOwner(state, { kind: 'shell', id: c.shell })
      ? { label: c.label, owner: { kind: 'shell', id: c.shell }, nodeId: c.nodeId }
      : null;
  return null;
}

/** The places an answer located that this guest can open: settings the editor has, where its role reaches. */
function guestLocations(list: LiveAiLocation[] | undefined, role: GuestRole, state: ProjectState): FieldLocation[] {
  return (list ?? []).filter((l) => isLocatedDestination(l.destination) && guestReaches(l.destination, role, state));
}
