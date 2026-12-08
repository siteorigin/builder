import type { Cursor } from '@shared/live/messages';
import type { LiveRun } from '@shared/api';
import { cleanChatText } from '@shared/live/chat';
import { CURSOR_CHAT_LINGER_MS, CURSOR_CHAT_REFRESH_MS, CURSOR_INTERVAL_MS } from '@shared/live/limits';
import { api, getState, useStore, type State } from '../store';
import { liveRun } from './live-session';
import { presenceOf, shownLive } from './live-host';
import { admittedRemote, isRemoteShell } from './remote-session';
import { activeWorkspace, canvasCovered } from './workspace';
import { componentPreviewShown } from './component-open';

/**
 * This app's own pointer, for the others in the live session the editor shows (#4645): sent as the host, or as a
 * collaborator in a remote shell, as the canvas's page reports it moving (at most every CURSOR_INTERVAL_MS, which the
 * page keeps to), and taken off the others' canvases at once when it leaves the canvas or the canvas goes to another
 * place. Nothing is kept: a pointer is only ever where it is now.
 *
 * Cursor chat (#4646): `/` on the canvas opens a remark beside the pointer, held where it was pressed while it is typed
 * and for CURSOR_CHAT_LINGER_MS once Enter sends it, then the pointer goes on from wherever it is by then. It is only
 * ever sent with the pointer, so nothing of it is kept anywhere: not in the project, its History or its notes.
 */

type CursorTo = { kind: 'host'; run: LiveRun } | { kind: 'remote'; joinId: string };

/** Where this app's pointer goes now, or null when nobody is shown it: no session, a viewer, a connection down. */
export function cursorTo(s: Pick<State, 'live' | 'snapshot' | 'remote'>): CursorTo | null {
  if (isRemoteShell(s)) {
    const remote = admittedRemote(s);
    return remote && remote.role === 'collaborator' && !remote.reconnecting ? { kind: 'remote', joinId: remote.joinId } : null;
  }
  const live = shownLive(s);
  const run = liveRun(live);
  return live.phase === 'active' && run ? { kind: 'host', run } : null;
}

const keyOf = (to: CursorTo) => (to.kind === 'host' ? `host:${to.run.workspaceKey}:${to.run.runId}` : `remote:${to.joinId}`);

/**
 * The place a pointer is on, as the others are told it: the address of the page the canvas shows, or null when the
 * canvas shows no place the others can be shown it on (a workspace or a theme component's preview covering it, a
 * component edited everywhere).
 */
export function cursorPlace(
  s: Parameters<typeof presenceOf>[0] & Parameters<typeof activeWorkspace>[0] & Parameters<typeof componentPreviewShown>[0]
): string | null {
  return canvasCovered(activeWorkspace(s)) || componentPreviewShown(s) ? null : presenceOf(s).previewPath;
}

/** A point in the frame's own window, in CSS pixels. */
export type ClientPoint = { x: number; y: number };

/** Whom the pointer was last shown to, and on which place: null once it has been taken off (or never shown). */
let shown: { to: string; place: string } | null = null;
/** When the editor last saw the pointer leave the canvas's page (epoch milliseconds). */
let leftAt = -Infinity;
/** Where the pointer is on the canvas now, as the page last reported it, and where in its window: null when off it. */
let pointer: { cursor: Cursor; client: ClientPoint | null } | null = null;
/** When this app last sent where its pointer is (performance.now()): a remark's keystrokes keep to the pointer's pace. */
let sentAt = -Infinity;

/** Send the pointer (or null) to whoever is shown it now. False when nobody is. */
function send(cursor: Cursor | null): boolean {
  const to = cursorTo(getState());
  const key = to && keyOf(to);
  if (!to || !key) {
    shown = null;
    return false;
  }
  if (!cursor && shown?.to !== key) return true;
  shown = cursor ? { to: key, place: cursor.previewPath } : null;
  sentAt = performance.now();
  void (to.kind === 'host' ? api.live.cursor(to.run, cursor) : api.remote.cursor(to.joinId, cursor)).catch(() => undefined);
  return true;
}

/**
 * Send where this app's pointer is, or (null) that it is on the canvas no more. A null when nothing shows is not sent.
 * `movedAt` is when the page saw the pointer there (epoch milliseconds): a move the page reports after the editor saw
 * the pointer leave, but made before that, is not sent, so a pointer that has left never shows again where it was.
 * `client` is where it is in the frame's window, for a remark opened there (#4646).
 *
 * While a remark is open the others are shown the pointer where it was opened: a move is only noted. A null (the canvas
 * shows no place the others can be shown it on) ends the remark.
 */
export function shareCursor(cursor: Cursor | null, movedAt?: number, client?: ClientPoint | null): void {
  if (cursor && movedAt !== undefined && movedAt <= leftAt) return;
  pointer = cursor ? { cursor, client: client ?? null } : null;
  if (!cursor && chat) return closeChat();
  if (cursor && chat) return;
  send(cursor);
}

/**
 * The editor saw the pointer move on its own window at `at` (epoch milliseconds): it has left the page, whose moves the
 * window never sees. Taken off the others' canvases, whether or not the page said so itself; a remark open stays where
 * it was opened (the pointer goes to the remark's own field).
 */
export function cursorLeft(at: number): void {
  leftAt = Math.max(leftAt, at);
  pointer = null;
  if (shown && !chat) send(null);
}

/** The page said the pointer left it: taken off the others' canvases, unless a remark open holds it where it was. */
export function cursorOffPage(): void {
  pointer = null;
  if (shown && !chat) send(null);
}

/**
 * Take the pointer off the others' canvases as soon as the canvas leaves the place it was on (another page, a workspace
 * over it), whether or not the pointer moves again; and forget it when the session it was shown in ends. A remark open
 * ends then too, and when the canvas leaves Edit. Returns the unsubscriber.
 */
export function followCursorPlace(): () => void {
  const off = useStore.subscribe((s) => {
    if (chat && !chatStillOn(s, chat)) closeChat();
    if (!shown) return;
    const to = cursorTo(s);
    if (!to || keyOf(to) !== shown.to) {
      shown = null;
      return;
    }
    if (cursorPlace(s) !== shown.place) send(null);
  });
  return () => {
    off();
    closeChat();
    shown = null;
    pointer = null;
  };
}

/** Whether the canvas's page should report the pointer: while somebody is shown it. */
export const sharesCursor = (s: Pick<State, 'live' | 'snapshot' | 'remote'>): boolean => cursorTo(s) !== null;

// ---------------------------------------------------------------------------
// Cursor chat (#4646)

/**
 * The remark open beside this app's pointer: being typed, or sent and showing for a moment. `anchor` is the pointer as
 * it was when `/` was pressed, which the others are shown it beside, and `client` where that was in the frame's window.
 */
export interface CursorChatState {
  phase: 'typing' | 'sent';
  text: string;
  anchor: Cursor;
  client: ClientPoint | null;
  /** Which remark this is: a new one each time `/` opens one. */
  seq: number;
}

let chat: (CursorChatState & { to: string }) | null = null;
let chatSeq = 0;
/** The next keystroke's send, waiting for the pointer's pace; and the remark's refresh while typed, or its end once sent. */
let sendTimer: ReturnType<typeof setTimeout> | null = null;
let phaseTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<() => void>();

const notify = () => {
  for (const l of [...listeners]) l();
};

/** The remark open beside this app's pointer, or null. */
export const cursorChat = (): CursorChatState | null => chat;

/** Call `listener` whenever the remark opens, changes or ends. Returns the unsubscriber. */
export function subscribeCursorChat(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function clearTimers(): void {
  if (sendTimer) clearTimeout(sendTimer);
  // An interval while the remark is typed, a timeout once it is sent: either clears the other's kind of timer.
  if (phaseTimer) clearInterval(phaseTimer);
  sendTimer = phaseTimer = null;
}

/** Whether a remark can stay open: the same session, the same place on the canvas, still in Edit. */
function chatStillOn(s: State, c: NonNullable<typeof chat>): boolean {
  const to = cursorTo(s);
  return !!to && keyOf(to) === c.to && s.mode === 'edit' && cursorPlace(s) === c.anchor.previewPath;
}

/** Send the remark as it is now, beside the pointer where it was opened. */
function sendChat(): void {
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = null;
  if (!chat) return;
  if (!send({ ...chat.anchor, chat: { text: chat.text, typing: chat.phase === 'typing', id: chat.seq } })) closeChat();
}

/**
 * Open a remark beside this app's pointer, when the others in the session can be shown it: in Edit, with the pointer on
 * the page the canvas shows. True when it opened (or was already being typed).
 */
export function openCursorChat(): boolean {
  const s = getState();
  const to = cursorTo(s);
  if (chat?.phase === 'typing') return true;
  if (!to || s.mode !== 'edit' || !pointer || cursorPlace(s) !== pointer.cursor.previewPath) return false;
  clearTimers();
  chat = { phase: 'typing', text: '', anchor: pointer.cursor, client: pointer.client, seq: ++chatSeq, to: keyOf(to) };
  sendChat();
  // Said again while it is open, so the others neither take it for gone nor the pointer for still (CURSOR_CHAT_TYPING_MS).
  phaseTimer = setInterval(sendChat, CURSOR_CHAT_REFRESH_MS);
  notify();
  return true;
}

/** The remark as typed so far: cleaned of what it never carries (cleanChatText), and sent at the pointer's pace. */
export function typeCursorChat(text: string): void {
  if (chat?.phase !== 'typing') return;
  const clean = cleanChatText(text);
  if (clean === chat.text) return;
  chat = { ...chat, text: clean };
  notify();
  if (sendTimer) return;
  const wait = sentAt + CURSOR_INTERVAL_MS - performance.now();
  if (wait <= 0) sendChat();
  else sendTimer = setTimeout(sendChat, wait);
}

/** Enter: the remark is sent, and shows for CURSOR_CHAT_LINGER_MS. One with nothing in it just closes. */
export function sendCursorChat(): void {
  if (chat?.phase !== 'typing') return;
  const text = chat.text.trim();
  if (!text) return closeChat();
  clearTimers();
  chat = { ...chat, phase: 'sent', text };
  sendChat();
  const seq = chat.seq;
  phaseTimer = setTimeout(() => {
    if (chat?.seq === seq) closeChat();
  }, CURSOR_CHAT_LINGER_MS);
  notify();
}

/**
 * The remark ends (Escape, its field losing focus, its time up once sent, the canvas going elsewhere, the session
 * ending): taken off the others' canvases, with the pointer shown again where it is now, or taken off too when it has
 * left the canvas meanwhile.
 */
export function closeCursorChat(): void {
  closeChat();
}

function closeChat(): void {
  if (!chat) return;
  const was = chat;
  chat = null;
  clearTimers();
  notify();
  const to = cursorTo(getState());
  if (!to || keyOf(to) !== was.to) return;
  const here = pointer && cursorPlace(getState()) === pointer.cursor.previewPath ? pointer.cursor : null;
  send(here);
}

/**
 * How far apart the two halves of a `/` pressed on the page may arrive: the key press itself, which only the main
 * process can vouch for, and the page's word that it was pressed away from any field, menu or dialog of its own.
 */
const SLASH_PAIR_MS = 500;
const NO_HALF = { at: -Infinity, ok: false };
let slashAt = { key: NO_HALF, page: NO_HALF };

/**
 * One half of a `/` pressed while the canvas's page has focus: `key`, the real key press the main process passed on
 * (`ok` when the editor could take it then: Edit, no menu or dialog open, no text being typed on the page), or `page`,
 * the page's word that it took the press for the editor. A remark opens only once both halves of one press have come,
 * in either order, and both say yes: neither a page's script nor a field on the page (which keeps its own slash) can
 * open one alone, and a press the editor could not take uses up the page's half it came with.
 */
export function slashOnPage(half: 'key' | 'page', ok = true): void {
  const now = { at: performance.now(), ok };
  const other = slashAt[half === 'key' ? 'page' : 'key'];
  if (now.at - other.at > SLASH_PAIR_MS) {
    slashAt = { ...slashAt, [half]: now };
    return;
  }
  slashAt = { key: NO_HALF, page: NO_HALF };
  if (ok && other.ok) openCursorChat();
}
