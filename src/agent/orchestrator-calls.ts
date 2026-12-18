/** The tool calls of one reply: which run, in what order, and what the run keeps of each result. */
import { contentModeOn } from '@pipeline/content-mode';
import type { ChatActivity, EditorOpening } from '@shared/api';
import { openingInSite } from '@shared/editor-opening';
import { MEASURE_AT_ONCE } from '@shared/measuring-frame';
import type { ProjectState } from '@shared/types';
import { activityLabel } from './activity-label';
import { codeWriterOutside } from './code-writer';
import { pageCreatesIn, upsertCreatesIn } from './completeness';
import { narrowedInspection } from './layout-targets';
import { slots } from './preview-check';
import { citeHelp } from './help-tools';
import { type ResultOutcome, serializeResult, stamp, toolError } from './result';
import { ticksOff } from './task-tools';
import { outsideOffer } from './theme-update';
import { sectionRead } from './orchestrator-groups';
import { groupHint, offeredGroups } from './tool-groups';
import {
  CONTENT_MODE_DETAILS,
  MUTATING_TOOLS,
  REVISION_BOUND_TOOLS,
  contentModeToolRefusal,
  decodedArguments,
  executeTool,
  operationsOutside,
  pageOutside,
  refusedByContentMode
} from './tools';
import type { ToolCall, ToolDefinition } from './types';
import type { RunAttempt } from './orchestrator-attempt';
import { owe } from './orchestrator-checks';
import { type Round, nextStep, revertAndFinish, stopAsAsked, stopAtLimit } from './orchestrator-ending';
import {
  addActivity,
  alreadyRead,
  askedAbout,
  firstOpening,
  learnResult,
  readKey,
  readRevision,
  readState,
  restoredNothingMore,
  resultItem,
  HELP_TOOLS,
  steppedName
} from './orchestrator-project';
import {
  ASK_REPEAT_NUDGE,
  HELD_AFTER_DECLINE,
  HELP_REPEAT_NUDGE,
  NOTE_WRITES,
  REPEATED_HELP_READ,
  REPEATED_READ,
  RERUN_READS,
  assignmentKeyFor,
  retryKeyFor,
  draftKeyFor,
  repairsDraft,
  sendsSections,
  sectionInsertKey,
  mutatingCall,
  tasksReadOutside,
  viewOutside
} from './orchestrator-prompts';
import {
  ALL_OR_NOTHING,
  IMPLICIT_TARGET,
  LIMITS,
  NO_SPAN,
  OVERLAPPING_TOOLS,
  QUESTION_TOOLS,
  plainFailure,
  repeatedFailureSummary
} from './orchestrator-shared';
import { isLocalStudent } from '@shared/ai-students';
import { finishNavigation, projectReadWindow, repeatedProjectReads, repeatsProjectReadCycle, repeatsValidationTail } from './read-guard';
import type { ModelReply } from './orchestrator-stream';
import type { FittedStep } from './orchestrator-window';

/** Tool errors that are the model's own mistakes, which a stronger model may not make. */
const MODEL_MISTAKES = new Set<string>(['INVALID_ARGUMENT', 'VALIDATION_FAILED']);

/** What an opening found before the site changed under a question names, for the model (#1406, #1937). */
const STALE_OPENING: Partial<Record<EditorOpening['kind'], string>> = {
  sourceSettings: 'That collection was deleted',
  import: 'That collection was deleted',
  entry: 'That entry was deleted',
  section: 'That section was deleted',
  outline: 'That page was deleted',
  pageSettings: 'That page was deleted',
  component: 'That component was deleted',
  layout: "That collection's layout was turned off, or the collection deleted,"
};

/** One response's calls, as they are worked through. */
interface CallBatch {
  done: ModelReply;
  /** The tools the step offered, in the order they were sent. */
  tools: ToolDefinition[];
  mutationTried: boolean;
  /** The History step landed in this response: every change after it here was planned before it (#2012). */
  steppedNow: boolean;
  /**
   * A change in this response that was refused: a task ticked off after it in the same response was planned as if
   * its work had landed (#1928).
   */
  changeRefused: boolean;
  /**
   * An answer that says the author saved edits of their own while it waited (#1281): every change after it in this
   * response was planned before the model knew of them.
   */
  authorEdited: boolean;
  /** Reads started with the first of them, before their turn comes; page checks among them a few at a time. */
  started: Map<ToolCall, Promise<ResultOutcome>>;
  measuring: ReturnType<typeof slots>;
  /**
   * The project as the model planned this response's calls against: as the run left it, before the author saved
   * anything while it waited for an answer (taken again as each question is asked).
   */
  planned: ProjectState;
  /** How many reads this response asked for again whose results the question already had (#2858). */
  repeatedNow: number;
}
/** A call as it was asked for. */
interface AskedCall {
  call: ToolCall;
  /** What the call asks for, however it was encoded; the history keeps the text the model sent. */
  args: string;
  mutating: boolean;
  /** Page and selection tools work from the current project, so several can safely run in one turn. */
  revisionBound: boolean;
  /** What the call assigns, to tell it sent again: read once it is within the run's limits (holdCall). */
  assignmentKey: string | null;
}
/** A call with what came of it. */
interface RanCall extends AskedCall {
  activity: ChatActivity;
  /** Only tools offered for this run can be called. */
  offered: boolean;
  snapshot: string | null;
  repeat: ReturnType<typeof alreadyRead> | null;
  outcome: ResultOutcome;
}

/** Run one call against the attempt's tools. */
async function runCall(attempt: RunAttempt, call: ToolCall) {
  const { ask, perf, host } = attempt;
  const endTool = perf ? perf.span('ai.tool', { tool: call.name, turn: attempt.turns }) : NO_SPAN;
  try {
    const outcome = await executeTool(call.name, call.arguments, host, call.id);
    return ask ? askedAbout(attempt, call.name, outcome) : outcome;
  } finally {
    endTool();
  }
}

/**
 * The reads offered from `index` on, up to the response's next other call, started together: every call before
 * them has finished, and none of them changes what the others read. Only as many as the tool limit has room for,
 * each still checked against the limits when its turn comes.
 */
function startReads(attempt: RunAttempt, batch: CallBatch, index: number) {
  const { done, tools, started, measuring } = batch;
  const { work, limitMs } = attempt;
  for (let i = index, n = attempt.toolCalls - 1; i < done.toolCalls.length; i++) {
    const c = done.toolCalls[i];
    if (!OVERLAPPING_TOOLS.has(c.name) || !tools.some((t) => t.name === c.name) || ++n > LIMITS.toolCalls) break;
    if (started.has(c)) continue;
    // The same read asked for again, here or earlier, is answered from the first when its turn comes (#2858).
    const key = readKey(attempt, c);
    const seen = alreadyRead(attempt, key);
    // Nothing after a read that will end the question is started: it would never be reported.
    if (seen && attempt.repeatNudged && seen.turn < attempt.turns) break;
    if (key && (seen || done.toolCalls.slice(0, i).some((e) => readKey(attempt, e) === key))) continue;
    // Nothing is started once the run is stopped or out of time: those calls are never reported. A page check
    // waiting for its slot looks again when it gets one.
    if (work.aborted || attempt.activeMs + Date.now() - attempt.lastResume > limitMs) break;
    const stillOn = () => !work.aborted && attempt.activeMs + Date.now() - attempt.lastResume <= limitMs;
    const p =
      c.name === 'inspect_layout'
        ? measuring(() =>
            stillOn()
              ? runCall(attempt, c)
              : Promise.resolve(
                  stamp(toolError('CANCELLED', 'Not run: the request was stopped or reached its time limit.'), readRevision(attempt))
                )
          )
        : runCall(attempt, c);
    // A read whose turn never comes (the run stopped at a limit first) is let go.
    p.catch(() => undefined);
    started.set(c, p);
  }
}

/**
 * Whether a call goes no further than its place in the response: `'skip'` when it was answered without being run, the
 * attempt's end when a limit stops it, or null to run it.
 */
function holdCall(attempt: RunAttempt, batch: CallBatch, asked: AskedCall): 'skip' | Promise<void> | null {
  const { tools } = batch;
  const { call, args, mutating, revisionBound } = asked;
  const { limitMs, timeLimit, items } = attempt;
  if (mutating && batch.authorEdited && tools.some((t) => t.name === call.name)) {
    const skipped = stamp(
      toolError(
        'STALE_REVISION',
        `Skipped, not applied: the author saved edits of their own while you waited for the answer before this, and this change was planned before you knew of them. Read what they changed (the answer's authorEdits), then send it again in your next step, against the current revision (${readRevision(attempt)}).`
      ),
      readRevision(attempt)
    );
    learnResult(attempt, call, skipped);
    items.push(resultItem(attempt, call, skipped));
    if (!NOTE_WRITES.has(call.name)) batch.changeRefused = true;
    // A page it would have made is still owed, whichever tool was to make it.
    for (const p of call.name === 'apply_operations'
      ? pageCreatesIn(args)
      : call.name === 'upsert_page_with_sections'
        ? upsertCreatesIn(args, batch.planned)
        : [])
      owe(attempt, { ...p, reason: 'skipped' });
    return 'skip';
  }
  // The author declined a write earlier in this response that the model opened itself (#2342): what comes after it
  // here was planned as if it had been kept ("save a version first, then …"), so it waits for the model to hear it.
  if (
    (attempt.declinedWrite || attempt.declinedLocalChange) &&
    (mutating || HELD_AFTER_DECLINE.has(call.name)) &&
    tools.some((t) => t.name === call.name)
  ) {
    const skipped = stamp(
      toolError(
        'CONFLICT',
        attempt.declinedLocalChange
          ? 'The author did not confirm the change. Make no more changes in this request.'
          : 'Skipped, not applied: the author did not confirm an earlier step in this response, and this was planned as if they had. Act on their answer first; send it again in your next step only if it still fits what they want.',
        attempt.declinedLocalChange ? { recoverable: false } : undefined
      ),
      readRevision(attempt)
    );
    learnResult(attempt, call, skipped);
    items.push(resultItem(attempt, call, skipped));
    if (!NOTE_WRITES.has(call.name)) batch.changeRefused = true;
    for (const p of call.name === 'apply_operations'
      ? pageCreatesIn(args)
      : call.name === 'upsert_page_with_sections'
        ? upsertCreatesIn(args, batch.planned)
        : [])
      owe(attempt, { ...p, reason: 'skipped' });
    return 'skip';
  }
  // After a restore, a change is refused for good, never sent again (see host.apply).
  if (revisionBound && attempt.restored && tools.some((t) => t.name === call.name)) {
    // A page it would have made is still owed: the card names it.
    if (call.name === 'apply_operations') for (const p of pageCreatesIn(args)) owe(attempt, { ...p, reason: 'rejected' });
    items.push(
      resultItem(
        attempt,
        call,
        stamp(toolError('CONFLICT', `Not applied: ${restoredNothingMore(attempt.restored)}`, { recoverable: false }), readRevision(attempt))
      )
    );
    return 'skip';
  }
  // A change sent beside the History step in the same response was planned against the project before it (#2012):
  // it is sent back, to be made in the next step against what the step left. A note change never could be: the
  // note host refuses it for the rest of the run, and says why.
  if (
    mutating &&
    attempt.stepped &&
    batch.steppedNow &&
    call.name !== 'step_history' &&
    !NOTE_WRITES.has(call.name) &&
    tools.some((t) => t.name === call.name)
  ) {
    const skipped = stamp(
      toolError(
        'STALE_REVISION',
        `Skipped, not applied: step_history ${attempt.stepped.direction === 'undo' ? 'undid' : 'redid'} ${steppedName(attempt.stepped)} earlier in this response, so this change was planned against the project before that. Read again whatever it changes, then send it in your next step, against the current revision (${readRevision(attempt)}).`
      ),
      readRevision(attempt)
    );
    learnResult(attempt, call, skipped);
    items.push(resultItem(attempt, call, skipped));
    if (!NOTE_WRITES.has(call.name)) batch.changeRefused = true;
    // Which pages it would create is read from the project the step left, as its retry will be.
    for (const p of call.name === 'apply_operations'
      ? pageCreatesIn(args)
      : call.name === 'upsert_page_with_sections'
        ? upsertCreatesIn(args, readState(attempt))
        : [])
      owe(attempt, { ...p, reason: 'skipped' });
    return 'skip';
  }
  if (revisionBound && batch.mutationTried) {
    const skipped = stamp(
      toolError(
        'ONE_CHANGE_PER_TURN',
        `Skipped, not applied: ${call.name} depends on the current revision or content hash. It must be the first change in a response, and an earlier change was already attempted. This does not end the request and needs no reply from the user: send this change again in your next step, against the current revision (${readRevision(attempt)}) and any page or node IDs the earlier change returned.`
      ),
      readRevision(attempt)
    );
    learnResult(attempt, call, skipped);
    items.push(resultItem(attempt, call, skipped));
    batch.changeRefused = true;
    if (call.name === 'apply_operations' && tools.some((t) => t.name === call.name))
      for (const p of pageCreatesIn(args)) owe(attempt, { ...p, reason: 'skipped' });
    return 'skip';
  }
  if (call.name === 'update_project_tasks' && batch.changeRefused && ticksOff(args)) {
    const skipped = stamp(
      toolError(
        'CONFLICT',
        'Skipped, not applied: an earlier change in this response was refused, so the work this ticks off may not be done. Fix it first, then tick the task off in a later step.'
      ),
      readRevision(attempt)
    );
    learnResult(attempt, call, skipped);
    items.push(resultItem(attempt, call, skipped));
    return 'skip';
  }
  // Only a change the step offered counts: one refused unoffered (a write in a question) leaves the next to its own refusal.
  if (revisionBound && tools.some((t) => t.name === call.name)) batch.mutationTried = true;
  // A tool started now would run past the time limit; the work so far is kept instead.
  if (attempt.activeMs + Date.now() - attempt.lastResume > limitMs) {
    return stopAtLimit(attempt, timeLimit, 'time limit');
  }
  if (++attempt.toolCalls > LIMITS.toolCalls) {
    // Every call of the turn still needs a result before the next request; none is sent.
    return stopAtLimit(attempt, `the limit of ${LIMITS.toolCalls} tool calls`, 'tool limit');
  }
  const revision = readRevision(attempt);
  let assignmentKey = assignmentKeyFor(call.name, args, revision);
  if (call.name === 'add_section' && attempt.ad.onDevice && !attempt.teacher) {
    const read = sectionRead(attempt);
    if (read?.wholePage && read.revision === revision) {
      const page = attempt.session.state.pages[read.pageId];
      if (page) assignmentKey = sectionInsertKey(args, page.id, page.route, !!read.confirmRoute);
    }
  }
  asked.assignmentKey = assignmentKey;
  if (
    assignmentKey &&
    attempt.assignment?.key === assignmentKey &&
    attempt.assignment.revision === revision &&
    // An intentional second copy is valid. Suppress only a replay of the last write
    // after a cut-off response and before any new instruction or other change.
    (call.name !== 'add_section' ||
      (attempt.assignment.recovery && attempt.assignment.recovery === items.findLast((item) => item.kind === 'user'))) &&
    tools.some((t) => t.name === call.name)
  ) {
    const same = stamp(
      {
        ok: true,
        content: {
          alreadyApplied: true,
          ...(attempt.assignment.unchanged
            ? { changed: false, note: 'That field already had this value. Nothing changed. Do only the remaining work or finish now.' }
            : { note: 'This edit already succeeded. Do only the remaining work or finish now.' })
        }
      },
      readRevision(attempt)
    );
    learnResult(attempt, call, same);
    items.push(resultItem(attempt, call, same));
    if (attempt.assignment.reminded !== undefined && attempt.assignment.reminded < attempt.turns) {
      return stopAtLimit(attempt, 'the limit for repeated edits', 'repeated edit');
    }
    attempt.assignment.reminded = attempt.turns;
    return 'skip';
  }

  return null;
}

/** Why an offered call asks for what its tool does not offer in this run, or null. */
function refusedByOffer(attempt: RunAttempt, batch: CallBatch, asked: AskedCall, offered: boolean): string | null {
  const { tools } = batch;
  const { call, args } = asked;
  // A component the update tool does not offer this run is refused, even from a model that ignored its choices.
  const outside =
    offered && call.name === 'upsert_page_with_sections'
      ? pageOutside(tools, args)
      : offered && call.name === 'update_theme_component'
        ? outsideOffer(
            tools.find((t) => t.name === call.name),
            args
          )
        : offered && call.name === 'read_project'
          ? tasksReadOutside(
              tools.find((t) => t.name === call.name),
              args
            )
          : offered && call.name === 'open_in_editor'
            ? viewOutside(
                tools.find((t) => t.name === call.name),
                args
              )
            : // A small site run's apply_operations writes code components alone (#4920): its other changes go
              // through the tools that check them.
              offered &&
                call.name === 'apply_operations' &&
                ((attempt.current.focused && attempt.current.mode === 'site') || attempt.current.progressive)
              ? operationsOutside(
                  tools.find((t) => t.name === call.name),
                  args,
                  attempt.current.progressive && !contentModeOn(attempt.session.state)
                    ? offeredGroups(tools.find((t) => t.name === 'request_tools'))
                    : undefined,
                  attempt.current.operationGroups
                )
              : // The frontier model writes only what the run's offer names (#4923): nothing is sent for anything else.
                offered && call.name === 'write_component_code'
                ? codeWriterOutside(
                    tools.find((t) => t.name === call.name),
                    args
                  )
                : null;
  return outside;
}

/** What the author reads for a step the run did not offer the model: no tool's wording, and not the model's (#6941). */
function unofferedStep(ask: boolean, mutating: boolean): string {
  if (ask && mutating) return 'This was a read-only question, so the change was not made.';
  return mutating
    ? 'This change was not available to the assistant here, so it was not made.'
    : 'This was not available to the assistant here.';
}

/** Take in what a call came to: the run's account of its changes, the turn's activity and the model's next request. */
function recordOutcome(attempt: RunAttempt, batch: CallBatch, ran: RanCall): Promise<void> | null {
  const { call, args, mutating, assignmentKey, activity, offered, snapshot, repeat, outcome } = ran;
  const { run, msg, runId, signal, locations, items, executedOps, opResults, failures, readsDone, designRefusals, owner, deps } = attempt;
  // Kept before a repeated failure can end the run with this result never sent. A call Stop cut short is not,
  // unless its change landed first: the outcome says whether it was rolled back.
  if (!signal.aborted || outcome.mutated) learnResult(attempt, call, outcome);
  // The author kept a file whose uses this request had already removed (#2838): everything it changed goes back.
  if (attempt.keptAsset && !signal.aborted) {
    activity.status = 'done';
    return revertAndFinish(attempt, 'no-changes', attempt.keptAsset);
  }
  if (!outcome.ok && mutatingCall(call) && !NOTE_WRITES.has(call.name)) batch.changeRefused = true;
  // Setting an existing value is successful too. Remember its identity without treating it as a change.
  // A subsequent mutation invalidates the receipt, and a different assignment can still proceed.
  if (assignmentKey && call.name === 'edit_section' && outcome.content.ok && outcome.content.changed === false)
    attempt.assignment = { key: assignmentKey, revision: readRevision(attempt), unchanged: true };
  // Record a landed edit before honouring Stop, so the stopped result reports the rollback truthfully. A call that failed
  // part way may have left some (fonts added ahead of a refused batch), which are kept or undone with the rest.
  if (outcome.mutated) {
    attempt.assignment = assignmentKey ? { key: assignmentKey, revision: readRevision(attempt) } : undefined;
    // Whatever comes later in this turn was planned against the revision this just moved.
    batch.mutationTried = true;
    if (call.name === 'step_history') batch.steppedNow = true;
    else if (attempt.stepped) attempt.landedAfterStep = true;
    attempt.mutated = true;
    executedOps.push(...(outcome.ops ?? []));
    opResults.push(...(outcome.results ?? (outcome.ops ?? []).map(() => ({}))));
  }
  if (signal.aborted) throw new Error('Canceled');
  activity.status = outcome.ok ? 'done' : 'error';
  // A change refused and then made after all, to the same target, reads as tried again rather than failed (#6941). One
  // whose target is the selection or the section read matches only from the same reach and read.
  const retryKey = mutating ? retryKeyFor(call.name, args) : null;
  if (retryKey) {
    const implicit = IMPLICIT_TARGET.has(call.name);
    const r = implicit ? sectionRead(attempt) : undefined;
    const from = { reach: implicit ? attempt.authority : null, read: r ? JSON.stringify([r.pageId, r.shared ?? null, r.wholePage]) : '' };
    // A page upsert's repair finishes the draft its page's last refusal left: that refusal and the repairs refused since.
    const draftKey = draftKeyFor(call.name, args);
    const repair = repairsDraft(call.name, args);
    if (outcome.ok && outcome.mutated) {
      for (const key of [retryKey, ...(draftKey && repair ? [draftKey] : [])]) {
        const pending = attempt.failedChanges.get(key) ?? [];
        const same = pending.filter((f) => f.reach === from.reach && f.read === from.read);
        for (const f of same) f.step.retriedBy ??= activity.id;
        attempt.failedChanges.set(
          key,
          pending.filter((f) => !same.includes(f))
        );
      }
    } else if (!outcome.ok) {
      const failed = { step: activity, ...from };
      attempt.failedChanges.set(retryKey, [...(attempt.failedChanges.get(retryKey) ?? []), failed]);
      // Only a refused send of sections leaves a new draft; a repair refused is one more try at the draft held.
      if (draftKey && (repair || sendsSections(args)))
        attempt.failedChanges.set(draftKey, repair ? [...(attempt.failedChanges.get(draftKey) ?? []), failed] : [failed]);
    }
  }
  // Asked to stop and keep what is finished (#6943), the run ends with this call, whatever became of it: a failure is no
  // longer one to count or to fix. What it would have made is still to do.
  if (attempt.keepAsked) {
    if (!outcome.content.ok) {
      const { code, author } = outcome.content.error;
      activity.detail = code === 'CANCELLED' ? 'Stopped before it finished.' : (author ?? plainFailure(code));
      if (mutating && offered && call.name === 'apply_operations')
        for (const p of pageCreatesIn(args)) owe(attempt, { ...p, reason: 'skipped' });
    }
    return stopAsAsked(attempt);
  }
  // A page the author asked to go to opens now. The editor moves, the site does not: nothing is recorded as a change.
  // An attempt handed on (#3866) opens nothing the one before it already opened: the author may have moved since.
  if (outcome.ok && outcome.openPage && firstOpening(attempt, { page: outcome.openPage })) {
    deps.emit({ runId, conversationId: run.conversationId, kind: 'open-page', pageId: outcome.openPage });
  }
  // So does an entry, a section or an editor view it asked to open (#1406).
  if (outcome.ok && outcome.openEditor && firstOpening(attempt, { editor: outcome.openEditor })) {
    deps.emit({ runId, conversationId: run.conversationId, kind: 'open-editor', opening: outcome.openEditor });
  }
  if (call.name === 'locate_field') attempt.lookedUp = true;
  if (outcome.ok && outcome.directions?.length) attempt.directions = outcome.directions;
  // A Help section read is one the answer may cite (#5810): the latest few, each once.
  attempt.helpSources = citeHelp(attempt.helpSources, outcome);
  if (outcome.ok && outcome.location) {
    const l = outcome.location;
    // One place once, however often it was located: the destination's IDs, never the labels found on the way.
    const d = l.destination;
    const key = JSON.stringify(
      Object.keys(d)
        .sort()
        .map((k) => [k, (d as Record<string, unknown>)[k]])
    );
    locations.delete(key);
    locations.set(key, l);
  }
  // An answered question is a finished step that says what was asked; the answer is shown with it.
  const asked = msg.questions?.at(-1);
  if (outcome.ok && QUESTION_TOOLS.has(call.name) && asked?.answered !== undefined) activity.label = `Asked: ${asked.text}`;
  // Once the author has answered a question, the answer from before it no longer fits what they asked for.
  if (QUESTION_TOOLS.has(call.name) && asked?.answered !== undefined) attempt.unlinked = '';
  // So does restore_version's own question (#1947): what the author saved while it waited is theirs.
  if (
    outcome.ok &&
    (QUESTION_TOOLS.has(call.name) || call.name === 'restore_version') &&
    Array.isArray((outcome.content as { authorEdits?: unknown }).authorEdits)
  )
    batch.authorEdited = true;
  const key = `${call.name}:${args}`;
  if (outcome.ok) {
    failures.delete(key);
    if (outcome.mutated || (QUESTION_TOOLS.has(call.name) && asked?.answered !== undefined)) attempt.deviceWriteFailures = 0;
  } else {
    // The author is told in their own words where the failure has some; the model's message is the model's.
    activity.detail = outcome.content.ok
      ? undefined
      : (outcome.content.error.author ?? plainFailure(outcome.content.error.code, mutating, ALL_OR_NOTHING.has(call.name)));
    // Only a change that keeps failing ends the run; a read or check that fails (a preview that is
    // not running) costs a step but never throws away the work.
    // A tool this step did not offer never ran, so it says nothing about the change itself.
    // A second History step, refused, is no failure of the change: it never ends the run and its work. After a
    // restore every change is refused for good (#1947): that is no failure of the change itself. Nor is a note
    // change refused (#2270), which never changes the site.
    // Nor is one Content mode refused (#2407): the design stays protected however often it is asked for. Such a
    // refusal tells the model not to try again unless the batch held content to send alone.
    const designLocked = !outcome.content.ok && refusedByContentMode(outcome.content.error);
    // Nor is an image that can't be had (#3272): the site goes on without it.
    const counts =
      mutating &&
      offered &&
      !attempt.restored &&
      // The author kept the original. Counting that choice as a second failure can undo earlier work.
      !attempt.declinedLocalChange &&
      !designLocked &&
      !(attempt.stepped && call.name === 'step_history') &&
      !NOTE_WRITES.has(call.name) &&
      call.name !== 'import_remote_image';
    // A rejected batch is all or nothing: the pages it would have created are still owed.
    if (mutating && offered && call.name === 'apply_operations')
      for (const p of pageCreatesIn(args)) owe(attempt, { ...p, reason: 'rejected' });
    const n = counts ? (failures.get(key) ?? 0) + 1 : 0;
    if (counts) failures.set(key, n);
    // The same design change asked for again, after it was refused as one not to try again: the run ends with
    // the content it changed kept and checked, and says why.
    if (designLocked) {
      const again = (designRefusals.get(key) ?? 0) + 1;
      designRefusals.set(key, again);
      if (again >= LIMITS.repeatedFailures) {
        return stopAtLimit(
          attempt,
          'asking again for a design change',
          'The site’s design is protected in Content mode. The site’s owner can unlock design editing in the editor to change it.'
        );
      }
    }
    // Re-reading the same page between rejected writes with slightly different
    // arguments can otherwise tie up the local model for the full turn budget.
    // Bound consecutive failed writes so the user can intervene.
    const stalled =
      counts && (attempt.ad.onDevice || isLocalStudent(attempt.teacher)) && ++attempt.deviceWriteFailures >= LIMITS.deviceWriteFailures;
    if (n >= LIMITS.repeatedFailures || stalled) {
      // A change the model kept getting wrong may be one a stronger tier gets right (#3866); one the project or
      // the request's reach refuses is refused whoever asks.
      return revertAndFinish(
        attempt,
        'failed',
        stalled && n < LIMITS.repeatedFailures
          ? 'The offline editor couldn’t apply the change after three attempts. Select the part you want to change and try one edit at a time.'
          : repeatedFailureSummary(activity.detail),
        activity.detail,
        undefined,
        [],
        !outcome.content.ok && MODEL_MISTAKES.has(outcome.content.error.code) ? 'validation' : undefined
      );
    }
  }
  // A check that could not run names what it was checking in its error's details.
  const checked = (outcome.content.ok ? outcome.content : (outcome.content.error.details ?? {})) as Record<string, unknown>;
  if (call.name === 'inspect_layout') {
    // Keyed by the page the tool resolved (a route and an ID name the same page), so a repeated
    // check replaces the earlier result instead of adding another line.
    // A check of chosen elements (refs) never stands for the page: it is left out of the card, passed or failed.
    const c = checked as { pageId?: string; viewport?: string };
    attempt.inspections.record(c.pageId ?? `?${args}`, c.viewport ?? '', outcome.ok, checked, outcome.report, narrowedInspection(args));
  }
  if (call.name === 'inspect_component') {
    // Keyed by the component the tool resolved and its sample; each window of cases is kept apart, and a
    // repeated check of a window replaces the last.
    // Each palette apart (#2001): a component clean in light colors is not checked in dark ones.
    const c = checked as { definitionId?: string; placement?: unknown; offset?: number; scheme?: unknown };
    attempt.inspections.recordComponent(
      c.definitionId ? JSON.stringify([c.definitionId, c.placement ?? null, ...(c.scheme === 'dark' ? ['dark'] : [])]) : `?${args}`,
      Number(c.offset) || 0,
      outcome.ok,
      checked
    );
  }
  owner.emitMessage(run, msg);
  const item = resultItem(attempt, call, outcome);
  items.push(item);
  // A Help call that failed (busy, or not yet answered) may be sent again as it was (#5810): it is no read to repeat.
  if (snapshot && !repeat && item.kind === 'tool_result' && (outcome.ok || !deps.help || !HELP_TOOLS.has(call.name)))
    readsDone.set(snapshot, { item, content: item.content, turn: attempt.turns });
  if (mutatingCall(call)) msg.text = '';

  return null;
}

/** Run the calls of one response, in order, then enter the next step, unless the attempt ended with one of them. */
export async function runCalls(attempt: RunAttempt, step: FittedStep, done: ModelReply): Promise<Round> {
  const { tools } = step;
  const { signal, session, ask, perf, startDefinition, items, host } = attempt;
  if (attempt.answerOnly && !tools.length) {
    await stopAtLimit(attempt, 'repeating the same checks', 'The offline model repeated its checks instead of answering.');
    return 'ended';
  }
  attempt.declinedWrite = false;
  const endTurn = perf
    ? perf.span('ai.turnTools', {
        turn: attempt.turns,
        calls: done.toolCalls.length,
        reads: done.toolCalls.filter((c) => !MUTATING_TOOLS.has(c.name as never)).length
      })
    : NO_SPAN;

  const batch: CallBatch = {
    done,
    tools,
    mutationTried: false,
    steppedNow: false,
    changeRefused: false,
    authorEdited: false,
    started: new Map(),
    measuring: slots(MEASURE_AT_ONCE),
    planned: readState(attempt),
    repeatedNow: 0
  };
  for (const [index, call] of done.toolCalls.entries()) {
    if (signal.aborted) throw new Error('Canceled');
    if (attempt.keepAsked) {
      await stopAsAsked(attempt);
      return 'ended';
    }
    if (QUESTION_TOOLS.has(call.name)) batch.planned = readState(attempt);
    const mutating = mutatingCall(call);
    // Page and selection tools work from the current project, so several can safely run in one turn.
    const revisionBound = REVISION_BOUND_TOOLS.has(call.name as never);
    // What the call asks for, however it was encoded; the history keeps the text the model sent.
    const args = decodedArguments(call);

    const asked: AskedCall = { call, args, mutating, revisionBound, assignmentKey: null };
    const held = holdCall(attempt, batch, asked);
    if (held === 'skip') continue;
    if (held) {
      await held;
      return 'ended';
    }
    // From here the run may have something to keep (haltKeeping), unless all this call does is read or ask.
    if (!OVERLAPPING_TOOLS.has(call.name) && !QUESTION_TOOLS.has(call.name)) attempt.run.acted = true;
    attempt.callRevision = session.revision;
    const activity = addActivity(
      attempt,
      activityLabel(
        { name: call.name, arguments: args },
        {
          state: readState(attempt),
          definitionId: startDefinition?.definitionId,
          shownPageId: host.shownPageId?.(),
          onlyShownPage: host.onlyShownPage?.()
        }
      ),
      call.name
    );
    // Only tools offered for this run can be called.
    const offered = tools.some((t) => t.name === call.name);
    const outside = refusedByOffer(attempt, batch, asked, offered);
    // Content mode (#2407) refuses a design tool by name, offered earlier or not, so the model can tell the user why.
    const protectedDesign = contentModeToolRefusal(session.state, call.name);
    // A question asking again for a read it already has is answered from it (#2858), and ends once it has been
    // told to answer and asks again.
    const snapshot = offered && !protectedDesign ? readKey(attempt, call) : null;
    const seen = alreadyRead(attempt, snapshot);
    // One that also reads beside the site runs again, and is a repeat only when it says the same.
    const rerun =
      seen && RERUN_READS.has(call.name)
        ? await (startReads(attempt, batch, index), batch.started.get(call) ?? runCall(attempt, call))
        : null;
    const repeat = seen && (!rerun || serializeResult(rerun.content, call.name, false) === seen.content) ? seen : null;
    // Only a read the model has seen the result of: the same new read sent twice in one response is answered from the first.
    if (repeat && attempt.repeatNudged && repeat.turn < attempt.turns) {
      activity.status = 'error';
      await stopAtLimit(
        attempt,
        'repeating the same step',
        'The AI kept asking for the same information it already had instead of answering. Try asking again, or use a larger model.'
      );
      return 'ended';
    }
    // Only a read whose result the model has seen counts: the same new read sent twice in one response is no loop.
    if (repeat && repeat.turn < attempt.turns) batch.repeatedNow++;
    const reached: ResultOutcome = repeat
      ? stamp(
          {
            ok: false,
            content: {
              error: {
                code: 'INVALID_ARGUMENT',
                // An edit is told to go on with what is left of it, not to stop at an answer (#5810).
                message: attempt.ask ? REPEATED_READ : REPEATED_HELP_READ,
                recoverable: true,
                author: 'Already read: the same step was asked for again.'
              }
            }
          },
          readRevision(attempt)
        )
      : rerun
        ? rerun
        : protectedDesign
          ? stamp(
              toolError('SCOPE_MISMATCH', protectedDesign, {
                recoverable: false,
                details: CONTENT_MODE_DETAILS,
                author: 'The site’s design is protected in Content mode, so this was not made.'
              }),
              readRevision(attempt)
            )
          : !offered
            ? // A question is never offered a change, so none can be made in it; elsewhere one may be offered once the scope widens.
              stamp(
                toolError('INVALID_ARGUMENT', `Unknown tool "${call.name}".${groupHint(tools, call.name)}`, {
                  recoverable: !(ask && mutating),
                  author: unofferedStep(ask, mutating)
                }),
                readRevision(attempt)
              )
            : outside
              ? stamp(toolError('SCOPE_MISMATCH', outside), readRevision(attempt))
              : await (startReads(attempt, batch, index), batch.started.get(call) ?? runCall(attempt, call));
    // A question reads the site as it was asked about: a page deleted since then cannot be opened, and the model
    // is told so rather than told it is open (#1357).
    const outcome: ResultOutcome =
      reached.ok && reached.openPage && !Object.hasOwn(session.state.pages, reached.openPage)
        ? stamp(
            toolError('INVALID_ARGUMENT', 'That page was deleted while you answered. Nothing was opened: tell the author so.'),
            readRevision(attempt)
          )
        : reached.ok && reached.openEditor && !openingInSite(session.state, reached.openEditor)
          ? stamp(
              toolError(
                'INVALID_ARGUMENT',
                `${STALE_OPENING[reached.openEditor.kind] ?? 'That was deleted'} while you answered. Nothing was opened: tell the author so.`
              ),
              readRevision(attempt)
            )
          : reached;

    const ended = recordOutcome(attempt, batch, { ...asked, activity, offered, snapshot, repeat, outcome });
    if (ended) {
      await ended;
      return 'ended';
    }
  }
  endTurn();
  // Compare the actual arguments and receipt, including revision. A new section, offset,
  // user turn or successful change breaks the streak.
  const guardReads =
    attempt.ad.onDevice || isLocalStudent(attempt.teacher) || (attempt.teacher === 'siteorigin' && attempt.run.teacherRunbook);
  const reads = !ask && guardReads ? projectReadWindow(items, attempt.recentReadResults) : undefined;
  if (reads && repeatedProjectReads(reads) >= 4) {
    await stopAtLimit(attempt, 'four identical project reads', 'repeated project read');
    return 'ended';
  }
  if (reads && repeatsProjectReadCycle(reads)) {
    await stopAtLimit(attempt, 'repeating the same sequence of project checks', 'repeated project read');
    return 'ended';
  }
  if (
    ask &&
    attempt.ad.onDevice &&
    !attempt.teacher &&
    !attempt.delegation &&
    (finishNavigation(items, attempt.helpSources.length > 0) || repeatsValidationTail(items))
  ) {
    attempt.answerOnly = {
      kind: 'user',
      text: 'Answer the question now in the author’s language, using the results above. Say what you could not verify. Do not call another tool.'
    };
    items.push(attempt.answerOnly);
    return nextStep(attempt);
  }
  attempt.repeatedReads += batch.repeatedNow;
  if (attempt.repeatedReads >= LIMITS.repeatedReads && !attempt.repeatNudged) {
    attempt.repeatNudged = true;
    // An edit is told to go on with what is left of it, not to stop at an answer (#5810).
    items.push({ kind: 'user', text: attempt.ask ? ASK_REPEAT_NUDGE : HELP_REPEAT_NUDGE });
  }
  return nextStep(attempt);
}
