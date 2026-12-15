import { useCallback, useEffect, useLayoutEffect } from 'react';
import { sizeToFit, FOLLOW_PX, reducedMotion, type Reveal } from './layout';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';
import type { ChatRun } from './useChatRun';

/** How long after the reader's own wheel, key or focus a move of the log is still theirs, as the scroll it started plays out. */
const READER_MS = 500;

/** Keeps the log at its end or where the reader left it, and the message box as tall as its text. */
export function useChatLayout(chat: { state: ChatState; model: ChatModelState; run: ChatRun }) {
  const {
    conversation,
    snap,
    aiOpen,
    draftFirst,
    logRef,
    taRef,
    following,
    lastTop,
    readerAt,
    dragging,
    jumping,
    opened,
    sent,
    setAway,
    shownConversation,
    history,
    focusComposer
  } = chat.state;
  const { configured, msgs } = chat.model;
  const { askingKey } = chat.run;

  /** The reader is scrolling the log themselves, or just was. */
  const byReader = () => dragging.current || performance.now() - readerAt.current < READER_MS;
  /** Input that scrolls the log by the reader's hand: it ends a smooth jump, hands back the details they opened, and
   * scrolling up leaves the end at once, before the log has moved, so output that lands in between never pulls the
   * reader back down. */
  const readerScroll = (el: HTMLElement, up: boolean) => {
    readerAt.current = performance.now();
    jumping.current = false;
    opened.current = null;
    if (up && el.scrollTop > 0) following.current = false;
  };
  /** The log has moved up since it was last seen: from where it was, as far as the log still reaches, since a log whose
   * content got shorter is pulled up with it. */
  const movedUp = (el: HTMLElement) => el.scrollTop < Math.min(lastTop.current, el.scrollHeight - el.clientHeight) - 1;
  /** Bring details the reader opened into view: never by scrolling up and never so far that their toggle goes out of
   * sight above. A reader at the end stays there when everything from the toggle down fits; otherwise the log moves just
   * far enough to show what opened, so details opened in view move nothing and a reader scrolled back keeps their place. */
  const showOpened = (el: HTMLElement, { trigger, revealed }: { trigger: HTMLElement; revealed: Element }) => {
    const style = getComputedStyle(el);
    const view = el.getBoundingClientRect();
    const room = trigger.getBoundingClientRect().top - (view.top + (parseFloat(style.scrollPaddingTop) || 0));
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    const by =
      following.current && below <= room
        ? below
        : Math.min(revealed.getBoundingClientRect().bottom - (view.bottom - (parseFloat(style.scrollPaddingBottom) || 0)), room);
    if (by > 0) el.scrollTop += by;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    following.current = left <= 1;
    lastTop.current = el.scrollTop;
    setAway(left >= FOLLOW_PX);
  };
  /** After anything that moved or resized the log without the reader: a followed log is put back at its end, details the
   * reader opened stay in view, and one scrolled back keeps its place, with the way back shown once the end is out of
   * sight. A smooth jump is left to land. */
  const keepEnd = (el: HTMLElement) => {
    // The reader's own move up, not yet handled, comes first.
    if (byReader() && movedUp(el)) {
      following.current = false;
      opened.current = null;
    }
    const o = opened.current;
    if (o && !(el.contains(o.trigger) && o.revealed.isConnected && o.trigger.getAttribute('aria-expanded') !== 'false'))
      opened.current = null;
    if (jumping.current) return;
    if (opened.current) return showOpened(el, opened.current);
    const below = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (following.current || below <= 1) {
      following.current = true;
      if (below > 1) el.scrollTop = el.scrollHeight;
      lastTop.current = el.scrollTop;
      setAway(false);
    } else setAway(below >= FOLLOW_PX);
  };

  useLayoutEffect(() => {
    const el = logRef.current;
    // Opening another conversation lands on its latest turn; within one, follow only if already following.
    if (conversation?.id !== shownConversation.current) {
      shownConversation.current = conversation?.id ?? null;
      following.current = true;
      lastTop.current = 0;
      jumping.current = false;
      opened.current = null;
      setAway(false);
    }
    // The author's own message has arrived: it is shown wherever the log was.
    const own = sent.current;
    if (own && own.id === conversation?.id && msgs.slice(own.count).some((m) => m.role === 'user' && !m.guest && m.text === own.text)) {
      sent.current = null;
      following.current = true;
      jumping.current = false;
      opened.current = null;
    }
    if (!el) return;
    // An empty conversation reads from its top; one with turns opens on its latest. Output that arrives while the reader
    // is scrolled back fires no scroll event, so the way back is checked here too.
    // Undo can shrink one card and grow another without a new message. Reconcile the end before a
    // scroll from the browser's layout can be mistaken for the reader scrolling up.
    if (msgs.length === 0) el.scrollTop = lastTop.current = 0;
    else keepEnd(el);
  }, [conversation, history]);

  // The log also changes size without scrolling: the composer grows, the run strip, a queued follow-up or a question card
  // arrives or goes, a turn changes as History undoes it, the Jump to latest row comes or goes. A followed log stays at
  // its end through all of them, details the reader opened stay in view, and one scrolled back keeps its place. An empty
  // conversation reads from its top (its heading first) however short the log gets.
  useEffect(() => {
    const el = logRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (msgs.length > 0) keepEnd(el);
      else setAway(el.scrollHeight - el.scrollTop - el.clientHeight >= FOLLOW_PX);
    });
    ro.observe(el);
    for (const child of Array.from(el.children)) ro.observe(child);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!snap, conversation?.id, msgs.length]);

  const jumpToLatest = () => {
    const el = logRef.current;
    if (!el) return;
    // Followed from here: the button goes at once and stays gone as a smooth jump passes through the turns above.
    following.current = true;
    opened.current = null;
    jumping.current = !reducedMotion() && el.scrollHeight - el.scrollTop - el.clientHeight > 1;
    setAway(false);
    el.scrollTo({ top: el.scrollHeight, behavior: reducedMotion() ? 'auto' : 'smooth' });
    // The button goes once used, so focus moves on to where the conversation continues: the composer, or the log
    // itself when there is no composer to write in.
    if (taRef.current) focusComposer();
    else el.focus({ preventScroll: true });
  };

  /** Details the reader opened in a turn (#4188), brought into view now and kept there as the log changes. */
  const reveal = useCallback<Reveal>((trigger, revealed) => {
    const el = logRef.current;
    if (!el?.contains(trigger)) return;
    opened.current = { trigger, revealed };
    jumping.current = false;
    showOpened(el, opened.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A restored draft (after a restart, a retry, or returning to its conversation, or once a question is answered)
  // gets its full height back.
  useLayoutEffect(() => sizeToFit(taRef.current), [configured, draftFirst, aiOpen, conversation?.id, askingKey]);
  // A draft is measured again when the box changes width (the dock resized), so it neither scrolls early nor keeps
  // the height of a narrower box.
  useEffect(() => {
    const ta = taRef.current;
    if (!ta || typeof ResizeObserver === 'undefined') return;
    let width = ta.clientWidth;
    const watch = new ResizeObserver(() => {
      if (ta.clientWidth === width) return;
      width = ta.clientWidth;
      sizeToFit(ta);
    });
    watch.observe(ta);
    return () => watch.disconnect();
  }, [configured, draftFirst, askingKey]);

  return { byReader, readerScroll, keepEnd, jumpToLatest, reveal };
}

export type ChatLayout = ReturnType<typeof useChatLayout>;
