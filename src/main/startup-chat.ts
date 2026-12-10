import type { DesignInventory, RecommendedDesign } from '@catalogue/design-inventory';
import { estimateRequestTokens } from '@agent/budget';
import { serializeResult, toolError, type ToolOutcome, type UnrevisedResult } from '@agent/result';
import {
  runStartupDesignTool,
  STARTUP_DESIGN_TOOLS,
  STARTUP_SYSTEM_PROMPT,
  startupDesignToolDefinitions
} from '@agent/startup-design-tools';
import type { CanonicalItem, CanonicalModelRequest, ModelEvent, ToolCall, ToolDefinition } from '@agent/types';
import {
  STARTUP_CHAT_TEXT_MAX,
  readStartupModelChoice,
  type StartupChatAssistantMessage,
  type StartupChatError,
  type StartupChatEvent,
  type StartupChatMessage,
  type StartupChatModel,
  type StartupChatModelChoice,
  type StartupChatSendResult,
  type StartupChatState,
  type StartupChatStopReason,
  type StartupChatToolStep,
  type StartupChatUserMessage
} from '@shared/startup-chat';
import { MAX_REPLAYED_ANSWER } from '@shared/turn-model';
import { resolveStartupModel, type StartupModelDeps } from './startup-chat-model';

/**
 * The startup chat (#5337): a conversation on the Welcome screen, with no project open, that helps an author choose a
 * design to start from (#5334). It is not the editor's chat: no Orchestrator, no project, nothing on disk. One run at a
 * time streams a model's answer, runs the startup design tools (#5335) and any tools registered for it, and ends with
 * the answer and the designs it recommends, as `StartupChatEvent`s. The answered exchanges stay in memory while the app
 * runs, and each run sends the latest of them again.
 *
 * A run is admitted only while AI features are on, and ends at once, with no event after its end, when it is stopped,
 * the conversation is reset, a project opens, or AI features are turned off; one on the bundled model ends when that
 * model stops or is replaced.
 */

/** A tool offered in the startup chat beside the startup design tools, such as one that looks at a kit's cover (#5338). */
export interface StartupChatTool {
  definition: ToolDefinition;
  /** Offered only to a model that can see pictures, which its result gives it as `image`. */
  vision?: boolean;
  /** Run a call with its arguments as the model sent them (JSON). It changes nothing. */
  run(rawArgs: string, ctx: { signal: AbortSignal; inventory: () => Promise<DesignInventory> }): ToolOutcome | Promise<ToolOutcome>;
}

export interface StartupChatDeps extends StartupModelDeps {
  /** Whether AI features are on now. */
  aiOn(): boolean | Promise<boolean>;
  /** Whether a project is open, or being opened or joined: the startup chat is for when none is. */
  projectOpen(): boolean;
  /** The designs on offer now, read again for each call. */
  inventory(): Promise<DesignInventory>;
  /** Tell the editor. */
  emit(event: StartupChatEvent): void;
  /** Tools to offer beside the startup design tools. */
  tools?: readonly StartupChatTool[];
  newId?(): string;
}

/** The most model requests one run makes: the last must answer. */
export const MAX_MODEL_STEPS = 6;
/** The most tool calls one run makes; the rest are refused, so the model answers with what it has. */
export const MAX_TOOL_CALLS = 12;
/** The most answered exchanges a run sends again, before the context window cuts them further. */
const REPLAYED_EXCHANGES = 8;
/** The most tokens an answer may take, whatever the model allows. */
const MAX_OUTPUT_TOKENS = 4096;
/** How much of the model's context window a request may fill before older exchanges are left out. */
const CONTEXT_SHARE = 0.75;

const LOST = 'The AI model on this computer stopped before it finished. Try again once it is ready.';
const NO_REPLY = 'The model stopped before it finished its reply. Try again.';
const REFUSED = 'The model declined to answer. Try asking another way.';
const CUT_SHORT = 'The reply was cut short before it finished. Try again.';
const MALFORMED = 'The model’s reply could not be used: two of its tool calls had the same ID. Try again.';
const LIMIT = 'The model kept searching without answering. Try describing the site in a few more words.';
const LAST_STEP = 'Answer the author now, without calling a tool: this is the last reply this answer may take.';
const TOOLS_SPENT =
  'No more tool calls in this answer. Answer the author now with what the tools returned, and recommend designs only with recommend_designs results you already have.';

const STOPPED_MESSAGE: Record<StartupChatStopReason, string> = {
  user: 'Stopped.',
  'ai-off': 'AI features are off.',
  'project-open': 'A project was opened.',
  settings: 'The AI settings changed.'
};

interface Run {
  id: string;
  ctl: AbortController;
  user: StartupChatUserMessage;
  /** The model the author chose for it, if any. */
  choice: StartupChatModelChoice | undefined;
  /** The run whose `share` failure the author agreed to, if any. */
  share: string | null;
  /** Its `started` event has been sent: until then it can be stopped, but the editor has not been told of it. */
  started: boolean;
  model: StartupChatModel | null;
  /** The bundled model's generation it opened, when it runs on the bundled model. */
  generation?: number;
  text: string;
  tools: StartupChatToolStep[];
  stoppedFor?: StartupChatStopReason;
}

export type StartupChat = ReturnType<typeof createStartupChat>;

export function createStartupChat(deps: StartupChatDeps) {
  const extra = new Map<string, StartupChatTool>();
  let messages: StartupChatMessage[] = [];
  let active: Run | null = null;
  let sequence = 0;
  /** The last run that failed with `share`: the model it named and the conversation as it was. */
  let asked: { runId: string; model: StartupChatModel; messages: StartupChatMessage[] } | null = null;
  /** Each exchange answered on this computer (by its run) and the models elsewhere it has gone to, with agreement. */
  const sharedWith = new Map<string, Set<string>>();
  let counter = 0;
  const newId = deps.newId ?? (() => `startup-${Date.now().toString(36)}-${++counter}`);

  for (const tool of deps.tools ?? []) register(tool);

  /** A run on the bundled model ends when that model changes: what it would say next is no longer the model's it asked. */
  deps.bundled.subscribe(() => {
    const run = active;
    if (run?.generation !== undefined && deps.bundled.generation() !== run.generation) fail(run, { code: 'unavailable', message: LOST });
  });

  function register(tool: StartupChatTool): () => void {
    const name = tool.definition.name;
    if ((STARTUP_DESIGN_TOOLS as string[]).includes(name) || extra.has(name))
      throw new Error(`A startup chat tool is already called ${name}.`);
    // A registration of its own, so its way out never takes away a later one, of the same tool too.
    const entry: StartupChatTool = { ...tool };
    extra.set(name, entry);
    return () => {
      if (extra.get(name) === entry) extra.delete(name);
    };
  }

  const live = (run: Run) => active === run && !run.ctl.signal.aborted;

  /** Send one of a run's events, while it is the run under way. */
  function emit(run: Run, event: DistributiveOmit<Extract<StartupChatEvent, { runId: string }>, 'sequence' | 'runId'>) {
    if (!live(run)) return;
    deps.emit({ ...event, sequence: ++sequence, runId: run.id } as StartupChatEvent);
  }

  /** End `run` with its last event, if it is still the run under way. */
  function end(
    run: Run,
    last: DistributiveOmit<Extract<StartupChatEvent, { type: 'answer' | 'failed' | 'stopped' }>, 'sequence' | 'runId'>
  ) {
    if (active !== run) return;
    active = null;
    // Told before the run's signal aborts, so nothing its abort sets off (a reset from a listener) can come before it.
    try {
      if (run.started) deps.emit({ ...last, sequence: ++sequence, runId: run.id } as StartupChatEvent);
    } finally {
      run.ctl.abort();
    }
  }

  function fail(run: Run, error: StartupChatError) {
    end(run, { type: 'failed', error });
  }

  function state(): StartupChatState {
    const run = active?.started ? active : null;
    return structuredClone({
      sequence,
      messages,
      active: run ? { runId: run.id, user: run.user, model: run.model, text: run.text, tools: run.tools } : null
    });
  }

  const refuse = (code: StartupChatError['code'], message: string): StartupChatSendResult => ({ ok: false, error: { code, message } });

  /**
   * Start a run for the author's message `raw`, as the editor sent it. Answered once the run has started (its events
   * follow) or with why it was refused: nothing is sent to a model then.
   */
  async function send(raw: { text?: unknown; model?: unknown; shareHistory?: unknown }): Promise<StartupChatSendResult> {
    const text = typeof raw?.text === 'string' ? raw.text.trim() : '';
    if (!text) return refuse('invalid', 'Write a message first.');
    if (text.length > STARTUP_CHAT_TEXT_MAX)
      return refuse('invalid', `A message can be at most ${STARTUP_CHAT_TEXT_MAX.toLocaleString('en-US')} characters long.`);
    const choice = raw.model === undefined ? undefined : readStartupModelChoice(raw.model);
    if (choice === null) return refuse('invalid', 'The model chosen for this chat can’t be used. Choose another one.');
    if (deps.projectOpen()) return refuse('project-open', 'Close the project to start a new site here.');
    if (active) return refuse('busy', 'An answer is still being written. Stop it first.');
    // Reserved before anything is awaited, so a stop, a reset or AI features turning off can never miss it.
    const id = newId();
    const run: Run = {
      id,
      ctl: new AbortController(),
      user: { role: 'user', runId: id, text },
      choice,
      share: typeof raw.shareHistory === 'string' ? raw.shareHistory : null,
      started: false,
      model: null,
      text: '',
      tools: []
    };
    active = run;
    let on: boolean;
    try {
      on = await deps.aiOn();
    } catch {
      on = false;
    }
    if (!live(run)) {
      const reason = run.stoppedFor ?? 'user';
      return refuse(reason === 'ai-off' ? 'ai-off' : reason === 'project-open' ? 'project-open' : 'stopped', STOPPED_MESSAGE[reason]);
    }
    if (!on) {
      active = null;
      return refuse('ai-off', STOPPED_MESSAGE['ai-off']);
    }
    run.started = true;
    emit(run, { type: 'started', user: run.user });
    void execute(run).catch((e: unknown) =>
      fail(run, { code: 'model', message: e instanceof Error && e.message ? e.message : 'The answer could not be written.' })
    );
    return { ok: true, runId: id };
  }

  async function execute(run: Run) {
    const { signal } = run.ctl;
    const resolved = await resolveStartupModel(run.choice, deps, signal);
    if (!live(run)) return;
    if ('error' in resolved) return fail(run, resolved.error);
    const { adapter, model } = resolved;
    run.model = model;
    run.generation = resolved.generation;
    // The bundled model may have changed while it was opened.
    if (run.generation !== undefined && deps.bundled.generation() !== run.generation)
      return fail(run, { code: 'unavailable', message: LOST });
    emit(run, { type: 'model', model });

    const caps = adapter.capabilities();
    // A grammar-constrained local model streams its action's status, not its answer, which comes whole when it finishes.
    const constrained = caps.toolCalling === 'constrained-json';
    const offered = new Map<string, StartupChatTool | null>(STARTUP_DESIGN_TOOLS.map((n) => [n, null]));
    for (const [name, tool] of extra) if (!tool.vision || model.vision) offered.set(name, tool);
    const tools = [...startupDesignToolDefinitions(), ...[...offered.values()].flatMap((t) => (t ? [t.definition] : []))];
    const maxOutputTokens = Math.min(caps.maxOutputTokens, MAX_OUTPUT_TOKENS);
    const room = Math.max(0, caps.contextWindowTokens * CONTEXT_SHARE - maxOutputTokens);
    const current: CanonicalItem = { kind: 'user', text: run.user.text };
    const history = replayed(tools, room, current, constrained, !!caps.sharedSchemas);
    // What was answered on this computer leaves it only when the author has been told where, and agreed: to that model,
    // with the conversation as it was then. An exchange that has gone to this model before asks nothing again; one a
    // request to it left out (the window was smaller) still does.
    const to = modelKey(model);
    const unshared = model.leavesComputer
      ? history.answers.filter((a) => !a.model.leavesComputer && !sharedWith.get(a.runId)?.has(to))
      : [];
    if (unshared.length) {
      const agreed = asked && asked.runId === run.share && asked.messages === messages && sameModel(asked.model, model);
      if (!agreed) {
        asked = { runId: run.id, model, messages };
        return fail(run, {
          code: 'share',
          message: `Earlier messages in this chat stayed on this computer. Sending this one to ${model.label} sends them there too.`
        });
      }
      asked = null;
      for (const a of unshared) sharedWith.set(a.runId, new Set(sharedWith.get(a.runId)).add(to));
    }
    const items: CanonicalItem[] = [...history.items, current];

    const said: string[] = [];
    let recommendations: RecommendedDesign[] = [];
    let calls = 0;
    const answer = () => {
      const message: StartupChatAssistantMessage = {
        role: 'assistant',
        runId: run.id,
        text: said.join('\n\n'),
        model,
        recommendations: structuredClone(recommendations)
      };
      messages = [...messages, run.user, message];
      end(run, { type: 'answer', message });
    };
    for (let step = 1; step <= MAX_MODEL_STEPS; step++) {
      const request: CanonicalModelRequest = {
        model: model.id,
        // The last request may not call a tool: it is told so after the instructions, which stay as they were.
        system: step === MAX_MODEL_STEPS ? `${STARTUP_SYSTEM_PROMPT}\n${LAST_STEP}` : STARTUP_SYSTEM_PROMPT,
        items,
        tools,
        maxOutputTokens,
        stableTools: tools.length,
        stableSystem: STARTUP_SYSTEM_PROMPT.length
      };
      let done: Extract<ModelEvent, { type: 'done' }> | null = null;
      let failed: Extract<ModelEvent, { type: 'error' }> | null = null;
      // A step's text follows the last step's, as the answer will.
      let gap = said.length > 0;
      for await (const ev of adapter.streamTurn(request, signal)) {
        if (!live(run)) return;
        if (ev.type === 'text' && ev.delta && !constrained) {
          const delta = gap ? `\n\n${ev.delta}` : ev.delta;
          gap = false;
          run.text += delta;
          emit(run, { type: 'text', delta });
        } else if (ev.type === 'done') done = ev;
        else if (ev.type === 'error') failed = ev;
      }
      if (!live(run)) return;
      if (failed) {
        // A key the provider refused is fixed with another key; anything else set up wrong, in AI settings.
        const cloud = model.source === 'openai' || model.source === 'anthropic';
        const repair = failed.setup ? 'settings' : failed.code === 'auth' ? (cloud ? 'key' : 'settings') : undefined;
        return fail(run, {
          code: failed.code === 'cancelled' ? 'stopped' : 'model',
          message: failed.message,
          ...(repair ? { repair } : {})
        });
      }
      if (!done) return fail(run, { code: 'model', message: NO_REPLY });
      if (done.stopReason === 'refusal') return fail(run, { code: 'model', message: REFUSED });
      if (!done.toolCalls.length && done.stopReason === 'max_tokens') return fail(run, { code: 'model', message: CUT_SHORT });
      // A constrained model's text beside a call is the call's status, never part of the answer.
      if (done.text.trim() && !(constrained && done.toolCalls.length)) said.push(done.text.trim());
      if (!done.toolCalls.length) return answer();
      // A reply that names one call ID twice can't be answered (each result answers its call by ID), nor kept.
      if (new Set(done.toolCalls.map((c) => c.id)).size !== done.toolCalls.length) return fail(run, { code: 'model', message: MALFORMED });
      if (step === MAX_MODEL_STEPS) break;
      items.push({
        kind: 'assistant',
        text: done.text,
        toolCalls: done.toolCalls,
        ...(done.providerData !== undefined ? { providerData: done.providerData } : {})
      });
      for (const call of done.toolCalls) {
        if (!live(run)) return;
        const entry: StartupChatToolStep = { callId: call.id, name: call.name, status: 'running' };
        run.tools.push(entry);
        emit(run, { type: 'tool', step: { ...entry } });
        let outcome: ToolOutcome;
        if (++calls > MAX_TOOL_CALLS) outcome = toolError('BUSY', TOOLS_SPENT, { recoverable: false });
        else outcome = await runTool(call, offered, signal);
        if (!live(run)) return;
        if (outcome.ok && call.name === 'recommend_designs' && outcome.recommendations) recommendations = outcome.recommendations;
        items.push({
          kind: 'tool_result',
          callId: call.id,
          name: call.name,
          content: serializeResult(unrevised(outcome), call.name),
          ...(outcome.ok ? {} : { isError: true }),
          ...(outcome.ok && outcome.image && model.vision ? { image: outcome.image } : {})
        });
        entry.status = outcome.ok ? 'done' : 'failed';
        emit(run, { type: 'tool', step: { ...entry } });
      }
    }
    // Out of steps: the designs already recommended are still the author's, with whatever the model said.
    if (recommendations.length) return answer();
    fail(run, { code: 'limit', message: LIMIT });
  }

  async function runTool(call: ToolCall, offered: Map<string, StartupChatTool | null>, signal: AbortSignal): Promise<ToolOutcome> {
    if (!offered.has(call.name)) return toolError('INVALID_ARGUMENT', `Unknown tool "${call.name}".`);
    const tool = offered.get(call.name);
    try {
      if (!tool) return runStartupDesignTool(call.name, call.arguments, await deps.inventory());
      return await tool.run(call.arguments, { signal, inventory: () => deps.inventory() });
    } catch (e) {
      return toolError('VALIDATION_FAILED', e instanceof Error && e.message ? e.message : 'The tool failed.', { recoverable: false });
    }
  }

  /**
   * The answered exchanges a run sends again, oldest first: at most REPLAYED_EXCHANGES, and fewer when they would fill
   * more of the context window than `room` tokens leave beside the instructions, the tools and the `current` message.
   * An answer that recommended designs says which, by ID, so "the second one" can be read. `answers`: the answers of
   * the exchanges kept, oldest first.
   */
  function replayed(
    tools: ToolDefinition[],
    room: number,
    current: CanonicalItem,
    constrained: boolean,
    shared: boolean
  ): { items: CanonicalItem[]; answers: StartupChatAssistantMessage[] } {
    const pairs: CanonicalItem[][] = [];
    const answers: StartupChatAssistantMessage[] = [];
    for (let i = 0; i + 1 < messages.length; i += 2) {
      const user = messages[i];
      const answer = messages[i + 1];
      if (user.role !== 'user' || answer.role !== 'assistant') continue;
      pairs.push([
        { kind: 'user', text: user.text },
        { kind: 'assistant', text: replayedAnswer(answer), toolCalls: [] }
      ]);
      answers.push(answer);
    }
    let from = Math.max(0, pairs.length - REPLAYED_EXCHANGES);
    const size = () => estimateRequestTokens(STARTUP_SYSTEM_PROMPT, tools, [...pairs.slice(from).flat(), current], constrained, shared);
    while (from < pairs.length && size() > room) from++;
    return { items: pairs.slice(from).flat(), answers: answers.slice(from) };
  }

  return {
    send,
    /**
     * Stop the run under way (`runId`: only that one), which then ends with `stopped`. False when none is under way,
     * or another one is.
     */
    stop(runId?: string, reason: StartupChatStopReason = 'user'): boolean {
      const run = active;
      if (!run || (runId !== undefined && run.id !== runId)) return false;
      run.stoppedFor = reason;
      end(run, { type: 'stopped', reason });
      return true;
    },
    /** Stop the run under way when it goes, or may go, to a local server: its permission was withdrawn in Settings. */
    stopLocal(): boolean {
      const run = active;
      if (!run) return false;
      const elsewhere = run.model
        ? run.model.source !== 'local'
        : run.choice === 'bundled' || (typeof run.choice === 'object' && run.choice.provider !== 'local');
      if (elsewhere) return false;
      run.stoppedFor = 'settings';
      end(run, { type: 'stopped', reason: 'settings' });
      return true;
    },
    /** Start again: the run under way stops with no event of its own, and the empty conversation is sent as `state`. */
    reset(): StartupChatState {
      const run = active;
      if (run) {
        active = null;
        run.stoppedFor = 'user';
        run.ctl.abort();
      }
      messages = [];
      asked = null;
      sharedWith.clear();
      // A snapshot of its own, after every one read before it.
      sequence++;
      const now = state();
      deps.emit({ type: 'state', state: now });
      return now;
    },
    state,
    register
  };
}

/** An outcome as a result with no project behind it: the same fields, with no revision. */
/** Two names for one model: the same provider and model, on the same server. */
function sameModel(a: StartupChatModel, b: StartupChatModel): boolean {
  return modelKey(a) === modelKey(b);
}

function modelKey(m: StartupChatModel): string {
  return JSON.stringify([m.source, m.id, m.localServer ?? null]);
}

function unrevised(outcome: ToolOutcome): UnrevisedResult {
  if (!outcome.ok) return { ok: false, error: outcome.content.error };
  const { ok: _ok, revision: _revision, error: _error, ...fields } = outcome.content;
  return { ok: true, ...fields };
}

/** An answer as a later run sends it again: its text, and the designs it recommended by ID, in the order shown. */
function replayedAnswer(m: StartupChatAssistantMessage): string {
  const text = m.text.length > MAX_REPLAYED_ANSWER ? `${m.text.slice(0, MAX_REPLAYED_ANSWER)}…` : m.text;
  if (!m.recommendations.length) return text;
  const shown = m.recommendations
    .map(
      (d, i) =>
        `${i + 1}. ${d.kitName} of ${d.themeName} (themeId "${d.themeId}", kitId "${d.kitId}"${d.variation ? `, variation "${d.variation}"` : ''})`
    )
    .join('; ');
  return `${text}\n\n[Designs recommended to the author, as cards in this order: ${shown}]`.trim();
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
