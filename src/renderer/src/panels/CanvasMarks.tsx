import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { MapPin } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { getState, useStore, type Rect, type State } from '../store';
import { selectPage } from '../lib/actions';
import { presenceOf } from '../lib/live-host';
import {
  canvasCursors,
  canvasMarks,
  cursorPoint,
  livePeers,
  peerColor,
  type CanvasMark,
  type CursorMark,
  type SpotlightAway
} from '../lib/live-marks';
import {
  closeCursorChat,
  cursorChat,
  cursorPlace,
  sendCursorChat,
  subscribeCursorChat,
  typeCursorChat,
  type CursorChatState
} from '../lib/live-cursor';
import { MAX_CURSOR_CHAT_CHARS } from '@shared/live/limits';
import { descOf, type BridgeDesc } from '@shared/model';
import { activeWorkspace, canvasCovered } from '../lib/workspace';

/**
 * The others in a live session, on the canvas (#768): each collaborator's selection outlined in their color with
 * their name, an edit one just made, and the ring a guest's spotlight flashes where it pointed. Drawn under the
 * editor's own outlines and never in the way of them: nothing here takes a click but the prompt to go to the page a
 * guest pointed at on another page. None of it is part of the page, or of the site it exports.
 */

const NONE: { marks: CanvasMark[]; away: SpotlightAway[] } = { marks: [], away: [] };

/** What the canvas shows of the others now, from the editor's state. */
export function marksNow(s: State): { marks: CanvasMark[]; away: SpotlightAway[] } {
  const state = s.snapshot?.state;
  if (!state) return NONE;
  const peers = livePeers(s);
  if (!peers.length) return NONE;
  // A workspace over the canvas (the post writer, SEO) hides the page: whatever is pointed at is somewhere to go to.
  const at = canvasCovered(activeWorkspace(s)) ? { pageId: null, previewPath: null } : presenceOf(s);
  return canvasMarks(state, { pageId: at.pageId, previewPath: at.previewPath }, peers);
}

/** The others' pointers on the place the canvas shows now (#4645), from the editor's state. */
export function cursorsNow(s: State): CursorMark[] {
  const state = s.snapshot?.state;
  if (!state) return [];
  const peers = livePeers(s);
  if (!peers.some((p) => p.cursor)) return [];
  const previewPath = cursorPlace(s);
  return previewPath === null ? [] : canvasCursors(state, { pageId: presenceOf(s).pageId, previewPath }, peers);
}

/** The pointers for the page to measure (see `track`): each one's element as the page names it, and its page point. */
export function trackedCursors(
  state: ProjectState,
  cursors: CursorMark[]
): Array<{ key: string; desc: BridgeDesc | null; point: { x: number; y: number } }> {
  return cursors.map((c) => {
    let desc: BridgeDesc | null = null;
    try {
      desc = c.ref ? descOf(state, c.ref) : null;
    } catch {
      desc = null;
    }
    return { key: c.key, desc, point: c.page };
  });
}

/** What the canvas shows of the others, kept while it is the same: the canvas redraws only when it changes. */
export function useCanvasMarks(): { marks: CanvasMark[]; away: SpotlightAway[] } {
  const key = useStore((s) => {
    const now = marksNow(s);
    return now === NONE ? '' : JSON.stringify(now);
  });
  return useMemo(() => (key ? (JSON.parse(key) as typeof NONE) : NONE), [key]);
}

/** The marks for the page to measure (see `track`): each element as the page names it, and each spotlight's point. */
export function trackedMarks(
  state: ProjectState,
  marks: CanvasMark[]
): Array<{ key: string; desc: BridgeDesc | null; point: { x: number; y: number } | null }> {
  return marks.map((m) => {
    let desc: BridgeDesc | null = null;
    try {
      desc = m.ref ? descOf(state, m.ref) : null;
    } catch {
      desc = null;
    }
    return { key: m.key, desc, point: m.point };
  });
}

type Box = { left: number; top: number; width: number; height: number };

/**
 * The outlines, in the overlay over the page. `boxes` are what the page last measured for each mark, by key, and
 * `toBox` places one on the canvas; `width` and `height` are how much of the page shows, on the canvas, so a mark off
 * it is named at the edge it is past: every name past one edge in one row there, so none hides another.
 */
export function PeerMarks({
  marks,
  boxes,
  toBox,
  width,
  height
}: {
  marks: CanvasMark[];
  boxes: Record<string, Rect>;
  toBox: (r: Rect) => Box;
  width: number;
  height: number;
}) {
  const shown = marks.flatMap((m) => (Object.hasOwn(boxes, m.key) ? [{ m, b: toBox(boxes[m.key]) }] : []));
  type Edge = 'top' | 'bottom' | 'left' | 'right';
  const edgeOf = (b: Box): Edge | null =>
    b.top + b.height < 0 ? 'top' : b.top > height ? 'bottom' : b.left + b.width < 0 ? 'left' : b.left > width ? 'right' : null;
  // Names on the same element share one row of tags, so two people on one heading are both read; names past an edge
  // share that edge's row.
  const rows = new Map<string, { edge: Edge | null; items: Array<{ m: CanvasMark; b: Box }> }>();
  for (const one of shown) {
    const edge = edgeOf(one.b);
    const at = edge
      ? `edge:${edge}`
      : one.m.kind === 'spotlight' && !one.b.width && !one.b.height
        ? `p:${one.m.key}`
        : `${one.b.left},${one.b.top},${one.b.width},${one.b.height}`;
    const row = rows.get(at) ?? { edge, items: [] };
    row.items.push(one);
    rows.set(at, row);
  }
  const ARROWS: Record<Edge, string> = { top: '↑ ', bottom: '↓ ', left: '← ', right: '→ ' };
  return (
    <div className="ov-peers" aria-hidden="true">
      {shown.map(({ m, b }) => {
        const point = !b.width && !b.height;
        // A new edit or spotlight is drawn afresh, so its pulse plays from the start.
        const key = `${m.key}#${m.seq}`;
        if (m.kind === 'spotlight' && point)
          return (
            <div
              key={key}
              className="ov-spot-dot"
              style={{ left: b.left, top: b.top, '--peer': peerColor(m.color) } as CSSProperties}
              data-peer={m.peer}
            />
          );
        return (
          <div
            key={key}
            className={`ov-peer ${m.kind}${m.editing ? ' editing' : ''}`}
            style={{ ...b, '--peer': peerColor(m.color) } as CSSProperties}
            data-peer={m.peer}
          />
        );
      })}
      {[...rows.entries()].map(([at, { edge, items }]) => {
        const { b } = items[0];
        const point = !b.width && !b.height;
        // The bottom edge's row grows upwards as it wraps, so every name in it stays in view.
        // A side's names stand in a column, lifted so the last of them stays in view.
        const top =
          edge === 'bottom'
            ? undefined
            : edge === 'top'
              ? 4
              : edge
                ? Math.max(4, Math.min(b.top, height - 4 - 23 * items.length))
                : point
                  ? b.top + 16
                  : b.top >= 24
                    ? b.top - 23
                    : b.top + b.height + 3;
        const place =
          edge === 'bottom'
            ? { bottom: 4 }
            : edge === 'left'
              ? { left: 4 }
              : edge === 'right'
                ? { right: 4 }
                : edge
                  ? {}
                  : { left: Math.min(Math.max(0, point ? b.left - 8 : b.left), Math.max(0, width - 120)) };
        return (
          <span key={at} className={`ov-peer-tags${edge ? ` edge ${edge}` : ''}`} style={{ ...place, top }}>
            {items.map(({ m }) => (
              <span
                key={m.key}
                className={`ov-peer-tag ${m.kind}`}
                style={{ '--peer': peerColor(m.color) } as CSSProperties}
                data-peer={m.peer}
              >
                {edge ? ARROWS[edge] : ''}
                {m.kind === 'edit' ? `${m.who} edited` : m.editing ? `${m.who} is editing` : m.who}
              </span>
            ))}
          </span>
        );
      })}
    </div>
  );
}

/**
 * A guest pointed at a place other than the one the canvas shows: who, where, and a way there when it is a page of
 * the project. Once there, the spotlight shows on the canvas while it lasts.
 */
export function SpotlightPrompts({ away }: { away: SpotlightAway[] }) {
  // While the post writer or another workspace covers the canvas, the prompt shows over it, where it can be seen and used.
  const covered = useStore((s) => canvasCovered(activeWorkspace(s)));
  if (!away.length) return null;
  const prompts = (
    <div className={`peer-away${covered ? ' floating' : ''}`} data-testid="spotlight-away">
      {away.map((a) => (
        <div key={a.key} className="peer-away-row" style={{ '--peer': peerColor(a.color) } as CSSProperties}>
          <MapPin aria-hidden="true" />
          <span className="ellipsis">
            <strong>{a.who}</strong> pointed at {a.place}
          </span>
          {a.pageId && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={(e) => {
                // Still the place pointed at, on a page the project still has, when the button is pressed.
                const now = marksNow(getState()).away.find((x) => x.key === a.key);
                if (!now?.pageId || !Object.hasOwn(getState().snapshot?.state.pages ?? {}, now.pageId)) return;
                // There, the prompt gives way to the ring: focus goes to the canvas rather than with the button.
                const canvasEl = e.currentTarget.closest<HTMLElement>('.canvas') ?? document.querySelector<HTMLElement>('main.canvas');
                selectPage(now.pageId);
                canvasEl?.focus({ preventScroll: true });
              }}
            >
              Go to page
            </button>
          )}
        </div>
      ))}
    </div>
  );
  return covered ? createPortal(prompts, document.body) : prompts;
}

/** The longest a pointer's name is drawn, in pixels, and its height: a longer name ends in an ellipsis. */
const CURSOR_TAG_MAX = 160;
const CURSOR_TAG_H = 20;
/**
 * The widest a cursor chat remark is drawn (#4646), wrapping onto more lines, and the most room its lines take: one
 * that would not fit under the pointer's name goes over it.
 */
const CHAT_MAX = 240;
const CHAT_H = 76;
/** How long the keyboard waits to go back from a remark ended with a key held down. */
const GIVE_BACK_MS = 5_000;
/** About as tall as this app's own remark grows: its longest, wrapped at its widest. */
const CHAT_TALL = 150;

type CursorsProps = { boxes: Record<string, Rect>; toBox: (r: Rect) => Box; width: number; height: number };

/**
 * The others' pointers on the page (#4645), read from the store here, so a pointer's every move redraws only these,
 * never the canvas.
 */
export function LivePeerCursors(props: CursorsProps) {
  const key = useStore((s) => {
    const now = cursorsNow(s);
    return now.length ? JSON.stringify(now) : '';
  });
  const cursors = useMemo(() => (key ? (JSON.parse(key) as CursorMark[]) : []), [key]);
  const said = useRemarkSaid(cursors);
  return (
    <>
      <PeerCursors cursors={cursors} {...props} />
      {/* Each remark a node of its own, so the same words said again are announced again. */}
      <span className="sr-only" role="status" data-testid="peer-chat-said">
        {said.text && <span key={said.n}>{said.text}</span>}
      </span>
    </>
  );
}

/**
 * What a screen reader hears of the others' cursor chat (#4646): each remark once it is sent, said once, never the
 * keystrokes of one being typed.
 */
export function useRemarkSaid(cursors: CursorMark[]): { text: string; n: number } {
  const heard = useRef(new Map<string, string>());
  const [said, setSaid] = useState({ text: '', n: 0 });
  useEffect(() => {
    const fresh = freshRemark(heard.current, cursors);
    heard.current = fresh.heard;
    if (fresh.said) setSaid((was) => ({ text: fresh.said!, n: was.n + 1 }));
  }, [cursors]);
  return said;
}

/**
 * The remark to say of the others' pointers now (#4646), given those already said (`heard`, by peer: the remark's ID
 * and words): the first sent one not said yet, or null. Returns what has been said once it is.
 */
export function freshRemark(heard: Map<string, string>, cursors: CursorMark[]): { said: string | null; heard: Map<string, string> } {
  const now = new Map(cursors.flatMap((c) => (c.chat && !c.chat.typing ? [[c.peer, `${c.chat.id}:${c.chat.text}`] as const] : [])));
  const fresh = cursors.find((c) => now.has(c.peer) && heard.get(c.peer) !== now.get(c.peer));
  return { said: fresh?.chat ? `${fresh.who} says: ${fresh.chat.text}` : null, heard: now };
}

/**
 * The others' pointers on the page (#4645), each in its color with its name. `boxes` are what the page last measured
 * for each (by key) and `toBox` places one on the canvas; `width` and `height` are how much of the page shows there: a
 * pointer scrolled out of it is not drawn, and its name stays inside, at the edge nearest it. A pointer whose element
 * the page has not measured yet (it has just moved onto another) stays where it was drawn last, so it never blinks out.
 */
export function PeerCursors({ cursors, boxes, toBox, width, height }: CursorsProps & { cursors: CursorMark[] }) {
  // Where each was drawn in the last render shown (written once it is, so a render React drops is never read back).
  const drawnAt = useRef(new Map<string, { left: number; top: number }>());
  const drawn = cursors.flatMap((c) => {
    let at = drawnAt.current.get(c.peer);
    if (Object.hasOwn(boxes, c.key)) {
      const p = cursorPoint(c, boxes[c.key]);
      const b = toBox({ x: p.x, y: p.y, width: 0, height: 0 });
      at = { left: b.left, top: b.top };
    }
    return at ? [{ c, at }] : [];
  });
  useLayoutEffect(() => {
    drawnAt.current = new Map(drawn.map(({ c, at }) => [c.peer, at]));
  });
  if (!drawn.length) return null;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const tagMax = Math.max(0, Math.min(CURSOR_TAG_MAX, width - 8));
  return (
    <div className="ov-cursors" style={{ width, height }} aria-hidden="true" data-testid="peer-cursors">
      {drawn.map(({ c, at }) => {
        const inView = at.left >= 0 && at.left <= width && at.top >= 0 && at.top <= height;
        // The name follows the pointer, kept inside what shows: beside it on the right, or on its left near the right edge.
        const x = clamp(at.left, 0, width);
        const top = clamp(clamp(at.top, 0, height) + 16, 4, Math.max(4, height - 4 - CURSOR_TAG_H));
        // On the side with room for the whole name, else the roomier side, never wider than the room there.
        const roomRight = width - 4 - Math.max(4, x + 12);
        const right = clamp(width - x + 4, 4, width - 4);
        const roomLeft = width - right - 4;
        const onRight = roomRight >= tagMax || roomRight >= roomLeft;
        const side = onRight ? { left: Math.max(4, x + 12) } : { right };
        const maxWidth = Math.max(0, Math.min(tagMax, onRight ? roomRight : roomLeft));
        return (
          <div
            key={c.peer}
            className="ov-cursor"
            style={{ '--peer': peerColor(c.color) } as CSSProperties}
            data-peer={c.peer}
            data-anchor={c.ref ? 'element' : 'page'}
          >
            {inView && (
              <svg className="ov-cursor-arrow" style={{ left: at.left - 1, top: at.top - 1 }} width="16" height="20" viewBox="0 0 16 20">
                <path d="M1 1 L1 16 L5 12 L8 19 L11 17.6 L8 11 L14 11 Z" />
              </svg>
            )}
            <span className="ov-cursor-tag" style={{ ...side, top, maxWidth }}>
              {c.who}
            </span>
            {c.chat && (
              <span
                className={`ov-cursor-chat${c.chat.typing ? ' typing' : ''}`}
                data-testid="peer-cursor-chat"
                dir="auto"
                style={{
                  ...side,
                  ...(top + CURSOR_TAG_H + 4 + CHAT_H > height
                    ? { bottom: Math.max(4, height - top + 4) }
                    : { top: top + CURSOR_TAG_H + 4 }),
                  maxWidth: Math.max(0, Math.min(CHAT_MAX, onRight ? roomRight : roomLeft))
                }}
              >
                {c.chat.text && <span className="ov-cursor-text">{c.chat.text}</span>}
                {c.chat.typing && (
                  <span className="ov-cursor-dots">
                    <i />
                    <i />
                    <i />
                  </span>
                )}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** What a screen reader hears of the others: the newest spotlight, here or elsewhere, said once. */
export function marksAnnouncement(marks: CanvasMark[], away: SpotlightAway[]): string {
  const said = [
    ...marks.filter((m) => m.kind === 'spotlight').map((m) => ({ seq: m.seq, text: m.label })),
    ...away.map((a) => ({ seq: a.seq, text: `${a.who} pointed at ${a.place}` }))
  ];
  return said.sort((a, b) => b.seq - a.seq)[0]?.text ?? '';
}

/** Where this app's own remark is opened, for the page to measure (#4646): its key, new for each remark. */
export const ownChatKey = (chat: Pick<CursorChatState, 'seq'>) => `chat:self:${chat.seq}`;

/** This app's own remark for the page to measure, as the others are shown it: where `/` was pressed. */
export function trackedOwnChat(
  state: ProjectState,
  chat: CursorChatState | null
): Array<{ key: string; desc: BridgeDesc | null; point: { x: number; y: number } }> {
  if (!chat) return [];
  let desc: BridgeDesc | null = null;
  try {
    desc = chat.anchor.target ? descOf(state, chat.anchor.target.ref) : null;
  } catch {
    desc = null;
  }
  return [{ key: ownChatKey(chat), desc, point: chat.anchor.page }];
}

/** The remark open beside this app's pointer (#4646), as it changes. */
export const useCursorChat = (): CursorChatState | null => useSyncExternalStore(subscribeCursorChat, cursorChat, cursorChat);

/**
 * This app's own cursor chat (#4646): a field beside where `/` was pressed on the page, sent to the others as it is
 * typed. Enter sends it, and it shows for a moment; Escape, or the field losing focus, takes it away. Either key gives
 * the keyboard back to where it was. Placed where the page measures the spot (`boxes`), as the others are shown it, or
 * where the pointer was in the frame's window until the page has measured it.
 */
export function OwnCursorChat({ boxes, toBox, width, height }: CursorsProps) {
  const chat = useCursorChat();
  const input = useRef<HTMLInputElement>(null);
  // What had the keyboard when the remark opened (the page, or the canvas), to give it back to.
  const before = useRef<Element | null>(null);
  const seq = chat?.seq;
  const typing = chat?.phase === 'typing';
  useLayoutEffect(() => {
    if (!typing || !input.current) return;
    before.current = document.activeElement;
    input.current.focus();
  }, [seq, typing]);
  // Gone with the page it is on: the frame replaced (the page reloaded under it), or the canvas let go.
  useEffect(() => () => closeCursorChat(), []);
  if (!chat) return null;
  const key = ownChatKey(chat);
  let at: { left: number; top: number } | null = null;
  if (Object.hasOwn(boxes, key)) {
    const target = chat.anchor.target;
    const p = cursorPoint({ at: target ? { x: target.x, y: target.y } : null }, boxes[key]);
    at = toBox({ x: p.x, y: p.y, width: 0, height: 0 });
  } else if (chat.client) at = toBox({ x: chat.client.x, y: chat.client.y, width: 0, height: 0 });
  if (!at) return null;
  // The keyboard goes back once the key that ended it is let go: held down, its repeats reach the page (or the editor
  // through it) no more, where Escape would let go of the selection too. Only while it is still nowhere (the field
  // gone with the remark): never over a remark opened since, nor from whatever the author has moved on to.
  const giveBack = (key: string) => {
    const el = before.current;
    before.current = null;
    if (!(el instanceof HTMLElement) || el === document.body) return;
    const restore = () => {
      window.removeEventListener('keyup', up, true);
      clearTimeout(timer);
      const nowhere = !document.activeElement || document.activeElement === document.body;
      if (nowhere && el.isConnected && cursorChat()?.phase !== 'typing') el.focus();
    };
    const up = (e: KeyboardEvent) => e.key === key && restore();
    // A key let go in another window never comes back here: the keyboard goes back a moment later all the same.
    const timer = setTimeout(restore, GIVE_BACK_MS);
    window.addEventListener('keyup', up, true);
  };
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const x = clamp(at.left, 0, width);
  // Under the spot, or over it where there is more room above for a remark of several lines than below.
  const y = clamp(at.top, 0, height);
  const below = y + 14;
  const roomBelow = height - 4 - below;
  const place =
    roomBelow < CHAT_TALL && y - 10 > roomBelow ? { bottom: clamp(height - y + 6, 4, Math.max(4, height - 30)) } : { top: below };
  const roomRight = width - 4 - (x + 10);
  const side =
    roomRight >= CHAT_MAX || roomRight >= x - 14 ? { left: Math.max(4, x + 10) } : { right: clamp(width - x + 10, 4, width - 4) };
  const maxWidth = Math.max(120, Math.min(CHAT_MAX, Math.max(roomRight, x - 14)));
  return (
    // A press on it is the field's, never the canvas's around it (a click there selects or lets go).
    <div
      className="ov-own-chat"
      style={{ ...side, ...place, maxWidth }}
      data-testid="own-cursor-chat"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {chat.phase === 'typing' ? (
        <input
          ref={input}
          className="ov-own-chat-input"
          aria-label="Say something beside your pointer"
          placeholder="Say something"
          dir="auto"
          autoComplete="off"
          spellCheck
          maxLength={MAX_CURSOR_CHAT_CHARS}
          value={chat.text}
          onChange={(e) => typeCursorChat(e.target.value)}
          onKeyDown={(e) => {
            // The `/` that opened it, held down, never types itself in.
            if (e.key === '/' && e.repeat && !chat.text) return e.preventDefault();
            // An input method's Enter and Escape are its own.
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault();
            e.stopPropagation();
            // Ended before the keyboard goes back, so the field losing it never takes the remark away as well.
            if (e.key === 'Enter') sendCursorChat();
            else closeCursorChat();
            giveBack(e.key);
          }}
          onBlur={() => {
            if (cursorChat()?.phase === 'typing') closeCursorChat();
          }}
        />
      ) : (
        <span className="ov-own-chat-sent" dir="auto">
          {chat.text}
        </span>
      )}
    </div>
  );
}
