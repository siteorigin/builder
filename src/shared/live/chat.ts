import type { Cursor } from './messages';
import { CURSOR_CHAT_LINGER_MS, CURSOR_CHAT_TYPING_MS, MAX_CURSOR_CHAT_CHARS } from './limits';

/**
 * What cursor chat (#4646) never carries: control characters (line breaks and tabs among them, since a remark is one
 * line), and the marks that set or turn the direction of the text around them, which could make a remark read as
 * something else.
 */
const UNCARRIED = /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;
/** Half of a character written with two code units, with its other half missing. */
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * A cursor chat remark as it is sent and shown: without what it never carries, and cut to MAX_CURSOR_CHAT_CHARS code
 * units, never through the middle of a character written with two.
 */
export function cleanChatText(text: string): string {
  const clean = text.replace(UNCARRIED, '').replace(LONE_SURROGATE, '');
  if (clean.length <= MAX_CURSOR_CHAT_CHARS) return clean;
  const last = clean.charCodeAt(MAX_CURSOR_CHAT_CHARS - 1);
  return clean.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_CURSOR_CHAT_CHARS - 1 : MAX_CURSOR_CHAT_CHARS);
}

/**
 * Someone else's pointer as a reader holds it (#4645): until it has stood still too long (`until`), and its remark
 * (#4646) until `chatUntil`, so neither is left showing when what would have taken it off was lost on the way.
 */
export interface HeldCursor {
  cursor: Cursor;
  until: number;
  chatUntil: number;
}

/** How long a reader holds a pointer that has stopped moving, and a remark being typed or sent (#4646). */
export interface HoldTimes {
  cursorMs: number;
  chatTypingMs: number;
  chatLingerMs: number;
}

/** The times a reader holds pointers and remarks for, when it is not given its own (a test's). */
export const CHAT_HOLD_TIMES = { chatTypingMs: CURSOR_CHAT_TYPING_MS, chatLingerMs: CURSOR_CHAT_LINGER_MS };

/**
 * A pointer just heard, held from `now` for `cursorMs`. Its remark while being typed is held for `chatTypingMs` from
 * each time it is heard; once sent, for `chatLingerMs` from when that remark (its `id` and text) was first heard sent,
 * however often it is heard again.
 */
export function holdCursor(was: HeldCursor | undefined, cursor: Cursor, now: number, times: HoldTimes): HeldCursor {
  const chat = cursor.chat;
  const before = was?.cursor.chat;
  const chatUntil = !chat
    ? Infinity
    : !chat.typing && before && !before.typing && before.id === chat.id && before.text === chat.text
      ? was.chatUntil
      : now + (chat.typing ? times.chatTypingMs : times.chatLingerMs);
  return { cursor, until: now + times.cursorMs, chatUntil };
}

/**
 * Whether a pointer carries a remark just sent (#4646): sent past the backlog a position waits behind
 * (CURSOR_BACKLOG_BYTES), since it is said once, where a position or a remark being typed is said again.
 */
export const sendsRemark = (cursor: unknown): boolean =>
  !!cursor && typeof cursor === 'object' && (cursor as { chat?: { typing?: unknown } }).chat?.typing === false;

/** When a held pointer next changes by itself: its remark's time up, or its own. */
export const heldDue = (held: HeldCursor): number => Math.min(held.until, held.chatUntil);

/** A held pointer at `now`: null once it has stood still too long, without its remark once that time is up, or as it was. */
export function heldNow(held: HeldCursor, now: number): HeldCursor | null {
  if (held.until <= now) return null;
  if (held.chatUntil > now) return held;
  const { chat: _chat, ...cursor } = held.cursor;
  return { cursor, until: held.until, chatUntil: Infinity };
}
