import type { ChatActivity } from '@shared/api';
import type {
  StartupChatActiveRun,
  StartupChatError,
  StartupChatEvent,
  StartupChatMessage,
  StartupChatModel,
  StartupChatState,
  StartupChatStopReason,
  StartupChatToolStep,
  StartupChatUserMessage
} from '@shared/startup-chat';

/**
 * The Welcome screen's startup chat (#5339) as the editor shows it: main's conversation (src/shared/startup-chat.ts),
 * kept up to date from its snapshot and the `ai:startupChat` events after it, and the last run that ended without an
 * answer, which main forgets but the author still needs to see (why it failed, what was stopped, a question to answer).
 */

/** A run that ended with no answer, or a message main refused before any run started (`runId` null). */
export interface StartupChatEnded {
  runId: string | null;
  user: StartupChatUserMessage | { role: 'user'; runId: null; text: string };
  /** What the answer had said before it ended. */
  text: string;
  tools: StartupChatToolStep[];
  model: StartupChatModel | null;
  outcome: { kind: 'failed'; error: StartupChatError } | { kind: 'stopped'; reason: StartupChatStopReason };
}

export interface StartupChatView {
  /** The last event applied (or snapshot taken); -1 before main's first answer. */
  sequence: number;
  messages: StartupChatMessage[];
  active: StartupChatActiveRun | null;
  ended: StartupChatEnded | null;
  /**
   * The steps each answered run took, by its ID, as this editor saw them: main keeps only the answer, so an answer read
   * from a snapshot (Welcome shown again) has none.
   */
  steps: Readonly<Record<string, StartupChatToolStep[]>>;
}

export const EMPTY_STARTUP_CHAT: StartupChatView = { sequence: -1, messages: [], active: null, ended: null, steps: {} };

/** Whether `view` has heard from main yet: until then events can't be applied, having no snapshot to follow. */
export const startupChatKnown = (view: StartupChatView) => view.sequence >= 0;

/**
 * Main's snapshot, read with `startupChatState()`, when it is newer than what the view already holds. Its answer and the
 * events travel separately, so it may come after events it already covers, and is then dropped. A run that ended
 * without an answer stays shown while the snapshot has no other run under way.
 */
export function takeStartupSnapshot(view: StartupChatView, state: StartupChatState): StartupChatView {
  if (state.sequence <= view.sequence) return view;
  const ended = state.active ? null : view.ended;
  return { sequence: state.sequence, messages: state.messages, active: state.active, ended, steps: view.steps };
}

/**
 * One event applied to `view`. An event at or below the view's sequence is already in it. One further on than the next
 * means an event was missed (before the first snapshot, say): the view is returned as it is, and `behind` says to read
 * the snapshot again. A `state` event is a snapshot of its own (a reset): it replaces everything.
 */
export function applyStartupEvent(view: StartupChatView, event: StartupChatEvent): { view: StartupChatView; behind: boolean } {
  if (event.type === 'state') {
    if (event.state.sequence <= view.sequence) return { view, behind: false };
    return {
      view: { sequence: event.state.sequence, messages: event.state.messages, active: event.state.active, ended: null, steps: {} },
      behind: false
    };
  }
  if (event.sequence <= view.sequence) return { view, behind: false };
  if (!startupChatKnown(view) || event.sequence !== view.sequence + 1) return { view, behind: true };
  const sequence = event.sequence;
  if (event.type === 'started')
    return {
      view: { ...view, sequence, active: { runId: event.runId, user: event.user, model: null, text: '', tools: [] }, ended: null },
      behind: false
    };
  const run = view.active;
  // Every other event belongs to the run under way: one for another run means the view missed its start.
  if (!run || run.runId !== event.runId) return { view, behind: true };
  switch (event.type) {
    case 'model':
      return { view: { ...view, sequence, active: { ...run, model: event.model } }, behind: false };
    case 'text':
      return { view: { ...view, sequence, active: { ...run, text: run.text + event.delta } }, behind: false };
    case 'tool': {
      // As main keeps them: each call starts a step of its own (a later reply may use the same call ID), and its end
      // settles the step it started.
      const at =
        event.step.status === 'running' ? -1 : run.tools.findLastIndex((t) => t.callId === event.step.callId && t.status === 'running');
      const tools = at < 0 ? [...run.tools, event.step] : run.tools.map((t, i) => (i === at ? event.step : t));
      return { view: { ...view, sequence, active: { ...run, tools } }, behind: false };
    }
    case 'answer':
      return {
        view: {
          ...view,
          sequence,
          messages: [...view.messages, run.user, event.message],
          active: null,
          steps: run.tools.length ? { ...view.steps, [run.runId]: run.tools } : view.steps
        },
        behind: false
      };
    case 'failed':
    case 'stopped':
      return {
        view: {
          ...view,
          sequence,
          active: null,
          ended: {
            runId: run.runId,
            user: run.user,
            text: run.text,
            tools: run.tools,
            model: run.model,
            outcome: event.type === 'failed' ? { kind: 'failed', error: event.error } : { kind: 'stopped', reason: event.reason }
          }
        },
        behind: false
      };
  }
}

/** A message main refused before a run started: shown as the failed exchange it would have been, with nothing sent. */
export function refuseStartupMessage(view: StartupChatView, text: string, error: StartupChatError): StartupChatView {
  return {
    ...view,
    ended: { runId: null, user: { role: 'user', runId: null, text }, text: '', tools: [], model: null, outcome: { kind: 'failed', error } }
  };
}

/** The ended run set aside: the author has moved on (sent again, or read it and closed it). */
export const clearStartupEnded = (view: StartupChatView): StartupChatView => (view.ended ? { ...view, ended: null } : view);

/** What each startup tool does, as a step of the run says it: while it runs, and once it is done. */
const TOOL_LABELS: Record<string, { running: string; done: string }> = {
  search_designs: { running: 'Searching the designs', done: 'Searched the designs' },
  read_design: { running: 'Reading a design', done: 'Read a design' },
  recommend_designs: { running: 'Choosing designs to recommend', done: 'Chose designs to recommend' }
};

/** A run's tool calls as the steps the editor's chat shows (`Steps` in panels/chat/TurnParts.tsx). */
export function startupSteps(tools: readonly StartupChatToolStep[], ended = false): ChatActivity[] {
  return tools.map((t, i) => {
    const named = TOOL_LABELS[t.name];
    const label = named ? (t.status === 'running' ? named.running : named.done) : t.status === 'running' ? 'Using a tool' : 'Used a tool';
    return {
      // A call ID can come again in a later reply of the same run.
      id: `${i}:${t.callId}`,
      label,
      // A run that ended with a step still going cut it short: `Steps` shows that as stopped, or failed with the run.
      status: t.status === 'failed' || (ended && t.status === 'running') ? 'error' : t.status,
      tool: t.name
    };
  });
}
