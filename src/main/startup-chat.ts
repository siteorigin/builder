import { randomUUID } from 'node:crypto';
import { teacherCapabilities } from '@agent/teacher';
import { openStartupTeacher, welcomeTeacher, type StartupTeaching } from './startup-teacher';
import type { DesignInventory, RecommendedDesign } from '@catalogue/design-inventory';
import { dropPicture, dropPictures, estimateRequestTokens, MIN_OUTPUT_TOKENS } from '@agent/budget';
import { citeHelp, READ_HELP, SEARCH_HELP } from '@agent/help-tools';
import { serializeResult, toolError, type ToolOutcome, type UnrevisedResult } from '@agent/result';
import {
  runStartupDesignTool,
  STARTUP_DESIGN_TOOLS,
  STARTUP_SYSTEM_PROMPT,
  THEME_FINDER_PROMPT,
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
  type StartupChatProject,
  type StartupChatSendResult,
  type StartupChatState,
  type StartupChatStopReason,
  type StartupChatToolStep,
  type StartupChatUserMessage
} from '@shared/startup-chat';
import type { HelpSource } from '@shared/help-docs/ref';
import type { StartupBrief } from '@shared/startup-brief';
import { MAX_REPLAYED_ANSWER, remoteServerHost } from '@shared/turn-model';
import { withoutDescriptions } from '@agent/wire-schema';
import { resolveStartupModel, type StartupModelDeps } from './startup-chat-model';
import { FIND_PROJECTS, startupProjectTool } from './startup-project-tool';

/**
 * The startup chat (#5337): a conversation on the Welcome screen, with no project open, that helps an author choose a
 * design to start from (#5334). It is not the editor's chat: no Orchestrator, no project, nothing on disk. One run at a
 * time streams a model's answer, runs the startup design tools (#5335) and any tools registered for it, and ends with
 * the answer, the designs it recommends, the Studio Help sections it read (#5814) and the recent projects it found
 * (#6720), with the one the author asked to open, as `StartupChatEvent`s. The
 * answered exchanges stay in memory while the app runs, and each run sends the latest of them again.
 *
 * A run is admitted only while AI features are on, and ends at once, with no event after its end, when it is stopped,
 * the conversation is reset, a project opens, or AI features are turned off; one on the bundled model ends when that
 * model stops or is replaced.
 */

/**
 * A tool offered in the startup chat beside the startup design tools, such as one that looks at a kit's cover (#5338), in
 * Help (#5814) or through Welcome's recent projects (#6720).
 */
export interface StartupChatTool {
  definition: ToolDefinition;
  /** Offered only to a model that can see pictures, which its result gives it as `image`. */
  vision?: boolean;
  /** Run a call with its arguments as the model sent them (JSON). It changes nothing. */
  run(rawArgs: string, ctx: { signal: AbortSignal; inventory: () => Promise<DesignInventory> }): ToolOutcome | Promise<ToolOutcome>;
}

export interface StartupChatDeps extends StartupModelDeps {
  /** A refused teaching launch must never fall through to Settings or the bundled model. */
  teaching?(): StartupTeaching | string | null;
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

// The last of these steps must answer. A comparison still awaiting cards can use two more
// steps for one recommendation and its repair, within the same total tool-call budget.
export const MAX_MODEL_STEPS = 6;
const PICK_STEPS = 2;
/** The most tool calls one run makes; the rest are refused, so the model answers with what it has. */
export const MAX_TOOL_CALLS = 12;
/** The most answered exchanges a run sends again, before the context window cuts them further. */
const REPLAYED_EXCHANGES = 8;
/** How much of the model's context window a request may fill before older exchanges are left out. */
const CONTEXT_SHARE = 0.75;

const LOST = 'The AI model on this computer stopped before it finished. Try again once it is ready.';
const NO_REPLY = 'The model stopped before it finished its reply. Try again.';
const REFUSED = 'The model declined to answer. Try asking another way.';
const CUT_SHORT = 'The reply was cut short before it finished. Try again.';
const MALFORMED = 'The model’s reply could not be used: two of its tool calls had the same ID. Try again.';
const LIMIT = 'The model kept searching without answering. Try asking in a few more words.';
const LAST_STEP = 'Answer the author now, without calling a tool: this is the last reply this answer may take.';
const FINISH_DESIGNS =
  'Finish the comparison now. If you found a fit, call recommend_designs with the IDs returned by search_designs. Send 3–4 designs as an array of complete objects. For fewer matches supply a top-level fewer string explaining why. Include a brief object with purpose. If the last call failed, correct it now. If nothing fits, explain that.';
const TOOLS_SPENT =
  'No more tool calls in this answer. Answer the author now with what the tools returned, and recommend designs only with recommend_designs results you already have.';
const PICTURE_LEFT_OUT = 'Left out so the request fits the model’s context window: go by what you saw of it before.';
const PICTURE_NO_ROOM = 'Left out: it doesn’t fit the model’s context window. Judge the design from its details instead.';
const PICTURE_REFUSED = 'The AI provider would not take the picture. Judge the design from its details instead.';

const STOPPED_MESSAGE: Record<StartupChatStopReason, string> = {
  user: 'Stopped.',
  'ai-off': 'AI features are off.',
  'project-open': 'A project was opened.',
  settings: 'The AI settings changed.'
};

interface Run {
  capture?: ReturnType<typeof welcomeTeacher>;
  incomplete?: boolean;
  id: string;
  ctl: AbortController;
  user: StartupChatUserMessage;
  /** The model the author chose for it, if any. */
  choice: StartupChatModelChoice | undefined;
  /** The run whose `share` failure the author agreed to, if any. */
  share: string | null;
  /** Its `started` event has been sent: until then it can be stopped, but the editor has not been told of it. */
  started: boolean;
  /** The time its searches work out the Hot order at: when the conversation began (`began`). */
  at: number;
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
  /**
   * When the conversation began: the time its searches work out the Hot order at (#5675), so a search read on across
   * answers never repeats or skips a design because a theme's lift faded in between. Taken again by a run with nothing
   * answered before it (a first run, or one after a reset or after earlier runs that all failed or stopped).
   */
  let began: number | null = null;
  let active: Run | null = null;
  let sequence = 0;
  /** The last run that failed with `share`: the model it named and the conversation as it was. */
  let asked: { runId: string; model: StartupChatModel; messages: StartupChatMessage[] } | null = null;
  /** Each model elsewhere the author agreed this conversation may go to, and how many of its messages that covers. */
  const agreed = new Map<string, number>();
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
    if (run.started && run.capture) {
      const status =
        last.type === 'answer' ? (run.incomplete ? 'partial' : 'no-changes') : last.type === 'stopped' ? 'cancelled' : 'failed';
      run.capture.learn({
        type: 'outcome',
        status,
        result: {
          status,
          changes: [],
          ...(run.incomplete ? { incomplete: true } : {}),
          ...(last.type === 'answer' ? { recommendations: last.message.recommendations, brief: last.message.brief } : {})
        }
      });
    }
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
    const teaching = deps.teaching?.();
    if (typeof teaching === 'string') return refuse('unavailable', teaching);
    if (active) return refuse('busy', 'An answer is still being written. Stop it first.');
    // Reserved before anything is awaited, so a stop, a reset or AI features turning off can never miss it.
    const id = teaching ? 'welcome-' + randomUUID() : newId();
    const run: Run = {
      ...(teaching ? { capture: welcomeTeacher(teaching, id) } : {}),
      id,
      ctl: new AbortController(),
      user: { role: 'user', runId: id, text },
      choice,
      share: typeof raw.shareHistory === 'string' ? raw.shareHistory : null,
      started: false,
      at: messages.length && began !== null ? began : (began = Date.now()),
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
    run.capture?.learn({ type: 'user', message: run.user });
    emit(run, { type: 'started', user: run.user });
    void execute(run, teaching).catch((e: unknown) =>
      fail(run, { code: 'model', message: e instanceof Error && e.message ? e.message : 'The answer could not be written.' })
    );
    return { ok: true, runId: id };
  }

  async function execute(run: Run, teaching?: StartupTeaching | null) {
    const { signal } = run.ctl;
    const resolved = teaching ? await openStartupTeacher(teaching, deps, signal) : await resolveStartupModel(run.choice, deps, signal);
    if (!live(run)) return;
    if ('error' in resolved) return fail(run, resolved.error);
    const { adapter, model } = resolved;
    run.model = model;
    run.generation = resolved.generation;
    // The bundled model may have changed while it was opened.
    if (run.generation !== undefined && deps.bundled.generation() !== run.generation)
      return fail(run, { code: 'unavailable', message: LOST });
    emit(run, { type: 'model', model });

    const caps = teaching ? teacherCapabilities('siteorigin') : adapter.capabilities();
    // A grammar-constrained local model streams its action's status, not its answer, which comes whole when it finishes.
    const constrained = caps.toolCalling === 'constrained-json';
    // Hosted Welcome chooses designs and returns to recent projects. Teaching must never
    // reach the personal project tool, even if the teacher sends an unadvertised call.
    const finder = !!teaching || model.source === 'siteorigin';
    const system = finder ? THEME_FINDER_PROMPT : STARTUP_SYSTEM_PROMPT;
    const offered = new Map<string, StartupChatTool | null>(STARTUP_DESIGN_TOOLS.map((n) => [n, null]));
    if (teaching) offered.set(FIND_PROJECTS, startupProjectTool({ projects: teaching.projects ?? (async () => []) }));
    else
      for (const [name, tool] of extra) if ((!finder || name === FIND_PROJECTS) && (!tool.vision || model.vision)) offered.set(name, tool);
    const defined = [...startupDesignToolDefinitions(), ...[...offered.values()].flatMap((t) => (t ? [t.definition] : []))];
    // A model on the minimal prompt profile is sent its tools' parameters without their descriptions (#5499), as the
    // editor's chat sends them; each tool keeps its own description here, which the welcome chat's prompt leans on.
    const tools = caps.prompt === 'minimal' ? defined.map((t) => ({ ...t, parameters: withoutDescriptions(t.parameters) })) : defined;
    const { maxOutputTokens, contextWindowTokens } = caps;
    // A model's maximum reply can be as large as the allocated window. Reserve at most
    // a quarter of the window when replaying history, then fit the actual reply at each step.
    const room = Math.max(0, contextWindowTokens * CONTEXT_SHARE - Math.min(maxOutputTokens, Math.floor(contextWindowTokens / 4)));
    const current: CanonicalItem = { kind: 'user', text: run.user.text };
    // A conversation holding messages answered on this computer goes to a model elsewhere only when the author has been
    // told which, and agreed, for the whole conversation as it was: an answer since may repeat what one before it said,
    // and a request may carry what one before it left out. A message answered here since asks again.
    const to = modelKey(model);
    const covered = agreed.get(to) ?? 0;
    if (model.leavesComputer && messages.some((m, i) => i >= covered && m.role === 'assistant' && !m.model.leavesComputer)) {
      if (!(asked && asked.runId === run.share && asked.messages === messages && sameModel(asked.model, model))) {
        asked = { runId: run.id, model, messages };
        // A server elsewhere by its whole address: two on one machine may offer one model.
        const where = remoteServerHost(model.localServer) ? `${model.label} at ${model.localServer}` : model.label;
        return fail(run, {
          code: 'share',
          message: `Earlier messages in this chat stayed on this computer. If this one goes to ${where}, they can go there too, with it or with a later message.`
        });
      }
      asked = null;
      agreed.set(to, messages.length);
    }
    const items: CanonicalItem[] = [...replayed(system, tools, room, current, constrained, !!caps.sharedSchemas), current];

    const said: string[] = [];
    let recommendations: RecommendedDesign[] = [];
    // The brief given with them: a later recommendation replaces both, so a card never carries another answer's brief.
    let brief: StartupBrief | undefined;
    /** The Studio Help sections read in this run, and those read before the last words it said, which its answer cites. */
    let helpSources: HelpSource[] = [];
    let cited: HelpSource[] = [];
    /** The projects the last lookup by name found (#6720), and the one the author asked to open, if any. */
    let projects: { found: StartupChatProject[]; open?: StartupChatProject } | undefined;
    let calls = 0;
    let hasMatches = false;
    /** How many of `items` the run's requests so far carried: a picture among them the model has seen. */
    let sent = 0;
    /** `finished`: the model answered, rather than running out of steps or room with designs it had already recommended. */
    const answer = (finished: boolean) => {
      const message: StartupChatAssistantMessage = {
        role: 'assistant',
        runId: run.id,
        text: said.join('\n\n'),
        model,
        recommendations: structuredClone(recommendations),
        ...(recommendations.length && brief ? { brief: { ...brief } } : {}),
        ...(cited.length ? { helpSources: structuredClone(cited) } : {}),
        ...(projects ? { projects: structuredClone(projects.found) } : {})
      };
      run.incomplete = !finished;
      messages = [...messages, run.user, message];
      // Only an answer the model finished opens what it was asked to: one cut short may not have settled on it yet.
      end(run, {
        type: 'answer',
        message,
        ...(!finished ? { incomplete: true as const } : {}),
        ...(finished && projects?.open ? { open: { ...projects.open } } : {})
      });
    };
    /**
     * The pictures tools gave, fitted to `request`: each goes again with every request while the request fits its share
     * of the window (`room`), so a model comparing covers sees them side by side. Past that the ones it has already seen
     * (the first `seen` items) are left out, oldest first, but never the latest picture; and whatever still leaves no room
     * for an answer is left out too, oldest first. Each result says why. The answer asked for fits beside what is left.
     */
    const fitStep = (request: CanonicalModelRequest, seen: number) => {
      const size = () => estimateRequestTokens(request.system, request.tools, items, constrained, !!caps.sharedSchemas);
      const minimum = Math.min(MIN_OUTPUT_TOKENS, maxOutputTokens);
      const pictured = items.flatMap((item, i) => (item.kind === 'tool_result' && item.image ? [{ item, seen: i < seen }] : []));
      for (const p of pictured.slice(0, -1)) {
        if (size() <= room) break;
        if (p.seen) dropPicture(p.item, PICTURE_LEFT_OUT);
      }
      for (const p of pictured) {
        if (contextWindowTokens - size() >= minimum) break;
        dropPicture(p.item, p.seen ? PICTURE_LEFT_OUT : PICTURE_NO_ROOM);
      }
      // Search results can fill the window on their own. Keep the current question and complete
      // call/result groups. Drop entire earlier exchanges and only then superseded search steps.
      while (items[0] !== current && contextWindowTokens - size() < minimum) items.splice(0, 2);
      while (contextWindowTokens - size() < minimum) {
        const first = items.indexOf(current) + 1;
        const next = items.findIndex((item, index) => index > first && item.kind === 'assistant');
        if (next < 0) break;
        items.splice(first, next - first);
      }
      request.maxOutputTokens = Math.min(maxOutputTokens, contextWindowTokens - size());
      return request.maxOutputTokens >= minimum;
    };
    // A design comparison can include a Help question, for instance about taking bookings later.
    // Once a search has found a match, keep one slot for cards even within a burst of parallel reads.
    // Project lookups and other tools do not take part in that comparison.
    const reserveCard = () =>
      hasMatches &&
      !recommendations.length &&
      run.tools.every(
        (t) => offered.get(t.name) === null || t.name === 'view_design_cover' || t.name === SEARCH_HELP || t.name === READ_HELP
      );
    let lastStep = MAX_MODEL_STEPS;
    for (let step = 1; step <= lastStep; step++) {
      const comparing = !recommendations.length && run.tools.some((t) => t.name === 'search_designs');
      if (step === MAX_MODEL_STEPS && comparing && calls < MAX_TOOL_CALLS) lastStep += PICK_STEPS;
      const final = step === lastStep || calls >= MAX_TOOL_CALLS;
      const reserve = reserveCard();
      const remaining = MAX_TOOL_CALLS - calls;
      const inspected = run.tools.some((t) => t.name === 'read_design' && t.status === 'done');
      // Leave room for an outstanding Help lookup until the last slot.
      const withHelp = run.tools.some((t) => t.name === SEARCH_HELP || t.name === READ_HELP);
      // Many small searches can exhaust the available turns before the call budget.
      // The next reply after the last comparison turn has no tools at all.
      const lastComparison = lastStep > MAX_MODEL_STEPS && step === lastStep - 1;
      const pickOnly = reserve && (lastComparison || remaining === 1 || (inspected && !withHelp && remaining <= 3));
      const available = final ? [] : pickOnly ? tools.filter((t) => t.name === 'recommend_designs') : tools;
      const choose = comparing && (pickOnly || lastStep - step <= PICK_STEPS || remaining <= PICK_STEPS);
      let reminder = final ? LAST_STEP : choose ? FINISH_DESIGNS : '';
      // A comparison can reach the closing reminder with several parallel reads still possible.
      // Count them explicitly, excluding the card call. Never suggest reading on a card-only turn.
      if (!final && !pickOnly && reserve && (choose || calls >= 3)) {
        const left = remaining - 1;
        const budget = `Use at most ${left} more call${left === 1 ? '' : 's'} before recommend_designs, including parallel calls${finder ? '' : ' and Help'}. Prioritize read_design for each finalist.`;
        // The call counter alone is misleading when the remaining reads must
        // all fit in this request. A serial search here loses the last chance
        // to check the actual finalists before the cards-only turn.
        const lastReads = lastStep > MAX_MODEL_STEPS && step === lastStep - 2;
        if (lastReads)
          reminder = `${budget} This is your last turn to inspect designs. Read the remaining finalists together now or recommend from the evidence you have. Only the card call will be available next if you still need to choose.`;
        else reminder = choose ? `${budget} ${FINISH_DESIGNS}` : `${budget} Search again only for a missing requirement.`;
      }
      const request: CanonicalModelRequest = {
        ...(model.source === 'siteorigin' ? { themeFinder: true as const } : {}),
        model: model.id,
        system: reminder ? `${system}\n${reminder}` : system,
        items,
        tools: available,
        maxOutputTokens,
        stableTools: available.length,
        stableSystem: system.length
      };
      if (!fitStep(request, sent)) {
        if (recommendations.length) return answer(false);
        return fail(run, {
          code: 'limit',
          message: 'This answer needs more room than the model has. Try a shorter request or a model with a larger context.'
        });
      }
      sent = items.length;
      let done: Extract<ModelEvent, { type: 'done' }> | null = null;
      let failed: Extract<ModelEvent, { type: 'error' }> | null = null;
      // A step's text follows the last step's, as the answer will.
      let gap = said.length > 0;
      let streamed = false;
      const stream = run.capture ? run.capture.turn(adapter, request, defined, step, signal) : adapter.streamTurn(request, signal);
      for await (const ev of stream) {
        if (!live(run)) return;
        if (ev.type === 'text' && ev.delta && !constrained) {
          const delta = gap ? `\n\n${ev.delta}` : ev.delta;
          gap = false;
          streamed = true;
          run.text += delta;
          emit(run, { type: 'text', delta });
        } else if (ev.type === 'done') done = ev;
        else if (ev.type === 'error') failed = ev;
      }
      if (!live(run)) return;
      if (failed) {
        // A request the provider found too long, or whose picture it would not take, as the editor's chat reads them: the
        // same step is asked again without the pictures, each result saying why, while it said nothing yet. Finite: each
        // time leaves out at least one, and none comes back.
        const tooLong =
          failed.code === 'invalid_request' &&
          (!!failed.context || /context.{0,20}(length|window|limit)|too long|too many tokens|maximum context/i.test(failed.message));
        const pictureRefused =
          !tooLong &&
          (!!failed.noVision ||
            ((failed.code === 'invalid_request' || failed.code === 'unknown') &&
              /(?<![a-z])(?:images?|vision)(?![a-z])/i.test(failed.message)));
        if ((tooLong || pictureRefused) && !streamed && dropPictures(items, pictureRefused ? PICTURE_REFUSED : PICTURE_NO_ROOM)) {
          step--;
          continue;
        }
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
      if (done.text.trim() && !(constrained && done.toolCalls.length)) {
        said.push(done.text.trim());
        cited = helpSources;
      }
      if (!done.toolCalls.length) return answer(true);
      // A reply that names one call ID twice can't be answered (each result answers its call by ID), nor kept.
      if (new Set(done.toolCalls.map((c) => c.id)).size !== done.toolCalls.length) return fail(run, { code: 'model', message: MALFORMED });
      if (step === lastStep) break;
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
        if (calls >= MAX_TOOL_CALLS) outcome = toolError('BUSY', TOOLS_SPENT, { recoverable: false });
        else if ((pickOnly || (calls === MAX_TOOL_CALLS - 1 && reserveCard())) && call.name !== 'recommend_designs')
          outcome = toolError('BUSY', 'Time to choose. Use recommend_designs for the matches already found or explain why none fits.', {
            recoverable: false
          });
        else {
          calls++;
          outcome = await runTool(call, offered, signal, run.at);
        }
        if (outcome.ok && call.name === 'search_designs' && Array.isArray(outcome.content.designs) && outcome.content.designs.length)
          hasMatches = true;
        if (!live(run)) return;
        if (outcome.ok && call.name === 'recommend_designs' && outcome.recommendations) {
          recommendations = outcome.recommendations;
          brief = outcome.startupBrief;
        }
        helpSources = citeHelp(helpSources, outcome);
        if (outcome.ok && outcome.foundProjects) projects = outcome.foundProjects;
        // Any later look through the projects, a list or one that failed, leaves nothing to open from an earlier one: the
        // model may have gone on to doubt it.
        else if (call.name === FIND_PROJECTS && projects?.open) projects = { found: projects.found };
        items.push({
          kind: 'tool_result',
          callId: call.id,
          name: call.name,
          content: serializeResult(unrevised(outcome), call.name),
          ...(outcome.ok ? {} : { isError: true }),
          ...(outcome.ok && outcome.image && model.vision ? { image: outcome.image } : {})
        });
        run.capture?.learn({
          type: 'tool_result',
          call,
          item: items[items.length - 1],
          ok: outcome.ok,
          mutated: false,
          ops: [],
          ...(outcome.ok ? {} : { error: outcome.content.error })
        });
        entry.status = outcome.ok ? 'done' : 'failed';
        emit(run, { type: 'tool', step: { ...entry } });
      }
    }
    // Out of steps: the designs already recommended are still the author's, with whatever the model said.
    if (recommendations.length) return answer(false);
    fail(run, { code: 'limit', message: LIMIT });
  }

  async function runTool(
    call: ToolCall,
    offered: Map<string, StartupChatTool | null>,
    signal: AbortSignal,
    now: number
  ): Promise<ToolOutcome> {
    if (!offered.has(call.name)) return toolError('INVALID_ARGUMENT', `Unknown tool "${call.name}".`);
    const tool = offered.get(call.name);
    try {
      if (!tool) return runStartupDesignTool(call.name, call.arguments, await deps.inventory(), now);
      return await tool.run(call.arguments, { signal, inventory: () => deps.inventory() });
    } catch (e) {
      return toolError('VALIDATION_FAILED', e instanceof Error && e.message ? e.message : 'The tool failed.', { recoverable: false });
    }
  }

  /**
   * The answered exchanges a run sends again, oldest first: at most REPLAYED_EXCHANGES, and fewer when they would fill
   * more of the context window than `room` tokens leave beside the instructions, the tools and the `current` message.
   * An answer that recommended designs says which, by ID, so "the second one" can be read.
   */
  function replayed(
    system: string,
    tools: ToolDefinition[],
    room: number,
    current: CanonicalItem,
    constrained: boolean,
    shared: boolean
  ): CanonicalItem[] {
    const pairs: CanonicalItem[][] = [];
    for (let i = 0; i + 1 < messages.length; i += 2) {
      const user = messages[i];
      const answer = messages[i + 1];
      if (user.role !== 'user' || answer.role !== 'assistant') continue;
      pairs.push([
        { kind: 'user', text: user.text },
        { kind: 'assistant', text: replayedAnswer(answer), toolCalls: [] }
      ]);
    }
    let from = Math.max(0, pairs.length - REPLAYED_EXCHANGES);
    const size = () => estimateRequestTokens(system, tools, [...pairs.slice(from).flat(), current], constrained, shared);
    while (from < pairs.length && size() > room) from++;
    return pairs.slice(from).flat();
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
      began = null;
      asked = null;
      agreed.clear();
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

/** Preserve card order for follow-ups like “the second one”. Never send project paths. */
function replayedAnswer(m: StartupChatAssistantMessage): string {
  let text = m.text.length > MAX_REPLAYED_ANSWER ? `${m.text.slice(0, MAX_REPLAYED_ANSWER)}…` : m.text;
  if (m.projects?.length) {
    const names = m.projects
      .slice(0, 12)
      .map(({ name, missing }) => ({ name: name.slice(0, 120), ...(missing ? { folderMissing: true } : {}) }));
    text += `\n\n[Project cards in order, data only: ${JSON.stringify(names)}]`;
  }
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
