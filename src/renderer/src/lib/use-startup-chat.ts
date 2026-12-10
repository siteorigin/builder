import { useCallback, useEffect, useRef, useState } from 'react';
import type { StartupChatError, StartupChatEvent, StartupChatModelChoice, StartupChatState } from '@shared/startup-chat';
import { api, errorText } from '../store';
import {
  applyStartupEvent,
  clearStartupEnded,
  EMPTY_STARTUP_CHAT,
  refuseStartupMessage,
  startupChatKnown,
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
 */
export function useStartupChat(): StartupChat {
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
  const mounted = useRef(true);
  const commit = useCallback((next: StartupChatView) => {
    if (!mounted.current || next === current.current) return;
    current.current = next;
    setView(next);
  }, []);
  const snapshot = useRef<(state: StartupChatState) => void>(() => undefined);

  useEffect(() => {
    mounted.current = true;
    let live = true;
    // Events not applied yet, in the order main sent them.
    let waiting: StartupChatEvent[] = [];
    let asking = false;
    const ask = () => {
      if (asking) return;
      asking = true;
      void Promise.resolve()
        .then(() => api.ai.startupChatState())
        .then(
          (raw) => {
            asking = false;
            const state = readState(raw);
            if (live && state) take(state);
          },
          () => {
            asking = false;
          }
        );
    };
    /** Apply every waiting event that follows on from the view; the rest wait for the events before them. */
    const drain = () => {
      let next = current.current;
      let behind = false;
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
        } else next = r.view;
      }
      waiting = rest;
      commit(next);
      return behind;
    };
    const take = (state: StartupChatState) => {
      commit(takeStartupSnapshot(current.current, state));
      drain();
    };
    snapshot.current = (state) => {
      if (live) take(state);
    };
    const off = api.on('ai:startupChat', (raw) => {
      const e = readEvent(raw);
      if (!live || !e) return;
      waiting.push(e);
      waiting.sort((a, b) => order(a) - order(b));
      // Before the first snapshot nothing can be applied; one asked for since, while still behind, catches up.
      if (drain() && startupChatKnown(current.current)) ask();
    });
    // Heard first, then asked, so no event falls between the snapshot and the first event applied after it.
    ask();
    return () => {
      live = false;
      mounted.current = false;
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
        if (!r.ok) refuse(text, r.error);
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
    setDraft('');
    try {
      const state = readState(await api.ai.startupChatReset());
      if (state) snapshot.current(state);
      // What the cleared conversation ended with goes with it, whichever of the answer and the event came first.
      commit(clearStartupEnded(current.current));
    } catch {
      // Main's own `state` event, if it reset, says so; otherwise the conversation is as it was.
    }
  }, [commit, setDraft]);

  const dismiss = useCallback(() => commit(clearStartupEnded(current.current)), [commit]);

  return { view, sending, draft, setDraft, send, stop, reset, dismiss };
}
