/** Fitting a step's request to the model's window: what shrinks first, what goes, and when nothing more can (#1925). */
import { isLocalStudent } from '@shared/ai-students';
import { autoCompactAt } from '@shared/context-usage';
import { type EarlierSummary, compactionBoundary, readCompactions, summarizeEarlier } from '@shared/earlier-summary';
import { attachedFileChars } from './attached-files';
import { type BudgetResult, MIN_OUTPUT_TOKENS, applyContextBudget, estimateRequestTokens } from './budget';
import { pageGlance } from './context';
import { teacherNote, teacherTools, withTeacherNote } from './teacher';
import { repeatedProjectReads } from './read-guard';
import { repeatedStyleEdits } from './teacher-runbook';
import { LIMITS } from './orchestrator-shared';
import { TOOL_GROUPS, offeredGroups } from './tool-groups';
import { MUTATING_TOOLS, type RunTools, decodedArguments } from './tools';
import type { ContextOverflow, ModelCapabilities, ToolDefinition } from './types';
import type { RunAttempt } from './orchestrator-attempt';
import {
  blueprintsNow,
  carriedOut,
  diagnostics,
  examplesNow,
  historyItems,
  requestMessage,
  selectionNow,
  seoPosts,
  textOnly
} from './orchestrator-context';
import { failForContext, stopAtLimit } from './orchestrator-ending';
import {
  branchOpen,
  describeFirstMenu,
  dropRouted,
  groupOpen,
  groupPossible,
  openedGroups,
  runTools,
  viewOpen,
  wireTools,
  wordsOpen
} from './orchestrator-groups';
import { adCaps, changedHere, readRevision, readState } from './orchestrator-project';
import { NOTE_WRITES, hasPrivateContext, systemPrompt, systemSplit } from './orchestrator-prompts';

/** A step's request, fitted to the model's window. */
export interface FittedStep {
  /** The first request of the run, or the first with tool groups the model just opened: its context may still shrink. */
  firstFit: boolean;
  caps: ModelCapabilities;
  /** The compaction setting this step was weighed against, undefined once the run has weighed it. */
  setting: number | 'off' | null | undefined;
  /** A first request that goes out as it is, which the pre-turn tool router may be asked about (#5501). */
  routable: boolean;
  /** In the order the provider is sent them, the tools that stay as they are first (#2072). */
  tools: ToolDefinition[];
  stableTools?: number;
  system: string;
  stableSystem: number;
  budget: BudgetResult;
}
/** A step's request as its model is sent it. */
export interface SentStep extends FittedStep {
  sentTools: ToolDefinition[];
  /** What a teacher (#4919) is sent beside the request it was fitted as, or null. */
  taught: { system: ReturnType<typeof systemSplit>; note: ReturnType<typeof teacherNote> } | null;
  /** The system message the request went out with, which a provider's refusal of it is about, as it is of `sentTools`. */
  sentSystem: string;
}

/**
 * The request as it would go out, cut to the model's window.
 * `evictParts`: parts of long reads go too, which are kept until everything else that can go has gone.
 */
export function fit(attempt: RunAttempt, step: Pick<FittedStep, 'system' | 'tools' | 'caps'>, evictParts = false): BudgetResult {
  const { teacher, items } = attempt;
  return applyContextBudget(items, {
    system: step.system,
    tools: step.tools,
    capabilities: step.caps,
    isMutation: (n) => MUTATING_TOOLS.has(n as never) && !NOTE_WRITES.has(n),
    argumentsOf: decodedArguments,
    revision: readRevision(attempt),
    evictParts,
    device: !!attempt.ad.onDevice || isLocalStudent(teacher),
    // A teacher's (#4919) is fitted as its target's request, which replays none of the teacher's provider data.
    replay: !teacher
  });
}

/**
 * The next request as it would go out: its tools, its system message and what of the conversation fits the window.
 * Null when the groups the router opened would have it compact the conversation: they close, and the step is asked again.
 */
export function fitStep(attempt: RunAttempt): FittedStep | null {
  const { run, teacher, fitDestination, routed, capabilities, constrainedJson, minimal, items, ctx, mentioned, requestItem } = attempt;
  attempt.current = runTools(attempt);
  /**
   * The model opened tool groups on the step before (#3863): tools it never had come with this step, so its request
   * is fitted to the window as the first one is, the request's own context making room before anything else goes.
   */
  const opened = openedGroups(attempt) !== attempt.contextGroups;
  // A retry of the same step (a request the provider found too long) is still that step.
  if (opened) attempt.groupsTurn = attempt.turns;
  const firstFit = attempt.turns === 1 || attempt.groupsTurn === attempt.turns;
  // The request's context names what Undo and Redo would step now, and carries the component tool's worked calls
  // and shop sections' examples.
  if (opened) {
    attempt.contextGroups = openedGroups(attempt);
    const historyNow = !attempt.historyShown && attempt.current.tools.some((t) => t.name === 'step_history');
    // The SEO view's note names the post writer once the entries' group brought it.
    const postsNow = !!ctx?.seo && seoPosts(attempt) !== attempt.seoPostsShown;
    const [nextExamples, nextBlueprints] = [examplesNow(attempt), blueprintsNow(attempt)];
    // The first request has not gone yet (groups the router opened, #5501): it is written again in full.
    const unsent = attempt.turns === 1;
    const fieldsNow = (unsent || (!!attempt.selection?.text && !textOnly(attempt))) && capabilities.toolSelection === 'compact';
    if (fieldsNow) attempt.selection = selectionNow(attempt);
    if (
      unsent ||
      fieldsNow ||
      historyNow ||
      postsNow ||
      JSON.stringify([nextExamples, nextBlueprints]) !== JSON.stringify([attempt.examples, attempt.blueprints])
    ) {
      attempt.seoPostsShown = seoPosts(attempt);
      attempt.historyShown = attempt.current.tools.some((t) => t.name === 'step_history');
      [attempt.examples, attempt.blueprints] = [nextExamples, nextBlueprints];
      requestItem.text = requestMessage(attempt);
    }
  }
  // In the order the provider is sent them, the tools that stay as they are first (#2072): what is measured
  // against the window is what goes out, as a small model's tool list names a shared note beside its first use.
  const { tools, stableTools } = wireTools(attempt, attempt.current);
  const { text: system, stable: stableSystem } = systemSplit(
    readState(attempt),
    attempt.current,
    fitDestination,
    constrainedJson,
    attempt.briefShown,
    mentioned,
    minimal
  );
  const caps = adCaps(attempt);
  // The author's request, past the share of the window chosen in Settings, compacts its conversation first (#4543):
  // weighed once a run, on the first request as it would go out, against this model's window.
  // Nothing chosen, a small window compacts at its default (#5306).
  const setting: number | 'off' | null | undefined = attempt.compactRetry ? attempt.compactRetry.setting : run.compactAt;
  attempt.compactRetry = null;
  const compactAt =
    setting !== undefined
      ? autoCompactAt(setting, caps.contextWindowTokens, !!attempt.ad.onDevice || isLocalStudent(attempt.teacher))
      : null;
  const compacts = () =>
    !!compactAt &&
    caps.contextWindowTokens > 0 &&
    (estimateRequestTokens(system, tools, items, caps.toolCalling === 'constrained-json', !!caps.sharedSchemas, !teacher) /
      caps.contextWindowTokens) *
      100 >=
      compactAt;
  // The groups the router opened (#5501) never make the first request compact the conversation: it goes without them,
  // and compaction is weighed on it as it would have been.
  if (attempt.turns === 1 && routed.size && compacts() && dropRouted(attempt, 'compaction')) {
    attempt.compactRetry = { setting };
    attempt.turns--;
    return null;
  }
  // Asked only of a first request that goes out as it is, with nothing compacted here or shortened after (shortenStep).
  const routable = attempt.turns === 1 && !attempt.routerAsked && !compacts();
  if (setting !== undefined) {
    run.compactAt = undefined;
    const threshold = compactAt;
    if (threshold && caps.contextWindowTokens > 0)
      compactFirst(attempt, threshold, caps.contextWindowTokens, () =>
        estimateRequestTokens(system, tools, items, caps.toolCalling === 'constrained-json', !!caps.sharedSchemas, !teacher)
      );
  }

  const fitted = { firstFit, caps, setting, routable, tools, stableTools, system, stableSystem };
  // Keep parts of long reads until everything else that can go has gone (see shortenStep).
  return { ...fitted, budget: fit(attempt, fitted) };
}

/**
 * Make room for a request too long for the window, the least needed first. False when the groups the router opened went:
 * the step is asked again without them.
 */
export function shortenStep(attempt: RunAttempt, step: FittedStep): boolean {
  const { firstFit, caps, setting } = step;
  const {
    ask,
    fitDestination,
    shownLayout,
    capabilities,
    constrainedJson,
    minimal,
    requestFiles,
    requestBranches,
    ctx,
    mentioned,
    indent,
    glanceChars,
    requestItem
  } = attempt;
  // The first request with the groups the router opened goes only as it is: needing anything shortened, it goes
  // without them, as it would have.
  if (attempt.turns === 1 && step.budget.overflow && dropRouted(attempt, 'context limit')) {
    // A pass with the router's groups never compacts (fitStep): the step goes on weighing it as it would have.
    attempt.compactRetry = { setting };
    attempt.turns--;
    return false;
  }
  // Too long before the first call: slot details go first, wherever they are, as a read shows them again.
  // A later step rebuilds the page's first look only while the run has changed nothing: the look the model acted on
  // names the sections as they were, and a fresh read shows them as they are. (An open layout is read afresh with
  // every request message, so shortening it changes nothing else.)
  const lookAgain = attempt.turns === 1 || !changedHere(attempt);
  if (step.budget.overflow && firstFit && caps.contextWindowKnown) {
    attempt.slotDetails = false;
    if (attempt.glance && ctx && lookAgain)
      attempt.glance = pageGlance(
        readState(attempt),
        attempt.authority.kind === 'page' ? attempt.authority.pageId : ctx.pageId,
        attempt.glanceRoom,
        indent,
        false
      );
    requestItem.text = requestMessage(attempt);
    step.budget = fit(attempt, step);
  }
  // Still too long: the conversations the request names (#5174) are told in short, their latest requests and labels
  // left out and fewer rows of their changes kept, before any of the page's sections go.
  // Only the request's context changes, so on any step.
  if (step.budget.overflow && caps.contextWindowKnown && attempt.branchDetail === 'full' && requestBranches.length) {
    attempt.branchDetail = 'compact';
    requestItem.text = requestMessage(attempt);
    step.budget = fit(attempt, step);
  }
  // Still too long: the page's sections are a convenience, one read_page away, so fewer of them go (their words
  // first, then sections from the end), then none, before any tool is given up.
  for (const share of [2, 4, 0]) {
    if (!step.budget.overflow || !firstFit || !lookAgain || !caps.contextWindowKnown || !attempt.glance || ask || !ctx) break;
    attempt.glanceRoom = share ? Math.floor(glanceChars / share) : 0;
    attempt.glance = share
      ? pageGlance(
          readState(attempt),
          attempt.authority.kind === 'page' ? attempt.authority.pageId : ctx.pageId,
          attempt.glanceRoom,
          indent,
          false
        )
      : null;
    requestItem.text = requestMessage(attempt);
    step.budget = fit(attempt, step);
  }
  // So is a layout's: fewer of its sections, then only its owner, read_layout away.
  for (const share of [2, 4, 0]) {
    if (!step.budget.overflow || !firstFit || !caps.contextWindowKnown || !shownLayout) break;
    attempt.layoutChars = share ? Math.floor(glanceChars / share) : 0;
    requestItem.text = requestMessage(attempt);
    step.budget = fit(attempt, step);
  }
  // Still too long: the project's diagnostics are one validate_project away, so the list shrinks to half its room
  // (or to how many there are), then goes, before the brief or any tool.
  for (const room of [Math.floor(attempt.diagnosticsRoom / 2), 0]) {
    if (!step.budget.overflow || !firstFit || !caps.contextWindowKnown || attempt.diagnosticsRoom <= 0 || !diagnostics(attempt)) break;
    attempt.diagnosticsRoom = room;
    requestItem.text = requestMessage(attempt);
    step.budget = fit(attempt, step);
  }
  // Still too long: the attached files' text is one read_attached_file away, so less of it is shown, then none.
  for (const share of [4, 0]) {
    if (!step.budget.overflow || !firstFit || !caps.contextWindowKnown || !requestFiles.length || attempt.fileChars <= 0) break;
    attempt.fileChars = share ? Math.floor(attachedFileChars(capabilities.contextWindowTokens) / share) : 0;
    requestItem.text = requestMessage(attempt);
    step.budget = fit(attempt, step);
  }
  // The brief is background the author can read for themselves: a request that fits only without it goes out
  // without it, for the rest of the run, before any tool is given up or the run stops. No call names it, so
  // unlike the tools it can go on any step.
  if (
    step.budget.overflow &&
    (attempt.turns > 1 || caps.contextWindowKnown) &&
    attempt.briefShown &&
    hasPrivateContext(readState(attempt))
  ) {
    attempt.briefShown = false;
    ({ text: step.system, stable: step.stableSystem } = systemSplit(
      readState(attempt),
      attempt.current,
      fitDestination,
      constrainedJson,
      attempt.briefShown,
      mentioned,
      minimal
    ));
    step.budget = fit(attempt, step);
  }
  // The earlier conversation is next: its oldest exchanges are summarised, one at a time, keeping what was
  // decided, before any tool is given up or the run is refused. It is only text, so on any step.
  if (step.budget.overflow && (attempt.turns > 1 || caps.contextWindowKnown)) {
    const unfolded = { replayFrom: attempt.replayFrom, summary: attempt.summary };
    while (step.budget.overflow && foldHistory(attempt)) step.budget = fit(attempt, step);
    // Not even with all of it summarised: the small tools are tried next, with the earlier conversation as it
    // was, so it is summarised only as far as they need.
    if (step.budget.overflow && attempt.turns === 1 && caps.contextWindowKnown && !attempt.current.focused) {
      restoreHistory(attempt, unfolded);
      step.budget = fit(attempt, step);
    }
  }
  // A known window that cannot hold the general tools may still hold the small set. Only before this run's
  // first call, so no call in the history names a tool that is no longer offered.
  if (step.budget.overflow && attempt.turns === 1 && caps.contextWindowKnown && narrowTools(attempt)) {
    attempt.current = runTools(attempt);
    attempt.sentOrder = [];
    ({ tools: step.tools, stableTools: step.stableTools } = wireTools(attempt, attempt.current));
    // The list says where the rest are with the tools it now has.
    requestItem.text = requestMessage(attempt);
    ({ text: step.system, stable: step.stableSystem } = systemSplit(
      readState(attempt),
      attempt.current,
      fitDestination,
      constrainedJson,
      attempt.briefShown,
      mentioned,
      minimal
    ));
    step.budget = fit(attempt, step);
    while (step.budget.overflow && foldHistory(attempt)) step.budget = fit(attempt, step);
  }
  // Last, older parts of posts, pages and files the model can read again (#1925): only once the
  // earlier conversation is summarised as far as it goes, so parts that fit beside it are never given up.
  if (step.budget.overflow && (attempt.turns > 1 || caps.contextWindowKnown)) step.budget = fit(attempt, step, true);

  return true;
}

/** The request as its model is sent it: a teacher (#4919) is sent more than the request it was fitted as. */
export function addressStep(attempt: RunAttempt, step: FittedStep): SentStep {
  const { tools, system, stableSystem } = step;
  const { run, ad, teacher, destination, requested, constrainedJson, mentioned } = attempt;
  /**
   * A teacher (#4919) is sent the full system message for the tools the request offers, made from the same project
   * state, brief and tools as the student's it was fitted with (nothing has been awaited since), its tools'
   * parameters with their descriptions (#5499), and request_tools naming what its groups are for (teacherTools,
   * #5498). The request's record keeps the student's system message and tools beside it, with where each open
   * group came from.
   */
  const sentTools = teacher ? teacherTools(tools, attempt.current.tools) : tools;
  const taught = teacher
    ? {
        system: withTeacherNote(
          systemSplit(readState(attempt), attempt.current, destination, constrainedJson, attempt.briefShown, mentioned, false),
          run.teacherNote,
          teacher === 'siteorigin' && run.teacherRunbook
            ? {
                mode: attempt.ask ? 'ask' : 'edit',
                tools: sentTools,
                nearLimit: attempt.turns >= LIMITS.modelTurns * 0.8 || attempt.toolCalls >= LIMITS.toolCalls * 0.8,
                repeatedRead: !attempt.ask && repeatedProjectReads(attempt.items) >= 2,
                repeatedStyle: !attempt.ask && repeatedStyleEdits(attempt.items)
              }
            : undefined
        ),
        note: teacherNote(
          teacher,
          ad.teacher!,
          !!run.teacherNote,
          { text: system, stable: stableSystem, tools },
          attempt.current,
          TOOL_GROUPS.filter((g) => groupOpen(attempt, g)),
          {
            wordsOpenedGroups: TOOL_GROUPS.filter((g) => groupPossible(attempt, g) && wordsOpen(attempt, g)),
            branchGroups: TOOL_GROUPS.filter((g) => groupPossible(attempt, g) && branchOpen(attempt, g)),
            viewGroups: TOOL_GROUPS.filter((g) => groupPossible(attempt, g) && viewOpen(attempt, g)),
            requestedGroups: TOOL_GROUPS.filter((g) => groupPossible(attempt, g) && requested.has(g)),
            ...(attempt.firstMenu ??= describeFirstMenu(
              attempt,
              attempt.current,
              offeredGroups(tools.find((t) => t.name === 'request_tools'))
            ))
          },
          sentTools
        )
      }
    : null;
  /** The system message the request went out with, which a provider's refusal of it is about, as it is of `sentTools`. */
  const sentSystem = taught?.system.text ?? system;

  return { ...step, sentTools, taught, sentSystem };
}

/** End the attempt when its request cannot be made to fit the window: the promise of that end, or null to send it. */
export function endIfTooLong(attempt: RunAttempt, step: SentStep): Promise<void> | null {
  const { firstFit, caps, budget, system, tools, sentSystem, sentTools } = step;
  const { ad, teacher, items } = attempt;
  // A hosted student's window and reply allowance can exceed the teacher's. Also fit the actual
  // instructions, tool descriptions and provider history the teacher sees. Both use the same items.
  if (teacher && !budget.overflow) {
    const actual = ad.adapter.capabilities();
    const teaching = applyContextBudget(items, {
      system: sentSystem,
      tools: sentTools,
      capabilities: actual,
      isMutation: (n) => MUTATING_TOOLS.has(n as never) && !NOTE_WRITES.has(n),
      argumentsOf: decodedArguments,
      revision: readRevision(attempt),
      evictParts: true,
      device: isLocalStudent(teacher)
    });
    if (teaching.overflow && actual.contextWindowKnown) {
      if (changedHere(attempt)) return stopAtLimit(attempt, "the teacher's context limit", 'context limit');
      else
        return failForContext(attempt, sentSystem, sentTools, 'teacher context limit', {
          windowTokens: actual.contextWindowTokens,
          promptTokens: teaching.estimate
        });
    }
    budget.maxOutputTokens = Math.min(budget.maxOutputTokens, teaching.maxOutputTokens);
  }
  // With only a guessed window the first request goes out regardless, as does the first with tools the model asked
  // for: only the server knows its exact count.
  if (budget.overflow && (!firstFit || caps.contextWindowKnown)) {
    if (changedHere(attempt) || !caps.contextWindowKnown) return stopAtLimit(attempt, "the model's context limit", 'context limit');
    else return failForContext(attempt, system, tools, 'context limit');
  }

  return null;
}

/**
 * Offer only the small tools from now on, or those a smaller window the server has reported since the run began
 * chooses (#3862), when that actually makes the request smaller. A question, a definition
 * run the user let change more, or a selection the small tools cannot cover has nothing smaller to fall back to.
 */
export function narrowTools(attempt: RunAttempt) {
  const { fitDestination, capabilities, constrainedJson, minimal, mentioned } = attempt;

  const size = (run: RunTools) =>
    estimateRequestTokens(
      systemPrompt(readState(attempt), run, fitDestination, constrainedJson, attempt.briefShown, mentioned, minimal),
      wireTools(attempt, run).tools,
      [],
      constrainedJson,
      !!capabilities.sharedSchemas
    );
  let smallest = size(runTools(attempt));
  let narrowed = false;
  if (!attempt.onlyFocused) {
    attempt.onlyFocused = true;
    const focused = size(runTools(attempt));
    if (focused < smallest) [smallest, narrowed] = [focused, true];
    else attempt.onlyFocused = false;
  }
  // A window the server reported since the run began, smaller than the one the tools were chosen for, may take
  // smaller ones still: the page tool's compact form (#3862).
  const reported = adCaps(attempt).contextWindowTokens;
  if (reported < attempt.toolCaps.contextWindowTokens) {
    const was = attempt.toolCaps;
    attempt.toolCaps = { ...attempt.toolCaps, contextWindowTokens: reported };
    if (size(runTools(attempt)) < smallest) narrowed = true;
    else attempt.toolCaps = was;
  }
  return narrowed;
}

/**
 * Summarise one more exchange of the earlier conversation, oldest first, for the rest of this run; once every
 * earlier message is summarised, the summary's own oldest exchanges go. The stored summary keeps the usual window,
 * so a later request to a model with more room hears the recent messages in full again. False when nothing is left
 * to give up.
 */
function foldHistory(attempt: RunAttempt): boolean {
  const { earlier, items, requestItem } = attempt;

  const carried = carriedOut(attempt);
  if (attempt.replayFrom < earlier.length) {
    // A request goes with its reply, so a question is never replayed without its answer.
    const pair = earlier[attempt.replayFrom]?.role === 'user' && earlier[attempt.replayFrom + 1]?.role === 'assistant';
    attempt.replayFrom = Math.min(earlier.length, attempt.replayFrom + (pair ? 2 : 1));
    attempt.summary = summarizeEarlier(earlier, attempt.replayFrom, attempt.summary);
  } else if (attempt.summary?.turns.length) {
    attempt.summary =
      attempt.summary.turns.length > 1
        ? { ...attempt.summary, turns: attempt.summary.turns.slice(1), omitted: attempt.summary.omitted + 1 }
        : null;
  } else return false;
  items.splice(0, items.indexOf(requestItem), ...historyItems(attempt));
  // The request a "continue" carries on, folded into the summary just now, is repeated in its context.
  if (carriedOut(attempt) !== carried) requestItem.text = requestMessage(attempt);
  return true;
}

/**
 * Compact the conversation before the run's first request goes (#4543), as Compact conversation does, once that
 * request takes `threshold` percent of the model's window or more: the exchanges before the newest earlier one go
 * into the summary, and stay there for later requests. Only when the request comes out smaller. The conversation
 * keeps the compaction, saved with the turn, and the editor is told at once.
 */
function compactFirst(attempt: RunAttempt, threshold: number, windowTokens: number, measure: () => number): void {
  const { run, earlier, runId, deps } = attempt;

  const conv = run.transcript.conv;
  const before = measure();
  if ((before / windowTokens) * 100 < threshold) return;
  const through = compactionBoundary(earlier, conv.compactions, attempt.summary);
  const at = through ? earlier.indexOf(through) + 1 : 0;
  if (!through || at <= attempt.replayFrom) return;
  const was = { replayFrom: attempt.replayFrom, summary: attempt.summary };
  restoreHistory(attempt, { replayFrom: at, summary: summarizeEarlier(earlier, at, attempt.summary) });
  // Measured as it goes out: a summary longer than the messages it stands for gains nothing.
  if (measure() >= before) return restoreHistory(attempt, was);
  conv.compactions = [...readCompactions(conv.compactions), { throughId: through.id, time: new Date().toISOString() }];
  if (attempt.summary) conv.earlierSummary = attempt.summary;
  run.replay = { summary: attempt.summary, start: attempt.replayFrom };
  deps.emit({ runId, conversationId: run.conversationId, kind: 'compacted', compactions: structuredClone(conv.compactions) });
}

/** Put the earlier conversation back as it was before `foldHistory` summarised more of it. */
export function restoreHistory(attempt: RunAttempt, to: { replayFrom: number; summary: EarlierSummary | null }) {
  const { items, requestItem } = attempt;

  const carried = carriedOut(attempt);
  attempt.replayFrom = to.replayFrom;
  attempt.summary = to.summary;
  items.splice(0, items.indexOf(requestItem), ...historyItems(attempt));
  if (carriedOut(attempt) !== carried) requestItem.text = requestMessage(attempt);
}

/**
 * After the server refused a request as too long: summarise the earlier conversation until the request is smaller
 * by what the server counted over its window (scaled to the app's own estimate), or by half of the earlier
 * conversation when it gave no count. True only when the request did get smaller, so the same request is never sent again.
 */
export function foldForRefusal(attempt: RunAttempt, system: string, tools: ToolDefinition[], reported?: ContextOverflow): boolean {
  const { capabilities, constrainedJson, items, requestItem } = attempt;

  const size = () => estimateRequestTokens(system, tools, items, constrainedJson, !!capabilities.sharedSchemas);
  const start = size();
  // The first refusal's earlier conversation, which the small tools get back if they are tried after it.
  if (attempt.turns === 1) attempt.beforeRefusals ??= { replayFrom: attempt.replayFrom, summary: attempt.summary };
  const prompt = reported?.promptTokens;
  const window = reported?.windowTokens;
  // Over the window, or inside it with too little room left for a reply.
  const short = prompt && window ? Math.max(1, prompt - window + MIN_OUTPUT_TOKENS) : 0;
  const earlierTokens = estimateRequestTokens('', [], items.slice(0, items.indexOf(requestItem)));
  const excess = short ? Math.ceil((short * start) / prompt!) : Math.ceil(earlierTokens / 2);
  while (start - size() < excess && foldHistory(attempt));
  return size() < start;
}
