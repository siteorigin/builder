import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  StartupChatError,
  StartupChatEvent,
  StartupChatModelChoice,
  StartupChatProject,
  StartupChatState
} from '@shared/startup-chat';
import { api, errorText } from '../store';
import {
  applyStartupEvent,
  clearStartupEnded,
  EMPTY_STARTUP_CHAT,
  refuseStartupMessage,
  snapshotOpen,
  takeStartupSnapshot,
  type StartupChatView
} from './startup-chat-view';

/** The order events were sent in: a reset's snapshot by its own sequence. */
const order = (e: StartupChatEvent) => (e.type === 'state' ? e.state.sequence : e.sequence);

/** A snapshot as main sends it, else null (a test's stand-in for main that answers nothing useful). */
function readState(raw: unknown): StartupChatState | null {
  const s = raw as Partial<StartupChatState> | null;
  return s && typeof s === 'object' && typeof s.sequence === 'number' && Array.isArray(s.messages) ? (s as StartupChatState) : null;
}

/** An event as main sends it, else null. */
function readEvent(raw: unknown): StartupChatEvent | null {
  const e = raw as { type?: unknown; state?: unknown; sequence?: unknown; runId?: unknown } | null;
  if (!e || typeof e !== 'object' || typeof e.type !== 'string') return null;
  if (e.type === 'state') return readState(e.state) ? (e as StartupChatEvent) : null;
  return typeof e.sequence === 'number' && typeof e.runId === 'string' ? (e as StartupChatEvent) : null;
}

/** The finder's model, kept for as long as the editor's page is: Welcome shown again keeps it, and Settings never hold it. */
let keptChoice: StartupChatModelChoice | undefined;

/** The design finder's own model choice (undefined: its default), for this run of the app. */
export function useStartupChoice(): [StartupChatModelChoice | undefined, (choice: StartupChatModelChoice | undefined) => void] {
  const [choice, setChoice] = useState(keptChoice);
  const choose = useCallback((next: StartupChatModelChoice | undefined) => {
    keptChoice = next;
    setChoice(next);
  }, []);
  return [choice, choose];
}

export interface StartupChat {
  view: StartupChatView;
  /** A message is on its way to main, which hasn't said yet whether a run started. */
  sending: boolean;
  /** The message being written, kept while the finder is closed and opened again. */
  draft: string;
  setDraft(text: string): void;
  /**
   * Send `text` to `model` (left out: the finder's default). `shareHistory`: the run that failed with `share`, whose
   * question the author has agreed to. Answers whether a run started; a refusal is shown as the ended exchange.
   */
  send(text: string, model: StartupChatModelChoice | undefined, shareHistory?: string): Promise<boolean>;
  /** The model a run of this conversation was sent to, as the finder named it: `has` false for a run it didn't send. */
  sentWith(runId: string): { has: boolean; model: StartupChatModelChoice | undefined };
  stop(): void;
  /** Start over: main forgets the conversation, and stops a run under way. */
  reset(): Promise<void>;
  /** Put the last ended exchange away: the author has read it. */
  dismiss(): void;
}

/**
 * The Welcome screen's startup chat (#5339), as main holds it (src/main/startup-chat.ts): followed from the snapshot
 * `startupChatState()` gives and the `ai:startupChat` events after it, for as long as Welcome is mounted. The two travel
 * apart, so events heard before the snapshot answers (or out of order) wait in sequence until they can be applied.
 *
 * `onOpen`: the project an answer was asked to open (#6720), called once as that answer's event is applied, and never
 * for an answer read back from a snapshot (Welcome shown again), which carries no such request. `current` says, later,
 * whether that answer's conversation is still the one shown: false once it is cleared, or the hook has gone.
 */
export function useStartupChat(onOpen?: (project: StartupChatProject, current: () => boolean) => void): StartupChat {
  const opener = useRef(onOpen);
  opener.current = onOpen;
  // A Start over on its way to main: an answer heard meanwhile is from the conversation it clears, and opens nothing.
  const resetting = useRef(false);
  const [view, setView] = useState<StartupChatView>(EMPTY_STARTUP_CHAT);
  const current = useRef(view);
  const [sending, setSending] = useState(false);
  const [draft, setDraftState] = useState('');
  const draftNow = useRef(draft);
  const setDraft = useCallback((text: string) => {
    draftNow.current = text;
    setDraftState(text);
  }, []);
  const sendingNow = useRef(false);
  // Each Start over: a send answered after one is from the conversation it cleared, and says nothing about this one.
  const epoch = useRef(0);
  // The model each run was sent to, so sending one again never goes somewhere else.
  const sent = useRef(new Map<string, StartupChatModelChoice | undefined>());
  const mounted = useRef(true);
  const commit = useCallback((next: StartupChatView) => {
    if (!mounted.current || next === current.current) return;
    current.current = next;
    setView(next);
  }, []);
  // Main's state after a Start over, from its answer: applied as its own `state` event is, whichever comes first.
  const resetTo = useRef<(state: StartupChatState) => void>(() => undefined);

  useEffect(() => {
    mounted.current = true;
    let live = true;
    // Events not applied yet, in the order main sent them.
    let waiting: StartupChatEvent[] = [];
    let asking = false;
    // Reads refused in a row: retried a few times, later each time, while events wait on one.
    let refused = 0;
    let retry: ReturnType<typeof setTimeout> | undefined;
    /** Open what a live answer was asked to, unless a Start over is on its way. */
    const open = (project: StartupChatProject) => {
      if (!live || !mounted.current || resetting.current) return;
      const from = epoch.current;
      opener.current?.(project, () => live && mounted.current && !resetting.current && epoch.current === from);
    };
    const ask = () => {
      if (asking || !live) return;
      clearTimeout(retry);
      asking = true;
      void Promise.resolve()
        .then(() => api.ai.startupChatState())
        .then(
          (raw) => {
            asking = false;
            refused = 0;
            const state = readState(raw);
            if (live && state) take(state);
          },
          () => {
            asking = false;
            if (live && waiting.length && ++refused <= 3) retry = setTimeout(ask, 250 * refused);
          }
        );
    };
    /**
     * Apply every waiting event that follows on from the view; the rest wait for the events before them. Answers whether
     * it is behind, and what the last answer it applied asked to open: undefined when it applied none, null when that
     * answer (or a reset after it) opens nothing.
     */
    const drain = (): { behind: boolean; asked: StartupChatProject | null | undefined } => {
      // A reset replaces the conversation: what came before it no longer needs the events it waits for.
      const reset = waiting.findLastIndex((e) => e.type === 'state');
      if (reset > 0) waiting = waiting.slice(reset);
      let next = current.current;
      let behind = false;
      // The project the last answer applied now was asked to open: an event already in the view opens nothing again.
      let asked: StartupChatProject | null | undefined;
      const rest: StartupChatEvent[] = [];
      for (const e of waiting) {
        if (behind) {
          rest.push(e);
          continue;
        }
        const r = applyStartupEvent(next, e);
        if (r.behind) {
          behind = true;
          rest.push(e);
        } else {
          if (r.view !== next && e.type === 'answer') asked = e.open ?? null;
          // A reset after it took the conversation it was in.
          else if (e.type === 'state' && r.view !== next) asked = null;
          next = r.view;
        }
      }
      waiting = rest;
      commit(next);
      return { behind, asked };
    };
    const take = (state: StartupChatState) => {
      // A live answer that waited on an event before it, which this snapshot now covers: still opens what it was asked to.
      // One decision for the two: an answer applied after the snapshot is newer, and opens what it asks or nothing.
      const covered = snapshotOpen(current.current, state, waiting);
      commit(takeStartupSnapshot(current.current, state));
      const { asked } = drain();
      const project = asked === undefined ? covered : asked;
      if (project) open(project);
    };
    const hear = (e: StartupChatEvent) => {
      waiting.push(e);
      waiting.sort((a, b) => order(a) - order(b));
      const { behind, asked } = drain();
      if (asked) open(asked);
      return behind;
    };
    resetTo.current = (state) => {
      if (live) hear({ type: 'state', state });
    };
    const off = api.on('ai:startupChat', (raw) => {
      const e = readEvent(raw);
      if (!live || !e) return;
      // Behind (before the first snapshot, or after a missed event): the snapshot is read again, unless a read is
      // already on its way, so a first read that failed is tried again with the next event.
      if (hear(e)) ask();
    });
    // Heard first, then asked, so no event falls between the snapshot and the first event applied after it.
    ask();
    return () => {
      live = false;
      mounted.current = false;
      clearTimeout(retry);
      off();
    };
  }, [commit]);

  // Refused before a run started: said where the message was written, with the message back in the box to send again.
  const refuse = (text: string, error: StartupChatError) => {
    commit(refuseStartupMessage(current.current, text, error));
    if (!draftNow.current.trim()) setDraft(text);
  };

  const send = useCallback(
    async (text: string, model: StartupChatModelChoice | undefined, shareHistory?: string) => {
      if (sendingNow.current) return false;
      sendingNow.current = true;
      setSending(true);
      const from = epoch.current;
      commit(clearStartupEnded(current.current));
      try {
        const r = await api.ai.startupChatSend({
          text,
          ...(model !== undefined ? { model } : {}),
          ...(shareHistory ? { shareHistory } : {})
        });
        if (from !== epoch.current || !mounted.current) return false;
        if (r.ok) sent.current.set(r.runId, model);
        else refuse(text, r.error);
        return r.ok;
      } catch (e) {
        if (from === epoch.current && mounted.current) refuse(text, { code: 'model', message: `The message wasn’t sent: ${errorText(e)}` });
        return false;
      } finally {
        sendingNow.current = false;
        if (mounted.current) setSending(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refuse reads the view through its ref
    [commit]
  );

  const stop = useCallback(() => {
    const run = current.current.active;
    if (run) void Promise.resolve(api.ai.startupChatStop(run.runId)).catch(() => undefined);
  }, []);

  const reset = useCallback(async () => {
    epoch.current++;
    sent.current.clear();
    setDraft('');
    resetting.current = true;
    try {
      const state = readState(await api.ai.startupChatReset());
      if (state) resetTo.current(state);
    } catch {
      // Main's own `state` event, if it reset, says so; otherwise the conversation is as it was.
    } finally {
      resetting.current = false;
    }
  }, [setDraft]);

  const sentWith = useCallback((runId: string) => ({ has: sent.current.has(runId), model: sent.current.get(runId) }), []);

  const dismiss = useCallback(() => commit(clearStartupEnded(current.current)), [commit]);

  return { view, sending, draft, setDraft, send, sentWith, stop, reset, dismiss };
}
