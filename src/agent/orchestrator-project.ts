/**
 * What an attempt at a request reads of the project, and what it tells the model and the author of each step: the state
 * and revision its tools work from, the problems the project had before it, its activity lines and its tool results.
 */
import { type Diagnostic, diagnosticKey, stopsExportOnly } from '@pipeline/validate';
import type { ChatActivity, ChatChange } from '@shared/api';
import { newId } from '@shared/ids';
import type { ToolErrorCode } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { PreviewCheck } from './preview-check';
import { InspectionLog } from './report';
import { type ResultOutcome, serializeResult, stamp, toolError } from './result';
import { changedComponents, introducedReusability } from './reusability';
import { teacherCapabilities } from './teacher';
import { MUTATING_TOOLS, decodedArguments } from './tools';
import type { CanonicalItem, ToolCall } from './types';
import { untilStopped } from './validation';
import type { RunAttempt } from './orchestrator-attempt';
import { OFF_SITE_WRITES, mutatingCall, snapshotReadKey } from './orchestrator-prompts';
import { READ_HELP, SEARCH_HELP } from './help-tools';

/** Studio Help's two tools (#5810), which the run's own lookup answers. */
export const HELP_TOOLS = new Set<string>([SEARCH_HELP, READ_HELP]);

/** How a History step a request took is named: its entry’s label, or how many it took. */
export const steppedName = (s: { steps: number; label?: string }) => (s.label ? `"${s.label}"` : `${s.steps} changes`);
/** The step, said on the result card (#1405). */
export const steppedText = (s: { direction: 'undo' | 'redo'; steps: number; label?: string }) =>
  `${s.direction === 'undo' ? 'Undid' : 'Redid'} ${steppedName(s)}`;
/** What a request that restored a saved version (#1947) is told of a change it tries after: the restore was its one change. */
export const restoredNothingMore = (r: { name: string }) =>
  `This request restored the version "${r.name}", its one change, so it can change nothing more. Tell the user what was done; they can ask for more changes in a new message.`;

/**
 * This run has changed the project: only ever an edit, which holds the session's one checkpoint. A question beside
 * an edit (#5169) never reads that edit's changes as its own.
 */
export function changedHere(attempt: RunAttempt) {
  const { session, ask } = attempt;

  return !ask && session.runChanged();
}

export function adCaps(attempt: RunAttempt) {
  const { ad, teacher } = attempt;

  return teacher ? teacherCapabilities(teacher) : ad.adapter.capabilities();
}

// Problems the project already had (including components that already fail to build) are not the run's. Each is
// known by where it is (`diagnosticKey`, as the save gate tells them, so a rename is not one) and counted: the same
// message somewhere new is a new problem. Read with the state a question answers about, before anything is awaited.
// A collaborator's request hears nothing of the project's external sources, whose problems name them.
export function projectDiagnostics(attempt: RunAttempt): Diagnostic[] {
  const { run, session } = attempt;

  return run.delegation
    ? session.diagnostics().filter((d) => !d.code?.startsWith('SOURCE_') && d.owner?.kind !== 'source')
    : session.diagnostics();
}

function guestView(attempt: RunAttempt, state: ProjectState): ProjectState {
  if (attempt.guestRead?.from !== state)
    attempt.guestRead = {
      from: state,
      view: { ...state, brief: undefined, tasks: undefined, sources: undefined, wordpressMigration: undefined }
    };
  return attempt.guestRead.view;
}

// A collaborator's question reads the site as it was asked about, as guests are given it (#1806).
export function readState(attempt: RunAttempt) {
  const { run, session, ask } = attempt;

  return ask
    ? run.delegation
      ? guestView(attempt, attempt.startState)
      : attempt.startState
    : run.delegation
      ? guestView(attempt, session.state)
      : session.state;
}

export function readRevision(attempt: RunAttempt) {
  const { session, ask, startRevision } = attempt;

  return ask ? startRevision : session.revision;
}

/**
 * A question's check of the live site (validate_project builds the project as it is now, inspect_layout measures
 * what the preview serves now) speaks for the site it is about only while the author has not changed it since, and a
 * measurement only when the preview served that revision: otherwise it found what a newer site does, and says so.
 */
export function askedAbout(attempt: RunAttempt, name: string, outcome: ResultOutcome): ResultOutcome {
  const { session, startRevision } = attempt;

  if (!outcome.ok || (name !== 'validate_project' && name !== 'inspect_layout')) return outcome;
  // Checking the documents alone (validation's default profile) reads only the site as asked about.
  if (name === 'validate_project' && (outcome.content as { profile?: unknown }).profile === 'schema') return outcome;
  const content = outcome.content as { pageId?: unknown; viewport?: unknown; report?: { previewRevision?: unknown } };
  const served = name === 'inspect_layout' ? content.report?.previewRevision : startRevision;
  if (session.revision === startRevision && served === startRevision) return outcome;
  const details = name === 'inspect_layout' ? { details: { pageId: content.pageId, viewport: content.viewport } } : {};
  if (session.revision === startRevision)
    return stamp(
      toolError(
        'VALIDATION_FAILED',
        'Layout could not be inspected: the preview did not say it served the site this question is about.',
        details
      ),
      startRevision
    );
  const what = name === 'inspect_layout' ? 'the page could not be measured as it was' : 'it could not be validated as it was';
  return stamp(
    toolError(
      'STALE_REVISION',
      `The site has changed since this question was asked, so ${what}. Answer from what you read, and tell the author to ask again to check the site as it is now.`,
      { recoverable: false, ...details }
    ),
    startRevision
  );
}

export function countBaseline(attempt: RunAttempt, diags: Diagnostic[]) {
  const { baseline } = attempt;

  baseline.clear();
  for (const d of diags) if (d.severity === 'error') baseline.set(diagnosticKey(d), (baseline.get(diagnosticKey(d)) ?? 0) + 1);
}

/** The errors among `diags` the run introduced, and those it found already there (each one matched once). */
export function sortErrors(attempt: RunAttempt, diags: Diagnostic[]) {
  const left = new Map(attempt.baseline);
  const fresh: Diagnostic[] = [];
  const known: Diagnostic[] = [];
  for (const d of diags) {
    // A link to a draft is often what was asked for (a page published next); the website export says so itself.
    if (d.severity !== 'error' || stopsExportOnly(d)) continue;
    const n = left.get(diagnosticKey(d)) ?? 0;
    if (n > 0) {
      left.set(diagnosticKey(d), n - 1);
      known.push(d);
    } else fresh.push(d);
  }
  return { fresh, known };
}

/** Reusability warnings the run brought in on the components it made or changed. */
export function freshReusability(attempt: RunAttempt, diags: Diagnostic[]) {
  return introducedReusability(attempt.startDiagnostics, diags, () => changedComponents(attempt.startState, attempt.session.state));
}

/**
 * The History step landed (#2012): the run goes on from the project it leaves, as if it had started there. What the
 * step brought back (a problem an undone fix had solved, say) is the author's, never the run's to repair, and a page
 * measured before it says nothing of the page now.
 */
export async function startFromStep(attempt: RunAttempt) {
  const { signal, runHost, session, macros, requestText, ctx, executedOps, opResults, failures } = attempt;

  attempt.startState = structuredClone(session.state);
  attempt.startDiagnostics = projectDiagnostics(attempt);
  const build = await untilStopped(runHost.compileAll(), signal).catch(() => []);
  countBaseline(attempt, [...attempt.startDiagnostics, ...build]);
  attempt.inspections = new InspectionLog();
  attempt.preview = new PreviewCheck(attempt.startState, requestText, ctx?.viewport);
  executedOps.length = 0;
  opResults.length = 0;
  // A page draft rejected before the step names sections as they were then: never repaired onto the page now.
  for (const route of macros.drafts.keys()) (macros.outdated ??= new Set()).add(route);
  // Nor does a change that failed before it count against the same change sent after it.
  failures.clear();
  attempt.retries.forget();
}

export function addActivity(attempt: RunAttempt, label: string, tool: string): ChatActivity {
  const { run, msg, activities, owner } = attempt;

  // A repair pass is finished once the next real step starts.
  for (const x of activities) if (x.tool === 'repair' && x.status === 'running') x.status = 'done';
  const a: ChatActivity = { id: newId('act'), label, status: 'running', tool };
  activities.push(a);
  owner.emitMessage(run, msg);
  return a;
}

/** A change the run itself refuses, at the revision the run reads (a question's is the one it started at). */
/** `author`: what the author's step says of it, where the message names tools and operations for the model. */
export function refused(attempt: RunAttempt, code: ToolErrorCode, message: string, recoverable: boolean, author?: string) {
  return {
    ok: false as const,
    revision: readRevision(attempt),
    error: { code, message, recoverable, ...(author ? { author } : {}) }
  };
}

/** A call's result as the model receives it, in the one shape every tool result has. */
// A change that worked landed, this time or the first time it was sent: a cut report of it never asks for it again.
export function resultItem(attempt: RunAttempt, call: ToolCall, outcome: ResultOutcome): CanonicalItem {
  // (#1984) Every change to the site the model sends ends here, refused before it ran or not; only one that lands clears it.
  if (MUTATING_TOOLS.has(call.name as never) && !OFF_SITE_WRITES.has(call.name)) {
    // A page update can apply an identical value (mutated records that it ran).
    // The macro compares both states. Only finishUnchanged uses this receipt.
    const result = outcome.content;
    attempt.checkedDeviceLink =
      attempt.toolCaps.sectionEdits &&
      !attempt.triedSiteWrite &&
      (call.name === 'edit_section' || call.name === 'upsert_page_with_sections') &&
      outcome.ok &&
      result.ok &&
      result.changed === false &&
      typeof result.field === 'string' &&
      typeof result.target === 'string' &&
      typeof result.destination === 'string'
        ? { revision: result.revision, target: result.target, route: result.destination }
        : undefined;
    attempt.triedSiteWrite = true;
    attempt.editRefused = outcome.ok ? attempt.editRefused && !outcome.mutated : true;
  }
  if (MUTATING_TOOLS.has(call.name as never) && !outcome.ok) attempt.writeRefused = true;
  // A change after the History step (#2012): one refused and never made leaves the request partly done. A second
  // step, refused, is not one of them.
  if (attempt.stepped && MUTATING_TOOLS.has(call.name as never) && !OFF_SITE_WRITES.has(call.name) && call.name !== 'step_history')
    attempt.followUpRefused = outcome.ok ? attempt.followUpRefused && !outcome.mutated : true;
  return resultItemOf(attempt, call, outcome);
}

function resultItemOf(attempt: RunAttempt, call: ToolCall, outcome: ResultOutcome): CanonicalItem {
  return {
    kind: 'tool_result',
    callId: call.id,
    name: call.name,
    content: serializeResult(outcome.content, call.name, outcome.ok && mutatingCall(call)),
    isError: !outcome.ok,
    // A picture goes only to a model that can see it (#3273), beside the result's text.
    ...(outcome.ok && outcome.image && attempt.capabilities.vision ? { image: outcome.image } : {})
  };
}

/**
 * A tool call's result for learning mode: the item the model is sent, and what it did beside that (the edits it
 * applied, or its error whole, which the item may shorten).
 */
export function learnResult(attempt: RunAttempt, call: ToolCall, outcome: ResultOutcome) {
  return attempt.run.learn?.({
    type: 'tool_result',
    call,
    ok: outcome.ok,
    // Recording the same result must not count as another site write.
    item: resultItemOf(attempt, call, outcome),
    ...(outcome.content.ok ? {} : { error: outcome.content.error }),
    ...(outcome.mutated ? { mutated: true, ops: outcome.ops ?? [], results: outcome.results ?? [] } : {})
  });
}

export function readKey(attempt: RunAttempt, call: ToolCall): string | null {
  const { session, ask, startRevision } = attempt;

  // An edit that asks how to do something (#5810) repeats its Help no more than a question does; its project topics
  // read the site as it is now, so are known by the revision they read.
  return ask
    ? snapshotReadKey(call.name, decodedArguments(call), startRevision, session.revision)
    : attempt.helpAsked && HELP_TOOLS.has(call.name)
      ? snapshotReadKey(call.name, decodedArguments(call), session.revision, session.revision)
      : null;
}

export function alreadyRead(attempt: RunAttempt, key: string | null) {
  const { items, readsDone } = attempt;

  const done = key ? readsDone.get(key) : undefined;
  return done && done.item.kind === 'tool_result' && done.item.content === done.content && items.includes(done.item) ? done : null;
}

/** The step as the card lists it: a change already in History, never one this turn's Undo takes back. */
export function stepChanges(attempt: RunAttempt): ChatChange[] {
  return attempt.stepped ? [{ label: steppedText(attempt.stepped), historyStep: attempt.stepped.direction }] : [];
}

export function firstOpening(attempt: RunAttempt, what: unknown) {
  const { opened } = attempt;

  const key = JSON.stringify(what);
  if (opened.has(key)) return false;
  opened.add(key);
  return true;
}
