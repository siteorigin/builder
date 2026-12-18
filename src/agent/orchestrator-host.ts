/** The host an attempt's tools run against (ToolHost): each tool's reach into the project, as the request allows it. */
import { isLocalStudent } from '@shared/ai-students';
import { ASTRA } from '@shared/frontier-endpoint';
import type { ProviderId, RestoreVersionResult, VersionReview } from '@shared/api';
import type { TeacherEndpointId } from '@shared/teacher-endpoints';
import type { DownloadFormat } from '@shared/chat-downloads';
import { maskCode, maskMentions } from '@shared/chat-mentions';
import type { PaletteScheme } from '@shared/color-scheme';
import type { ComponentPreviewStep } from '@shared/component-preview';
import { checkEditBatch } from '@shared/live/capabilities';
import type { EditOperation } from '@shared/ops';
import type { PreviewControlSettings } from '@shared/preview-control';
import type { ReviewPage, ReviewWidth } from '@shared/review-edition';
import { FOCUSED_WINDOW_TOKENS } from '@shared/tokens';
import { VERSION_NAME_MAX, versionNameKey } from '@shared/version-review';
import { noteDescription } from './alt-text';
import { type CodeWriterAnswer, askCodeWriter, codeWriterName } from './code-writer';
import { type ConsultAnswer, type ConsultFile, CONSULT_TIMEOUT_MS, MAX_CONSULTS, askConsultant, consultText } from './frontier-consult';
import { adviceRefusal } from './device-advice';
import { quotedLabels } from './local-buttons';
import { definitionTarget } from './definition';
import { describedBy } from './describe-tool';
import { asksForThisPage } from './editor-nav';
import { createHelpLookup } from './help-tools';
import { builderHelpTopics } from './builder-help';
import { recordedAdapter } from './learning';
import { noteOutside, noteToolHost, notesNamed } from './note-tools';
import { checksReached } from './preview-check';
import { pagesTouched } from './report';
import type { RouteTarget } from './routing';
import { authorityCheck, checkAuthority } from './scope';
import type { SourceToolHost } from './source-tools';
import { designReferenceScale } from './theme-design-reference';
import { GROUP_IMPLIES, type ToolGroup, offeredGroups } from './tool-groups';
import { type ToolHost, asksToStep, findsOtherThemes } from './tools';
import type { AgentModelAdapter, CanonicalItem } from './types';
import { untilStopped } from './validation';
import { MAX_WEBSITE_INSPECTIONS } from './website-tools';
import type { RunAttempt } from './orchestrator-attempt';
import { historyNext } from './orchestrator-context';
import { applyChange } from './orchestrator-edits';
import { keepDownload } from './orchestrator-ending';
import { groupPossible, openedTools, runTools, sectionRead } from './orchestrator-groups';
import { addLibraryFont, fontsourceFamilies, importImage, libraryWrites } from './orchestrator-inserts';
import {
  adCaps,
  changedHere,
  projectDiagnostics,
  readRevision,
  readState,
  refused,
  startFromStep,
  steppedName,
  steppedText
} from './orchestrator-project';
import {
  HISTORY_REDO_YES,
  HISTORY_UNDO_YES,
  READ_ONLY_REFUSAL,
  REVIEW_YES,
  VERSION_YES,
  codeWriterInstructions,
  sentence
} from './orchestrator-prompts';
import { askUser, confirmWrite } from './orchestrator-questions';

/**
 * A run's external sources (#680) as `reads` gives them, which Stop and keep ends too (#6943): all but a sync only read
 * and test them. A sync is a change, asked of `host`, so only Stop and undo calls one off.
 */
const sourcesOf = (host: SourceToolHost, reads: SourceToolHost): SourceToolHost => ({
  ...reads,
  ...(host.sync ? { sync: host.sync } : {})
});

/** How a call to another model ends without an answer: called off, out of time, or no longer allowed or reachable. */
type SideFailure = { ok: false; reason: 'cancelled' | 'failed' | 'unavailable'; message: string };

/**
 * One request a run's tool call sends to another model (the frontier model writing code, #4923, or answering a
 * question, frontier-consult.ts): checked as still `allowed` when the call needs it and again once its client is open,
 * just before anything is sent; sent once, with no tools; ended at once by Stop, the run's time limit or the call's
 * own (`limitMs`), whatever it is waiting on; and recorded by learning mode in the run's conversation as a call of its
 * own (`call`) beside the request whose tool call (`callId`) asked for it. It writes nothing to the project.
 */
async function sideCall<A extends { ok: boolean }>(
  attempt: RunAttempt,
  c: {
    call: 'frontier_code' | 'frontier_consult';
    callId: string;
    allowed: () => Promise<boolean>;
    notAllowed: string;
    /** Opens the model's client. `standIn`: a teacher run's open model standing in for the frontier, named on its records. */
    open: (
      signal: AbortSignal
    ) => Promise<{ adapter: AgentModelAdapter; provider: ProviderId; model: string; standIn?: TeacherEndpointId } | { error: string }>;
    /** Why the model that opened is not the one the call was offered for, or null. */
    mismatch?: (opened: { provider: ProviderId; model: string }) => string | null;
    ask: (adapter: AgentModelAdapter, model: string, signal: AbortSignal) => Promise<A>;
    /** What a call the time limit ends while the model answers says. */
    timedOutWhile: string;
    limitMs?: number;
  }
): Promise<A | SideFailure> {
  // A side call changes nothing, so either Stop ends it (#6943).
  const { run, work: signal, limitMs } = attempt;
  const cancelled = { ok: false as const, reason: 'cancelled' as const, message: 'Canceled' };
  const timedOut = (message = 'The request ran out of time.') => ({ ok: false as const, reason: 'failed' as const, message });
  const withdrawn = (message: string) => ({ ok: false as const, reason: 'unavailable' as const, message });
  const left = Math.min(limitMs - (attempt.activeMs + Date.now() - attempt.lastResume), c.limitMs ?? Infinity);
  if (signal.aborted) return cancelled;
  if (left <= 0) return timedOut();
  const child = new AbortController();
  let expired = false;
  const stop = () => child.abort();
  signal.addEventListener('abort', stop, { once: true });
  const deadline = setTimeout(() => {
    expired = true;
    child.abort();
  }, left);
  // Stop and the time limit end the call while Settings are read or the model's client opens, and outrank what
  // either then says.
  let halt: () => void = () => undefined;
  const halted = new Promise<null>((res) => {
    halt = () => res(null);
    child.signal.addEventListener('abort', halt, { once: true });
  });
  const ended = () => (expired && !signal.aborted ? timedOut() : cancelled);
  try {
    const offered = await Promise.race([c.allowed(), halted]);
    if (child.signal.aborted) return ended();
    if (!offered) return withdrawn(c.notAllowed);
    const opened = await Promise.race([
      c.open(child.signal).catch((e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })),
      halted
    ]);
    if (child.signal.aborted || !opened) return ended();
    if ('error' in opened) return withdrawn(opened.error);
    const moved = c.mismatch?.(opened);
    if (moved) return withdrawn(moved);
    const still = await Promise.race([c.allowed(), halted]);
    if (child.signal.aborted) return ended();
    if (!still) return withdrawn(c.notAllowed);
    // Its own request index, taken only when the request is sent (one too long to send takes none), after the
    // request that asked for it, so no two requests of a turn share one. Its parent is the turn whose reply asked for
    // it, whatever side calls earlier in that reply took.
    const parentRequestIndex = attempt.turnRequest;
    const learn = run.learn;
    let recorded: AgentModelAdapter | null = null;
    const adapter: AgentModelAdapter = learn
      ? {
          capabilities: () => opened.adapter.capabilities(),
          streamTurn: (req, s, note) =>
            (recorded ??= recordedAdapter(opened.adapter, learn, {
              call: c.call,
              provider: opened.provider,
              requestIndex: ++attempt.requests,
              step: attempt.turns,
              parentRequestIndex,
              toolCallId: c.callId,
              ...(c.call === 'frontier_consult' ? { contextOnly: true, consultRole: 'adviser' } : {}),
              ...(opened.standIn ? { standIn: { host: opened.standIn.host, model: opened.standIn.model } } : {})
            })).streamTurn(req, s, note)
        }
      : opened.adapter;
    const answer = await c.ask(adapter, opened.model, child.signal);
    // A time limit, not Stop, ended it: the run's own clock ends the run at its next step.
    if (!answer.ok && (answer as unknown as SideFailure).reason === 'cancelled' && expired && !signal.aborted)
      return timedOut(c.timedOutWhile);
    return answer;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener('abort', stop);
    child.signal.removeEventListener('abort', halt);
  }
}

/**
 * The frontier model writes one component's code (#4923): checked as still offered by automatic routing, with
 * Developer mode still on (sideCall), the model it opens being the one routing chose.
 */
export async function writeCode(
  attempt: RunAttempt,
  target: RouteTarget,
  request: { items: CanonicalItem[]; rewritten?: string },
  callId: string
): Promise<CodeWriterAnswer & { by?: string }> {
  const { owner, deps } = attempt;
  const by = codeWriterName(target.recipient);
  const answer = await sideCall(attempt, {
    call: 'frontier_code',
    callId,
    // A key removed, another model chosen or Developer mode turned off in Settings meanwhile sends nothing.
    allowed: async () => (await owner.offeredNow(target)) && (await deps.codeEnabled?.().catch(() => false)) === true,
    notAllowed: 'automatic routing no longer offers it, or Developer mode is off, so nothing was sent.',
    open: (signal) => deps.adapter(signal, target.recipient),
    mismatch: (opened) =>
      opened.provider !== target.recipient.provider || opened.model !== target.recipient.model
        ? 'Settings would now send it to another model, so nothing was sent.'
        : null,
    ask: (adapter, model, signal) => askCodeWriter(adapter, model, codeWriterInstructions(), request.items, signal, request.rewritten),
    timedOutWhile: 'The request ran out of time while the code was being written.'
  });
  return { ...answer, by };
}

/** Advice for a local editor request. Every send is reviewed, never replayed on denial, failure or a new message. */
async function consultDevice(attempt: RunAttempt, question: string, files: readonly ConsultFile[], callId: string): Promise<ConsultAnswer> {
  const { run, deps, work: signal } = attempt;
  const grant = run.deviceAdvice;
  const unavailable = 'Design advice is closed for this request. Continue locally.';
  const closed = { ok: false as const, reason: 'unavailable' as const, message: unavailable };
  if (!grant || grant.closed || !attempt.consult || run.mode !== 'edit' || run.routed || run.delegation || run.teacher) return closed;
  const most = MAX_CONSULTS[grant.level];
  if (grant.questions.size >= most) return { ok: false, reason: 'limit', message: 'Continue locally.' };
  const key = question.trim().replace(/\s+/g, ' ').toLowerCase();
  if (grant.questions.has(key)) return { ok: false, reason: 'failed', message: 'This question was already answered. Use that advice.' };
  const why = adviceRefusal(attempt, question, files);
  if (why) return { ok: false, reason: 'failed', message: `Nothing was sent. ${why}` };
  const stillAllowed = async () => !signal.aborted && !deps.offline?.() && (await grant.client.available().catch(() => false));
  const close = () => {
    grant.closed = true;
    attempt.consult = null;
  };
  if (!(await stillAllowed())) {
    close();
    return closed;
  }
  const send = 'Send to OpenAI';
  const detail = [question, ...files.map((f) => `${f.path} (${f.text.length.toLocaleString('en-US')} characters)`)].join('\n');
  const answer = await askUser(
    attempt,
    `Send this design question${files.length ? ' and the full files shown below' : ''} to OpenAI GPT-6.3 Astra? OpenAI bills your account using your saved API key. Question ${grant.questions.size + 1} of ${most} for this edit. Keep local skips further questions to OpenAI.`,
    ['Keep local', send],
    false,
    undefined,
    'running',
    undefined,
    { detail, preview: consultText(question, files) }
  );
  if (answer !== send || signal.aborted) {
    close();
    return signal.aborted ? { ok: false, reason: 'cancelled', message: 'Canceled' } : closed;
  }
  grant.questions.add(key);
  const result = await sideCall(attempt, {
    call: 'frontier_consult',
    callId,
    allowed: stillAllowed,
    notAllowed: unavailable,
    open: (stop) => grant.client.open(stop),
    mismatch: (opened) => (opened.provider === ASTRA.host && opened.model === ASTRA.model ? null : unavailable),
    ask: (adapter, model, stop) => askConsultant(adapter, model, question, files, stop),
    timedOutWhile: 'OpenAI did not finish in time.',
    limitMs: CONSULT_TIMEOUT_MS
  });
  if (!result.ok || grant.questions.size >= most) close();
  return result.ok || result.reason === 'cancelled' ? result : closed;
}

/** A local editor can open the adviser for one confirmed question at a time. */
export async function consultFrontier(
  attempt: RunAttempt,
  question: string,
  files: readonly ConsultFile[],
  callId: string
): Promise<ConsultAnswer> {
  if (attempt.ad.onDevice) return consultDevice(attempt, question, files, callId);
  const consultant = attempt.consult ? attempt.deps.consultant : undefined;
  if (!consultant) return { ok: false, reason: 'unavailable', message: 'No frontier model can be consulted from this request.' };
  const most = MAX_CONSULTS[attempt.consult ?? 'low'];
  if (attempt.consults >= most)
    return {
      ok: false,
      reason: 'limit',
      message: `This request has asked ${most} question${most === 1 ? '' : 's'} already, the most its budget allows.`
    };
  attempt.consults++;
  const answer = await sideCall(attempt, {
    call: 'frontier_consult',
    callId,
    // The launch's own: nothing in Settings changes it.
    allowed: async () => true,
    notAllowed: '',
    open: consultant,
    ask: (adapter, model, signal) => askConsultant(adapter, model, question, files, signal),
    timedOutWhile: 'The question ran out of time before it was answered.',
    limitMs: CONSULT_TIMEOUT_MS
  });
  // A question never sent (no model could be opened for it) takes nothing from the budget.
  if (!answer.ok && answer.reason === 'unavailable') attempt.consults--;
  return answer;
}

/** The project files `paths` name, as the project stores them in the run's state now, or those it has none at. */
function consultFiles(attempt: RunAttempt, paths: readonly string[]): { files: ConsultFile[] } | { missing: string[] } {
  const all = attempt.deps.projectFiles?.(attempt.session.state);
  const missing = paths.filter((p) => !all?.has(p));
  return missing.length ? { missing } : { files: paths.map((path) => ({ path, text: all!.get(path)! })) };
}

function readStateDocs(attempt: RunAttempt, ref: string) {
  const { session, stateDocs } = attempt;

  let docs = stateDocs.get(ref);
  if (!docs) {
    docs = session.designStateDocs!(ref).catch(() => ({ ok: false as const, unavailable: 'state-unreadable' as const }));
    stateDocs.set(ref, docs);
    void docs.then((r) => !r.ok && stateDocs.get(ref) === docs && stateDocs.delete(ref));
  }
  return docs;
}

function designReference(request: string) {
  const headings = quotedLabels(request);
  const words = (value: string) =>
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim();
  const text = ' ' + words(request) + ' ';
  return (heading: unknown, projectName?: string) => {
    if (typeof heading === 'string' && headings.has(heading.trim())) return true;
    if (!projectName) return false;
    // A single generic word like "team" is often the new section being requested.
    const label = words(projectName);
    return label.includes(' ') && text.includes(' ' + label + ' ');
  };
}

/** What the request is about and how far it may reach, as its scope stands when each is asked. */
function scopeHost(attempt: RunAttempt) {
  const { userMsg, attachedCopy, session, ask, delegation, codeEnabled, selected, startDefinition, capabilities, ctx } = attempt;
  return {
    // Stays valid for the rest of a turn in which the user widens the scope.
    selection: () => selected,
    sectionRead: () => sectionRead(attempt),
    deviceSections:
      attempt.toolCaps.sectionEdits && !ask && !delegation && attempt.run.target !== 'draft'
        ? {
            canMove: !!attempt.toolCaps.sectionInserts && !attempt.rebuild,
            sharedLinks: !!attempt.current.sharedLinks
          }
        : undefined,
    pageEvidence: !!attempt.current.pageEvidence,
    definitionTarget: () => startDefinition,
    inspectionDefinition: () => (ask ? undefined : definitionTarget(attempt.authority)?.definitionId),
    selectionLimited: () => attempt.authority.kind === 'selection',
    selectionGroup: () => attempt.authority.kind === 'selection' && !!attempt.authority.others?.length,
    selectionNarrow: () =>
      attempt.authority.kind === 'selection' && (!!attempt.authority.part || attempt.authority.owner.kind === 'component'),
    componentLimited: () => attempt.authority.kind === 'component',
    pageLimit: () => (attempt.authority.kind === 'page' ? { pageId: attempt.authority.pageId, label: attempt.authority.label } : null),
    entryLimit: () =>
      !ask && attempt.authority.kind === 'entry'
        ? { collectionId: attempt.authority.collectionId, entryId: attempt.authority.entryId, label: attempt.authority.label }
        : null,
    layoutLimit: () => (attempt.authority.kind === 'template' ? { owner: attempt.authority.owner, label: attempt.authority.label } : null),
    ...(attempt.rebuildPin ? { rebuild: attempt.rebuildPin } : {}),
    // Another installed theme's components are found by a question, or a run that can place them (#3800).
    findsOtherThemes: () => findsOtherThemes(attempt.current.tools, { ask, delegated: !!delegation }),
    designReference:
      attempt.run.deviceAdvice?.component && !attempt.run.deviceAdvice.closed && !attempt.run.deviceAdvice.questions.size
        ? designReference(maskCode(userMsg.text, true))
        : undefined,
    // A small window takes a theme section's design reference in smaller parts (#3447), as a few reads would fill it.
    // The window as the adapter knows it now: a local server may report a smaller one part way through the run.
    designScale: () => designReferenceScale(Math.min(capabilities.contextWindowTokens, adCaps(attempt).contextWindowTokens)),
    // A question changes nothing, whatever it was sent with.
    siteWide: () => !ask && attempt.authority.kind === 'site',
    // What the run may change, asked of edits a tool plans before it sends them (replace_site_text keeps only matches in reach).
    outsideReach: (operations: EditOperation[]) => {
      if (ask) return READ_ONLY_REFUSAL;
      // A guest's request changes only what the guest could change by hand (see apply).
      const guest = delegation ? checkEditBatch('collaborator', { operations }) : null;
      if (guest && !guest.ok) return guest.error.message;
      // One edit is checked against the project as it is, as the first step of a walk would: without the walk's setup.
      const step = operations.length === 1 ? authorityCheck(session.state, operations, attempt.authority) : null;
      if (typeof step === 'function') return step(session.state, operations[0]);
      return operations.length === 1 ? step : checkAuthority(session.state, operations, attempt.authority);
    },
    state: () => readState(attempt),
    revision: () => readRevision(attempt),
    // A question reads the problems the project had as it was asked about.
    diagnostics: () => (ask ? attempt.startDiagnostics : projectDiagnostics(attempt)),

    // The page on screen when the request was sent, for a section it asks to go to; never the model's to read (#1406).
    // Chips after the words leave "here" where it ends the request.
    onlyShownPage: () => asksForThisPage(maskCode(userMsg.text, true)),
    attachedComponent: () => attachedCopy,
    shownPageId: () =>
      typeof ctx?.shownPageId === 'string' && Object.hasOwn(readState(attempt).pages, ctx.shownPageId)
        ? ctx.shownPageId
        : (ctx?.pageId ?? readState(attempt).site.homePageId),
    // The code workspace and a code component open only with Developer mode on, never for a collaborator (#1937).
    developerMode: () => codeEnabled,
    delegated: () => !!delegation
  } satisfies Partial<ToolHost>;
}

/** More tools, for what the author asked in whatever words and language (#2342): only groups this step offered. */
function requestTools(attempt: RunAttempt, asked: string[]): ReturnType<NonNullable<ToolHost['requestTools']>> {
  const { requested } = attempt;
  const offered = offeredGroups(attempt.current.tools.find((t) => t.name === 'request_tools'));
  const unknown = [...new Set(asked)].filter((g) => !offered.includes(g as ToolGroup));
  if (unknown.length)
    return {
      ok: false,
      message: `${unknown.map((g) => `"${g}"`).join(', ')} ${unknown.length === 1 ? 'is' : 'are'} not offered to this request.${offered.length ? ` It can ask for: ${offered.join(', ')}.` : ''}`
    };
  const groups = [...new Set(asked as ToolGroup[])];
  const added = groups.flatMap((g) => [g, ...(GROUP_IMPLIES[g] ?? [])]).filter((g) => !requested.has(g));
  for (const g of added) requested.add(g);
  const before = attempt.current;
  const next = runTools(attempt);
  // The tools it brings or changes: a group that types a tool the run has names that tool.
  const tools = openedTools(before, next, groups);
  // Offered with the tools the step was sent, but bringing none now: a call before it in the same reply changed what
  // the run may do (the author kept it to a page, say). Nothing is opened, and the model is told so.
  if (!tools.length) {
    for (const g of added) requested.delete(g);
    return {
      ok: false,
      message: `${groups.map((g) => `"${g}"`).join(', ')} no longer ${groups.length === 1 ? 'brings' : 'bring'} any tool to this request: what it may change has changed since this step's tools were sent.`
    };
  }
  return { ok: true, opened: groups, tools };
}

/** Saved versions and client review editions, as far as the request's words reach them. */
function versionsHost(attempt: RunAttempt) {
  const { runId, signal, runHost, session, ask, savedVersions, versionsQueued, noteStage } = attempt;
  return {
    ...(groupPossible(attempt, 'save_version')
      ? {
          saveVersion: async (name: string, when: 'now' | 'after_changes') => {
            if (signal.aborted) return { ok: false, message: 'Canceled' };
            const clean = name.replace(/\s+/g, ' ').trim();
            const key = versionNameKey(clean);
            if (when === 'after_changes') {
              // Saved once the changes are kept (#1947): its name is checked now, so a name the store refuses is said
              // while the model can still ask for another.
              if (!session.completeRunWithVersions)
                return {
                  ok: false,
                  message:
                    'A version of the site as this request leaves it cannot be saved here. The author can save it from History, Versions, once this request finishes.'
                };
              if (attempt.restored)
                return {
                  ok: false,
                  message: `This request restored the version "${attempt.restored.name}", its one change, so no version is saved after it. The author can save one from History, Versions.`
                };
              if (!clean) return { ok: false, message: 'Give the version a name.' };
              if (clean.length > VERSION_NAME_MAX) return { ok: false, message: `Use a name of at most ${VERSION_NAME_MAX} characters.` };
              // The same version asked for again is queued once, under the name it was first given.
              if (!versionsQueued.has(key)) {
                const refused = await confirmWrite(
                  attempt,
                  'save_version',
                  `Save a version of the site called “${clean}” once this request’s changes are kept?`,
                  VERSION_YES,
                  `saving the version "${clean}"`
                );
                if (refused) return { ok: false, message: refused };
                if (signal.aborted) return { ok: false, message: 'Canceled' };
                versionsQueued.set(key, clean);
              }
              return { ok: true, queued: true, name: versionsQueued.get(key)! };
            }
            const earlier = savedVersions.get(key);
            if (earlier) return { ...earlier };
            const refused = await confirmWrite(
              attempt,
              'save_version',
              `Save a version of the site as it is now, called “${clean}”?`,
              VERSION_YES,
              `saving the version "${clean}"`
            );
            if (refused) return { ok: false, message: refused };
            if (signal.aborted) return { ok: false, message: 'Canceled' };
            const r = await session.saveVersionForRun!(runId, name, () => signal.aborted);
            if (r.ok) savedVersions.set(key, r);
            return r;
          }
        }
      : {}),
    ...(groupPossible(attempt, 'versions')
      ? {
          versions: () => session.versionsInfo!(),
          reviewVersion: async (id: string) => {
            const r = await session.reviewVersion!(id);
            return { ...r, ...(!ask && session.runChanged() ? { includesRunChanges: true } : {}) };
          }
        }
      : {}),
    ...(groupPossible(attempt, 'restore_version')
      ? {
          restoreVersion: async (id: string, name: string, review: VersionReview): Promise<RestoreVersionResult> => {
            if (signal.aborted) return { ok: false, message: 'Canceled' };
            // Only a request that may change the whole site restores it, checked as the restore runs (a scope narrowed
            // since the tools were chosen never gets past this).
            if (attempt.authority.kind !== 'site')
              return {
                ok: false,
                message:
                  'Restoring a saved version changes the whole site, and this request may change only part of it. Nothing was restored: the author can choose Whole site and ask again, or restore it from History, Versions.'
              };
            if (attempt.restored)
              return {
                ok: false,
                message: `This request already restored the version "${attempt.restored.name}", its one change. Nothing was restored.`
              };
            // A History step it took moved the project from where the author's review was worked out (#2012).
            if (attempt.stepped)
              return {
                ok: false,
                message: `This request already ${steppedText(attempt.stepped).replace(/^./, (c) => c.toLowerCase())}, so it cannot also restore a version. Nothing was restored: the author can ask again in a new message, or restore it from History, Versions.`
              };
            // Notes it pinned or resolved (#2000) are kept with its own step, which a restore lets go of.
            if (noteStage.changes().length)
              return {
                ok: false,
                message:
                  'This request already pinned or resolved notes, which are kept with its own change, so it cannot also restore a version. Nothing was restored: the author can ask again in a new message, or restore it from History, Versions.'
              };
            const r = await session.restoreVersionForRun!(
              runId,
              id,
              review.revision,
              { files: review.files, replaced: review.replaced, others: review.others },
              () => signal.aborted
            );
            // The restore is the author's own step, as History's is: the run let go of the project for it.
            if (r.ok && !r.unchanged) attempt.restored = { name };
            return r;
          }
        }
      : {}),
    ...(groupPossible(attempt, 'review_editions')
      ? {
          reviewEditions: () => runHost.reviewEditions!()
        }
      : {}),

    ...(groupPossible(attempt, 'capture_review_edition')
      ? {
          queueReviewEdition: async (pages: ReviewPage[], widths: ReviewWidth[]) => {
            const asked = { pages, widths };
            if (attempt.reviewQueued && JSON.stringify(attempt.reviewQueued) !== JSON.stringify(asked))
              return {
                ok: false as const,
                message: `This request already queued a client review edition of ${attempt.reviewQueued.pages.map((p) => p.route).join(', ')}: one edition per request. Tell the author they can ask for another once it is captured.`
              };
            if (!attempt.reviewQueued) {
              const what = `${pages.map((p) => (p.title ? `${p.title} (${p.route})` : p.route)).join(', ')} at ${widths.map((w) => `${w.label} (${w.width}px)`).join(' and ')}`;
              const refused = await confirmWrite(
                attempt,
                'capture_review_edition',
                `Capture a client review edition of ${what} once this request’s changes are kept?`,
                REVIEW_YES,
                'capturing a client review edition'
              );
              if (refused) return { ok: false as const, message: sentence(refused) };
              if (signal.aborted) return { ok: false as const, message: 'Canceled' };
              // Another call of the same response may have queued one while the author was asked.
              const queued = attempt.reviewQueued as typeof asked | null;
              if (queued && JSON.stringify(queued) !== JSON.stringify(asked))
                return {
                  ok: false as const,
                  message: `This request already queued a client review edition of ${queued.pages.map((p) => p.route).join(', ')}: one edition per request.`
                };
              attempt.reviewQueued = asked;
            }
            return { ok: true as const, ...attempt.reviewQueued };
          }
        }
      : {})
  };
}

/** The pinned notes and the History step, for the author's own requests. */
function historyHost(attempt: RunAttempt) {
  const {
    userMsg,
    runId,
    signal,
    runHost,
    session,
    ask,
    gateText,
    requestGate,
    requested,
    notesWanted,
    noteStage,
    delegation,
    editor,
    continuing
  } = attempt;
  return {
    ...(notesWanted?.list && !delegation
      ? {
          notes: noteToolHost({
            read: () => runHost.notes!.list(),
            make: (draft) => runHost.notes!.make(draft),
            stage: noteStage,
            pin: notesWanted.pin && !ask,
            resolve: notesWanted.resolve && !ask,
            only: notesNamed(maskCode(userMsg.text)),
            // Only notes inside what the request may change (#2270), as the run's scope stands when each is changed: a
            // widened one reaches them all.
            outside: (note) =>
              noteOutside(session.state, attempt.authority, note, {
                pageId: userMsg.context?.pageId,
                selection: userMsg.context?.selection ?? null
              }),
            selected: () => (attempt.authority.kind === 'selection' ? (userMsg.context?.selection ?? null) : null),
            // A request that stepped History (#1405) changes no notes: the step is the author's own, never this turn's,
            // and what it changes after it (#2012) is only the site. Nor does one that restored a saved version (#1947),
            // which let go of the project: the restore was its one change.
            blocked: () =>
              attempt.stepped
                ? 'This request stepped History, so it changes no notes. The author can ask again for that.'
                : attempt.restored
                  ? `This request restored the version "${attempt.restored.name}", its one change, so it changes no notes. The author can ask again for that.`
                  : null
          })
        }
      : {}),

    ...(editor.history
      ? {
          stepHistory: async (direction: 'undo' | 'redo', count: number) => {
            if (signal.aborted) return refused(attempt, 'CANCELLED', 'Canceled', false);
            if (attempt.stepped)
              return refused(
                attempt,
                'CONFLICT',
                `This request already ${attempt.stepped.direction === 'undo' ? 'undid' : 'redid'} ${steppedName(attempt.stepped)}: one History step per request. For another, the author can ask again or use the toolbar.`,
                false
              );
            // Notes it pinned or resolved (#2000) are kept with its own step, which a History step leaves it without.
            if (noteStage.changes().length)
              return refused(
                attempt,
                'CONFLICT',
                `This request already pinned or resolved notes, which are kept with its own change, so it cannot also ${direction}. The author can ${direction} from Notes once it finishes.`,
                false
              );
            if (attempt.restored)
              return refused(
                attempt,
                'CONFLICT',
                `This request already restored the version "${attempt.restored.name}", its one change. For a History step, the author can ask again or use the toolbar.`,
                false
              );
            // Opened only by the model's reading of the request (#3863): the author says yes to the step it names.
            const next = historyNext(attempt);
            const label = direction === 'undo' ? next.undoTakesBack : next.redoPutsBack;
            const yes = direction === 'undo' ? HISTORY_UNDO_YES : HISTORY_REDO_YES;
            const more =
              count > 1 ? ` and the ${count - 1} change${count > 2 ? 's' : ''} ${direction === 'undo' ? 'before' : 'after'} it` : '';
            // Only a step History would take is asked about (it refuses the rest below), a step with no label too. The
            // author's own words waive the question only for the one step they name: "undo my last change" is no Redo.
            const canStep =
              !changedHere(attempt) && session.historyInfo().entries.filter((e) => e.applied === (direction === 'undo')).length >= count;
            const named = label ? `“${label}”` : `the ${direction === 'undo' ? 'last' : 'next'} change`;
            const must =
              requested.has('undo_redo') && !(count === 1 && asksToStep(maskMentions((continuing && requestGate) || gateText), direction));
            const declined = canStep
              ? await confirmWrite(
                  attempt,
                  'undo_redo',
                  `${direction === 'undo' ? 'Undo' : 'Redo'} ${named}${more}?`,
                  yes,
                  `${direction === 'undo' ? 'undoing' : 'redoing'} ${label ? `"${label}"` : named}`,
                  must
                )
              : null;
            if (declined) return refused(attempt, 'CONFLICT', sentence(declined), false);
            const r = await session.stepHistoryForRun!(runId, direction, count);
            if (r.ok) {
              attempt.stepped = { direction, steps: count, ...(r.label ? { label: r.label } : {}) };
              await startFromStep(attempt);
            }
            return r;
          }
        }
      : {})
  };
}

/** What the run reads beside the site: web pages, pictures, the preview and the project's other sources. */
function readingHost(attempt: RunAttempt) {
  const {
    runId,
    signal,
    work,
    runHost,
    session,
    ad,
    delegation,
    endpointHost,
    shopifyHost,
    describer,
    described,
    capabilities,
    webPages,
    webRoom,
    deps
  } = attempt;
  return {
    ...(runHost.keptSampleContacts && !attempt.delegation ? { keptSampleContacts: () => runHost.keptSampleContacts!() } : {}),
    ...(runHost.fileDiagnostics ? { fileDiagnostics: () => runHost.fileDiagnostics!() } : {}),

    ...(runHost.inspectComponent
      ? {
          inspectComponent: (steps: ComponentPreviewStep[], scheme?: PaletteScheme) => runHost.inspectComponent!(steps, work, scheme)
        }
      : {}),
    // A collaborator's request never reaches the project's external sources, whose settings name the host's secrets.
    ...(runHost.sources && !delegation ? { sources: sourcesOf(runHost.sources(signal, runId), runHost.sources(work, runId)) } : {}),
    ...(endpointHost ? { endpoints: endpointHost } : {}),
    ...(shopifyHost ? { shopify: shopifyHost } : {}),

    ...(webPages
      ? {
          webPages: {
            read: (url: string) => webPages.read(url),
            room: () => webRoom.left(attempt.turns),
            took: (chars: number) => webRoom.took(chars)
          }
        }
      : {}),
    ...(webPages
      ? {
          siteMaps: {
            map: (url: string) => webPages.map(url),
            grant: (urls: string[]) => webPages.grant(urls),
            room: () => webRoom.left(attempt.turns),
            took: (chars: number) => webRoom.took(chars)
          }
        }
      : {}),
    ...(webPages && deps.inspectWebsite
      ? {
          inspectWebsite: async (url: string) => {
            // The pages fetch_web_page may read, and nothing else (#3270): the page opened is the address as the author
            // wrote it, however the model wrote it (another scheme, a www., a slash more).
            const named = webPages.allows(url);
            if (!named)
              return {
                refused: `Only a page the author wrote in their messages, or a same-site link of a page read in this request, can be inspected, and ${url} is not one. Ask the author for the address if they want that page inspected.`
              };
            if (attempt.websiteInspections >= MAX_WEBSITE_INSPECTIONS)
              return {
                refused: `At most ${MAX_WEBSITE_INSPECTIONS} pages can be inspected in one request: work from what the earlier inspections found.`
              };
            // Counted before it opens, so calls sent together never pass the limit between them.
            attempt.websiteInspections++;
            // A small window keeps its room for the work: the design is given in brief, with no picture. A local model
            // that sees still gets one (#3864), its windows being small as a rule: the request leaves it out if it would
            // not fit, as it does any picture.
            const now = adCaps(attempt);
            const compact = attempt.onlyFocused || now.contextWindowTokens < FOCUSED_WINDOW_TOKENS;
            const seesPictures = !!capabilities.vision && (!compact || ad.provider === 'local');
            // Stop never waits for the window to be set up or cleared: the inspector, told by the signal, ends on its own.
            const result = await untilStopped(deps.inspectWebsite!(named, { signal: work, picture: seesPictures }), work);
            return { result, seesPictures, compact };
          }
        }
      : {}),

    ...(describer
      ? {
          describeImage: async (args: { assetId: string; pageId?: string; collectionId?: string; entryId?: string }) => {
            // Stop never waits for the describer: it is told by the signal, and sends nothing after.
            const r = await untilStopped(runHost.describeImage!(session, args, work, describer), work);
            if (r.ok) noteDescription(described, args.assetId, r.description, describedBy(r.by));
            return r;
          }
        }
      : {}),
    ...(groupPossible(attempt, 'download')
      ? { makeDownload: (file: { name: string; format: DownloadFormat; content: string; bytes: number }) => keepDownload(attempt, file) }
      : {})
  };
}

/** The host every tool call of the attempt runs against. */
export function toolHost(attempt: RunAttempt): ToolHost {
  const {
    run,
    work,
    runHost,
    session,
    briefAllowance,
    taskAllowance,
    macros,
    delegation,
    codeEnabled,
    library,
    fontLibrary,
    codeWriterTarget,
    editor,
    attachedFiles,
    branchSources,
    assetRemovals,
    deps
  } = attempt;
  return {
    macros,
    // The checks group can open after the host is created. Use this turn's menu.
    get validationMenu() {
      const limited = attempt.current.documentValidationOnly;
      return limited === undefined ? undefined : limited ? ('summary' as const) : ('paged' as const);
    },
    get basicComponent() {
      return offeredGroups(attempt.current.tools.find((t) => t.name === 'request_tools')).includes('component_details');
    },
    // Another conversation's exact design (#5178): only one the request or a message sent into the run names, never the
    // one it is in, read at the state its digest compared unless a save moved the branch on and that state has gone.
    ...(!delegation && session.designStateDocs
      ? {
          variationDocs: async (id: string) => {
            const source = branchSources.get(id);
            if (!source) return { ok: false as const, reason: 'not-named' as const };
            if (!source.conversation || !source.head) return { ok: false as const, reason: 'no-design' as const };
            let ref = source.head;
            let r = await readStateDocs(attempt, ref);
            if (!r.ok && r.unavailable === 'state-missing' && session.branchDesignHead) {
              const now = await session.branchDesignHead(id).catch(() => null);
              if (now && now !== ref) {
                source.head = ref = now;
                r = await readStateDocs(attempt, ref);
              }
            }
            if (!r.ok) return { ok: false as const, reason: 'unavailable' as const };
            // A project component's code is read only with Developer mode on, as read_source is.
            return { ok: true as const, headStateRef: ref, docs: codeEnabled ? r.docs : { ...r.docs, code: {} } };
          }
        }
      : {}),
    // The author's personal library (#1970), listed for any request of theirs, without what Developer mode would refuse
    // as it is set now.
    ...(library
      ? {
          savedComponents: async () => {
            const [list, code] = await Promise.all([library.list(readState(attempt)), deps.codeEnabled?.() ?? Promise.resolve(true)]);
            return list.filter((c) => code || !c.code);
          }
        }
      : {}),
    ...libraryWrites(attempt),
    ...(fontLibrary
      ? { addLibraryFont: (ref) => addLibraryFont(attempt, ref), fontsourceFamilies: () => fontsourceFamilies(attempt) }
      : {}),
    ...(groupPossible(attempt, 'import_images') ? { importImage: (image, key) => importImage(attempt, image, key) } : {}),

    ...scopeHost(attempt),
    ...(editor.preview ? { controlPreview: (settings: PreviewControlSettings) => runHost.controlPreview!(settings, work) } : {}),

    requestTools: (asked) => requestTools(attempt, asked),
    ...versionsHost(attempt),
    ...historyHost(attempt),
    // The author's own exports: a collaborator's request never reads them.
    performance: () => (delegation ? null : (runHost.performance?.() ?? null)),
    briefWrite: () => briefAllowance,
    taskWrite: () => taskAllowance,
    // The to-do list is the author's own: a collaborator's request never reads it (#1928).
    tasksReadable: () => !delegation,

    apply: (operations, expectedRevision, label, key, grants, requested) =>
      applyChange(attempt, operations, expectedRevision, label, key, grants, requested),
    compileAll: () => runHost.compileAll(),
    // Stop never waits for a page the preview is still measuring: its answer, when it comes, goes unused.
    inspectLayout: (pageId, width, opts) =>
      untilStopped(opts ? runHost.inspectLayout(pageId, width, opts) : runHost.inspectLayout(pageId, width), work),
    // The pages the preview check would measure before the run finishes: those it changed, and a few that show a shared change.
    changedPageIds: () => [...new Set(attempt.preview.plan(session.state).targets.map((t) => t.pageId))],

    // Read by a tool before it changes anything, after a question or a lookup: either Stop (#6943) ends it there.
    signal: work,

    ...readingHost(attempt),
    attachedFile: (id) => attachedFiles.get(id) ?? null,
    // Studio Help (#5810), looked in once the model first asks: in the editor's language then, with the project's
    // topics answered from the site as this run reads it.
    ...(deps.help
      ? {
          help: (name: string, rawArgs: string) =>
            (attempt.helpLookup ??= createHelpLookup({
              help: deps.help!.library,
              locale: deps.help!.locale(),
              signal: work,
              topics: builderHelpTopics(() => readState(attempt))
            })).run(name, rawArgs)
        }
      : {}),

    ...(codeWriterTarget ? { writeComponentCode: (request, callId) => writeCode(attempt, codeWriterTarget, request, callId) } : {}),
    ...(attempt.consult
      ? {
          consultFiles: (paths) => consultFiles(attempt, paths),
          firstConsultAvailable: () => !!attempt.consult && (run.deviceAdvice?.questions.size ?? attempt.consults) === 0,
          consultFrontier: (question, files, callId) => consultFrontier(attempt, question, files, callId)
        }
      : {}),

    ask: (question, choices, widenScope, images, descriptions) =>
      askUser(attempt, question, choices, widenScope, images, 'running', undefined, undefined, descriptions),
    // The app's own question (#1964, #1974), worded by the tool from what the main process found, with what it would
    // do (`detail`) shown whole: the author's edits wait while it is asked, so the project stays as it was when the
    // question was worded, and the author allows exactly what it shows.
    // The run's checkpoint, which takes in what the author saved while it waited, as stopping it would restore.
    runStart: () => session.runStartState?.() ?? attempt.startState,
    assetRemovals,
    revertRun: (summary) => {
      attempt.keptAsset = summary;
    },
    ...(attempt.ad.onDevice || isLocalStudent(attempt.teacher)
      ? {
          reviewReplacement: async (detail: string) => {
            const allow = 'Replace text';
            const answer = await askUser(
              attempt,
              'Replace this text on the site?',
              ['Keep the text', allow],
              false,
              undefined,
              run.status === 'awaiting-input' ? 'running' : run.status,
              undefined,
              { detail }
            );
            if (answer === allow && !work.aborted) return true;
            attempt.declinedLocalChange = true;
            return false;
          }
        }
      : {}),
    confirm: (question, choices, detail) =>
      askUser(attempt, question, choices, false, undefined, run.status === 'awaiting-input' ? 'running' : run.status, undefined, {
        ...(detail ? { detail } : {})
      }),
    authorEdits: () => {
      const saves = run.authorEdits.splice(0);
      // What the author saved is in no page the run was refused before: such a page is sent whole again rather than
      // repaired from a draft that would put back what the author changed. It is still owed until then.
      if (saves.length) for (const route of macros.drafts.keys()) (macros.outdated ??= new Set()).add(route);
      // Nor in a check of the preview made before it: each page it reaches is measured again before the run finishes,
      // and what the author changed there is never the run's to repair.
      for (const s of saves) {
        const reach = attempt.preview.authorSaved(s.operations, s.before, s.after);
        attempt.inspections.invalidate(
          reach.shared || reach.lists ? 'all' : checksReached(reach, s.after),
          pagesTouched(s.operations, s.after)
        );
      }
      return saves.map((s) => s.summary);
    }
  };
}
