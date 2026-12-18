import { RunAttempt, type AttemptControl, type AttemptOwner, type Handoff } from './orchestrator-attempt';
import { runAttempt } from './orchestrator-loop';
import { carryCaptures, readParts, requestMessageOf, shapeRefusal, targetRefusal } from './orchestrator-admission';
import { branchDirections, tryVariations, type FanOutOwner, type SharedStartupBrief } from './orchestrator-variations';
import {
  codeModeOff,
  type BranchDirectionsResult,
  type ChatContext,
  type ChatImageRef,
  type ChatMessage,
  type Conversation,
  type ChatMode,
  type ChatSteer,
  type RunStatus,
  type SteerResult,
  type StopMode
} from '@shared/api';
import type { AssetRecord } from '@shared/types';
import { autoTitle } from '@shared/conversations';
import { newId } from '@shared/ids';
import type { StartupBrief } from '@shared/startup-brief';
import { imageAnswer, imageRef, libraryImage, ownImageAnswer } from './tools';
import { conversationMentions } from './conversation-digest';
import { MAX_MENTIONS, messageMentions, plainMentions } from '@shared/chat-mentions';
import { requestAuthority } from './scope';
import { withoutPictures, type ChatRecord } from './learning';
import { modelInfo } from './models';
import { chooseRoute, type Route, type RouteTarget } from './routing';
import { CONTINUE, continuesLowerTier, routeFacts } from '@shared/chat-route';
import { laneOf, planRuns, type RunLane } from './run-scheduler';
import { ESCALATION_TEXT } from '@shared/ai-routing';
import { turnModelText } from '@shared/turn-model';
import { planReplay, replayStart, type EarlierSummary } from '@shared/earlier-summary';
import type { ActiveRun, AuthorSave, RunDelegation, RunHost, RunSession, RunTranscript } from './orchestrator-shared';
import { STOPPED_ANSWER, codeDesignIn } from './orchestrator-prompts';
import { ConversationStore } from './orchestrator-conversations';
import { draftable } from './variations';
export { repeatedFailureSummary, plainFailure, LIMITS, addUsage, endpointGuidance, guestRunLabel } from './orchestrator-shared';
export type {
  RunSession,
  AgentLibrary,
  AgentFontLibrary,
  AgentImages,
  OrchestratorDeps,
  AgentPerf,
  RunDelegation,
  RunHost,
  AuthorSave
} from './orchestrator-shared';
export {
  MAX_ATTACHED_IMAGES,
  snapshotReadKey,
  ASK_REPEAT_NUDGE,
  pointsThroughEditor,
  claimsEdit,
  UNAPPLIED_EDIT,
  UNAPPLIED_EDIT_CHECK,
  askDestination,
  CONTENT_MODE_GUIDANCE
} from './orchestrator-prompts';

export class Orchestrator extends ConversationStore {
  /** `check`, timed as the span `name` while timing marks are on. */
  private timedCheck<T>(name: string, check: () => T): T {
    const end = this.deps.perfSpan?.(name);
    try {
      return check();
    } finally {
      end?.();
    }
  }
  /** What an attempt calls back for, looked up as it calls. */
  private readonly attemptOwner: AttemptOwner = this.ownerForAttempts();
  private ownerForAttempts(): AttemptOwner {
    const at = () => this;
    return {
      setStatus: (run, status) => this.setStatus(run, status),
      emitMessage: (run, message) => this.emitMessage(run, message),
      emitText: (run, message, added) => this.emitText(run, message, added),
      designAtStart: (run, session) => this.designAtStart(run, session),
      offeredNow: (target) => this.offeredNow(target),
      timedCheck: (name, check) => this.timedCheck(name, check),
      readConversation: (id) => this.readConversation(id),
      queueFileChange: (change) => this.queueFileChange(change),
      get opening() {
        return at().opening;
      }
    };
  }
  /** What variations and directions read and call, as it is at each look. */
  private readonly fanOutOwner: FanOutOwner = this.ownerForFanOut();
  private ownerForFanOut(): FanOutOwner {
    const at = () => this;
    return {
      get deps() {
        return at().deps;
      },
      get opening() {
        return at().opening;
      },
      get generation() {
        return at().generation;
      },
      get clears() {
        return at().clears;
      },
      get clearing() {
        return at().clearing;
      },
      get closing() {
        return at().closing;
      },
      get compacting() {
        return at().compacting;
      },
      get switchingNow() {
        return at().switchingNow;
      },
      get conversation() {
        return at().conversation;
      },
      get deleted() {
        return at().deleted;
      },
      get names() {
        return at().names;
      },
      get variationsSending() {
        return at().variationsSending;
      },
      get directionsBranching() {
        return at().directionsBranching;
      },
      switched: () => this.switched(),
      loadConversations: (opts) => this.loadConversations(opts),
      readConversation: (id) => this.readConversation(id),
      forkConversation: (...args) => this.forkConversation(...args),
      goneNow: (id) => this.goneNow(id),
      goingBeside: (id) => this.goingBeside(id),
      runIn: (id) => this.runIn(id),
      designFor: (conv, session) => this.designFor(conv, session),
      queueSave: (to) => this.queueSave(to),
      send: (...args) => this.send(...args)
    };
  }
  /** The project is closing (see close): no request may start, or it would run on past the close unstopped. */
  private closing = false;
  /** Requests admitted, counted (#5169): the order those waiting go in, but for this computer's model (run-scheduler). */
  private admissions = 0;
  /**
   * The messages of the conversation this computer's model worked on last (#5169), whose prompt its server may still
   * hold: the next local request is weighed against them. Null until one has run in this opening.
   */
  private localAnchor: string[] | null = null;
  /** The local requests whose order was fixed when this computer's model last went to a new one (run-scheduler). */
  private localBatch: string[] = [];
  /** How each request still waiting starts, by its ID (#5169): taken, once, as it starts or is cancelled. */
  private launches = new Map<string, () => void>();
  /** Stops of every request (or every one on a session) under way: nothing waiting starts until each is done. */
  private holding = 0;
  /**
   * Counts every stop of every request and every new opening (#5169): a request still being admitted across one (its
   * model being read) is turned away, as it would otherwise start after the stop that should have ended it.
   */
  private generation = 0;
  /** Some request is admitted, waiting its turn or going, in this opening or still ending from the one before. */
  get busy() {
    return this.runs.size > 0;
  }

  /** A request that may change the site is running: it holds the project, so manual edits wait. A question never does. */
  get editing() {
    return this.editRunId !== null;
  }

  /**
   * The request that may change the site, holding the project: null while none is. A question never does, nor does an
   * edit still waiting its turn (#5169).
   */
  get editRunId(): string | null {
    // A variation's request works on its own draft (#5176): the project is the author's meanwhile.
    for (const r of this.runs.values()) if (r.mode === 'edit' && r.dispatched && r.target !== 'draft') return r.id;
    return null;
  }

  /** The request being worked on (the one holding the project, if any), so a caller can stop exactly that one. */
  get runId(): string | null {
    return this.editRunId ?? [...this.runs.values()].find((r) => r.dispatched)?.id ?? null;
  }

  /**
   * A request of this opening is filed in conversation `id`, waiting or going: each takes one at a time (#5169).
   * `ending`: one whose turn has its result, still letting go and saving, counts too.
   */
  private runIn(id: string, ending = true): boolean {
    return this.openingRuns().some((r) => r.transcript.conv.id === id && (ending || !r.message.result));
  }

  /**
   * The host a request admitted in `session` works on (RunHost): the one `deps.host` binds, or `session` with the tools
   * the deps name. Null turns the request away.
   */
  /** The startup brief the project keeps, taken; or, for a variation, the one its Try variations took for them all. */
  private takeStartupBrief(session: RunSession, shared?: SharedStartupBrief): StartupBrief | null {
    if (!shared) return this.deps.takeStartupBrief?.(session) ?? null;
    if (!shared.taken) {
      shared.taken = true;
      shared.brief = this.deps.takeStartupBrief?.(session) ?? null;
    }
    return shared.brief;
  }

  private hostFor(session: RunSession): RunHost | null {
    const d = this.deps;
    if (d.host) return d.host(session);
    return {
      session,
      compileAll: d.compileAll ? () => d.compileAll!() : async () => [],
      inspectLayout: d.inspectLayout ? (pageId, width, opts) => d.inspectLayout!(pageId, width, opts) : async () => ({ issues: [] }),
      controlPreview: d.controlPreview,
      fileDiagnostics: d.fileDiagnostics,
      keptSampleContacts: d.keptSampleContacts,
      performance: d.performance,
      inspectComponent: d.inspectComponent,
      checkMotion: d.checkMotion,
      describeImage: d.describeImage,
      sources: d.sources,
      endpoints: d.endpoints,
      shopify: d.shopify,
      library: d.library,
      fontLibrary: d.fontLibrary,
      images: d.images,
      reviewEditions: d.reviewEditions,
      captureReviewEdition: d.captureReviewEdition,
      notes: d.notes
    };
  }

  /**
   * The project is closing: stop every request, then let each finish rolling back and every queued change to the stored
   * conversations land (their turns' saves among them), waiting at most `waitMs`, before forgetting this opening.
   */
  async close(waitMs = 5000) {
    this.closing = true;
    const going = [...this.runs.values()];
    // Those waiting are cancelled before anything going is stopped, so none of them starts as another ends.
    this.stop();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<void>((r) => (timer = setTimeout(r, waitMs)));
    try {
      // A request that ended badly still ends: the close goes on.
      const settled = Promise.allSettled(going.map((r) => r.ended)).then(() => this.saving);
      await Promise.race([settled, deadline]);
    } finally {
      clearTimeout(timer);
      this.closing = false;
      this.reset();
    }
  }

  reset() {
    // A request still waiting from the opening before never starts in this one: it is cancelled, saving into none. None
    // starts as each is cancelled, whatever that frees: every one waiting goes.
    this.generation++;
    this.holding++;
    try {
      for (const run of [...this.runs.values()])
        if (!run.dispatched) this.cancelWaiting(run, 'The project was closed before this request started.');
    } finally {
      this.holding--;
    }
    this.localAnchor = null;
    this.localBatch = [];
    this.conversation = null;
    this.deleted = new Set();
    this.removing = new Set();
    this.names = new Map();
    this.listedTitles = null;
    this.unsaved = new Map();
    this.unread = new Set();
    this.opening = {};
    // A request still ending is filed in no conversation of the next opening, and sends its text whole again.
    for (const run of this.runs.values()) {
      run.conversationId = '';
      run.sentText = null;
    }
    // Another project never waits on this one's transcript write.
    this.saving = Promise.resolve();
  }

  // -------------------------------------------------------------------------
  // Runs
  // -------------------------------------------------------------------------

  /** A message of `run`'s, in the conversation it was filed in. */
  private emitMessage(run: ActiveRun, m: ChatMessage, title?: string) {
    // The editor's copy of the message is this one now, its text included.
    if (m.role === 'assistant') run.sentText = { id: m.id, text: m.text };
    this.deps.emit({
      runId: run.id,
      conversationId: run.conversationId,
      kind: 'message',
      message: structuredClone(this.messageForDisplay(run, m)),
      ...(title !== undefined ? { title } : {})
    });
  }

  /**
   * `run`'s turn's text, sent as the piece it gained when it only grew since the editor was last sent it (the run's own
   * `sentText`): a reply sent whole on every token would cost the square of its length to send (#974). Any other change
   * is sent whole. `added`: what the turn's text just gained, when what it had before was the text last sent (the
   * stream knows).
   */
  private emitText(run: ActiveRun, m: ChatMessage, added?: string) {
    const was = run.sentText?.id === m.id ? run.sentText.text : '';
    run.sentText = { id: m.id, text: m.text };
    const piece = added ?? (was.length > 0 && m.text.length > was.length && m.text.startsWith(was) ? m.text.slice(was.length) : null);
    const at = m.text.length - (piece?.length ?? 0);
    this.deps.emit({
      runId: run.id,
      conversationId: run.conversationId,
      kind: 'text',
      ...(piece !== null && at > 0 ? { text: piece, at } : { text: m.text })
    });
  }

  private setStatus(run: ActiveRun, status: RunStatus) {
    run.status = status;
    // Only these are work, and never after either Stop, whose way out may still report a check (#6942).
    const stopped = run.keeping || run.abort.signal.aborted;
    const working = ['preparing', 'running', 'validating', 'repairing'].includes(status) && !stopped;
    if (working) run.workingSince ??= Date.now() - (run.workedMs ?? 0);
    else if (run.workingSince !== undefined) {
      run.workedMs = Date.now() - run.workingSince;
      run.workingSince = undefined;
    }
    this.deps.emit({
      runId: run.id,
      conversationId: run.conversationId,
      kind: 'status',
      status,
      mode: run.mode,
      ...(run.workingSince !== undefined ? { workingSince: run.workingSince } : {}),
      ...(this.saveable(run) ? { saveable: true } : {}),
      ...(run.capturing ? { capturing: true } : {}),
      ...(run.keeping && !run.message.result ? { keeping: true } : {}),
      ...(status === 'queued' && run.position !== undefined ? { position: run.position } : {}),
      ...(run.target ? { target: run.target } : {})
    });
  }

  /**
   * Start each waiting request that may start now, and tell those still waiting where they stand (#5169): see
   * run-scheduler. Each one is claimed before anything is awaited, so two calls never start the same request, or two
   * that need the same thing. Nothing starts while the project closes or every request is being stopped.
   */
  private pump() {
    if (this.holding || this.closing || !this.launches.size) return;
    const runs = [...this.runs.values()];
    const plan = planRuns(
      runs.map((r) => ({
        id: r.id,
        mode: r.mode,
        lane: r.lane,
        started: r.dispatched,
        seq: r.seq,
        prefix: r.prefix,
        ...(r.target ? { target: r.target } : {})
      })),
      this.localAnchor,
      this.localBatch
    );
    this.localBatch = plan.batch;
    for (const id of plan.start) {
      const run = this.runs.get(id);
      // Admitted in an opening that has closed since: it never starts in this one.
      if (run && run.transcript.opening !== this.opening) {
        this.cancelWaiting(run, 'The project was closed before this request started.', true);
        continue;
      }
      const launch = this.launches.get(id);
      this.launches.delete(id);
      try {
        launch?.();
      } catch (e) {
        // One that could not start never keeps the others from starting.
        console.error('AI request could not start', e);
      }
    }
    for (const { id, position } of plan.waiting) {
      const run = this.runs.get(id);
      if (!run || run.dispatched || run.position === position) continue;
      run.position = position;
      try {
        this.setStatus(run, 'queued');
      } catch (e) {
        // Where it stands is told again as it moves up; it waits all the same.
        console.error('AI request place could not be told', e);
      }
    }
  }

  /**
   * End request `run`, still waiting its turn (#5169), before it starts: its turn says why (`summary`) and is saved,
   * and the requests after it move up. `failed`: it could not start (its project closed); otherwise it was cancelled.
   * Nothing it would have held is let go, as it held nothing. Once only.
   */
  private cancelWaiting(run: ActiveRun, summary: string, failed = false) {
    if (run.dispatched || !this.launches.delete(run.id)) return;
    const status: RunStatus = failed ? 'failed' : 'cancelled';
    run.steerable = false;
    run.message.result = { status, summary, changes: [], validation: [], canUndo: false };
    if (run.message.model) run.message.model.unanswered = true;
    // A teacher's turn (#4919) keeps the teacher it was admitted for, so its conversation stays the teacher's own.
    else if (run.teacher && run.recipient?.model)
      run.message.model = {
        provider: run.recipient.provider,
        id: run.recipient.model,
        label: run.recipient.model,
        ...(run.recipient.localServer ? { localServer: run.recipient.localServer } : {}),
        unanswered: true
      };
    // Ended before anything is told of it, so a listener that throws never leaves it in the registry, or its end unsettled.
    if (this.runs.get(run.id) === run) this.runs.delete(run.id);
    // A variation's draft, and anything prepared of it, go with it (#5176).
    const disposed = run.dispose?.().catch(() => undefined);
    const saved = this.queueSave(run.transcript);
    void Promise.allSettled([saved, disposed]).then(() => run.finish?.());
    // Told after: one listener that throws keeps neither the rest from hearing nor the next waiting from going.
    const tell = (what: () => void) => {
      try {
        what();
      } catch (e) {
        console.error('AI request end could not be told', e);
      }
    };
    tell(() => run.learn?.({ type: 'stop' }));
    tell(() => this.setStatus(run, status));
    tell(() => this.emitMessage(run, run.message));
    tell(() => run.learn?.({ type: 'outcome', status, message: run.message }));
    tell(() => this.deps.onBusyChange(this.runs.size > 0));
    this.pump();
  }

  /**
   * Admit a save of the author's held edit while request `runId` waits for their answer (#1281), or null when it does
   * not: it is working, stopping, or asking the app's own question about where forms send. The answer waits for every
   * save admitted before it, so the model hears of each: `done` says what one changed, or null when nothing was saved.
   */
  admitSave(runId: string): { done: (edit: AuthorSave | null) => void } | null {
    const run = this.runs.get(runId);
    if (!run || !this.saveable(run)) return null;
    return this.admitted(run);
  }

  /**
   * Admit an image the author is adding as their answer to question `questionId` of request `runId` (#1968), or null
   * when that question is not the one waiting: answered, replaced by another, stopped, or one a picture never answers
   * (about scope or where forms send). Never for a live-session guest's request, whose model the host's library would
   * reach. `edit` says the image is saved beside the request, as a held edit is; otherwise (an Ask, or an edit request
   * that let the project go with a History step) it is an ordinary import.
   */
  admitAnswerImage(runId: string, questionId: string): { edit: boolean; done: () => void } | null {
    const run = this.runs.get(runId);
    const pending = run ? run.pendingQuestion : null;
    // Nor a variation's (#5176): an image added now goes into the site's Assets, which its draft never sees.
    if (
      !run ||
      !pending ||
      pending.id !== questionId ||
      run.delegation ||
      run.target === 'draft' ||
      run.status !== 'awaiting-input' ||
      run.abort.signal.aborted
    )
      return null;
    const q = run.message.questions?.find((x) => x.id === questionId);
    if (!q || q.widen || q.formRouting) return null;
    const edit = this.saveable(run);
    const admitted = this.admitted(run);
    return { edit, done: () => admitted.done(null) };
  }

  /** Hold the answer to `run`'s waiting question until the save admitted now is done. */
  private admitted(run: ActiveRun): { done: (edit: AuthorSave | null) => void } {
    const pending = run.pendingQuestion!;
    let finish!: () => void;
    const finished = new Promise<void>((r) => (finish = r));
    pending.saving.add(finished);
    let settled = false;
    return {
      done: (edit) => {
        if (settled) return;
        settled = true;
        if (edit) pending.edits.push(edit);
        pending.saving.delete(finished);
        finish();
      }
    };
  }

  /**
   * `conversationId` is the conversation the message was written in; it is sent only if that one is still open.
   * `delegation`: the request is a live-session collaborator's (RunDelegation), made by the host's main process alone.
   */
  async send(
    text: string,
    context: ChatContext,
    conversationId?: string,
    recipient?: unknown,
    delegation?: RunDelegation,
    variation?: { conv: Conversation; startupBrief?: SharedStartupBrief }
  ): Promise<{ ok: boolean; runId?: string; message?: string }> {
    // What a stop or a close turns away: a request still being admitted when either comes is never admitted after it.
    const generation = this.generation;
    const opening = this.opening;
    // The designs put on the site so far (#5170): one put there while this is checked was not what it was written for.
    const designs = this.deps.session()?.checkouts;
    // One being put there as this is sent goes first: the request is checked against what it leaves.
    if (this.switchingNow) await this.switched();
    // A collaborator's request goes now or not at all (#5169): their session follows one request of theirs at a time.
    const idle = { ok: false, message: 'The AI is already working on a request.' };
    if (delegation && this.runs.size) return idle;
    // Each conversation takes one request at a time: the next one there is the editor's to queue behind it.
    const working = { ok: false, message: 'The AI is already working on a request in this conversation.' };
    if (this.closing) return { ok: false, message: 'The project is closing.' };
    const clearing = { ok: false, message: 'The conversation history is being cleared. Send your message again in a moment.' };
    if (this.clearing) return clearing;
    const compacting = { ok: false, message: 'The conversation is being compacted. Send your message again in a moment.' };
    if (this.compacting) return compacting;
    const session = this.deps.session();
    if (!session) return { ok: false, message: 'Open a project first.' };
    // A project another app is editing can still be asked about: a question writes nothing. A newer format is
    // not read reliably here, so it takes no requests at all.
    if (session.readOnly && !(context?.mode === 'ask' && session.readOnly.canUnlock))
      return { ok: false, message: session.readOnly.reason };
    if (!variation && !this.conversation) {
      await this.loadConversations();
      // Checked again: a request or a clear may have started while the list was loading.
      if (delegation && this.runs.size) return idle;
      if (this.clearing) return clearing;
      if (this.compacting) return compacting;
    }
    // A variation's request (#5176) goes in its own conversation, which is not the open one.
    const conv = variation?.conv ?? this.conversation!;
    /** The conversation it is sent in is still where it goes: the open one, or a variation's, not deleted since. */
    const here = () => (variation ? !this.goneNow(conv.id) && this.opening === opening : this.conversation === conv);
    if (conversationId !== undefined && conv.id !== conversationId)
      return { ok: false, message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.' };
    if (this.runIn(conv.id, false)) return working;
    // A variation whose request Try variations is still sending is that request's to start (#5176).
    if (!variation && this.variationsSending.has(conv.id)) return working;
    const unreadable = shapeRefusal(text, context, session, delegation, recipient);
    if (unreadable) return unreadable;
    // A request about a component edited everywhere names a component design the project still has, and anything
    // selected with it is one of that design's own nodes: the run is limited to what the author saw.
    if (context.component) {
      const def = Object.hasOwn(session.state.components, context.component.id)
        ? session.state.components[context.component.id]
        : undefined;
      // Only a project's own copy: a theme's original is changed through the copy "Edit everywhere" makes. A project
      // code component open in Component Studio is edited through its source, as a whole (#1410).
      const code = def?.kind === 'code' && def.owner === 'project';
      if (!code && (def?.kind !== 'managed' || def.owner !== 'project' || !def.tree))
        return {
          ok: false,
          message: `${context.component.name || 'That component'} is no longer in the site. Choose what to change, then send again.`
        };
      if (code && context.selection) return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      // Its source changes only with Developer mode: an edit (a Continue or Try again too) waits for it to be on. A
      // collaborator never sends a component, and a question changes nothing.
      if (code && context.mode !== 'ask' && !((await this.deps.codeEnabled?.()) ?? true))
        return { ok: false, message: codeModeOff(def!.name) };
      // Checked again, as after loading the conversations: something may have started or changed while the setting was read.
      if (code && this.runIn(conv.id, false)) return working;
      if (code && delegation && this.runs.size) return idle;
      if (code && this.clearing) return clearing;
      if (code && this.closing) return { ok: false, message: 'The project is closing.' };
      if (code && !codeDesignIn(session.state, context.component.id))
        return {
          ok: false,
          message: `${context.component.name || 'That component'} is no longer in the site. Choose what to change, then send again.`
        };
      if (code && (!here() || this.deps.session() !== session))
        return { ok: false, message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.' };
      if (context.selection && (context.selection.owner.kind !== 'component' || context.selection.owner.id !== def.id))
        return { ok: false, message: 'Your message could not be read. Try sending it again.' };
      if (context.selection && !Object.hasOwn(def!.tree!.nodes, context.selection.instancePath[0] ?? context.selection.nodeId))
        return {
          ok: false,
          message: `${context.selectionLabel || 'The selected element'} is no longer in ${def.name}. Choose what to change, then send again.`
        };
    }
    const off = targetRefusal(context, session);
    if (off) return off;
    const parts = readParts(text, context, session, delegation, recipient);
    if (!parts.ok) return parts;
    const { mentions, intended } = parts;
    const runId = newId('run');
    const { userMsg, stored } = requestMessageOf(text, context, parts);
    const assistant: ChatMessage = { id: newId('m'), role: 'assistant', text: '', time: new Date().toISOString(), runId, activities: [] };
    // A collaborator's turn says whose it is, in the host's conversation and on the guest's (#769).
    if (delegation) userMsg.guest = assistant.guest = { name: delegation.guestName, id: delegation.grantId };
    // The conversation before this request: its older messages as the stored summary, extended by any that have
    // left the replayed window since (built once for a conversation that has none), and the recent ones in full.
    // A collaborator's request hears only its own earlier turns, never the author's (nor their summary), which it could
    // otherwise ask the model to repeat.
    // Nor does the author's request hear a guest's turns: a guest's words are never replayed as the author's own, to a
    // run with the author's reach.
    // A compaction started while this request was being checked is saved, or put back, before any request goes (#4543).
    if (this.compacting) return compacting;
    const earlier = delegation ? conv.messages.filter((m) => m.guest?.id === delegation.grantId) : conv.messages.filter((m) => !m.guest);
    // The turns this request is sent after: another admitted in this conversation meanwhile would be missing from it.
    const turns = conv.messages.length;
    // The author's compactions (#4543) start the replayed window later; a collaborator's requests have none of their own.
    const replay = delegation ? { summary: null, start: replayStart(earlier) } : planReplay(earlier, conv.earlierSummary, conv.compactions);
    if (!delegation) {
      if (replay.summary) conv.earlierSummary = replay.summary;
      else delete conv.earlierSummary;
    }
    // The request a "continue" carries on with, read from the whole conversation: a long run of "continue"
    // messages can push it out of the history the model sees.
    // A saved request whose text cannot be read is not one to carry on with.
    const prior = [...earlier].reverse().find((m) => m.role === 'user' && typeof m.text === 'string' && !CONTINUE.test(m.text));
    const request = prior?.text;
    // A Create component request goes on building a component, however many times it is told to continue.
    const requestTask = prior?.context?.task === 'component' ? ('component' as const) : undefined;
    carryCaptures(userMsg, stored, context, parts, earlier, session, delegation);
    // Make it my own (#3478) is never carried on: told to continue, it would run as an ordinary request with its words.
    // Nor is "continue" sent as a Make it my own request itself (an old card's Continue): it would start a second design.
    const rebuiltPrior =
      context.task === 'rebuild'
        ? context.rebuild
        : prior?.context?.task === 'rebuild' && !context.task
          ? prior.context.rebuild
          : undefined;
    if (CONTINUE.test(text) && rebuiltPrior)
      return {
        ok: false,
        message: `Make it my own isn’t continued. Say what you want changed in your own words, or choose Make it my own on “${typeof rebuiltPrior.name === 'string' ? rebuiltPrior.name : 'the theme component'}” again.`
      };
    // Where the request goes, read before it is admitted (#5169): what it holds as it runs, and so when it may start,
    // depends on it. A chat that routes automatically (#3866) goes to the tier routing chooses for it now, and hands on
    // only as that route says. Without a route (a collaborator's request, no tiers to choose from, or the tiers could not
    // be read) it goes to the free tier the composer showed, never to whatever model Settings name. A request that names
    // no model goes to the one Settings name now, bound so that it never goes to another once it starts.
    const mode: ChatMode = context.mode === 'ask' ? 'ask' : 'edit';
    /**
     * Teacher mode (#4919, teacher.ts): every author request goes to the open model that teaches, whatever the composer
     * or Settings name, never routed or handed on. Only in a conversation that model has answered alone: an earlier
     * turn by another model would be in what the teacher is sent, and so in what its recordings teach. A collaborator's
     * request is not taught.
     */
    const teaching = this.deps.teacher?.() ?? null;
    if (teaching) {
      if ('error' in teaching) return { ok: false, message: teaching.error };
      if (delegation) return { ok: false, message: TEACHER_ONLY_AUTHOR };
      // The same model on the same host: another teacher of a later launch is another model. A turn left unanswered,
      // or with no model named, counts too: its request is still in the history the teacher would be sent.
      const other = (m: (typeof earlier)[number]) =>
        m.role === 'assistant' && (!m.model || m.model.localServer !== teaching.localServer || m.model.id !== teaching.model);
      if (earlier.some(other)) return { ok: false, message: TEACHER_OWN_CONVERSATION };
      // A conversation the request names is told to the model in digest, with its answers: whoever gave them.
      if (conversationMentions(mentions).length) return { ok: false, message: TEACHER_NO_CONVERSATIONS };
      // The composer promised this computer, or a server the author named, alone: the teacher is a hosted model, so
      // nothing is sent. A driven launch's local server is its driver's stand-in, which no author reads.
      const localPick = intended?.provider === 'local' && intended.localServer !== teaching.localServer;
      if (intended?.onDevice || (localPick && !this.deps.automated)) return { ok: false, message: TEACHER_NOT_ON_DEVICE };
    }
    const routed = !teaching && !!intended?.routed && !delegation && !!this.deps.routes;
    const named = teaching ?? (!intended ? null : intended.routed ? { provider: intended.provider, model: intended.model } : intended);
    // A request whose turn here has its result is still letting go of what it held: the next one goes in once it has
    // (a follow-up the editor sends as soon as it hears the result), so it never refuses a thread that is done.
    const ending = this.openingRuns().find((r) => r.transcript.conv.id === conv.id);
    if (ending) await ending.ended;
    const planned = routed ? await this.planRoute(session, mode, userMsg, earlier, conv.id) : null;
    // Offline with no model on this computer to take it (#5178): nothing can, so it is never sent to the free tier.
    if (planned === 'offline') return { ok: false, message: OFFLINE_UNROUTED };
    const route = planned;
    const bound = named ?? (routed || !this.deps.defaultRecipient ? null : await this.deps.defaultRecipient().catch(() => null));
    // A request bound to a model over the network is not sent while the computer is offline (#5178), routed or not:
    // refused before it is admitted, it stays where the author sent it from.
    const destination = route ? route.start.recipient : bound;
    if (destination && destination.provider !== 'local' && this.deps.offline?.())
      return { ok: false, message: route ? OFFLINE_UNROUTED : OFFLINE_REMOTE };
    // Checked again once it is read: the project, the open conversation or a stop may have moved on meanwhile, and a
    // request admitted now goes in without another wait.
    if (this.closing) return { ok: false, message: 'The project is closing.' };
    if (this.clearing) return clearing;
    if (this.compacting) return compacting;
    if (this.generation !== generation)
      return { ok: false, message: 'The AI was stopped, so your message was not sent. It is still in the message box.' };
    if (this.deps.session() !== session || this.opening !== opening || !here())
      return { ok: false, message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.' };
    if (this.runIn(conv.id) || conv.messages.length !== turns) return working;
    if (delegation && this.runs.size) return idle;
    // A routed request holds this computer's model if any tier it may go to runs there.
    const lane: RunLane = route
      ? [route.start, route.escalate].some((t) => !!t && laneOf(t.recipient) === 'local')
        ? 'local'
        : 'hosted'
      : // A request Settings could not name a model for may go anywhere once it starts, this computer's model too.
        !bound && !named && !routed && this.deps.defaultRecipient
        ? 'local'
        : laneOf(bound);
    // Named by its first request with words in it, unless the author has named it.
    const titled = conv.named || conv.messages.some((m) => m.role === 'user' && typeof m.text === 'string' && m.text.trim());
    // A request works on the design of the conversation it is sent in (#5170): one open to be read while another's
    // design held the site, or a new one whose first request this is, has the site first, once the request is known to
    // be one that can go. A collaborator's never gives the site another design. While a request in another conversation
    // is going, which holds the site's design, it is sent as it is (#5169): its own design is put there as it starts.
    // A new conversation given the site for this request (nothing to put there: it takes it as it is) gives it back to
    // the one it was taken from if the request is not sent after all, as it then has nothing in it.
    let handBack = (r: { ok: boolean; message: string }) => r;
    const elsewhere = !!session.branchNow && session.branchNow() !== conv.id && this.goingBeside(conv.id);
    // A collaborator's question is about the preview they see, whichever conversation the host has open.
    const asIs = !!delegation && mode === 'ask';
    // An edit of a conversation whose design is not on the site works on a draft of that design (#5176), never the
    // site: a variation's always, and the author's own in a conversation with a design of its own, opened to be read
    // while the site holds another's, whether or not another request is going. Anything a draft can't hold (a
    // component's design, a post, a layout) has its design put on the site as it did, and so does a request with a
    // selection: what is selected on the canvas belongs to the design the site shows.
    const draft =
      !!this.deps.variation &&
      mode === 'edit' &&
      !delegation &&
      draftable(context) &&
      (!!variation || (!!session.branchNow && session.branchNow() !== conv.id && !!session.branchHead?.(conv.id) && !context.selection));
    if (variation && !draft) return { ok: false, message: 'That request can’t be tried as a variation.' };
    if (session.branchNow && session.branchNow() !== conv.id && !elsewhere && !asIs && !draft) {
      const unloaded = await this.designFor(conv, session, !!delegation, context?.mode === 'ask');
      if (unloaded) return { ok: false, message: unloaded };
      handBack = (r) => {
        if (!conv.messages.length) void session.giveBack?.(conv.id).catch(() => undefined);
        return r;
      };
      // Checked again: a request, a clear, a stop or a switch may have come while it waited its turn.
      if (this.runIn(conv.id) || conv.messages.length !== turns) return handBack(working);
      if (delegation && this.runs.size) return handBack(idle);
      if (this.generation !== generation)
        return handBack({ ok: false, message: 'The AI was stopped, so your message was not sent. It is still in the message box.' });
      if (this.closing) return handBack({ ok: false, message: 'The project is closing.' });
      if (this.clearing) return handBack(clearing);
      if (this.compacting) return handBack(compacting);
      if (this.conversation !== conv || this.deps.session() !== session)
        return handBack({
          ok: false,
          message: 'That conversation is no longer open, so your message was not sent. It is still in the message box.'
        });
    }
    // Where its steps reach the project and its preview, bound now (#5167): never whichever project is open at a step.
    // A draft's (#5176) is a draft of its conversation's design, with its own preview, let go of once the request ends.
    let host: RunHost | null;
    let dispose: (() => Promise<void>) | undefined;
    if (draft) {
      const made = await this.deps.variation!(session, conv.id).catch((e: unknown) => ({
        error: e instanceof Error ? e.message : String(e)
      }));
      if ('error' in made) return { ok: false, message: made.error };
      host = made.host;
      // Let go of once, however many ways the request ends (cancelled waiting, its end, a refusal now).
      let disposing: Promise<void> | null = null;
      dispose = () => (disposing ??= made.dispose());
      // Checked again once it is made: the project, the conversation or a stop may have moved on meanwhile.
      const moved = this.closing
        ? 'The project is closing.'
        : this.clearing
          ? clearing.message
          : this.compacting
            ? compacting.message
            : this.generation !== generation
              ? 'The AI was stopped, so your message was not sent. It is still in the message box.'
              : this.deps.session() !== session || this.opening !== opening || !here()
                ? 'That conversation is no longer open, so your message was not sent. It is still in the message box.'
                : this.runIn(conv.id) || conv.messages.length !== turns
                  ? working.message
                  : null;
      // A page asked about is one the draft has: its conversation's design may have none by that ID.
      const missing =
        !moved && context.scope === 'page' && !Object.hasOwn(host.session.state.pages, context.pageId)
          ? `${context.pageTitle || 'That page'} isn’t in this conversation’s design. Choose a page it has, then send again.`
          : null;
      if (moved || missing) {
        await dispose().catch(() => undefined);
        return { ok: false, message: (moved ?? missing)! };
      }
    } else host = this.hostFor(session);
    if (!host)
      return handBack({ ok: false, message: 'The project changed, so your message was not sent. It is still in the message box.' });
    // Checked in the same moment the request is installed: a design put on the site since it was sent (another's
    // opened, or an Undo across a switch) is not what an edit, or a collaborator's question about their preview, was
    // written for. The author's question is about the site as it is.
    if (!draft && (mode === 'edit' || delegation) && session.checkouts !== designs)
      return handBack({
        ok: false,
        message: 'The site’s design changed while your message was being sent, so it was not sent: check it still fits, then send it again.'
      });
    // The last moment the request can be turned away: from here it is the collaborator's run, with nothing awaited
    // between taking it and installing it, so nothing the host decides meanwhile can slip past.
    const refusal = delegation?.accept(runId);
    if (refusal) return handBack({ ok: false, message: refusal });
    // What the author told the startup chat (#5341) goes with their first request admitted from here, once: never a
    // collaborator's. The variations of one Try variations share it, taken as the first of them is admitted.
    // Nor in teacher mode: the brief was written with another model, whose words a teacher's request would carry.
    const startupBrief = delegation || teaching ? null : this.takeStartupBrief(session, variation?.startupBrief);
    // Sent in, it is the conversation whose design the site holds, whichever was shown as the project opened.
    if (!elsewhere && !asIs && !draft) this.knownOwner(conv);
    conv.messages.push(userMsg, assistant);
    if (!titled && text.trim()) conv.title = autoTitle(plainMentions(text));
    const transcript: RunTranscript = {
      opening: this.opening,
      session,
      dir: session.local('sessions', 'chat'),
      conv,
      deleted: this.deleted,
      names: this.names
    };
    const recorder = this.deps.learning?.() ?? null;
    const learned = conv.id;
    const learn = recorder
      ? (record: ChatRecord) => {
          try {
            recorder.record(learned, { ...withoutPictures(record), runId, ...(userMsg.guest ? { guest: userMsg.guest } : {}) });
          } catch {
            // Recording never reaches the run.
          }
        }
      : null;
    let ended!: () => void;
    const active: ActiveRun = {
      id: runId,
      host,
      sentText: null,
      ended: new Promise<void>((r) => (ended = r)),
      delegation: delegation ?? null,
      mode,
      abort: new AbortController(),
      keep: new AbortController(),
      acted: false,
      // Until it starts, which is at once when nothing it needs is held (see pump).
      status: 'queued',
      pendingQuestion: null,
      steerable: true,
      authorEdits: [],
      message: assistant,
      conversationId: conv.id,
      designs,
      ...(elsewhere && !draft ? { designLater: true } : {}),
      // A draft's is checked as it starts against the draft, as one that waited its turn is against the site.
      ...(draft ? { target: 'draft' as const, dispose, waited: true } : {}),
      reached: false,
      recipient: bound,
      routed,
      route,
      transcript,
      learn,
      teacher: learn ? (recorder?.teacher ?? null) : null,
      teacherNote: learn ? (recorder?.teacherNote ?? null) : null,
      teacherRunbook: !!learn && recorder?.teacherRunbook === true,
      ...(learn && recorder?.frontierLevel ? { teacherFrontier: recorder.frontierLevel } : {}),
      dispatched: false,
      lane,
      seq: this.admissions++,
      prefix: [...earlier.map((m) => m.id), userMsg.id, assistant.id],
      ...(startupBrief ? { startupBrief } : {}),
      finish: () => ended()
    };
    // What an edit is limited to, as the project is now: one that waits its turn checks it again as it starts.
    const authority = mode === 'edit' ? requestAuthority(stored, host.session.state) : null;
    if (authority?.kind === 'selection') active.selected = { part: !!authority.part };
    learn?.({ type: 'user', mode: active.mode, project: session.dir, message: userMsg });
    this.runs.set(runId, active);
    this.launches.set(runId, () => {
      try {
        this.dispatch(active);
      } finally {
        // Its end is installed whatever telling the editor it started does: it always ends, and lets go.
        this.carryOut(active, userMsg, assistant, earlier, replay.summary, replay.start, request, requestTask);
      }
    });
    try {
      this.deps.onBusyChange(true);
      // The first request with words names the conversation: the editor's header shows that name at once.
      this.emitMessage(active, userMsg, !titled && text.trim() ? conv.title : undefined);
      this.emitMessage(active, assistant);
    } catch (e) {
      // Admitted all the same: it starts, or waits its turn, whatever telling the editor did.
      console.error('AI request could not be told', e);
    }
    // It starts now if nothing it needs is held, and otherwise waits its turn, saying where it stands (#5169).
    this.pump();
    if (!active.dispatched) active.waited = true;
    return { ok: true, runId };
  }
  /** Try variations (#5176) of a request, each in a conversation of its own: see orchestrator-variations.ts. */
  tryVariations(
    text: unknown,
    context: ChatContext,
    count: unknown,
    conversationId?: string,
    recipient?: unknown
  ): ReturnType<typeof tryVariations> {
    return tryVariations(this.fanOutOwner, text, context, count, conversationId, recipient);
  }

  /** Branch the design directions (#5179) of a reply, each in a conversation of its own: see orchestrator-variations.ts. */
  branchDirections(
    conversationId: unknown,
    messageId: unknown,
    directionIds: unknown,
    recipient?: unknown,
    current: () => boolean = () => true
  ): Promise<BranchDirectionsResult> {
    return branchDirections(this.fanOutOwner, conversationId, messageId, directionIds, recipient, current);
  }

  /**
   * Request `run` starts (pump): from here it holds what it needs (the project for an edit, this computer's model for a
   * local one) until it has ended, and a local one's conversation is what that model holds next.
   */
  private dispatch(run: ActiveRun) {
    run.dispatched = true;
    delete run.position;
    if (run.lane === 'local') this.localAnchor = run.prefix;
    // The editor learns the request is running, and in which thread, from its status: sent at once, before the model
    // is set up (a local server can take a while), so it can be shown and stopped from the start.
    this.setStatus(run, 'preparing');
    this.deps.onBusyChange(true);
  }

  /** Carry request `run` out, now it has started, and end it however that goes: its turn saved, the next one let in. */
  private carryOut(
    active: ActiveRun,
    userMsg: ChatMessage,
    assistant: ChatMessage,
    earlier: ChatMessage[],
    summary: EarlierSummary | null,
    start: number,
    request: string | undefined,
    requestTask: 'component' | undefined
  ) {
    const runId = active.id;
    void this.execute(active, userMsg, assistant, earlier, summary, start, request, requestTask)
      .catch((e: Error) => console.error('AI request failed', e))
      // oxlint-disable-next-line typescript/no-misused-promises -- finally waits for the promise its callback returns
      .finally(async () => {
        try {
          // A request that ended without a result (its rollback threw) still ends: nothing may wait on it.
          if (!assistant.result) {
            if (!active.reached && assistant.model) assistant.model.unanswered = true;
            assistant.result = {
              status: 'failed',
              summary: 'Something went wrong while ending this request. Check the project before going on.',
              changes: [],
              validation: [],
              canUndo: false
            };
            this.setStatus(active, 'failed');
            this.emitMessage(active, assistant);
          }
          // The run's outcome, however it ended: the turn as it was left, with its result, changes and checks.
          active.learn?.({ type: 'outcome', status: assistant.result.status, message: assistant });
          // The design state the turn left (#5168), for a fork from it later: one its commit recorded is kept. Queued
          // before the project's next change can be, so it is the project as the turn left it, and recorded before
          // the transcript that ends with the turn is saved, so a reply on disk always has its state.
          // A variation's (#5176) recorded its state as its draft was kept, if it was: the site's is not its own.
          const noted =
            active.transcript.opening === this.opening && active.target !== 'draft'
              ? active.transcript.session.noteTurnState?.(runId, active.transcript.conv.id).catch(() => undefined)
              : undefined;
          // Its draft, and the pages prepared of it, go now it has kept its changes or rolled them back: started at once,
          // waited for before the request is said to have ended (finally, below).
          void active.dispose?.().catch(() => undefined);
          // Only this run's own entry goes: the registry never loses another request's.
          if (this.runs.get(runId) === active) this.runs.delete(runId);
          // A thread that gained a turn while another was open has something new to read there (#5169), until opened.
          // One the author stopped has nothing they haven't seen, and one whose project closed belongs to no thread now.
          const thread = active.transcript.conv.id;
          if (assistant.result.status !== 'cancelled' && active.transcript.opening === this.opening && this.conversation?.id !== thread)
            this.unread.add(thread);
          // Queued before the app hears it is idle, so nothing it does on hearing that can land ahead of the save.
          // The project may have closed meanwhile; a chat log that cannot be written is not worth an unhandled error.
          const saved = this.queueSave(active.transcript, noted);
          this.deps.onBusyChange(this.runs.size > 0);
          // What it held is free: the next request waiting for it starts, once it has rolled back or kept its changes.
          this.pump();
          await saved;
        } finally {
          // However the end went (one of its steps threw), a variation's draft and isolated pages are gone before Stop,
          // or anything else waiting on the request, hears it has ended.
          await active.dispose?.().catch(() => undefined);
          active.finish?.();
        }
      });
  }

  /** Stop every request going (the project is closing, or the app is stopping the AI), or only those working on `session`. */
  stop(session?: RunSession) {
    // A request still being admitted (its model being read) is turned away too, and nothing waiting starts as each
    // one going is stopped: those waiting for the same project are cancelled with them.
    this.generation++;
    this.holding++;
    try {
      // A variation's request works on a draft of `session`'s project (#5176): it is that project's too.
      for (const run of [...this.runs.values()])
        if (!session || run.host.session === session || run.transcript.session === session) this.halt(run);
    } finally {
      this.holding--;
    }
    this.pump();
  }

  /**
   * Stop `run`: its question, if one waits, is answered as stopped, exactly once. One still waiting its turn (#5169) is
   * cancelled there and then, as it has nothing to undo.
   */
  private halt(run: ActiveRun) {
    if (!run.dispatched) return this.cancelWaiting(run, 'Canceled before it started.');
    if (run.status !== 'stopping') run.learn?.({ type: 'stop' });
    run.keeping = false;
    this.setStatus(run, 'stopping');
    run.steerable = false;
    run.abort.abort();
    const pending = run.pendingQuestion;
    run.pendingQuestion = null;
    pending?.resolve(STOPPED_ANSWER);
  }

  /**
   * Stop `run` and keep what it has finished (#6943): its model and its reads end at once, a change in hand lands, and the
   * run checks and keeps its work as at a limit (stopAsAsked). halt can still follow, and undoes it. One whose Stop undoes
   * nothing (it waits its turn, only answers a question, or kept its changes already) is stopped as ever, and so is one
   * that has not yet begun anything to keep.
   */
  private haltKeeping(run: ActiveRun) {
    if (run.abort.signal.aborted || run.keep.signal.aborted) return;
    if (!run.dispatched || run.mode === 'ask' || run.capturing) return this.halt(run);
    run.learn?.({ type: 'stop', keep: true });
    run.keeping = true;
    run.steerable = false;
    const pending = run.pendingQuestion;
    run.pendingQuestion = null;
    // It waits for no answer now, and is never shown as being undone.
    this.setStatus(run, run.status === 'awaiting-input' ? 'running' : run.status);
    if (!run.acted) {
      run.abort.abort();
      return pending?.resolve(STOPPED_ANSWER);
    }
    run.keep.abort();
    if (!pending) return;
    // What the author is saving beside the question reaches the project before it is checked (see answer).
    const settle = () => {
      run.authorEdits = pending.edits;
      pending.resolve(STOPPED_ANSWER);
    };
    if (!pending.saving.size) return settle();
    const undone = new Promise<void>((r) => run.abort.signal.addEventListener('abort', () => r(), { once: true }));
    void Promise.race([Promise.all(pending.saving), undone]).then(settle);
  }

  /**
   * Stop request `runId` and resolve once it has ended and the app was told. `undo`: its changes are rolled back (or
   * kept, when a file changed outside the app). `keep` (#6943): what it finished is checked and kept, or rolled back when
   * it has errors or breaks the preview. A request that already ended, or one unknown here, is left alone: `stopped` is
   * false and nothing was stopped. Every other request goes on.
   */
  async stopRun(runId: string, how: StopMode = 'undo'): Promise<{ stopped: boolean; status?: RunStatus }> {
    const run = this.runs.get(runId);
    if (!run) return { stopped: false };
    if (how === 'keep') this.haltKeeping(run);
    else this.halt(run);
    await run.ended;
    return { stopped: true, status: run.message.result?.status ?? 'failed' };
  }

  /**
   * Answer the question the run is waiting on. The answer names that question, so one meant for an earlier
   * question (a double click, a reply typed as the next question appeared) is refused rather than misfiled.
   */
  answer(runId: string, questionId: string, answer: string | { assetId: string }): boolean {
    const run = this.runs.get(runId);
    const pending = run ? run.pendingQuestion : null;
    if (!run || !pending || pending.id !== questionId || run.abort.signal.aborted) return false;
    const q = run.message.questions?.find((x) => x.id === questionId);
    // An image answer is a library image still in the project: one the question offered, or the author's own (picked
    // from Assets or added just now, #1968), which the turn keeps by name since the question never listed it. A refused
    // one leaves the question waiting. Typed text is the user's own answer, even if it reads like an asset ID.
    let chosen: ChatImageRef | undefined;
    let own: AssetRecord | null = null;
    if (typeof answer !== 'string') {
      // A question about scope or where forms send is answered in words or by its own choices, never with a picture.
      if (q?.widen || q?.formRouting) return false;
      const id = answer && typeof answer === 'object' ? (answer as { assetId?: unknown }).assetId : undefined;
      // An image of the project the run works on, never another one opened meanwhile.
      const record = libraryImage(run.host.session.state, id);
      if (!record) return false;
      chosen = q?.images?.find((i) => i.assetId === record.id);
      if (!chosen) {
        own = record;
        chosen = imageRef(record);
      }
    }
    const text = chosen ? chosen.name : typeof answer === 'string' ? answer.trim() : '';
    if (!text) return false;
    run.pendingQuestion = null;
    if (q) {
      q.answered = text;
      if (chosen) q.answeredAssetId = chosen.assetId;
      if (chosen && own) q.answeredImage = chosen;
    }
    // The author's answer, as it was taken: a stop while it waits for a save to land still leaves it given.
    run.learn?.({ type: 'answer', questionId, answer: text, ...(chosen ? { assetId: chosen.assetId } : {}) });
    this.emitMessage(run, run.message);
    // An edit the author is saving as they answer reaches the project first, and the model hears of it with the answer.
    // Meanwhile no other save is admitted, and the editor hears so at once.
    const reply = () => {
      run.authorEdits = pending.edits;
      pending.resolve(own ? ownImageAnswer(own) : chosen ? imageAnswer(chosen) : text);
    };
    if (pending.saving.size) {
      this.setStatus(run, run.status);
      // A stop meanwhile ends the request at once rather than after a slow save (an image being imported, #1968): the
      // session's own order decides whether that save lands before the rollback.
      const stopped = new Promise<void>((r) =>
        run.abort.signal.aborted ? r() : run.abort.signal.addEventListener('abort', () => r(), { once: true })
      );
      void Promise.race([Promise.all(pending.saving), stopped]).then(() =>
        run.abort.signal.aborted ? pending.resolve(STOPPED_ANSWER) : reply()
      );
    } else reply();
    return true;
  }

  /**
   * Send the author's message into the running request `runId` (#4540): kept on its turn, and heard by the model at
   * its next step, with what the request has done so far kept. Refused, with why, once the request has started to end
   * (the editor then queues it to go after), while it waits on a question (the composer answers that), and for a
   * collaborator's request, which only its collaborator directs.
   */
  steer(runId: string, text: string): SteerResult {
    const run = this.runs.get(runId);
    const said = typeof text === 'string' ? text.trim() : '';
    if (!said) return { ok: false, message: 'Write a message first.' };
    // A teacher launch's run (#4919) takes nothing more: the message carries no model, so it could be one the composer
    // said would stay on this computer. The editor sends it after the run, through send() and its checks.
    if (run?.teacher || this.deps.teacher?.()) return { ok: false, message: TEACHER_NO_STEER };
    if (!run || !run.conversationId || !run.steerable || run.abort.signal.aborted || run.keep.signal.aborted || run.status === 'stopping')
      return { ok: false, message: 'The request is finishing, so your message can’t be added to it.' };
    if (run.delegation) return { ok: false, message: 'Only the collaborator who sent this request can add to it.' };
    // One still waiting its turn (#5169) is sent as it was written: the editor queues the message to go after it.
    if (!run.dispatched) return { ok: false, message: 'The request hasn’t started yet, so your message can’t be added to it.' };
    if (run.pendingQuestion || run.status === 'awaiting-input') return { ok: false, message: 'Answer the AI’s question first.' };
    // Its model can't be reached offline (#5178), nor one not opened yet that may be over the network: the editor
    // keeps the message to go after the request instead.
    if (run.remote !== false && this.deps.offline?.())
      return { ok: false, message: 'This computer is offline, so your message can’t reach the AI now.' };
    if (messageMentions(said).length > MAX_MENTIONS)
      return { ok: false, message: `A message can name up to ${MAX_MENTIONS} items with @. Remove some and send again.` };
    const steer: ChatSteer = { id: newId('steer'), text: said, time: new Date().toISOString() };
    (run.message.steers ??= []).push(steer);
    run.learn?.({ type: 'steer', steerId: steer.id, text: said });
    this.emitMessage(run, run.message);
    return { ok: true };
  }

  /**
   * Undo a turn's change, when it is the newest step in History. The transcript keeps the turn as it was said:
   * whether its change is applied is History's to say, and a Redo from the toolbar or History reapplies it (issue 276).
   */
  async undoTurn(runId: string): Promise<{ ok: boolean; message?: string }> {
    const session = this.deps.session();
    if (!session) return { ok: false };
    // A request still running holds the project, even once its changes are kept while it captures a review edition (#1984).
    if (this.editing) return { ok: false, message: 'Wait for the AI to finish, then try again.' };
    const r = await session.undoGroup(runId);
    // An endpoint saved outside the app in the moment before it went back is the author's, and stays (#1974).
    if (r.ok && r.kept?.length)
      return { ok: true, message: `Undone, except ${r.kept.join(', ')}, which changed outside the app just then and was left as it is.` };
    return r.ok ? { ok: true } : { ok: false, message: r.error?.message };
  }

  /**
   * `earlier`: the conversation before this request. `summary`: what it holds of the messages before the replayed
   * window; the rest are replayed in full unless the model's window needs more of them summarised.
   */
  private async execute(
    run: ActiveRun,
    userMsg: ChatMessage,
    msg: ChatMessage,
    earlier: ChatMessage[],
    summary: EarlierSummary | null,
    start: number,
    request?: string,
    requestTask?: 'component'
  ) {
    /** The project the run holds, bound when it was admitted: a handoff's checkpoint is only ever given back to it. */
    const session = run.host.session;
    // The share of the window past which the author's request compacts its conversation first (#4543), read before the
    // first attempt so that it waits on nothing once it has started. A collaborator's request never compacts the
    // author's conversation, nor does one in a project open read-only, which keeps no conversation changes.
    run.compactAt = run.delegation || session.readOnly || !this.deps.autoCompact ? 'off' : await this.deps.autoCompact().catch(() => null);
    // Routed (#3866): the tier that suited the request when it was admitted (#5169), and where a failing attempt may
    // hand it on. Its turn holds what that route needs.
    const route = run.routed ? (run.route ?? null) : null;
    if (route)
      run.learn?.({
        type: 'route',
        tier: route.start.tier,
        reason: route.reason,
        ...(route.escalate ? { escalate: route.escalate.tier } : {})
      });
    let carried: Handoff | null = null;
    /** Give back a checkpoint a handoff took (#3866); a run that has already let go is left as it is. */
    const release = async () => {
      if (run.mode !== 'ask') await session.abortRun().catch(() => undefined);
    };
    // One turn, whatever happens: at most two attempts, the second on a stronger tier, from the project as it was.
    for (;;) {
      const ctl: AttemptControl = {
        target: carried ? carried.to : (route?.start ?? null),
        next: carried ? null : (route?.escalate ?? null),
        carried,
        handedOff: null
      };
      try {
        // A handed-off attempt hears the conversation as the first left it, compacted or not (#4543).
        const replay = run.replay ?? { summary, start };
        await runAttempt(
          new RunAttempt(
            this.attemptOwner,
            this.deps,
            { run, userMsg, msg, earlier, summary: replay.summary, start: replay.start, request, requestTask },
            ctl
          )
        );
      } finally {
        // A handed-off attempt starts holding the checkpoint its rollback took: however it ends, the project is never
        // left held (an attempt that ended cleanly has let go already, and this does nothing).
        if (carried) await release();
      }
      const handoff: Handoff | null = ctl.handedOff;
      if (!handoff) return;
      carried = handoff;
      try {
        run.learn?.({ type: 'escalate', from: handoff.from.tier, to: handoff.to.tier, reason: handoff.from.reason });
        // What the smaller model said and did went with its changes: the turn says so, and starts again.
        const to = turnModelText({
          provider: handoff.adapter.provider,
          label: modelInfo(handoff.adapter.provider, handoff.adapter.model).label,
          localServer: handoff.adapter.localServer
        });
        msg.text = '';
        msg.activities = [
          {
            id: newId('act'),
            label: `${turnModelText(handoff.from)} could not finish: ${ESCALATION_TEXT[handoff.from.reason]}. Its changes were undone, and the request went to ${to}.`,
            status: 'done',
            tool: 'route'
          }
        ];
        this.setStatus(run, 'preparing');
        this.emitMessage(run, msg);
      } catch (e) {
        // The checkpoint the rollback took is not left held by a turn that ends here.
        await release();
        throw e;
      }
    }
  }

  /**
   * The tier routing sends this request to (#3866), and where it may escalate, from the tiers the main process offers
   * now and what the editor sent: never from the request's words. Null when routing can offer none: the request goes to
   * the default model, which says what is missing.
   */
  private async planRoute(
    session: RunSession,
    mode: ChatMode,
    userMsg: ChatMessage,
    earlier: ChatMessage[],
    conversationId: string
  ): Promise<Route | 'offline' | null> {
    const options = await this.deps.routes?.().catch(() => null);
    if (!options) return null;
    const context = userMsg.context;
    // A project code component's design is changed through its source, which takes Developer mode (#1410).
    const def =
      context?.component && Object.hasOwn(session.state.components, context.component.id)
        ? session.state.components[context.component.id]
        : undefined;
    const codeComponent = mode === 'edit' && def?.kind === 'code' && def.owner === 'project' && ((await this.deps.codeEnabled?.()) ?? true);
    // "Continue" after a lower tier's turn that failed, stopped short or left work unfinished goes to the frontier, not
    // round again.
    const facts = routeFacts(context, {
      codeComponent,
      continuesLowerTier: continuesLowerTier(userMsg.text, earlier),
      conversationId,
      text: userMsg.text
    });
    const route = chooseRoute(facts, options);
    return route ?? (options.offline ? 'offline' : null);
  }

  /** Whether routing still offers `target` as it was chosen: the same tier, provider and model (#3866). */
  private async offeredNow(target: RouteTarget): Promise<boolean> {
    const now = await this.deps.routes?.().catch(() => null);
    const offered = now?.[target.tier];
    return (
      !!offered &&
      offered.provider === target.recipient.provider &&
      offered.model === target.recipient.model &&
      offered.onDevice === target.recipient.onDevice
    );
  }
}

/** A request sent offline to the model chosen for its chat, one reached over the internet (#5178). */
const OFFLINE_REMOTE =
  'This computer is offline, and the AI model chosen for this chat is reached over the internet, so it was not sent. Send it again once you are back online.';
/** A routed request sent offline with no model on this computer to take it (#5178). */
const OFFLINE_UNROUTED =
  'This computer is offline, and no AI model on it can take this request, so it was not sent. Send it again once you are back online.';
/** Teacher mode (#4919): a collaborator's request, which is never taught. */
const TEACHER_ONLY_AUTHOR = 'This launch records teaching chats, so it takes requests only from the author, not from collaborators.';
/** Teacher mode (#4919): a request the composer said stays on this computer, which the hosted teacher would take. */
const TEACHER_NOT_ON_DEVICE =
  'This launch records teaching chats, and sends every chat to its teacher, an open model on a hosted service, never to a model on this computer or a local server. Choose another model in the composer to send it there.';
/** Teacher mode (#4919): steering, as a message added to a run carries no model of its own to check. */
const TEACHER_NO_STEER = 'This launch records one request a run, so nothing is added to a run: send it once this one finishes.';
/** Teacher mode (#4919): a request that names another conversation. */
const TEACHER_NO_CONVERSATIONS =
  'This launch records teaching chats, and a conversation named with @ would bring another model’s answers into this one. Send the request without naming a conversation.';
/** Teacher mode (#4919): a request in a conversation another model has answered. */
const TEACHER_OWN_CONVERSATION =
  'Another AI model answered earlier in this conversation, and this launch records teaching chats only in conversations its teacher has answered alone. Start a new conversation and send it there.';
