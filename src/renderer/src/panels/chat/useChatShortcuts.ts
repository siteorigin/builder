import { useEffect, useMemo, useRef, useState } from 'react';
import { arrange, cycleFrom } from '@shared/conversation-organization';
import { api, getState, toast, openThread, afterEditsOpen, navigationMark, errorText } from '../../store';
import { afterOrganizing } from '../Conversations';
import { isFindKey, useTranscriptFind } from './TranscriptFind';
import { transcriptMatcher } from './transcript';
import type { ChatState } from './useChatState';
import type { ChatModelState } from './useChatModel';

/** Find in this conversation, and Ctrl+Tab between conversations. */
export function useChatShortcuts(chat: { state: ChatState; model: ChatModelState }) {
  const { conversation, logRef, following, jumping, opened, sending, clearingHistory, focusOpened } = chat.state;
  const { msgs } = chat.model;

  // Find in this conversation (#4541): its words stay while the bar is closed, and are searched again when it reopens.
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const findInput = useRef<HTMLInputElement>(null);
  const chatRoot = useRef<HTMLDivElement>(null);
  /** Where focus was when Find opened, given back when it closes. */
  const findReturn = useRef<HTMLElement | null>(null);
  const findMatch = useMemo(() => (findOpen ? transcriptMatcher(findQuery) : null), [findOpen, findQuery]);
  // Find taking the reader to a match is the reader's own scrolling: the log stops following its end and stays there.
  const findHits = useTranscriptFind(logRef, findMatch, conversation?.id, () => {
    following.current = false;
    jumping.current = false;
    opened.current = null;
  });
  // Another conversation starts without Find.
  useEffect(() => setFindOpen(false), [conversation?.id]);
  const openFind = () => {
    if (!findOpen) findReturn.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setFindOpen(true);
    requestAnimationFrame(() => {
      findInput.current?.focus();
      findInput.current?.select();
    });
  };
  const closeFind = () => {
    setFindOpen(false);
    const back = findReturn.current;
    findReturn.current = null;
    // Once the disclosures Find held open have folded again: what focus was on may have gone with them.
    requestAnimationFrame(() => {
      if (back?.isConnected && back.offsetParent) back.focus();
      if (!back || document.activeElement !== back) logRef.current?.focus();
    });
  };
  /**
   * Cmd/Ctrl+F with focus anywhere in the AI column (its heading and notes too) finds in the conversation;
   * Shift+Cmd/Ctrl+F stays Find and replace. Heard on the column itself, before the editor's own shortcuts (Edit with AI
   * can be bound to it), which never see it.
   */
  const findKey = useRef<(e: KeyboardEvent) => void>(() => {});
  findKey.current = (e) => {
    if (!isFindKey(e, api.platform === 'darwin') || e.defaultPrevented || e.isComposing || !conversation || !msgs.length) return;
    e.preventDefault();
    e.stopPropagation();
    openFind();
  };
  useEffect(() => {
    const at = chatRoot.current?.closest<HTMLElement>('#editor-ai') ?? chatRoot.current;
    if (!at) return;
    const onKey = (e: KeyboardEvent) => findKey.current(e);
    at.addEventListener('keydown', onKey);
    return () => at.removeEventListener('keydown', onKey);
  }, []);
  /**
   * Ctrl+Tab and Ctrl+Shift+Tab with focus anywhere in the AI column open the next or previous conversation in the order
   * the conversation switcher lists them (#4546, #5430): each section, then the rest, pinned ones first, archived ones
   * passed over.
   * Pressed again before it shows, it goes on from the one asked for.
   */
  // Presses run one after another, each once the conversation the one before opened shows, so each steps from the
  // conversation on screen. One that any other move (New conversation, a pick from the menu) came after is dropped.
  const cycles = useRef<Promise<void>>(Promise.resolve());
  // How many moves between conversations there had been once this shortcut's last move began.
  const ownMove = useRef(-1);
  // Whether a message is on its way, as of the last render: a press waiting its turn reads it when that comes.
  const sendingNow = useRef(sending);
  sendingNow.current = sending;
  // A conversation the shortcut opens is on its way: a message sent now would go to the one being left.
  const cycleOpening = useRef(false);
  const cycleKey = useRef<(e: KeyboardEvent) => void>(() => {});
  cycleKey.current = (e) => {
    if (e.key !== 'Tab' || !e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    const key = getState().snapshot?.workspaceKey;
    // A message on its way to main goes to the conversation it was written in: no switch meanwhile.
    if (clearingHistory || sending || !conversation || !key) return;
    const delta = e.shiftKey ? -1 : 1;
    const asked = document.activeElement;
    const mark = navigationMark();
    cycles.current = cycles.current.then(async () => {
      const moved = () => navigationMark() !== mark && navigationMark() !== ownMove.current;
      if (moved()) return;
      // After any pin, archive or move a closed manager is still saving: the order is the one it left.
      await afterOrganizing();
      const listed = await api.ai.conversations().catch((err: Error) => {
        if (getState().snapshot?.workspaceKey === key) toast(errorText(err) || 'Could not list the earlier conversations.', 'error');
        return null;
      });
      if (!listed || moved() || sendingNow.current || getState().snapshot?.workspaceKey !== key) return;
      const order = arrange(listed.list, listed.organization, {}).flatMap((g) => g.rows.map((r) => r.c.id));
      // From the conversation main has open: a switch asked for before this press has opened there by the time the
      // list is read (both wait their turn in main), even while it is still being shown here.
      const from = listed.active?.id ?? getState().conversation?.id;
      const to = cycleFrom(order, from, delta);
      if (!to || to === from) return;
      cycleOpening.current = true;
      const opening = openThread(afterEditsOpen(to), key);
      ownMove.current = navigationMark();
      await opening
        .then(
          // As a pick from the switcher lands: the composer or the log, when the message control it was pressed on has
          // gone with the conversation it was in, and never over focus the author has moved on meanwhile.
          (opened) => opened && focusOpened(asked),
          (err: Error) => getState().snapshot?.workspaceKey === key && toast(errorText(err) || 'Could not open that conversation.', 'error')
        )
        .finally(() => (cycleOpening.current = false));
    });
  };
  useEffect(() => {
    const at = chatRoot.current?.closest<HTMLElement>('#editor-ai') ?? chatRoot.current;
    if (!at) return;
    const onKey = (e: KeyboardEvent) => cycleKey.current(e);
    at.addEventListener('keydown', onKey);
    return () => at.removeEventListener('keydown', onKey);
  }, []);

  return { findOpen, findQuery, setFindQuery, findInput, chatRoot, findMatch, findHits, openFind, closeFind, sendingNow, cycleOpening };
}

export type ChatShortcuts = ReturnType<typeof useChatShortcuts>;
