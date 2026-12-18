/** The AI's requests and the conversations they run in: what each reports, and which conversation is on screen. */
import type { AiEvent, ChatMessage, ChatMode, Conversation, ConversationCheckout, RunState, RunStatus, StopMode } from '@shared/api';
import { openingInSite } from '@shared/editor-opening';
import { waitingQuestion } from '../lib/chatQuestions';
import { pauseQueuesAfter } from '../lib/chat-queue-state';
import { assetWritesUnderWay, isLeaving, settle } from '../lib/pending';
import { leaveTypingField } from '../lib/leave-field';
import type { RunEnd } from './types';
import type { State } from './state';
import { api } from './api';
import { getState, setState, useStore } from './instance';
import { toast, errorText } from './toasts';
import { pageOpener, editorOpener } from './openers';
import { holdSite, counted, switching } from './switching';
import { refreshProviders } from './settings';

/** Counts AI activity (every status the AI reports). An edit typed while it changed knows the AI ran meanwhile. */
let aiEpoch = 0;
export const aiActivity = () => aiEpoch;

/** The status of a request that may change the site; a read-only question is not one. */
export const editRunStatus = (s: Pick<State, 'runStatus' | 'runMode'>) => (s.runMode === 'ask' ? null : s.runStatus);

/** A request as the thread it runs in shows it. */
export interface ShownRun {
  runId: string;
  status: RunStatus;
  mode: ChatMode;
  /** While it waits its turn (`queued`, #5169): its place in line. */
  position?: number;
  /** Stopped, what it finished being checked and kept (#6943). */
  keeping?: boolean;
}

/**
 * The request filed in the conversation on screen, going or waiting its turn (#5169); null while there is none there.
 * A request in another thread is shown (and stopped, and answered) there. Whether a request holds the app is
 * `runStatus`, whichever thread it is in: the one shown here may be a question beside it, or one still waiting.
 */
export const shownRun = (
  s: Pick<State, 'conversation' | 'runStatus' | 'activeRunId' | 'runMode' | 'runConversationId'> &
    Partial<Pick<State, 'aiRuns' | 'runKeeping'>>
): ShownRun | null => {
  if (!s.conversation) return null;
  const id = s.conversation.id;
  if (s.runStatus && s.activeRunId && s.runConversationId === id)
    return { runId: s.activeRunId, status: s.runStatus, mode: s.runMode ?? 'edit', ...(s.runKeeping ? { keeping: true } : {}) };
  // Each conversation takes one request at a time: the one filed here, when it is not the one holding the app.
  const run = Object.values(s.aiRuns ?? {}).find((r) => r.conversationId === id && r.runId !== s.activeRunId);
  return run
    ? {
        runId: run.runId,
        status: run.status,
        mode: run.mode,
        ...(run.position ? { position: run.position } : {}),
        ...(run.keeping ? { keeping: true } : {})
      }
    : null;
};

/**
 * The question the AI waits on is on screen: the dock shows the Chat tab, on the thread that asked. The canvas's notice
 * ("The AI has a question for you", Answer in chat) then has nothing to point at, and leaves.
 */
export const questionShownInChat = (
  s: Pick<State, 'conversation' | 'runStatus' | 'activeRunId' | 'runMode' | 'runConversationId' | 'aiOpen'>
): boolean =>
  // The status can arrive before the question's message does: until the card exists, the notice stays.
  s.runStatus === 'awaiting-input' &&
  s.aiOpen &&
  shownRun(s) !== null &&
  waitingQuestion(s.conversation, s.activeRunId, s.runStatus) !== null;

/** The run fields of state `s` (see `aiRuns`). */
type RunFields = Pick<
  State,
  'aiRuns' | 'runStatus' | 'activeRunId' | 'runMode' | 'runConversationId' | 'runSaveable' | 'runCapturing' | 'runKeeping'
>;

/**
 * Mark the threads main says have something new to read (#5169), as a list of conversations reads them: kept across a
 * reload of this window, and for a request whose end it never heard. The thread on screen is being read.
 */
export function noteUnread(list: readonly { id: string; unread?: true }[]) {
  const s = getState();
  const add = list.filter((c) => c.unread && c.id !== s.conversation?.id && !s.chatUnread[c.id]).map((c) => c.id);
  if (add.length) setState({ chatUnread: { ...s.chatUnread, ...Object.fromEntries(add.map((id) => [id, true as const])) } });
}

/**
 * `runs` as the store keeps them (#5167): the registry, and the app-wide run fields showing the request that holds the
 * app, the one that may change the site, or else a question going. None going leaves them empty: one waiting its turn
 * (#5169) holds nothing, and is shown only in its own thread (shownRun).
 */
export function projectRuns(runs: Record<string, RunState>): RunFields {
  // A variation's request (#5176) works on its own draft: it holds nothing, and shows only in its own thread too.
  const all = Object.values(runs).filter((r) => r.status !== 'queued' && r.target !== 'draft');
  const run = all.find((r) => r.mode !== 'ask') ?? all[0];
  if (!run)
    return {
      aiRuns: runs,
      runStatus: null,
      activeRunId: null,
      runMode: null,
      runConversationId: null,
      runSaveable: false,
      runCapturing: false,
      runKeeping: false
    };
  const ask = run.mode === 'ask';
  return {
    aiRuns: runs,
    runStatus: run.status,
    activeRunId: run.runId,
    runMode: ask ? 'ask' : 'edit',
    runConversationId: run.conversationId,
    runSaveable: !ask && run.status === 'awaiting-input' && !!run.saveable,
    runCapturing: !ask && !!run.capturing,
    runKeeping: !ask && !!run.keeping
  };
}

/**
 * The requests `s` tracks: its registry, with the one holding the app as its run fields show it. Kept through
 * projectRuns, the two always agree; a state whose run fields were set on their own (a restored or seeded one) is
 * read by those fields: none named means none going.
 */
function trackedRuns(
  s: Omit<RunFields, 'aiRuns' | 'runSaveable' | 'runCapturing' | 'runKeeping'> & Partial<RunFields>
): Record<string, RunState> {
  const id = s.activeRunId;
  // None holding the app: only requests waiting their turn (#5169), which the run fields never show, may be tracked.
  if (!id || !s.runStatus)
    return Object.fromEntries(Object.entries(s.aiRuns ?? {}).filter(([, r]) => r.status === 'queued' || r.target === 'draft'));
  return {
    ...s.aiRuns,
    [id]: {
      runId: id,
      status: s.runStatus,
      mode: s.runMode === 'ask' ? 'ask' : 'edit',
      conversationId: s.runConversationId ?? '',
      ...(s.aiRuns?.[id]?.workingSince !== undefined ? { workingSince: s.aiRuns[id].workingSince } : {}),
      ...(s.runSaveable ? { saveable: true } : {}),
      ...(s.runCapturing ? { capturing: true } : {}),
      ...(s.runKeeping ? { keeping: true } : {})
    }
  };
}

/** Request `runId` as `s` tracks it, going or waiting its turn (#5169), or null when it tracks none by that ID. */
/** Where the composer was asked to try its message as variations (#5176): this opening of the project, this conversation. */
export const variationsKey = (s: Pick<State, 'snapshot' | 'conversation'>): string | null =>
  s.snapshot?.workspaceKey && s.conversation ? `${s.snapshot.workspaceKey}\n${s.conversation.id}` : null;

/** Whether the composer's message is tried as variations (#5176): asked in the conversation open now, in this opening. */
export const variationsArmed = (s: Pick<State, 'snapshot' | 'conversation' | 'chatVariations'>): boolean =>
  s.chatVariations !== null && s.chatVariations === variationsKey(s);

export const trackedRun = (s: Parameters<typeof trackedRuns>[0], runId: string): RunState | null => {
  const runs = trackedRuns(s);
  return Object.hasOwn(runs, runId) ? runs[runId] : null;
};

/** The requests going, if any, filed in no thread now: their project closed, so they show in none of the next one's. */
export const detachedRun = (): Partial<State> => {
  const runs = trackedRuns(getState());
  const ids = Object.keys(runs);
  return ids.length ? projectRuns(Object.fromEntries(ids.map((id) => [id, { ...runs[id], conversationId: '' }]))) : {};
};

/**
 * `ends` after status event `e` of a request (`was`: how it was tracked): its end recorded against its conversation
 * (`terminal`), or, as another request is filed in that conversation, the end before it let go of. A request filed in no
 * conversation (its project closed) changes nothing, nor does a question, which changes no design.
 */
function runEndsAfter(ends: Record<string, RunEnd>, e: AiEvent, terminal: boolean, was: RunState | null): Record<string, RunEnd> {
  const id = e.conversationId;
  if (!id || was?.conversationId === '' || (e.mode ?? was?.mode) === 'ask') return ends;
  if (terminal) return { ...ends, [id]: { runId: e.runId, status: e.status! } };
  if (!Object.hasOwn(ends, id)) return ends;
  const { [id]: _replaced, ...rest } = ends;
  return rest;
}

// The log reads every incoming word. The surrounding controls need the messages too, but
// an append to the running answer changes none of them while the composer is empty.
// Keep only the first view, never a chain of all the pieces. Any other update breaks the link.
const appends = new WeakMap<Conversation, { runId: string; before: Conversation }>();

export function conversationForControls(conversation: Conversation | null, runId: string | null): Conversation | null {
  if (!conversation || !runId) return conversation;
  const stream = appends.get(conversation);
  return stream?.runId === runId ? stream.before : conversation;
}

/** Requests that have ended, newest last: nothing they send after their end (their final message aside) runs them again. */
const endedRuns: string[] = [];
const ENDED_KEPT = 20;
/**
 * Requests a read let go of as main no longer had them (showConversation), newest last, as they were tracked: main's
 * read can reach this window before a status main sent earlier, so a request's end may arrive after the read that
 * left it out, and is still that request's end (its outcome, the edits held for it).
 */
const droppedRuns = new Map<string, RunState>();

/**
 * Status is each run's own (#5167): it says which request runs, and in which conversation, whichever one is on screen
 * (main sends it from the moment a request starts), and changes that request's record alone. Messages and text change
 * only the conversation they name, and only while it is on screen.
 */
export function applyAiEvent(e: AiEvent) {
  const s = getState();
  if (e.kind === 'status') {
    for (const touched of statusReads) touched.add(e.runId);
    if (endedRuns.includes(e.runId)) return;
    const terminal = ['completed', 'partial', 'no-changes', 'cancelled', 'failed', 'conflicted'].includes(e.status!);
    const runs = { ...trackedRuns(s) };
    const was = Object.hasOwn(runs, e.runId) ? runs[e.runId] : (droppedRuns.get(e.runId) ?? null);
    droppedRuns.delete(e.runId);
    // How it ended, kept for its conversation; or another request filed there, which the end before it no longer speaks for.
    const before = s.aiRunEnds ?? {};
    const after = runEndsAfter(before, e, terminal, was);
    const ends = after !== before ? { aiRunEnds: after } : {};
    if (terminal) {
      endedRuns.push(e.runId);
      if (endedRuns.length > ENDED_KEPT) endedRuns.shift();
      // The end of a request this window does not track ends none of those it does: each request ends only itself. Its
      // thread still has something new to read (one that ended before a reloaded window heard of it, #5169), and it is
      // still how that thread's last request ended.
      if (!was && Object.keys(runs).length) {
        const unread =
          e.status !== 'cancelled' && e.conversationId && e.conversationId !== s.conversation?.id
            ? { chatUnread: { ...s.chatUnread, [e.conversationId]: true as const } }
            : {};
        if (Object.keys(unread).length || Object.keys(ends).length) setState({ ...unread, ...ends });
        return;
      }
    }
    // A question never changes the site, so edits typed while it runs are not held or checked against it. Nor does an
    // edit waiting its turn (#5169), or one cancelled before it started: neither ever held the project.
    const ask = e.mode === 'ask';
    // Nor does a variation's (#5176), which edits a draft of its own.
    const draft = e.target === 'draft' || was?.target === 'draft';
    const neverStarted = e.status === 'queued' || (terminal && was?.status === 'queued');
    if (!ask && !draft && !neverStarted) aiEpoch++;
    // A request whose project closed mid-run (tagged with no conversation) ends for no project open now.
    const detached = e.conversationId === '' || was?.conversationId === '';
    // Follow-ups queued behind a request the author stops are theirs to send once they have seen how it ended: the
    // request can still finish cleanly after Stop is pressed (#1998, #4540).
    const stopped = e.status === 'stopping' || e.keeping ? pauseQueuesAfter(s.chatQueue, e.runId, QUEUE_STOPPED) : s.chatQueue;
    // A request that ended in a thread other than the one on screen has something new there to read (#4546); one the
    // author stopped has nothing they haven't seen.
    const unread =
      terminal && !detached && e.status !== 'cancelled' && e.conversationId && e.conversationId !== s.conversation?.id
        ? { chatUnread: { ...s.chatUnread, [e.conversationId]: true as const } }
        : {};
    if (terminal) delete runs[e.runId];
    else
      runs[e.runId] = {
        runId: e.runId,
        status: e.status!,
        mode: ask ? 'ask' : 'edit',
        conversationId: detached ? '' : e.conversationId,
        ...(e.workingSince !== undefined ? { workingSince: e.workingSince } : {}),
        ...(!ask && e.status === 'awaiting-input' && e.saveable ? { saveable: true } : {}),
        ...(!ask && e.capturing ? { capturing: true } : {}),
        ...(!ask && e.keeping ? { keeping: true } : {}),
        ...(e.status === 'queued' && typeof e.position === 'number' ? { position: e.position } : {}),
        ...(draft ? { target: 'draft' as const } : {})
      };
    // A held edit Save now refused because this request changed what it writes no longer waits on it once it has ended,
    // and no other request that may change the site is going.
    const ended =
      terminal &&
      !ask &&
      !draft &&
      !neverStarted &&
      !Object.values(runs).some((r) => r.mode !== 'ask' && r.status !== 'queued' && r.target !== 'draft') &&
      s.heldEdits.some((h) => h.waitsForEnd)
        ? { heldEdits: s.heldEdits.map((h) => (h.waitsForEnd ? { ...h, waitsForEnd: undefined, note: undefined } : h)) }
        : {};
    setState({
      ...projectRuns(runs),
      ...ends,
      ...(terminal
        ? { ...ended, ...unread, ...(ask || draft || detached || neverStarted ? {} : { aiOutcome: { run: e.status!, runId: e.runId } }) }
        : stopped !== s.chatQueue
          ? { chatQueue: stopped }
          : {})
    });
    // What the request learned about a local server (it answered, or it is down), or about the free SiteOrigin tier (it
    // answered, or its allowance is used up), is what Chat and Settings show next, whichever model the chat used.
    if (terminal) void refreshProviders();
    return;
  }
  const conv = s.conversation;
  // Why a request ended, and whether it left what was asked unfinished, as its turn's result says (#5402), whichever
  // conversation shows: kept with that end while it is still its conversation's last.
  const end = e.kind === 'message' && e.message?.role === 'assistant' && e.message.result ? s.aiRunEnds?.[e.conversationId] : undefined;
  if (end && end.runId === e.runId) {
    const result = e.message!.result!;
    const summary = typeof result.summary === 'string' ? result.summary.trim() : '';
    const told: RunEnd = { ...end, ...(summary ? { summary } : {}), ...(result.incomplete ? { incomplete: true as const } : {}) };
    if (told.summary !== end.summary || told.incomplete !== end.incomplete)
      setState({ aiRunEnds: { ...s.aiRunEnds, [e.conversationId]: told } });
  }
  // The conversation is still being read for (showConversation): what it says now is read again once it shows.
  if (showing && e.conversationId === showing.id) showing.missed = true;
  // A run's messages belong to the conversation it was filed in: one shown in any other thread (or from a project
  // closed mid-run, tagged with none) would look sent there while being saved elsewhere.
  if (!conv || e.conversationId !== conv.id) return;
  if (e.kind === 'open-page') {
    // The page the author asked to go to (#1357), opened as Pages opens it: only while that request is the one running,
    // and only if the page is still in the site this window shows.
    const pageId = e.pageId;
    if (pageId && trackedRun(s, e.runId) && s.snapshot && Object.hasOwn(s.snapshot.state.pages, pageId)) pageOpener?.(pageId);
    return;
  }
  if (e.kind === 'open-editor') {
    // An entry, a section or an editor view the author asked for (#1406), on the same terms as a page, checked again
    // after anything the opening waits for (an entry open in the writer saving its text first).
    const opening = e.opening;
    const key = s.snapshot?.workspaceKey;
    const still = () => {
      const now = getState();
      return (
        !!opening &&
        !!now.snapshot &&
        now.snapshot.workspaceKey === key &&
        now.conversation?.id === e.conversationId &&
        (trackedRun(now, e.runId)?.status ?? 'stopping') !== 'stopping' &&
        !trackedRun(now, e.runId)?.keeping &&
        openingInSite(now.snapshot.state, opening)
      );
    };
    if (opening && still()) editorOpener?.(opening, still);
    return;
  }
  if (e.kind === 'compacted') {
    // The request compacted the conversation before it went (#4543): the log marks where.
    if (Array.isArray(e.compactions)) setState({ conversation: { ...conv, compactions: e.compactions } });
    return;
  }
  if (e.kind === 'message' && e.message) {
    const msgs = [...conv.messages];
    const i = msgs.findIndex((m) => m.id === e.message!.id);
    if (i >= 0) msgs[i] = e.message;
    else msgs.push(e.message);
    shownWhole?.add(e.message.id);
    setState({ conversation: { ...conv, messages: msgs, ...(typeof e.title === 'string' && e.title ? { title: e.title } : {}) } });
  } else if (e.kind === 'text') {
    // A request that has ended sent its text whole in its final message: nothing after that is a piece of it.
    if (endedRuns.includes(e.runId)) return;
    // The turn's text whole, or the piece it gained after exactly the text this window was sent before (`at`). A piece
    // that does not follow the text shown here means something was missed on the way (the window was reloaded
    // mid-reply): main holds the turn, so the conversation is read from there, and the pieces after that follow it.
    const piece = e.text ?? '';
    let found = false;
    let lost = false;
    const msgs = conv.messages.map((m): ChatMessage => {
      if (m.runId !== e.runId || m.role !== 'assistant') return m;
      found = true;
      if (e.at === undefined) {
        shownWhole?.add(m.id);
        return { ...m, text: piece };
      }
      if (typeof m.text !== 'string' || m.text.length !== e.at) {
        lost = true;
        return m;
      }
      // A piece that follows what is shown makes this copy as new as main's: a read under way is no newer.
      shownWhole?.add(m.id);
      return { ...m, text: m.text + piece };
    });
    // Text for a turn this window does not show at all is as lost as a piece that does not fit.
    if (lost || !found) return catchUpConversation(conv.id, s.snapshot?.workspaceKey);
    const next = { ...conv, messages: msgs };
    // The first word, a replacement and a catch-up all reach the controls immediately.
    if (e.at !== undefined && e.at > 0) appends.set(next, { runId: e.runId, before: conversationForControls(conv, e.runId)! });
    setState({ conversation: next });
  }
}

/** The opening and conversation being read again from main, after text arrived that did not follow what is shown. */
let catchingUp: { key: string; again: boolean } | null = null;
/**
 * While a read is under way, the messages main has sent whole since it began (a message, a turn's whole text): this
 * window's copy of those is as new as the answer, or newer (a turn's final message), so it is kept over main's.
 */
let shownWhole: Set<string> | null = null;

/**
 * For each conversation read under way (showConversation), the runs whose status arrived meanwhile: what the read says
 * of those is older than what the window has now.
 */
const statusReads = new Set<Set<string>>();
/** The conversation showConversation is reading, and whether events for it arrived meanwhile (with nothing to land in). */
let showing: { id: string; missed: boolean } | null = null;

/**
 * Show conversation `fallback.id` of opening `opening` as main has it now, with the request running in it, if any: a
 * window reloaded mid-run has neither its newest text nor the run's status, which is sent only when it changes. Shown
 * with what `extra()` gives then, and only while `current()` says the restore that asked is still the latest. `fallback` is shown when
 * it cannot be read. Events for it that arrive meanwhile have nothing to land in, so it is read again once it shows.
 */
export async function showConversation(
  fallback: Conversation,
  opening: string,
  current: () => boolean,
  extra: () => Partial<State> = () => ({})
): Promise<void> {
  const id = fallback.id;
  const mine = { id, missed: false };
  showing = mine;
  const touched = new Set<string>();
  // Heard until the read is applied: a status arriving at any point before then is newer than the read.
  statusReads.add(touched);
  try {
    const read = await Promise.resolve()
      .then(() => api.ai.readConversation(id, opening))
      .catch(() => null);
    if (showing === mine) showing = null;
    if (!current() || getState().snapshot?.workspaceKey !== opening) return;
    // The requests still going, in this thread, others or none (their project closed while they ended): a window
    // reloaded on another thread learns which hold the app, and where each is answered and stopped (#1125, #5167). The
    // read has every one main has, so one this window shows that it lacks has ended unheard (its end reached no window:
    // one joined to another computer's session hears none of its own). A status that arrived while it was read is
    // newer than the read (the run may have ended or started meanwhile), and a request that has ended never comes back.
    const answered = read?.conversation.id === id ? read : null;
    let status: Partial<State> = {};
    if (answered) {
      const runs = trackedRuns(getState());
      const fresh = answered.runs.filter((r) => !touched.has(r.runId) && !endedRuns.includes(r.runId));
      const next = Object.fromEntries([
        ...Object.entries(runs).filter(([runId]) => touched.has(runId)),
        ...fresh.map((r) => [r.runId, r] as const)
      ]);
      // An edit still waiting its turn (#5169) has not touched the project: no edit typed meanwhile is checked against it.
      if (fresh.some((r) => r.mode !== 'ask' && r.status !== 'queued' && r.target !== 'draft')) aiEpoch++;
      const same = Object.keys(next).length === Object.keys(runs).length && fresh.every((r) => sameRun(runs[r.runId], r));
      if (!same) status = projectRuns(next);
      for (const runId of Object.keys(runs)) {
        if (Object.hasOwn(next, runId)) continue;
        droppedRuns.set(runId, runs[runId]);
        if (droppedRuns.size > ENDED_KEPT) droppedRuns.delete(droppedRuns.keys().next().value!);
      }
    }
    setState({ conversation: answered ? answered.conversation : fallback, ...extra(), ...status });
    if (mine.missed) catchUpConversation(id, opening);
  } finally {
    statusReads.delete(touched);
  }
}

/** Whether `a` is request `b` as `b` has it: nothing about it to show again. */
const sameRun = (a: RunState | undefined, b: RunState) =>
  !!a &&
  a.status === b.status &&
  a.position === b.position &&
  a.workingSince === b.workingSince &&
  a.mode === b.mode &&
  a.conversationId === b.conversationId &&
  !!a.saveable === !!b.saveable &&
  !!a.capturing === !!b.capturing &&
  !!a.keeping === !!b.keeping &&
  a.target === b.target;

/** Moves between conversations, counted: only the latest one asked for shows its conversation. */
let navigation = 0;
/** How many moves between conversations have been asked for so far: a move begun since a mark was taken changes it. */
export const navigationMark = () => navigation;

/**
 * Take the next move between conversations: what it answers says whether it is still the latest one asked for, in
 * the opening `opening`. A restore of the project's last conversation takes one too, so a jump made while it reads
 * (Answer in chat) is never undone by it.
 */
export function claimNavigation(opening?: string): () => boolean {
  const mine = ++navigation;
  return () => mine === navigation && (opening === undefined || getState().snapshot?.workspaceKey === opening);
}

/** Show conversation `c` at once, over any move still under way: what Clear history leaves (nothing opens meanwhile). */
export function replaceThread(c: Conversation, extra?: Partial<State>) {
  navigation++;
  catchingUp = null;
  setState({ conversation: c, ...extra });
}

/** Where a move to another conversation is asked from: the chat, or the Conversations manager over it. A field there
 *  holds nothing of the site, and keeps focus, so Ctrl+Tab goes on from the message box. */
const MOVE_ASKED_FROM = '#editor-ai, [data-conversations-manager]';
/** How long a move waits for changes on their way into the site before saying one is still being saved (#5403). */
const MOVE_SAVE_MS = 10_000;
/**
 * The longest the site is held once main is asked to open a conversation, in case it never answers or the editor never
 * hears of the design it put there (as leaving's hold ends).
 */
const MOVE_HOLD_MS = 60_000;

/** Said of a pick the chat following History overtook while it landed edits (openConversationAfterEdits). */
export const FOLLOW_OVERTOOK =
  'The conversation you picked was not opened, because the site’s design changed meanwhile and the chat followed it. Pick it again.';

/** A move to another conversation refused because something typed on the site could not be saved first (#5403). */
export class EditsNotSaved extends Error {}

/** Resolves once the editor shows revision `revision` of opening `opening` (a design a checkout put on the site), the
 *  opening has gone, or `ms` has passed. */
function revisionShown(revision: number, opening: string, ms?: number): Promise<void> {
  const there = (s: State) => s.snapshot?.workspaceKey !== opening || (s.snapshot?.revision ?? 0) >= revision;
  if (there(getState())) return Promise.resolve();
  return new Promise((resolve) => {
    let off = () => {};
    const timer = ms === undefined ? undefined : setTimeout(() => (off(), resolve()), ms);
    off = useStore.subscribe((s) => {
      if (!there(s)) return;
      clearTimeout(timer);
      off();
      resolve();
    });
  });
}

/**
 * Open conversation `id` in main once every edit on its way into the site has landed (#5403). Opening it gives the site,
 * and its saves, to that conversation, with its design, once the branch left is moved to the site as it is: an inline
 * edit still open on the canvas, or a field's change still being saved, would otherwise be lost from the branch it was
 * made on, or land on the one opened. What is being typed is committed and waited for, as an explicit save does, and the
 * site is held until the conversation is open and its design shows (holdSite). What can't be saved (text a field
 * refused, an inline edit the page kept, a change still being saved after a while) keeps the conversation from opening,
 * and says why; with `unsaved` 'keepSite' (the thread of a request, whose question can't wait for it) it is opened with
 * the site kept as it is instead, main leaving its design off the site (its checkout 'blocked', said with a way to try
 * again). A move overtaken while that settles (`current` false), or asked for as the project is being left, never asks.
 */
export async function openConversationAfterEdits(
  id: string,
  current: () => boolean = () => true,
  unsaved: 'refuse' | 'keepSite' = 'refuse'
): Promise<Conversation> {
  const opening = getState().snapshot?.workspaceKey;
  let release: (() => void) | undefined;
  let asking: (() => void) | undefined;
  let cap: ReturnType<typeof setTimeout> | undefined;
  try {
    const { problems, finish } = await settle({
      blur: () => leaveTypingField(MOVE_ASKED_FROM),
      // Once the canvas has handed back its edit: nothing typed meanwhile is left out of what is waited for.
      hold: () => void (opening && (release ??= holdSite(opening))),
      wait: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
      saveTimeoutMs: MOVE_SAVE_MS,
      writing: () => !!opening && assetWritesUnderWay(opening)
    });
    finish();
    if (!current() || getState().leaving || isLeaving()) {
      // Overtaken by the chat following a design History put on the site (#5397), which the author did not ask for here:
      // the pick is said to be dropped, never silently, in the project it was made in.
      if (opening && opening === getState().snapshot?.workspaceKey && !getState().leaving && !isLeaving() && followClaim?.())
        toast(FOLLOW_OVERTOOK, 'info');
      throw new Error('Another conversation was opened meanwhile.');
    }
    if (unsaved === 'refuse' && problems.length) {
      throw new EditsNotSaved(`${problems.join(' ')} Open the conversation again once that is saved or discarded.`);
    }
    // From here, until the editor shows what main did, an edit made is refused: it would land on whichever design the
    // site has then. The panels' hold gives way after a while; this does not.
    if (opening) asking = counted(switching, opening, () => setState({ conversationsOpening: [...switching.keys()] }));
    // Main decides, as it opens it, whether its design can go on the site: never over something here left unsaved.
    const asked = problems.length ? api.ai.openConversation(id, { keepSite: true }) : api.ai.openConversation(id);
    if (release) cap = setTimeout(release, MOVE_HOLD_MS);
    const c = await asked;
    if (opening && c.checkout?.status === 'applied') {
      const shown = revisionShown(c.checkout.revision, opening);
      // Edits are taken again only once the editor shows the design put on the site, however long that takes; the
      // panels, and the conversation, once it does or after a while.
      const taking = asking;
      asking = undefined;
      // An editor fallen behind the project would never show it: it asks for the project whole, a minute at a time.
      const behind = setInterval(
        () =>
          void Promise.resolve()
            .then(() => api.project.resync())
            .catch(() => undefined),
        MOVE_HOLD_MS
      );
      void shown.then(() => (clearInterval(behind), taking?.()));
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([shown, new Promise<void>((r) => (timer = setTimeout(r, MOVE_HOLD_MS)))]);
      clearTimeout(timer);
    }
    return c;
  } finally {
    clearTimeout(cap);
    release?.();
    asking?.();
  }
}

/** What was said of the site with the conversation a move showed last (openThread), or by a recovery since (#5403). */
let noticed: { opening: string; id: string; checkout?: ConversationCheckout } | null = null;
const sameCheckout = (a: ConversationCheckout | undefined, b: ConversationCheckout) =>
  a?.status === b.status && (a.status === 'applied' || a.message === (b as { message?: string }).message);

/**
 * A move that failed, here or in main, may leave the screen on a conversation main no longer shows (#5403): one it
 * overtook may have been opened meanwhile, with its design. Once this failure has been said, what main shows after its
 * moves under way (shownConversation) is shown, unless it is on screen already or another move is asked for meanwhile.
 * Called by whoever gives the move up: a move that goes on to ask main for something else (Hand off to parent's new
 * conversation) never is.
 */
export function recoverOpened(opening: string, current: () => boolean) {
  const recover = async () => {
    if (!current()) return;
    const shown = await Promise.resolve()
      .then(() => api.ai.shownConversation(opening))
      .catch(() => null);
    if (!shown || !current()) return;
    // Why the site is not its design comes with it (shownConversation): on screen already, that is said unless it was.
    if (getState().conversation?.id === shown.id) {
      const { checkout } = shown;
      if (!checkout || (noticed?.opening === opening && noticed.id === shown.id && sameCheckout(noticed.checkout, checkout))) return;
      noticed = { opening, id: shown.id, checkout };
      return designNotice(checkout, shown.id, opening);
    }
    await openThread(Promise.resolve(shown), opening).catch(() => false);
  };
  setTimeout(() => void recover());
}

/** Conversation `id`, opened once edits have landed (openConversationAfterEdits), as a pick for openThread. */
export const afterEditsOpen = (id: string) => (current: () => boolean) => openConversationAfterEdits(id, current);

/**
 * The opening whose follow (followSite) a newer move overtook before it showed: if that move is refused, nothing else
 * shows what main moved to, so the follow asks main again.
 */
let followOwed: string | null = null;
/** The claim of the latest follow's move (followSite), whose own refusal asks nothing again. */
let followClaim: (() => boolean) | null = null;

/**
 * Show the conversation `pick` opens in main (Earlier conversations, New conversation, the manager, or a way back to
 * the thread a request runs in) in opening `opening`, with what `extra(c)` gives then. Only the latest move shows: one
 * that answers after another was asked for, or after the project changed, shows nothing and fails silently. A thread
 * with a turn still going is read again as main has it (showConversation): what its request sent while another thread
 * was on screen, or while it opened, lands nowhere, and the request may have ended meanwhile (#1125). True once shown.
 */
export async function openThread(
  pick: Promise<Conversation> | ((current: () => boolean) => Promise<Conversation>),
  opening: string,
  extra?: (c: Conversation) => Partial<State>
): Promise<boolean> {
  const current = claimNavigation(opening);
  // Given as a function, the pick is made under this move's claim: a second step it takes (Hand off to parent opening a
  // new conversation, #5178) can check the move is still the latest before asking main for it.
  const picked = await (typeof pick === 'function' ? pick(current) : pick).catch((e: unknown) => {
    if (current()) {
      // The latest move refused, over a follow it overtook (#5397): what main shows now is asked for again.
      if (followOwed === opening && followClaim !== current) {
        // Unless a newer move began meanwhile: it shows what main does.
        const mark = navigationMark();
        queueMicrotask(() => followOwed === opening && navigationMark() === mark && followSite({ workspaceKey: opening }));
      } else if (followClaim !== current) recoverOpened(opening, current);
      throw e;
    }
    return null;
  });
  if (!picked || !current()) return false;
  // What opening it did to the site (#5170) is said once, never kept with the thread.
  const { checkout, ...c } = picked;
  if (checkout) designNotice(checkout, c.id, opening);
  noticed = { opening, id: c.id, checkout };
  // A read for the thread on screen that is still out is older than this: the thread it was for has been left.
  catchingUp = null;
  if (c.messages.some((m) => m.role === 'assistant' && !!m.runId && !m.result))
    await showConversation(c, opening, current, () => extra?.(c) ?? {});
  else setState({ conversation: c, ...extra?.(c) });
  const shown = current();
  // Shown from main's answer after the follow: main's state as of then.
  if (shown && followOwed === opening) followOwed = null;
  return shown;
}

/**
 * Main opened the conversation whose design History put on the site (#5397), in opening `workspaceKey`: the chat shows
 * what main shows once its moves between conversations under way are done, as a move of its own. One asked for later
 * is newer and shows instead; one asked for earlier has been answered or refused in main by then.
 */
export function followSite({ workspaceKey }: { workspaceKey: string }) {
  if (getState().snapshot?.workspaceKey !== workspaceKey) return;
  followOwed = workspaceKey;
  const pick = (current: () => boolean) => {
    followClaim = current;
    return api.ai.shownConversation(workspaceKey);
  };
  void openThread(pick, workspaceKey).catch(() => undefined);
}

/**
 * Say what opening conversation `id` did to the site (#5170): its design put there, or why it could not be, with a way
 * to try again once it can (opening it again, which tries once more).
 */
export function designNotice(checkout: ConversationCheckout, id: string, opening: string) {
  if (checkout.status === 'applied') return toast('The site now shows this conversation’s design. Undo puts back the one before.');
  if (!checkout.message) return;
  if (checkout.status === 'unchanged') return toast(checkout.message);
  toast(checkout.message, 'info', {
    label: 'Try again',
    opening,
    run: () =>
      void openThread(afterEditsOpen(id), opening).catch(
        (e: Error) => getState().snapshot?.workspaceKey === opening && toast(errorText(e) || 'Could not open that conversation.', 'error')
      )
  });
}

/**
 * Show the thread the running request was filed in (`id`, taken when its Stop or Answer was pressed, before the
 * request can end), in the opening on screen. True once it shows; a thread that cannot be opened is said so. Opened in
 * main even when it is on screen: a switch to another thread may still be under way, and this one is asked for later.
 */
/** What a queue waiting for a request the author stopped says (#1998). */
export const QUEUE_STOPPED = 'You stopped the request before it.';
/** Requests the author pressed Stop for, from any control: see `stopAiRun`. */
const stoppedRuns = new Set<string>();
/**
 * Stop a request, from wherever the author pressed Stop. A queue waiting for it is paused from the press (#4540): the
 * request may finish cleanly before main hears it, and the author has said they want to see how it ended first. A
 * queued message main has not yet started a request for is paused once it has (`stoppedRun`). Its changes are undone,
 * or with `keep` (#6943) kept so far.
 */
export function stopAiRun(runId: string, how: StopMode = 'undo'): ReturnType<typeof api.ai.stop> {
  stoppedRuns.add(runId);
  const s = getState();
  const paused = pauseQueuesAfter(s.chatQueue, runId, QUEUE_STOPPED);
  if (paused !== s.chatQueue) setState({ chatQueue: paused });
  return how === 'keep' ? api.ai.stop(runId, how) : api.ai.stop(runId);
}
/** Whether the author pressed Stop for the request. */
export const stoppedRun = (runId: string): boolean => stoppedRuns.has(runId);

export function openRunThread(id = getState().runConversationId): Promise<boolean> {
  const { snapshot } = getState();
  if (!id || !snapshot) return Promise.resolve(false);
  // Edits on their way land first, as for any move. What can't be saved (an edit held while the request has the site)
  // never keeps the author from its question: the thread opens with the site kept as it is, its design left off it.
  return openThread((current) => openConversationAfterEdits(id, current, 'keepSite'), snapshot.workspaceKey).catch((e: Error) => {
    toast(errorText(e) || 'Could not open that conversation.', 'error');
    return false;
  });
}

/**
 * Show the open conversation as main has it now, read without opening anything (main keeps its open conversation as it
 * is), only while the same conversation of the same opening is on screen. Text that did not fit while the read was
 * under way is read for again once it is done, so the last gap is always read after it opened.
 */
function catchUpConversation(id: string, opening: string | undefined) {
  const key = `${opening ?? ''}|${id}`;
  if (catchingUp?.key === key) return void (catchingUp.again = true);
  const reading = { key, again: false };
  catchingUp = reading;
  const kept = (shownWhole = new Set());
  void Promise.resolve()
    .then(() => api.ai.readConversation(id, opening ?? ''))
    .then(
      ({ conversation: active }) => {
        const s = getState();
        // A read overtaken by another (this thread left and shown again meanwhile) is older than that one.
        if (catchingUp !== reading || active.id !== id || s.conversation?.id !== id || s.snapshot?.workspaceKey !== opening) return;
        const mine = new Map(s.conversation.messages.map((m) => [m.id, m]));
        const messages = active.messages.map((m) => (kept.has(m.id) ? (mine.get(m.id) ?? m) : m));
        for (const k of kept) if (!active.messages.some((m) => m.id === k) && mine.has(k)) messages.push(mine.get(k)!);
        setState({ conversation: { ...active, messages } });
      },
      () => undefined
    )
    .finally(() => {
      if (catchingUp !== reading) return;
      catchingUp = null;
      shownWhole = null;
      const s = getState();
      if (reading.again && s.conversation?.id === id && s.snapshot?.workspaceKey === opening) catchUpConversation(id, opening);
    });
}
