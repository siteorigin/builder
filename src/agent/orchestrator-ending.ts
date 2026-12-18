/** How an attempt ends: kept, undone, handed to a stronger model or stopped at a limit, and the result its turn is given. */
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import { emptyShopifyChoices } from '@engine/shopify-bindings';
import type { EscalationReason } from '@shared/ai-routing';
import type { Diagnostic } from '@pipeline/validate';
import type { ChatChange, ChatCheck, ChatGeneratedFile, ChatMessage, ChatReviewEdition, RunStatus } from '@shared/api';
import {
  type DownloadFormat,
  MAX_DOWNLOADS,
  MAX_DOWNLOAD_TURN_BYTES,
  generatedFileStoredName,
  generatedFilesDir
} from '@shared/chat-downloads';
import { withoutCode } from '@shared/chat-mentions';
import { newId } from '@shared/ids';
import { REVIEW_CAPTURE_STEP, type ReviewEditionResult, missingPictureWords, reviewMissingPictures } from '@shared/review-edition';
import type { EscalatedFrom } from '@shared/turn-model';
import { versionNameKey } from '@shared/version-review';
import { BRIEF_RUN_LABEL, briefOnly } from './brief-tools';
import { contextVerdict } from './budget';
import { noteChangeLabels, stillApplying } from './note-tools';
import { describeOps } from './report';
import { emptyShopifyIssue } from './shopify-tools';
import { TASK_RUN_LABEL, tasksOnly } from './task-tools';
import { cutAtWord, plainText } from './turn-name';
import type { ContextOverflow, ToolDefinition } from './types';
import { untilStopped } from './validation';
import type { RunAttempt } from './orchestrator-attempt';
import {
  buildChecks,
  connectLinks,
  missing,
  motionCheck,
  notCreated,
  notMade,
  previewCheck,
  rebuildCheck,
  stillToDo,
  stoppedAt,
  stoppedEarly,
  unfinishedPages
} from './orchestrator-checks';
import { privateFolder } from './orchestrator-conversations';
import { adCaps, addActivity, changedHere, projectDiagnostics, sortErrors, stepChanges, steppedText } from './orchestrator-project';
import { UNCHANGED } from './orchestrator-prompts';
import { LIMITS, guestRunLabel } from './orchestrator-shared';

/** The limits a routed lower tier hands the request on at (#3866), and why. */
const STALLS: Partial<Record<string, EscalationReason>> = {
  'repeated edit': 'stalled',
  'turn limit': 'stalled',
  'tool limit': 'stalled',
  'time limit': 'stalled',
  'context limit': 'context'
};
/** How a failed result offers its request again: a way to fix the setup first (`repair`), or as it was (`resend`). */
const sendAgain = (
  again: NonNullable<ChatMessage['result']>['repair'] | 'resend' | undefined
): Pick<NonNullable<ChatMessage['result']>, 'repair' | 'resend'> =>
  again === 'resend' ? { resend: true } : again ? { repair: again } : {};

/** The app's account of a failed attempt: the error and the checks that failed. */
const failureDetail = (error: string | undefined, evidence: readonly ChatCheck[]) =>
  [error, ...evidence.filter((c) => c.status === 'issue').map((c) => c.text)].filter((t): t is string => !!t?.trim()).join(' ');

/** The queued versions, each said as not saved for `why`, and let go. */
export function versionsNotSaved(attempt: RunAttempt, why: string) {
  const { versionsQueued, versionChecks } = attempt;

  for (const name of versionsQueued.values()) versionChecks.push({ status: 'issue', text: `The version "${name}" was not saved: ${why}` });
  versionsQueued.clear();
}

export function keepDownload(
  attempt: RunAttempt,
  f: {
    name: string;
    format: DownloadFormat;
    content: string;
    bytes: number;
  }
): { ok: true; file: ChatGeneratedFile } | { ok: false; message: string } {
  const { downloads } = attempt;

  // Asked for again under the same name, the newer content stands, in its place.
  const same = downloads.findIndex((d) => d.file.name === f.name);
  const others = downloads.filter((_, i) => i !== same);
  if (others.length >= MAX_DOWNLOADS)
    return {
      ok: false,
      message: `A reply can carry up to ${MAX_DOWNLOADS} files, and this one has them. Put the rest in one of those, or say what is left in your reply.`
    };
  if (others.reduce((n, d) => n + d.file.bytes, 0) + f.bytes > MAX_DOWNLOAD_TURN_BYTES)
    return {
      ok: false,
      message: `The files would come to more than the ${Math.round(MAX_DOWNLOAD_TURN_BYTES / 1024)} KB a reply can carry. Make this one shorter.`
    };
  const made = { file: { id: newId('gf', 12), name: f.name, format: f.format, bytes: f.bytes }, content: f.content };
  if (same >= 0) downloads[same] = made;
  else downloads.push(made);
  return { ok: true, file: { ...made.file } };
}

/**
 * Whether Stop and undo came while a run stopped to keep only the files it made (#6943) was ending, up to its result:
 * then they are not kept either.
 */
const filesTakenBack = (attempt: RunAttempt, status: RunStatus) =>
  status === 'no-changes' && attempt.endingAsAsked && attempt.signal.aborted;

/**
 * The run's files written beside its conversation, when it is kept (#1926): its result names those written. Run in
 * turn with the conversation's other file changes, never into a conversation deleted, a project taken over or
 * closed meanwhile; a file that can't be written is said as a check, and the turn's outcome stays as it was.
 */
async function publishDownloads(attempt: RunAttempt, status: RunStatus): Promise<{ files: ChatGeneratedFile[]; checks: ChatCheck[] }> {
  const { run, downloads } = attempt;

  const made = downloads.splice(0);
  if (!made.length || (status !== 'completed' && status !== 'partial' && status !== 'no-changes')) return { files: [], checks: [] };
  const { opening, session: owner, dir, conv, deleted } = run.transcript;
  const notSaved = (why: string): { files: ChatGeneratedFile[]; checks: ChatCheck[] } => ({
    files: [],
    checks: made.map((d): ChatCheck => ({ status: 'issue', text: `The file “${d.file.name}” could not be kept: ${why}` }))
  });
  const target = join(dir, ...generatedFilesDir(conv.id));
  const still = () => opening === attempt.owner.opening && !owner.readOnly && !deleted.has(conv.id) && !filesTakenBack(attempt, status);
  try {
    const wrote = await attempt.owner.queueFileChange(async () => {
      if (!still()) return false;
      await fs.mkdir(target, { recursive: true });
      // Only into the conversation's own folders: never through a link to somewhere else, the site's own files say.
      if (!(await privateFolder(owner.local(), conv.id)))
        throw new Error('its folder in the project’s chat history is not a plain folder.');
      // Only the files this run created are taken back when one can't be written.
      const created: string[] = [];
      try {
        for (const d of made) {
          if (!still()) throw new Error('the project or the conversation changed while it was saved.');
          const path = join(target, generatedFileStoredName(d.file));
          // Created, it is this run's: a write that fails after that is taken back with the rest.
          const handle = await fs.open(path, 'wx');
          created.push(path);
          try {
            await handle.writeFile(d.content);
          } finally {
            await handle.close();
          }
        }
        if (!still()) throw new Error('the project or the conversation changed while it was saved.');
      } catch (e) {
        await Promise.all(created.map((path) => fs.rm(path, { force: true }).catch(() => undefined)));
        throw e;
      }
      return true;
    });
    if (!wrote) return notSaved('the project or the conversation changed while it was made.');
  } catch (e) {
    return notSaved(`${e instanceof Error ? e.message : String(e)} Ask for it again.`);
  }
  return { files: made.map((d) => d.file), checks: [] };
}

export async function finish(
  attempt: RunAttempt,
  status: RunStatus,
  summary: string,
  extra: Partial<NonNullable<ChatMessage['result']>> = {}
) {
  const {
    run,
    msg,
    ctl,
    runId,
    session,
    activities,
    ask,
    locations,
    drafts,
    carriedDrafts,
    endRun,
    savedVersions,
    versionsQueued,
    versionChecks,
    downloads,
    owner
  } = attempt;

  // Nothing the author sends from here could be heard (#4540): the editor queues it to go after.
  run.steerable = false;
  // A handed-off attempt that ends before counting its own use still reports what the earlier one used (#3866).
  if (!extra.usage && ctl.carried) extra = { ...extra, usage: ctl.carried.usage };
  // A question whose label check is cut off or fails still has the answer it gave before the check; one stopped
  // stays stopped (a live session's host withholds it when it takes the AI away) and says that answer. A failure
  // the AI setup must fix keeps its error and its way to Settings.
  if (ask && attempt.unlinked && (status === 'cancelled' || (status === 'failed' && !extra.repair))) {
    if (status === 'failed') status = 'no-changes';
    summary = msg.text = attempt.unlinked;
    extra = {
      usage: extra.usage,
      ...(locations.size ? { locations: [...locations.values()] } : {}),
      helpSources: attempt.unlinkedSources
    };
  }
  // The Help sections the reply was given from (#5810), as the path that ends with the model's answer passes them:
  // never a stopped or failed request's.
  const cited = (status === 'completed' || status === 'partial' || status === 'no-changes') && extra.helpSources ? extra.helpSources : [];
  endRun({ status });
  if (!drafts.reverted && drafts.applied.length) {
    // The run's changes are kept: the project holds what those copies hold. A copy that cannot be removed is
    // left in the recovery folder, which costs nothing but space.
    // A copy an earlier attempt made of the same code (the same path) stays: that attempt's card names it.
    await session
      .discardAppliedDrafts(
        runId,
        drafts.applied.map((d) => d.path).filter((p) => !carriedDrafts.has(p))
      )
      .catch(() => undefined);
    drafts.applied = [];
  }
  const sourceDrafts = [...drafts.rejected, ...drafts.applied];
  // A version the request saved stays however the run ends, and the card says so (#1406).
  const versionsSaved = [...savedVersions.values()].map((v) => v.name).filter((n): n is string => !!n);
  // A review edition queued by a request that never reached its capture (failed, stopped, out of steps) says so (#1984).
  const reviewLeft: ChatCheck[] = attempt.reviewQueued
    ? [{ status: 'issue', text: 'The client review edition was not captured, because this request did not finish. Ask for it again.' }]
    : [];
  attempt.reviewQueued = null;
  // A version queued for after the changes of a request that never kept them is not saved, and the card says why (#1947).
  if (versionsQueued.size)
    versionsNotSaved(
      attempt,
      status === 'cancelled' ? 'the request was stopped.' : 'this request did not finish. Ask for it again once the changes are made.'
    );
  // A run that made no file ends exactly as before: nothing is waited on.
  let kept = downloads.length ? await publishDownloads(attempt, status) : { files: [] as ChatGeneratedFile[], checks: [] as ChatCheck[] };
  if (filesTakenBack(attempt, status)) {
    status = 'cancelled';
    summary = 'Stopped.';
    extra = { usage: extra.usage, checks: extra.checks?.filter((c) => c !== stoppedEarly) };
    kept = { files: [], checks: [] };
  }
  const checks = [
    ...(extra.checks ?? []),
    ...reviewLeft,
    ...versionChecks,
    ...kept.checks,
    ...drafts.lost.map((text): ChatCheck => ({ status: 'issue', text })),
    ...versionsSaved.map((n): ChatCheck => ({ status: 'pass', text: `Saved the version "${n}" (History, Versions).` }))
  ];
  // A turn its model never answered (stopped before a reply, refused, never delivered) still says which model it
  // was for, and that it went unanswered: that model may not have its messages, so the next one still warns.
  if (!run.reached && msg.model) msg.model.unanswered = true;
  msg.result = {
    status,
    summary,
    changes: extra.changes ?? [],
    validation: checks.map((c) => c.text),
    ...(checks.length ? { checks } : {}),
    // A variation's change is its branch's (#5176): kept as one, never a step of the site's History to Undo.
    canUndo: !!extra.canUndo && run.target !== 'draft',
    ...(versionsSaved.length ? { versionsSaved } : {}),
    error: extra.error,
    usage: extra.usage,
    ...(extra.incomplete ? { incomplete: true } : {}),
    ...(extra.unfinished?.length ? { unfinished: extra.unfinished } : {}),
    ...(extra.pendingLinks?.length ? { pendingLinks: extra.pendingLinks.map((l) => ({ ...l })) } : {}),
    ...(ask ? { ask: true } : {}),
    ...(extra.locations?.length ? { locations: extra.locations } : {}),
    ...(cited.length ? { helpSources: structuredClone(cited) } : {}),
    // Cards on a reply that ended with an answer; a failed or stopped one offers nothing to branch.
    ...(attempt.directions?.length && (status === 'completed' || status === 'partial' || status === 'no-changes')
      ? { directions: attempt.directions }
      : {}),
    ...(extra.repair ? { repair: extra.repair } : {}),
    ...(extra.resend ? { resend: true } : {}),
    ...(extra.needs ? { needs: extra.needs } : {}),
    ...(sourceDrafts.length ? { sourceDrafts } : {}),
    ...(extra.reviewEdition ? { reviewEdition: extra.reviewEdition } : {}),
    ...(kept.files.length ? { files: kept.files } : {}),
    // The design Make it my own kept (#3478), for its card to compare it with the original.
    ...(attempt.rebuildPin?.made && extra.canUndo && Object.hasOwn(session.state.components, attempt.rebuildPin.made)
      ? { rebuilt: { from: attempt.rebuildPin.sourceId, definitionId: attempt.rebuildPin.made } }
      : {})
  };
  for (const a of activities)
    if (a.status === 'running') a.status = status === 'completed' || status === 'partial' || status === 'no-changes' ? 'done' : 'error';
  owner.setStatus(run, status);
  owner.emitMessage(run, msg);
}

// A handed-off attempt already holds the checkpoint the rollback took for it (#3866): one that ends before its work
// gives the project back (nothing was changed under it, so nothing is undone), and says so if it cannot.
export async function endBeforeWork(
  attempt: RunAttempt,
  status: RunStatus,
  summary: string,
  extra: Partial<NonNullable<ChatMessage['result']>> = {}
) {
  const { ctl, session, ask } = attempt;

  if (ctl.carried && !ask) {
    try {
      await session.abortRun();
    } catch (e) {
      const why = (e as Error).message;
      return finish(
        attempt,
        'failed',
        `${summary} The request could not let go of the project (${why}). Reopen the project before going on.`,
        {
          ...extra,
          error: why
        }
      );
    }
  }
  return finish(attempt, status, summary, extra);
}

/**
 * The run's History step, which names the guest a collaborator's request was for. Its access is asked once more as
 * the run is decided: one taken away while it finished leaves nothing of it.
 */
export async function completeRun(attempt: RunAttempt, named: string, versions: string[] = []) {
  const { run, work, runHost, session, savedVersions, versionsQueued, versionChecks, noteStage, delegation, executedOps } = attempt;

  // A run that changed only the brief is named for that, never with the request's (or the reply's) private words.
  const label = briefOnly(executedOps) ? BRIEF_RUN_LABEL : tasksOnly(executedOps) ? TASK_RUN_LABEL : named;
  if (delegation)
    return session.completeRun(
      guestRunLabel(label, delegation.guestName),
      { name: delegation.guestName, grant: delegation.grantId },
      () => !run.abort.signal.aborted && !delegation.check()
    );
  // The pinned notes it pinned or resolved (#2000) are kept with its step, and undone with it: only those that still
  // change something, so Undo never reopens a note someone else resolved meanwhile.
  const notes = noteStage.changes().length ? await stillApplying(noteStage.changes(), () => runHost.notes!.list()) : [];
  // A request with a review edition to capture (#1984), or versions to save as it leaves the site (#1947), is
  // stopped, and undone, up to the moment its changes are kept. So is one that stepped History (#2012): kept after a
  // Stop, its changes would take away the step's Redo. Stopped while the notes were read, or as the step is decided,
  // a request that changed notes keeps nothing of it: it is rolled back.
  // So is Make it my own (#3478): its design is kept only as the request it was checked for.
  // So is a variation's (#5176): stopped while its draft waits to be kept, its branch keeps the design it had.
  // So is one the author asked to stop and keep (#6943), by then or as the step is decided: Stop and undo is offered
  // until its changes are kept, and takes them back.
  const undoable =
    attempt.reviewQueued ||
    versionsQueued.size ||
    attempt.stepped ||
    noteStage.changes().length ||
    attempt.rebuild ||
    run.target === 'draft';
  const stillWanted = () => !run.abort.signal.aborted || !(undoable || run.keep.signal.aborted);
  if (!versions.length || !session.completeRunWithVersions) return session.completeRun(label, undefined, stillWanted, notes);
  // The versions are saved in the same turn of the project's queue as the commit: no edit of the author's lands
  // between the changes and the version that holds them. Stopped once the changes are kept, those not saved yet are not.
  const r = await session.completeRunWithVersions(label, versions, stillWanted, () => work.aborted, notes);
  if (!r.committed)
    versionsNotSaved(
      attempt,
      'this request changed nothing in the end, so there was nothing new to save. Ask for it again to save the site as it is.'
    );
  for (const v of r.versions) {
    if (v.ok) savedVersions.set(`\u0000after:${versionNameKey(v.name)}`, v);
    else
      versionChecks.push({
        status: 'issue',
        text: `The version "${v.name}" was not saved: ${v.message === 'Canceled' ? 'the request was stopped after its changes were kept.' : (v.message ?? 'it could not be saved.')}`
      });
  }
  versionsQueued.clear();
  return r.committed;
}

/**
 * Capture the client review edition this request queued (#1984), now that its changes are kept: never for a request
 * left unfinished, whose edition would show pages it never made, nor once it was stopped. What came of it is said
 * as checks; `outcome` says whether it was captured, stopped or not captured, for a request that changed nothing.
 */
export async function captureReview(
  attempt: RunAttempt,
  unfinished: boolean
): Promise<{ checks: ChatCheck[]; reviewEdition?: ChatReviewEdition; outcome: 'none' | 'captured' | 'stopped' | 'failed' }> {
  const { run, msg, runId, signal, work, runHost, owner } = attempt;

  const asked = attempt.reviewQueued;
  attempt.reviewQueued = null;
  if (!asked || !runHost.captureReviewEdition) return { checks: [], outcome: 'none' };
  const not = (why: string): ChatCheck[] => [{ status: 'issue', text: `The client review edition was not captured: ${why}` }];
  if (unfinished)
    return {
      checks: not('this request is not finished. Ask for it again once the pages are as the client should see them.'),
      outcome: 'failed'
    };
  if (attempt.editRefused)
    return {
      checks: not('a change this request tried was not made. Ask for it again once the pages are as the client should see them.'),
      outcome: 'failed'
    };
  if (work.aborted) return { checks: not('the request was stopped.'), outcome: 'stopped' };
  const step = addActivity(attempt, 'Capturing the client review edition', REVIEW_CAPTURE_STEP);
  // The editor learns its changes are kept, so Stop stops only the capture and says so (#1984).
  run.capturing = true;
  owner.setStatus(run, run.status === 'stopping' ? 'stopping' : 'validating');
  const r = await runHost
    .captureReviewEdition(runId, { routes: asked.pages.map((p) => p.route), widths: asked.widths }, signal)
    .catch((e: unknown): ReviewEditionResult => ({ ok: false, message: e instanceof Error ? e.message : String(e) }));
  run.capturing = false;
  step.status = r.ok ? 'done' : 'error';
  owner.emitMessage(run, msg);
  if (!r.ok)
    return r.stopped
      ? { checks: [{ status: 'issue', text: 'The client review edition was stopped: nothing of it was kept.' }], outcome: 'stopped' }
      : { checks: not(r.message), outcome: 'failed' };
  const m = r.edition;
  const captured = m.captures.filter((c) => c.status === 'captured').length;
  const pages = m.routes.map((p) => p.title || p.route).join(', ');
  const widths = m.widths.map((w) => w.label).join(' and ');
  return {
    checks: [
      { status: 'pass', text: `Captured a client review edition of ${pages} at ${widths}. ${r.message}` },
      ...reviewMissingPictures(m).map((p): ChatCheck => ({
        status: 'issue',
        text: `Not pictured in the review edition: ${missingPictureWords(p)}`
      }))
    ],
    reviewEdition: { editionId: m.editionId, createdAt: m.createdAt, captured, total: m.captures.length },
    outcome: 'captured'
  };
}

/** What the summary says of an edition that was not captured, after the model's words, which said it would be. */
export function reviewSaid(review: Awaited<ReturnType<typeof captureReview>>) {
  return review.outcome === 'stopped' || review.outcome === 'failed' ? ` ${review.checks[0]?.text ?? ''}`.trimEnd() : '';
}

/** captureReview's result as the fields a result takes. */
export function reviewFields(review: Awaited<ReturnType<typeof captureReview>>, checks: ChatCheck[] = []) {
  return review.outcome === 'none'
    ? checks.length
      ? { checks }
      : {}
    : { checks: [...checks, ...review.checks], ...(review.reviewEdition ? { reviewEdition: review.reviewEdition } : {}) };
}

/**
 * Whether this attempt may hand the request to a stronger tier (#3866): an edit routed automatically, with a tier to
 * go to, that has done nothing a rollback cannot take back (a History step, a version saved or restored, a component
 * saved to the library) and asked the author nothing, whose answer belongs to this exchange. Never once it was asked to
 * stop, either way (#6943).
 */
function mayHandOff(attempt: RunAttempt) {
  const { msg, ctl, work, ask, savedVersions, delegation } = attempt;

  return (
    !!ctl.next &&
    !ask &&
    !delegation &&
    !work.aborted &&
    !attempt.stepped &&
    !attempt.restored &&
    !savedVersions.size &&
    !attempt.keptOutside &&
    !msg.questions?.length
  );
}

async function readyToHandOff(attempt: RunAttempt): Promise<boolean> {
  const { ctl, signal, owner, deps } = attempt;

  if (!mayHandOff(attempt)) return false;
  if (attempt.nextAdapter === undefined) {
    // Settings may have changed since the route was chosen: a frontier model turned off, or its key removed, is
    // never called, so the tier is asked for again as it is offered now.
    const opened = (await owner.offeredNow(ctl.next!)) ? await deps.adapter(signal, ctl.next!.recipient).catch(() => null) : null;
    attempt.nextAdapter = opened && !('error' in opened) ? opened : null;
  }
  return !!attempt.nextAdapter && !attempt.work.aborted;
}

/**
 * `repair`: the AI setup failed, not the request, and the card offers the way to fix it and send it again. `resend`
 * in its place: the provider could not take the request (#3974), and the card offers it again unchanged.
 * `escalate`: why a routed attempt failed, when a stronger tier may succeed (#3866): once its changes are undone and
 * the project is exactly as it was, the request goes to that tier instead of ending here.
 */
export async function revertAndFinish(
  attempt: RunAttempt,
  status: RunStatus,
  summary: string,
  error?: string,
  repair?: NonNullable<ChatMessage['result']>['repair'] | 'resend',
  evidence: ChatCheck[] = [],
  escalate?: EscalationReason
) {
  const { run, msg, ctl, runId, signal, work, session, ask, drafts, opened, endRun, savedVersions, executedOps, opResults } = attempt;

  run.steerable = false;
  const handOff = escalate && status === 'failed' && (await readyToHandOff(attempt)) ? escalate : null;
  // Asked to stop and keep (#6943) as it failed, or while the next tier was got ready: its work is still in place.
  if (escalate && attempt.keepAsked && !attempt.endingAsAsked) return stopAsAsked(attempt);
  // A question holds nothing and changed nothing, so it just ends.
  if (ask) {
    await finish(attempt, status, summary, { error, usage: attempt.usage, ...sendAgain(repair) });
    return;
  }
  // A saved version the run restored stays, however the run ends after it (#1947): it is the change the card reports,
  // never one undone with the run, and the request is not one to send again.
  if (attempt.restored) {
    const said = `Restored the version "${attempt.restored.name}"`;
    await finish(attempt, 'completed', `${said}. ${summary}`, {
      error,
      usage: attempt.usage,
      changes: [{ label: said }],
      ...(notMade(attempt).length ? { checks: notMade(attempt) } : {})
    });
    return;
  }
  // A History step the run took stays, however the run ends after it (#1405): it is the author's, never undone with
  // the run. What the run changed after it is (#2012), back to where the step left the project.
  if (attempt.stepped) {
    const said = steppedText(attempt.stepped);
    const after = changedHere(attempt) || attempt.landedAfterStep;
    let r: Awaited<ReturnType<typeof session.abortRun>>;
    if (after) drafts.reverted = true;
    try {
      r = await session.abortRun();
    } catch (e) {
      const why = (e as Error).message;
      await finish(
        attempt,
        'failed',
        `${said}. ${summary} The changes made after it could not all be undone (${why}). Check the project before going on.`,
        { error: why, usage: attempt.usage, changes: stepChanges(attempt) }
      );
      return;
    }
    if (r.conflict) {
      await finish(
        attempt,
        'conflicted',
        `${said}. ${summary} A file was changed outside the app, so the AI changes made after it were kept for you to review.`,
        {
          error,
          usage: attempt.usage,
          changes: [...stepChanges(attempt), ...describeOps(executedOps, attempt.startState, session.state, opResults)]
        }
      );
      return;
    }
    // Changes after the step that could not be confirmed undone (the project taken over, a save left unsettled):
    // reopening settles them, and the card never says they are gone.
    if (after && !r.restored) {
      await finish(
        attempt,
        'failed',
        `${said}. ${summary} The changes made after it could not be confirmed undone. Reopen the project and check it before going on.`,
        { error, usage: attempt.usage, changes: stepChanges(attempt) }
      );
      return;
    }
    // The step stays, and the request ended before it finished: partly done, whatever came after the step.
    const left = [...evidence, ...notMade(attempt)];
    await finish(attempt, 'partial', `${said}. ${summary}${after ? ' The changes made after it were undone.' : ''}`, {
      error,
      usage: attempt.usage,
      changes: stepChanges(attempt),
      ...(left.length ? { checks: left } : {})
    });
    return;
  }
  let r: Awaited<ReturnType<typeof session.abortRun>>;
  // Whatever the rollback does, the code the run wrote is not what the project keeps: its copies are named.
  drafts.reverted = true;
  // Stop and keep still has this attempt's work to keep until the rollback starts taking it back (#6943).
  const wanted = escalate && !attempt.endingAsAsked ? () => !attempt.keepAsked : undefined;
  try {
    // A handoff takes the next attempt's checkpoint in the same step, so nothing reaches the project between them.
    r = await session.abortRun(handOff ? runId : undefined, wanted);
  } catch (e) {
    // The rollback itself failed: never reported as stopped or as a clean failure, whatever ended the run.
    const why = (e as Error).message;
    await finish(attempt, 'failed', `${summary} Its changes could not all be undone (${why}). Check the project before going on.`, {
      error: why,
      usage: attempt.usage
    });
    return;
  }
  if (r.calledOff) {
    drafts.reverted = false;
    return stopAsAsked(attempt);
  }
  // Routed (#3866): with every change undone and nothing changed outside the app meanwhile, the next tier takes the
  // request from the project exactly as it was. Anything less ends the run here, as it would have ended unrouted.
  if (handOff && r.restarted && r.restored && !work.aborted && attempt.nextAdapter && msg.model && ctl.target && ctl.next) {
    const from: EscalatedFrom = {
      provider: msg.model.provider,
      id: msg.model.id,
      label: msg.model.label,
      tier: ctl.target.tier,
      ...(msg.model.localServer ? { localServer: msg.model.localServer } : {}),
      reason: handOff
    };
    ctl.handedOff = {
      to: ctl.next,
      adapter: attempt.nextAdapter,
      from,
      usage: attempt.usage,
      sourceDrafts: [...drafts.rejected, ...drafts.applied],
      lost: drafts.lost,
      opened: [...opened],
      requests: attempt.requests,
      detail: failureDetail(error, evidence)
    };
    // The next attempt starts from nothing: a Stop and keep before it changes anything has nothing to keep.
    run.acted = false;
    endRun({ status: 'escalated' });
    return;
  }
  // Stopped while the rollback took the next checkpoint: the project is restored, and is given back as it is.
  if (r.restarted) {
    try {
      await session.abortRun();
    } catch (e) {
      const why = (e as Error).message;
      await finish(
        attempt,
        'failed',
        `${summary} The project was restored, but the request could not let go of it (${why}). Reopen the project before going on.`,
        { error: why, usage: attempt.usage }
      );
      return;
    }
  }
  // An endpoint file it wrote that was changed outside it since (#1974) is the author's now, and is left as it is.
  const keptFiles = (r.kept ?? []).map((p): ChatCheck => ({
    status: 'issue',
    text: `${p} was changed outside this request after it wrote it, so it was left as it is now.`
  }));
  if (r.conflict) {
    // The AI's edits stay in place, so list them: the card is where the user goes to review them.
    await finish(attempt, 'conflicted', `${summary} A file was changed outside the app, so the AI changes were kept for you to review.`, {
      error,
      usage: attempt.usage,
      changes: describeOps(executedOps, attempt.startState, session.state, opResults),
      ...(keptFiles.length ? { checks: keptFiles } : {})
    });
    return;
  }
  // Pages the request still lacks are named, so "Edit and try again" knows what is left.
  const lost = [...evidence, ...keptFiles, ...(status === 'failed' ? missing(attempt).map((w) => stillToDo(notCreated(w))) : [])];
  // A setup failure says plainly whether the site changed, since the request is about to be sent again. Changes
  // that could not be confirmed undone are checked first, so the request is not offered again until they are. One
  // the provider could not take is offered again as it was only when the run left nothing a rollback cannot take
  // back (a version saved, a component kept in the library, a file changed outside it), which sending it again
  // would make twice, and was not stopped meanwhile (#3974).
  // A request that ends changing nothing (#2838) says so only once its changes are confirmed undone.
  const unconfirmed = status === 'no-changes' && attempt.mutated && !r.restored;
  const outcome =
    attempt.mutated && r.restored
      ? ' The project was restored to how it was before this request.'
      : attempt.mutated && keptFiles.length
        ? ' The rest of its changes were undone.'
        : unconfirmed
          ? ' Its changes could not be confirmed undone. Check the project before going on.'
          : repair && !attempt.mutated
            ? ` ${UNCHANGED}`
            : '';
  await finish(attempt, unconfirmed ? 'failed' : status, `${summary}${outcome}`, {
    error,
    usage: attempt.usage,
    // One stopped to keep the files it made (#6943) can go on from there.
    ...(status === 'no-changes' && attempt.endingAsAsked && !unconfirmed ? { incomplete: true } : {}),
    ...sendAgain(
      attempt.mutated && !r.restored
        ? undefined
        : repair === 'resend' && (savedVersions.size || attempt.keptOutside || keptFiles.length || signal.aborted)
          ? undefined
          : repair
    ),
    ...(lost.length ? { checks: lost } : {})
  });
}

/** How a part of a step that waits for nothing leaves it: round to the next step, or the attempt's end, still to wait for. */
export type Leave = 'again' | Promise<void>;
/** Where a step leaves the attempt: in its next step, already entered, or ended with the turn's result given. */
export type Round = 'again' | 'ended';

/** The attempt's end, waited for. */
export async function ended(end: Promise<void>): Promise<Round> {
  await end;
  return 'ended';
}

/**
 * Enter the next step, unless the attempt is stopped or has reached a limit. Whatever sends the model back calls this
 * itself, in the same tick, rather than leave it to the loop: in between, a message the author sends would be turned away
 * from a run that goes on, or taken by one about to end.
 */
export function nextStep(attempt: RunAttempt): Round | Promise<Round> {
  const { run, signal, limitMs, timeLimit } = attempt;
  if (signal.aborted) throw new Error('Canceled');
  // Asked to stop and keep what is finished (#6943): nothing more is asked of the model, to repair or to finish.
  if (attempt.keepAsked) return ended(stopAsAsked(attempt));
  // Counted as the model's replies, not steps: the card's steps are the activity it lists, a different count (#6772).
  if (++attempt.turns > LIMITS.modelTurns)
    return ended(stopAtLimit(attempt, `the limit of ${LIMITS.modelTurns} model replies`, 'turn limit'));
  attempt.activeMs += Date.now() - attempt.lastResume;
  attempt.lastResume = Date.now();
  if (attempt.activeMs > limitMs) return ended(stopAtLimit(attempt, timeLimit, 'time limit'));
  // A step that goes ahead takes the author's messages again, after hearing those sent since the last (#4540).
  run.steerable = true;
  return 'again';
}

/** Leave a step as a part of it said to. */
export const leave = (attempt: RunAttempt, how: Leave): Round | Promise<Round> => (how === 'again' ? nextStep(attempt) : ended(how));

/** The run reached a budget: what it has finished is checked and kept (keepSoFar), so the user can ask to continue. */
export async function stopAtLimit(attempt: RunAttempt, what: string, error: string) {
  const { run, ask } = attempt;

  // The author asked for the same just before (#6943), and is told of that rather than of the limit.
  if (attempt.keepAsked) return stopAsAsked(attempt);
  run.steerable = false;
  if (ask) {
    await finish(attempt, 'failed', `Stopped after ${what} before answering.`, { error, usage: attempt.usage });
    return;
  }
  // Routed (#3866): a lower tier that ran out of steps, time or context hands the request on with its work undone,
  // rather than keeping part of it for the author to continue.
  const stall = STALLS[error];
  if (stall && (await readyToHandOff(attempt))) {
    await revertAndFinish(attempt, 'failed', `Stopped after ${what}.`, error, undefined, [], stall);
    return;
  }
  if (attempt.keepAsked) return stopAsAsked(attempt);
  if (!changedHere(attempt)) {
    // A History step the run took is a change, which the card names (see revertAndFinish).
    await revertAndFinish(
      attempt,
      'failed',
      attempt.stepped || attempt.restored ? `Stopped after ${what}.` : `Stopped after ${what} without making any changes.`,
      error
    );
    return;
  }
  await keepSoFar(attempt, {
    stopped: `Stopped after ${what}`,
    early: `I reached ${what} before finishing`,
    here: ', so I stopped here',
    nothing: 'failed',
    row: stoppedAt(what),
    error
  });
}

/**
 * The author stopped the run and keeps what it finished (#6943): checked and kept just as at a limit (keepSoFar). One
 * that has changed nothing has nothing to keep, and ends as any stopped run does, but for a file it made.
 */
export async function stopAsAsked(attempt: RunAttempt) {
  const { run, msg, noteStage, host } = attempt;

  attempt.endingAsAsked = true;
  run.steerable = false;
  // What the author saved while a question waited is theirs: the pages it reaches are measured again, never blamed on the run.
  host.authorEdits?.();
  if (!changedHere(attempt) && !noteStage.changes().length) {
    if (attempt.downloads.length && !attempt.stepped && !attempt.restored)
      await revertAndFinish(
        attempt,
        'no-changes',
        'This request was stopped before it finished. Reply "continue" to carry on.',
        undefined,
        undefined,
        [stoppedEarly]
      );
    else await revertAndFinish(attempt, 'cancelled', 'Stopped.');
    return;
  }
  // A reply cut short says nothing the card needs, as at a limit.
  msg.text = attempt.finalText;
  await keepSoFar(attempt, AS_ASKED);
}

/** Why a run ends before it is finished, as its result says it. */
interface EarlyEnd {
  /** Opens the account of one that keeps nothing: "Stopped after the 10-minute time limit". */
  stopped: string;
  /** Opens the account of one that keeps its work: "I reached the 10-minute time limit before finishing". */
  early: string;
  /** Ends that sentence when the request can be continued. */
  here: string;
  /** How one that turns out to have changed nothing ends. */
  nothing: 'failed' | 'cancelled';
  row: ChatCheck;
  /** The limit it reached. None for one the author stopped, which is no failure. */
  error?: string;
}

/** How a run the author stopped to keep what it finished ends (#6943). */
const AS_ASKED: EarlyEnd = {
  stopped: 'This request was stopped',
  early: 'This request was stopped before it finished',
  here: '',
  nothing: 'cancelled',
  row: stoppedEarly
};

/** The work of a run that ends early, checked and, when it came to anything, kept. */
interface KeptWork {
  committed: boolean;
  changes: ChatChange[];
  links: Awaited<ReturnType<typeof connectLinks>>;
  diags: Diagnostic[];
  unresolved: Awaited<ReturnType<typeof previewCheck>>['unresolved'];
  rebuilt: Awaited<ReturnType<typeof rebuildCheck>>;
  motion: Awaited<ReturnType<typeof motionCheck>>;
  /** Shop sections it placed that show nothing for want of a choice. */
  unchosen: ReturnType<typeof emptyShopifyChoices>;
}

/**
 * Valid work so far is checked like a finished run's, the preview included, then kept as one undoable step and the run
 * ends partial, so the user can ask to continue. Work that does not validate, build or show cleanly in the preview is
 * rolled back with no repair pass: the model is asked nothing more.
 */
async function keepSoFar(attempt: RunAttempt, end: EarlyEnd) {
  const { stopped, error } = end;
  const { run, signal, runHost, session, limitMs, noteStage, endpointHost, shopifyHost, requestRaw, executedOps, opResults, owner } =
    attempt;

  owner.setStatus(run, 'validating');
  const v = addActivity(attempt, 'Checking the changes so far', 'validate');
  const links = await connectLinks(attempt);
  if (signal.aborted) throw new Error('Canceled');
  const diags = [...projectDiagnostics(attempt), ...(await untilStopped(runHost.compileAll(), signal))];
  if (signal.aborted) throw new Error('Canceled');
  const { fresh } = sortErrors(attempt, diags);
  if (fresh.length) {
    v.status = 'error';
    v.detail = fresh.map((d) => d.message).join(' ');
    await revertAndFinish(
      attempt,
      'failed',
      `${stopped}, and the changes so far had errors.`,
      error ?? v.detail,
      undefined,
      // Each error, once: the changes it was in are gone, and the card says why.
      [...new Set(fresh.map((d) => d.message))].map((text): ChatCheck => ({ status: 'issue', text }))
    );
    return;
  }
  // The model's time is spent, but the preview check still gets its own: a page it could not measure is no proof
  // the run broke nothing.
  const remaining = limitMs - (attempt.activeMs + Date.now() - attempt.lastResume);
  const { broke, unresolved } = await previewCheck(attempt, Date.now() + Math.max(remaining, LIMITS.finalCheckMs));
  if (broke.length) {
    v.status = 'error';
    v.detail = broke.map((b) => b.problems).join(' ');
    await revertAndFinish(
      attempt,
      'failed',
      `${stopped}, and the changes so far caused problems in the preview.`,
      error ?? v.detail,
      undefined,
      broke.map((b): ChatCheck => ({ status: 'issue', text: b.card }))
    );
    return;
  }
  v.status = 'done';
  // A design made one's own (#3478) is kept only once both widths have shown it, as for a finished run.
  const rebuilt = await rebuildCheck(attempt, Date.now() + LIMITS.finalCheckMs);
  if (rebuilt?.problems.length) {
    await revertAndFinish(
      attempt,
      'failed',
      `${stopped}, before the new design showed properly on its own at phone and desktop widths, so nothing was kept.`,
      error ?? rebuilt.problems.join(' '),
      undefined,
      [rebuilt.row]
    );
    return;
  }
  // The motion of the code it wrote is listed too, within the final check's time: kept with the rest, with no turn
  // left to fix what it found.
  const motion = await motionCheck(attempt, Date.now() + LIMITS.finalCheckMs);
  const changes = [
    ...describeOps(executedOps, attempt.startState, session.state, opResults),
    ...(endpointHost?.changes() ?? []).map((label) => ({ label })),
    ...(shopifyHost?.changes() ?? []).map((label) => ({ label })),
    ...noteChangeLabels(noteStage.changes()).map((label) => ({ label }))
  ];
  // A shop section it placed with nothing chosen yet (#3604), read against the run's checkpoint before it is cleared.
  const unchosen = emptyShopifyChoices(session.runStartState?.() ?? attempt.startState, session.state);
  const committed = await completeRun(attempt, `AI (partial): ${cutAtWord(plainText(withoutCode(requestRaw)), 60)}`);
  await endEarly(attempt, end, { committed, changes, links, diags, unresolved, rebuilt, motion, unchosen });
}

/** Give a run asked to stop and keep (#6943) as its checked changes were being kept the same end as one asked before. */
export const endKeptAsAsked = (attempt: RunAttempt, work: KeptWork) => endEarly(attempt, AS_ASKED, work);

/** Give the turn of a run that ended early its result, its work checked and kept. */
async function endEarly(attempt: RunAttempt, { stopped, early, here, nothing, row, error }: EarlyEnd, work: KeptWork) {
  const { run, msg, session, macros } = attempt;
  const { committed, changes, links, diags, unresolved, rebuilt, motion, unchosen } = work;

  msg.text = '';
  // Connecting links can take the project back to how it was: then nothing is kept, and nothing is partial.
  if (!committed) {
    if (attempt.stepped)
      await finish(attempt, 'partial', `${steppedText(attempt.stepped)}. ${stopped} without making any other changes.`, {
        error,
        usage: attempt.usage,
        changes: stepChanges(attempt),
        checks: [row]
      });
    else
      await finish(attempt, nothing, `${stopped} without making any changes.`, {
        error,
        usage: attempt.usage,
        checks: [row]
      });
    return;
  }
  // Make it my own (#3478) is never continued: a request carried on would build a second design rather than finish
  // this one. Its design is checked, kept and named; a change to it is a request of its own.
  const kept =
    attempt.rebuildPin?.made && Object.hasOwn(session.state.components, attempt.rebuildPin.made)
      ? session.state.components[attempt.rebuildPin.made].name
      : null;
  // A variation's changes are its branch's (#5176), never a step of the site's History: no undo is offered for them.
  const undo = (it: string) => (run.target === 'draft' ? '' : `, and you can undo ${it} in one step`);
  if (attempt.rebuild && kept) {
    await finish(
      attempt,
      'partial',
      `${early}. “${kept}” is built, shows at phone and desktop widths and is kept in Your components${undo('it')}. Ask for any change still to make to it in a new request, or edit it in Component Studio.`,
      {
        changes: [...stepChanges(attempt), ...changes],
        checks: [...buildChecks(attempt, diags, unresolved), ...(rebuilt ? [rebuilt.row] : []), ...motion.rows, row],
        canUndo: committed,
        usage: attempt.usage,
        error
      }
    );
    return;
  }
  await finish(
    attempt,
    'partial',
    `${early}${here}. The changes so far are checked and kept${undo('them')}. Reply "continue" to carry on.`,
    {
      changes: [...stepChanges(attempt), ...changes],
      checks: [
        ...buildChecks(attempt, diags, unresolved),
        ...(rebuilt ? [rebuilt.row] : []),
        ...motion.rows,
        ...links.missing.map((r) => stillToDo(`Links to ${r} do not go anywhere yet.`)),
        ...missing(attempt).map((w) => stillToDo(notCreated(w))),
        ...unchosen.map((e): ChatCheck => ({ status: 'issue', text: emptyShopifyIssue(e, !!session.state.site.shopify) })),
        row
      ],
      canUndo: committed,
      usage: attempt.usage,
      error,
      incomplete: true,
      unfinished: unfinishedPages(attempt),
      pendingLinks: macros.pendingLinks
    }
  );
}

/**
 * The request does not fit the model's window and nothing has changed. The advice depends on why: a model loaded
 * with too small a context for any request needs setting up again, while a long conversation only needs a new one.
 */
export async function failForContext(
  attempt: RunAttempt,
  system: string,
  tools: ToolDefinition[],
  error: string,
  reported?: ContextOverflow
) {
  const { run, ad, teacher, constrainedJson, items, requestItem } = attempt;

  run.steerable = false;
  // A local adapter has already taken in what the error reported, together with any size set in Settings. A
  // teacher's provider (#4919) refusing what it was sent speaks of its own window, not its target's.
  const caps = teacher && reported ? ad.adapter.capabilities() : adCaps(attempt);
  const windowTokens = caps.contextWindowKnown ? caps.contextWindowTokens : reported?.windowTokens;
  // A refusal of the adapter's own correction says nothing about the request the run sent.
  const v = contextVerdict({
    system,
    tools,
    items,
    current: requestItem,
    windowTokens,
    maxOutputTokens: caps.maxOutputTokens,
    reported,
    rejected: !!reported && !reported.retried,
    constrained: constrainedJson,
    shared: !!caps.sharedSchemas
  });
  const n = (t: number) => t.toLocaleString('en-US');
  const size = windowTokens ? `${n(windowTokens)}-token context` : 'context';
  const help =
    ad.adapter.contextHelp?.(v.recommendedTokens) ?? `Load the model with a context of ${n(v.recommendedTokens)} tokens or more.`;
  const needs = `The assistant needs at least ${n(v.minimumTokens)} tokens${v.estimated ? ' (an estimate)' : ''} for its instructions, its tools, your message and a short reply, and about ${n(v.recommendedTokens)} to work through a request.`;
  const history = items.indexOf(requestItem) > 0;
  const summary =
    v.kind === 'setup'
      ? `This model's ${size} cannot hold even a first request. ${needs} ${help} ${v.estimated && history ? 'Starting a new conversation is unlikely to help.' : 'Starting a new conversation will not help.'}`
      : v.kind === 'conversation'
        ? `This conversation has grown too long for the model's ${size}. Start a new conversation to carry on, or load the model with a larger context.`
        : v.kind === 'run'
          ? `The model's ${size} filled up while it worked on this request${attempt.stepped || attempt.restored ? '' : ', before anything changed'}. Try a smaller request, or load the model with a larger context.`
          : `The request is too long for this model's context. If this conversation is long, start a new one. If a new conversation fails too, the model needs a larger context: ${needs} ${help}`;
  // Only the compatible server's window is set in Settings. SiteOrigin Studio's loader owns the device allocation.
  await revertAndFinish(
    attempt,
    'failed',
    summary,
    error,
    v.kind === 'setup' && ad.provider === 'local' && !ad.onDevice ? 'settings' : undefined,
    [],
    'context'
  );
}
