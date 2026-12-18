/** A reply with no tool calls: whether the request really is finished, and the result it is given when it is. */
import { emptyShopifyChoices } from '@engine/shopify-bindings';
import type { Diagnostic } from '@pipeline/validate';
import { type ChatCheck, turnSteers } from '@shared/api';
import { withoutCode } from '@shared/chat-mentions';
import { introducedMissingAlt, missingAltNudge } from './alt-text';
import { withoutBriefAsks } from './brief-tools';
import { completenessNudge, findStubPages } from './completeness';
import { noteChangeLabels } from './note-tools';
import { describeOps } from './report';
import { latestSectionRead } from './section-edit';
import { reusabilityNudge } from './reusability';
import { emptyShopifyIssue, emptyShopifyNudge } from './shopify-tools';
import { withoutTaskAsks } from './task-tools';
import { offeredGroups } from './tool-groups';
import { cutAtWord, plainText, turnName } from './turn-name';
import { untilStopped } from './validation';
import { directionsIntro } from './variations';
import type { RunAttempt } from './orchestrator-attempt';
import {
  buildChecks,
  canFix,
  connectLinks,
  leftWaiting,
  missing,
  motionCheck,
  needs,
  notCreated,
  notMade,
  previewCheck,
  rebuildCheck,
  roomToFix,
  stillToDo,
  stoppedEarly,
  unfinishedPages
} from './orchestrator-checks';
import {
  type Leave,
  type Round,
  captureReview,
  completeRun,
  endKeptAsAsked,
  ended,
  finish,
  nextStep,
  revertAndFinish,
  reviewFields,
  reviewSaid,
  stopAsAsked,
  versionsNotSaved
} from './orchestrator-ending';
import {
  addActivity,
  changedHere,
  freshReusability,
  projectDiagnostics,
  readState,
  sortErrors,
  stepChanges,
  steppedText
} from './orchestrator-project';
import {
  ASK_LOCATE_NUDGE,
  REBUILD_NUDGE,
  STEERED_NUDGE,
  DECLINED_DEVICE_EDIT_CHECK,
  UNAPPLIED_EDIT,
  UNAPPLIED_EDIT_CHECK,
  UNAPPLIED_EDIT_NUDGE,
  claimsEdit,
  pointsThroughEditor
} from './orchestrator-prompts';
import { LIMITS } from './orchestrator-shared';

/** What the card says of a change a request tried after its History step and never made (#2012). */
const FOLLOW_UP_REFUSED = 'A change this request tried after that step was not made. Ask for it again in a new message.';

/** What the checks of a finished edit found, for its result. */
interface CheckedChanges {
  links: Awaited<ReturnType<typeof connectLinks>>;
  diags: Diagnostic[];
  /** What is left of the request, each said as the author reads it. */
  unfinished: string[];
  /** Shop sections that show nothing for want of a choice, and whether the run could have made it. */
  unchosen: ReturnType<typeof emptyShopifyChoices>;
  canChoose: boolean;
  unresolved: Awaited<ReturnType<typeof previewCheck>>['unresolved'];
  rebuilt: Awaited<ReturnType<typeof rebuildCheck>>;
  motion: Awaited<ReturnType<typeof motionCheck>>;
}

/** A question is answered once the model says so: there is nothing to check, keep or undo. */
export function answerQuestion(attempt: RunAttempt): Leave {
  const { msg, session, locations, startRevision, items } = attempt;
  // An answer that points through the Inspector ("A → B → C") without having located anything made the
  // labels up. It is sent back once to find them; the Inspector's own path is what the author follows.
  if (!attempt.lookedUp && !attempt.nudged && pointsThroughEditor(attempt.finalText)) {
    attempt.nudged = true;
    attempt.unlinked = attempt.finalText;
    attempt.unlinkedSources = attempt.helpSources;
    attempt.finalText = '';
    msg.text = '';
    addActivity(attempt, 'Checking the editor labels', 'completeness').status = 'done';
    items.push({ kind: 'user', text: ASK_LOCATE_NUDGE });
    return 'again';
  }
  // Asked to link its directions, an answer that found nothing gives way to the one it was asked about: the
  // check only offered links, and never takes the guidance back.
  /** The Help the reply cites (#5810): what was read for the words it ends with, never the app's own. */
  let cites = attempt.helpSources;
  if (attempt.unlinked && (!locations.size || !attempt.finalText)) {
    attempt.finalText = attempt.unlinked;
    cites = attempt.unlinkedSources;
  }
  // Cards that came with no words of their own (#5179) are introduced, so the reply is never empty.
  if (!attempt.finalText && attempt.directions?.length) {
    attempt.finalText = directionsIntro(attempt.directions.length);
    cites = [];
  }
  msg.text = attempt.finalText;
  if (!attempt.finalText)
    return finish(attempt, 'failed', 'The AI finished without an answer. Try asking again.', {
      usage: attempt.usage,
      error: 'empty answer'
    });
  else {
    // The layout checks it ran are on its card, as an edit's are; once the author has changed the site since,
    // each says it was of the site before those changes.
    if (session.revision !== startRevision) attempt.inspections.invalidate('all');
    return finish(attempt, 'no-changes', attempt.finalText, {
      usage: attempt.usage,
      locations: [...locations.values()],
      helpSources: cites,
      checks: attempt.inspections.checks(readState(attempt)),
      ...needs(attempt, attempt.finalText, true)
    });
  }
}

/** Send the model back once, with `text`, to finish what it left. */
function resumeForNudge(attempt: RunAttempt, text: string) {
  const { run, msg, items, owner } = attempt;
  attempt.nudged = true;
  attempt.finalText = '';
  msg.text = '';
  owner.setStatus(run, 'running');
  addActivity(attempt, 'Checking every requested page is finished', 'completeness').status = 'done';
  // The author may have dropped part of the request while it ran (#4540): that part is never brought back.
  items.push({ kind: 'user', text: turnSteers(msg).some((s) => s.heard) ? text + STEERED_NUDGE : text });
}

/**
 * The model says its edit is finished: the application decides whether it really is, and keeps or undoes the work.
 * What is left goes back to the model, in its next step; otherwise the turn is given its result.
 */
export async function judgeEdit(attempt: RunAttempt): Promise<Round> {
  const { signal, macros } = attempt;
  // Links a "continue" brought back connect as soon as their page exists, even when nothing else changed.
  const carried = !changedHere(attempt) && macros.pendingLinks.length ? await connectLinks(attempt) : null;
  const waiting = carried?.missing ?? [];
  if (signal.aborted) throw new Error('Canceled');
  if (attempt.keepAsked) return ended(stopAsAsked(attempt));
  // A page that was rejected or skipped and never retried counts even if nothing else changed.
  if (!attempt.restored && !changedHere(attempt) && (macros.drafts.size || missing(attempt).length || waiting.length) && !attempt.nudged) {
    resumeForNudge(
      attempt,
      completenessNudge(
        [],
        waiting,
        attempt.current.tools.some((t) => t.name === 'upsert_page_with_sections'),
        [...macros.drafts.keys()],
        missing(attempt),
        attempt.authority.kind === 'page' ? attempt.authority.label : undefined
      )
    );
    return nextStep(attempt);
  }

  // The model says it is finished: the application decides whether it really is.
  if (changedHere(attempt)) return checkChanges(attempt);
  if (attempt.stepped) return ended(finishStepped(attempt, attempt.stepped));
  if (attempt.restored) return ended(finishRestored(attempt, attempt.restored));
  return finishUnchanged(attempt, carried, waiting);
}

/**
 * Check what the run changed: its links, its build, the pages and shop sections it left unfinished, and the preview.
 * What it finds goes back to the model while there is room to fix it; otherwise the changes are kept, with it said.
 * Asked to stop and keep them at any point of it (#6943), the run ends as stopAsAsked ends one: the checks have their own
 * time there, and nothing it had still to do (a version to save, a review edition) is begun.
 */
async function checkChanges(attempt: RunAttempt): Promise<Round> {
  const { run, msg, signal, runHost, session, briefAllowance, taskAllowance, macros, requestText, items, stubsNamed, owner } = attempt;
  owner.setStatus(run, 'validating');
  const v = addActivity(attempt, 'Checking the result', 'validate');
  // Before validating, so a link write is checked with everything else.
  const links = await connectLinks(attempt);
  if (signal.aborted) throw new Error('Canceled');
  const diags = [...projectDiagnostics(attempt), ...(await untilStopped(runHost.compileAll(), signal))];
  if (signal.aborted) throw new Error('Canceled');
  if (attempt.keepAsked) return ended(stopAsAsked(attempt));
  const { fresh } = sortErrors(attempt, diags);
  if (fresh.length) {
    v.status = 'error';
    v.detail = fresh.map((d) => d.message).join(' ');
    if (attempt.repairs >= LIMITS.repairPasses) {
      await revertAndFinish(
        attempt,
        'failed',
        'The changes introduced errors that could not be repaired.',
        v.detail,
        undefined,
        [],
        'validation'
      );
      return 'ended';
    }
    attempt.repairs++;
    owner.setStatus(run, 'repairing');
    addActivity(attempt, 'Fixing a problem', 'repair');
    // Each is named with where it is, since an error the project already had may say the same thing.
    const where = (d: Diagnostic) =>
      d.owner ? ` (${d.owner.kind} ${d.owner.id}${d.nodeId ? `, node ${d.nodeId}` : ''})` : d.site ? ` (at ${d.site})` : '';
    items.push({
      kind: 'user',
      text: `Validation found new errors. Fix them, then finish:\n${fresh.map((d) => `- ${d.message}${where(d)}`).join('\n')}`
    });
    msg.text = '';
    return nextStep(attempt);
  }
  v.status = 'done';
  // A run may not call itself finished with requested pages left as stubs. It is told once.
  // A run limited to one page is held to that page.
  const limitedTo = attempt.authority.kind === 'page' ? attempt.authority.pageId : null;
  // What the request asks of the brief or the to-do list is no page work: a note or a task about pages to build
  // later never asks for them now.
  const pageRequest = taskAllowance
    ? withoutTaskAsks(briefAllowance ? withoutBriefAsks(requestText) : requestText)
    : briefAllowance
      ? withoutBriefAsks(requestText)
      : requestText;
  // Make it my own (#3478) builds no page, whatever pages its words name: none is left unfinished by it.
  const stubs =
    !attempt.rebuild && (attempt.authority.kind === 'site' || limitedTo)
      ? findStubPages(attempt.startState, session.state, pageRequest).filter((p) => !limitedTo || p.pageId === limitedTo)
      : [];
  const rejected = [...macros.drafts.keys()];
  const absent = missing(attempt);
  if ((stubs.length || links.missing.length || rejected.length || absent.length) && !attempt.nudged) {
    for (const s of stubs) stubsNamed.add(s.pageId);
    resumeForNudge(
      attempt,
      completenessNudge(
        stubs,
        links.missing,
        attempt.current.tools.some((t) => t.name === 'upsert_page_with_sections'),
        rejected,
        absent,
        attempt.authority.kind === 'page' ? attempt.authority.label : undefined
      )
    );
    return nextStep(attempt);
  }
  // The nudge lets the model leave a page that is already what was asked for, so a new page it named that holds an
  // opening section with something in it, for a request that built nothing out, stands as the model left it (#2822).
  const unfinished = [
    ...stubs
      .filter((s) => !(s.mayStand && stubsNamed.has(s.pageId)))
      .map((s) => `${s.title} still has ${s.sections ? 'only an opening section' : 'no sections'}.`),
    ...links.missing.map((r) => `Links to ${r} do not go anywhere yet.`),
    ...links.deferred.map((route) => leftWaiting(attempt, route)),
    ...rejected.map((r) => `The page ${r} was not built.`),
    ...absent.map(notCreated)
  ];
  // A shop section the run placed or emptied that shows visitors nothing for want of a product or collection
  // (#3604) is sent back once, while the run can read the store and choose one. One it still leaves, though it
  // could choose (sent back or out of room to be), leaves the request unfinished (its work kept, Continue
  // offered); one it had no way to choose (no store connected, no bind tool) is listed on the result.
  const unchosen = emptyShopifyChoices(session.runStartState?.() ?? attempt.startState, session.state);
  const bindable = attempt.current.tools.some((t) => t.name === 'bind_shopify_product' || t.name === 'bind_shopify_collection');
  // A small model gets the bind tools by asking for the shop (#3863): it can choose all the same.
  const shopAskable = !bindable && offeredGroups(attempt.current.tools.find((t) => t.name === 'request_tools')).includes('shop');
  const canChoose = !!session.state.site.shopify && (bindable || shopAskable);
  if (unchosen.length && !attempt.shopNudged && canChoose && roomToFix(attempt)) {
    attempt.shopNudged = true;
    attempt.finalText = '';
    msg.text = '';
    owner.setStatus(run, 'running');
    addActivity(attempt, 'Checking the shop sections show something', 'completeness').status = 'done';
    items.push({
      kind: 'user',
      text: `${shopAskable ? 'Call request_tools with groups ["shop"] first, for the tools named below. ' : ''}${emptyShopifyNudge(unchosen)}`
    });
    return nextStep(attempt);
  }
  // A finished request whose new or changed components would show the same sample in every placement is sent
  // back once to bind their content, link site styles and expose their parts. What it leaves is listed on the
  // result, never refused.
  const fixable =
    !unfinished.length && !attempt.reuseNudged && roomToFix(attempt)
      ? freshReusability(attempt, diags).filter((d) => canFix(attempt, d))
      : [];
  if (fixable.length) {
    attempt.reuseNudged = true;
    attempt.finalText = '';
    msg.text = '';
    owner.setStatus(run, 'running');
    addActivity(attempt, 'Checking the components can be reused', 'reusability').status = 'done';
    items.push({ kind: 'user', text: reusabilityNudge(fixable, attempt.current.mode === 'definition') });
    return nextStep(attempt);
  }
  // Pictures the run placed without alt text (#3967) are sent back once, while the model can ask the author what
  // they show: it cannot see them. What it still leaves blank is listed on the result, never refused.
  const describes = attempt.current.tools.some((t) => t.name === 'describe_image');
  const blankAlt =
    !unfinished.length &&
    !attempt.altNudged &&
    roomToFix(attempt) &&
    (describes || attempt.current.tools.some((t) => t.name === 'request_clarification'))
      ? introducedMissingAlt(attempt.startDiagnostics, diags, attempt.startState, session.state)
      : [];
  if (blankAlt.length) {
    attempt.altNudged = true;
    attempt.finalText = '';
    msg.text = '';
    owner.setStatus(run, 'running');
    addActivity(attempt, 'Checking the pictures have alt text', 'completeness').status = 'done';
    items.push({ kind: 'user', text: missingAltNudge(blankAlt, describes ? { state: session.state } : undefined) });
    return nextStep(attempt);
  }
  // After the reusability repair is decided, which the shop sections never hold up.
  if (canChoose) unfinished.push(...unchosen.map((e) => emptyShopifyIssue(e)));
  // The application checks the pages the run changed in the preview itself (#742). What the run broke goes back
  // to the model on the validation errors' repair budget.
  const { broke, unresolved } = await previewCheck(attempt);
  if (attempt.keepAsked) return ended(stopAsAsked(attempt));
  if (broke.length) {
    if (attempt.repairs >= LIMITS.repairPasses) {
      // What the run brought in is shown with the rollback: the changes it describes are gone.
      const evidence = broke.map((b): ChatCheck => ({ status: 'issue', text: b.card }));
      await revertAndFinish(
        attempt,
        'failed',
        'The changes caused problems in the preview that could not be repaired.',
        broke.map((b) => b.problems).join(' '),
        undefined,
        evidence,
        'validation'
      );
      return 'ended';
    }
    attempt.repairs++;
    owner.setStatus(run, 'repairing');
    addActivity(attempt, 'Fixing a problem', 'repair');
    items.push({
      kind: 'user',
      text: `The app checked the changed pages in the preview and found problems this request brought in. Fix them, then finish:\n${broke.map((b) => `- ${b.problems}`).join('\n')}`
    });
    msg.text = '';
    return nextStep(attempt);
  }
  // A design made one's own (#3478) is kept only once both widths show it. What they find goes back to the model
  // on the repair budget; a check that cannot run, or problems left once it is spent, keep nothing.
  const rebuilt = await rebuildCheck(attempt);
  if (attempt.keepAsked) return ended(stopAsAsked(attempt));
  if (rebuilt?.unchecked) {
    await revertAndFinish(
      attempt,
      'failed',
      `The new design could not be checked at phone and desktop widths, so nothing was kept. ${rebuilt.unchecked}`,
      rebuilt.unchecked,
      undefined,
      [rebuilt.row],
      'validation'
    );
    return 'ended';
  }
  if (rebuilt?.problems.length) {
    if (attempt.repairs >= LIMITS.repairPasses) {
      await revertAndFinish(
        attempt,
        'failed',
        'The new design did not show properly on its own at phone and desktop widths, so nothing was kept.',
        rebuilt.problems.join(' '),
        undefined,
        [rebuilt.row],
        'validation'
      );
      return 'ended';
    }
    attempt.repairs++;
    owner.setStatus(run, 'repairing');
    addActivity(attempt, 'Fixing a problem', 'repair');
    items.push({
      kind: 'user',
      text: `The app showed the new component on its own at phone and desktop widths and found problems. Fix them with upsert_managed_component and definitionId "${attempt.rebuildPin!.made}", then finish:\n${rebuilt.problems.map((m) => `- ${m}`).join('\n')}`
    });
    msg.text = '';
    return nextStep(attempt);
  }
  // So is the motion of the code it wrote (#3512). Content it leaves hidden goes back to the model once, on a
  // budget of its own (never the repairs a broken page needs); what is left after that is listed, never rolled
  // back: the check may misread a page, and nothing measured it before the run.
  const motion = await motionCheck(attempt);
  if (attempt.keepAsked) return ended(stopAsAsked(attempt));
  if (motion.problems.length && !attempt.motionNudged && roomToFix(attempt)) {
    attempt.motionNudged = true;
    owner.setStatus(run, 'repairing');
    addActivity(attempt, 'Fixing a problem', 'repair');
    items.push({
      kind: 'user',
      text: `The app loaded the changed code in the preview with motion allowed and with reduced motion, and found content it keeps hidden. Keep the content visible as written (use the motion helpers), then finish:\n${motion.problems.map((m) => `- ${m}`).join('\n')}`
    });
    msg.text = '';
    return nextStep(attempt);
  }
  return ended(keepChanges(attempt, { links, diags, unfinished, unchosen, canChoose, unresolved, rebuilt, motion }));
}

/** Keep the checked changes as one step of History, and give the turn its result. */
async function keepChanges(attempt: RunAttempt, checked: CheckedChanges) {
  const { links, diags, unfinished, unchosen, canChoose, unresolved, rebuilt, motion } = checked;
  const { userMsg, msg, session, versionsQueued, macros, noteStage, endpointHost, shopifyHost, requestRaw, executedOps, opResults } =
    attempt;
  const checks: ChatCheck[] = [
    ...buildChecks(attempt, diags, unresolved),
    ...(canChoose ? [] : unchosen.map((e): ChatCheck => ({ status: 'issue', text: emptyShopifyIssue(e, !!session.state.site.shopify) }))),
    ...(rebuilt ? [rebuilt.row] : []),
    ...motion.rows,
    ...unfinished.map(stillToDo)
  ];
  // What it did to the site's endpoints and variables (#1974) is listed with its document changes.
  const changes = [
    ...describeOps(executedOps, attempt.startState, session.state, opResults),
    ...(endpointHost?.changes() ?? []).map((label) => ({ label })),
    ...(shopifyHost?.changes() ?? []).map((label) => ({ label })),
    ...noteChangeLabels(noteStage.changes()).map((label) => ({ label }))
  ];
  const label = turnName(attempt.finalText, withoutCode(userMsg.text));
  // The versions asked for as the changes leave the site (#1947) are saved only from a finished request whose last
  // change was made: never one that left pages unbuilt or a change refused.
  // Nor one whose reply says part of it needs Developer mode: that part was never made.
  const partly = !!needs(attempt, attempt.finalText).needs;
  const versions = !unfinished.length && !attempt.editRefused && !partly ? [...versionsQueued.values()] : [];
  // An unfinished request is never labelled with the model's claim that it is done. Those it does not save are
  // said once it is decided: until then, a Stop still undoes it, as for any request with versions queued.
  const committed = await completeRun(
    attempt,
    unfinished.length ? `AI (partial): ${cutAtWord(plainText(withoutCode(requestRaw)), 60)}` : `AI: ${label}`,
    versions
  );
  // Asked to stop and keep as they were being kept (#6943): they are, and what was to come after them is not done.
  if (attempt.run.keep.signal.aborted)
    return endKeptAsAsked(attempt, { committed, changes, links, diags, unresolved, rebuilt, motion, unchosen });
  if (versionsQueued.size)
    versionsNotSaved(
      attempt,
      unfinished.length
        ? 'this request is not finished. Ask for it again once the changes are made.'
        : partly
          ? 'part of this request needs Developer mode. Ask for it again once the changes are made.'
          : 'a change this request tried was not made. Ask for it again once the changes are made.'
    );
  msg.text = attempt.finalText;
  // The model's own summary may call the request done; what is missing is the project's to say.
  // Links left on other pages say how to connect them: Continue would send the same limited request again.
  const again = links.deferred.length ? '' : ' Press Continue, or reply "continue", to finish it.';
  // An unfinished request is never reported as a success: it is partial, its valid work kept as one step. One whose
  // changes came to nothing (a link put back as it was) kept nothing, so it is unfinished with no changes.
  const kept = unfinished.length
    ? committed
      ? `The changes made so far are checked and kept.${again}`
      : `Nothing was changed.${again ? ' Press Continue, or reply "continue", to try again.' : ''}`
    : '';
  const summary = unfinished.length ? `This request is not finished yet. ${unfinished.join(' ')} ${kept}` : attempt.finalText || 'Done.';
  const left = needs(attempt, attempt.finalText, !committed);
  // After a History step, a change the run tried and never made leaves the request partly done (#2012).
  const refusedAfterStep = !unfinished.length && attempt.followUpRefused;
  // Changes kept beside what the answer says still needs Developer mode are part of the request, not all of it
  // (#2049). It is not left unfinished for Continue: what is left waits on the setting, not on another pass.
  const status = unfinished.length
    ? committed
      ? 'partial'
      : 'no-changes'
    : (committed && left.needs) || refusedAfterStep
      ? 'partial'
      : 'completed';
  // A request left partly for Developer mode is not finished either: no client review edition of it.
  const review = await captureReview(attempt, unfinished.length > 0 || !!left.needs || refusedAfterStep);
  const notDone: ChatCheck[] = refusedAfterStep ? [stillToDo(FOLLOW_UP_REFUSED)] : [];
  // An unfinished request already says so; its check says why no edition was captured.
  await finish(attempt, status, `${summary}${unfinished.length ? '' : reviewSaid(review)}`, {
    changes: [...stepChanges(attempt), ...(unfinished.length && !committed ? [] : changes)],
    ...reviewFields(review, [...checks, ...notDone]),
    canUndo: committed,
    usage: attempt.usage,
    ...(unfinished.length ? { incomplete: true, unfinished: unfinishedPages(attempt), pendingLinks: macros.pendingLinks } : {}),
    ...left,
    // An edit that also asked how to do something (#5810) cites the Help its reply was given from.
    ...(attempt.finalText && !attempt.signal.aborted ? { helpSources: attempt.helpSources } : {})
  });
}

/**
 * The request's change was the History step it took (#1405): the author's own step, which Undo and Redo
 * in the toolbar take back, never this turn's. The run lets go of the project, having changed nothing after it.
 */
async function finishStepped(attempt: RunAttempt, stepped: NonNullable<RunAttempt['stepped']>) {
  const { msg, versionsQueued } = attempt;
  await completeRun(attempt, 'AI (no changes)');
  msg.text = attempt.finalText;
  const said = steppedText(stepped);
  // A version queued for after the changes is not saved after a step that was all the request changed (#1947).
  if (versionsQueued.size)
    versionsNotSaved(
      attempt,
      `this request ${steppedText(stepped).replace(/^./, (c) => c.toLowerCase())} and changed nothing after it, so no version is saved after that. The author can save one from History, Versions.`
    );
  // A change it tried after the step and never made, a page it did not build, or what it says waits on Developer
  // mode (#2049), leaves it partly done (#2012).
  const left = [...notMade(attempt), ...(attempt.followUpRefused ? [stillToDo(FOLLOW_UP_REFUSED)] : [])];
  const dev = needs(attempt, attempt.finalText, true);
  const review = await captureReview(attempt, left.length > 0 || !!dev.needs);
  await finish(attempt, left.length || dev.needs ? 'partial' : 'completed', `${attempt.finalText || `${said}.`}${reviewSaid(review)}`, {
    usage: attempt.usage,
    changes: stepChanges(attempt),
    ...reviewFields(review, left),
    ...dev
  });
}

/**
 * The request's change was the saved version it restored (#1947): the author's own step, which Undo in the
 * toolbar takes back, never this turn's. The run already let go of the project for it.
 */
async function finishRestored(attempt: RunAttempt, restored: NonNullable<RunAttempt['restored']>) {
  const { msg, versionsQueued } = attempt;
  msg.text = attempt.finalText;
  const said = `Restored the version "${restored.name}"`;
  if (versionsQueued.size)
    versionsNotSaved(
      attempt,
      `this request restored the version "${restored.name}" instead, and no version is saved after that. The author can save one from History, Versions.`
    );
  const left = notMade(attempt);
  const review = await captureReview(attempt, left.length > 0);
  await finish(attempt, 'completed', `${attempt.finalText || `${said}.`}${reviewSaid(review)}`, {
    usage: attempt.usage,
    changes: [{ label: said }],
    ...reviewFields(review, left)
  });
}

/** Nothing landed on the site: an answer, a note, or a change the reply describes and never made. */
async function finishUnchanged(
  attempt: RunAttempt,
  carried: Awaited<ReturnType<typeof connectLinks>> | null,
  waiting: string[]
): Promise<Round> {
  const { run, userMsg, msg, session, versionsQueued, macros, noteStage, items, owner } = attempt;
  // A run that changed only pinned notes (#2000) keeps them as its step, which its turn's Undo takes back.
  const noted = noteStage.changes().length > 0;
  // Nothing landed, but the request asked for pages that a rejected or skipped change never made.
  const unfinished = [
    ...[...macros.drafts.keys()].map((r) => `The page ${r} was not built.`),
    ...waiting.map((r) => `Links to ${r} do not go anywhere yet.`),
    ...(carried?.deferred ?? []).map((route) => leftWaiting(attempt, route)),
    ...missing(attempt).map(notCreated)
  ];
  // A reply that says it changed the site when nothing changed (#2762) is sent back once to make the change, or
  // to say why none was made. Said again, it is never shown above "No changes made": the card says the edit was not made.
  // Sent back, a reply that says nothing more ("Done.") leaves the change it described unmade.
  // A small model can report success after only reading the section or page.
  // Keep checking on the retry even after the nudge supersedes the read.
  const localEditContext =
    !!attempt.toolCaps.sectionEdits &&
    (attempt.triedSiteWrite || attempt.deviceReplyRetried || attempt.claimNudged || !!latestSectionRead(items));
  const unapplied =
    !noted &&
    !unfinished.length &&
    (claimsEdit(attempt.finalText, localEditContext) || (attempt.claimNudged && /^(?:done\.?)?$/i.test(attempt.finalText)));
  // Make it my own (#3478) that built nothing is sent back once to build it, or to ask what the author meant.
  if (attempt.rebuild && !attempt.rebuildPin?.made && !attempt.rebuildNudged && roomToFix(attempt)) {
    attempt.rebuildNudged = true;
    attempt.finalText = '';
    msg.text = '';
    owner.emitText(run, msg);
    owner.setStatus(run, 'running');
    addActivity(attempt, 'Checking the design was built', 'completeness').status = 'done';
    items.push({ kind: 'user', text: REBUILD_NUDGE });
    return nextStep(attempt);
  }
  // A no-op assignment proves only what is stored, never that the model chose
  // the right button. Restrict the quoted path to a plain, current local route.
  const checked = attempt.checkedDeviceLink;
  const existingLink =
    unapplied &&
    checked &&
    !attempt.writeRefused &&
    !attempt.editRefused &&
    checked.revision === session.revision &&
    Object.hasOwn(session.state.pages, checked.target) &&
    session.state.pages[checked.target].route === checked.route &&
    checked.route.length <= 160 &&
    /^\/(?:[\p{L}\p{N}_-]+\/)*$/u.test(checked.route)
      ? `The link I checked already points to ${checked.route}.`
      : '';
  // A request whose change was refused has been told why already: it is not sent back. A read or a change that
  // found nothing to change leaves the model free to make it.
  if (unapplied && !attempt.claimNudged && !attempt.writeRefused && roomToFix(attempt)) {
    attempt.claimNudged = true;
    attempt.finalText = '';
    msg.text = '';
    owner.emitText(run, msg);
    owner.setStatus(run, 'running');
    addActivity(attempt, 'Checking the change was made', 'completeness').status = 'done';
    const linkCheck = existingLink
      ? ` ${existingLink} If that matches the request, confirm the existing link in the author's language. Do not claim it changed.`
      : '';
    const readOnlyReply =
      localEditContext && !attempt.triedSiteWrite
        ? 'If the author only asked for information, answer from the evidence without making changes.'
        : '';
    items.push({ kind: 'user', text: UNAPPLIED_EDIT_NUDGE + linkCheck + (readOnlyReply ? ' ' + readOnlyReply : '') });
    return nextStep(attempt);
  }
  const committed = await completeRun(attempt, noted ? `AI: ${turnName(attempt.finalText, withoutCode(userMsg.text))}` : 'AI (no changes)');
  const kept: { changes?: Array<{ label: string }>; canUndo?: boolean } =
    committed && noted ? { changes: noteChangeLabels(noteStage.changes()).map((label) => ({ label })), canUndo: true } : {};
  // Asked to stop and keep as its notes were being kept (#6943): they are, and what was to come after them is not done.
  if (kept.canUndo && run.keep.signal.aborted) {
    msg.text = '';
    return ended(
      finish(
        attempt,
        'partial',
        'This request was stopped before it finished. Its note changes are kept, and you can undo them in one step. Reply "continue" to carry on.',
        {
          usage: attempt.usage,
          ...kept,
          checks: [...attempt.inspections.checks(session.state), ...unfinished.map(stillToDo), stoppedEarly],
          incomplete: true,
          unfinished: unfinishedPages(attempt),
          pendingLinks: macros.pendingLinks
        }
      )
    );
  }
  msg.text = attempt.finalText;
  if (versionsQueued.size) versionsNotSaved(attempt, 'this request made no changes. Ask for it again to save the site as it is.');
  // An edition of the site as it is would not show the change the reply describes.
  const review = await captureReview(attempt, unfinished.length > 0 || unapplied);
  if (unfinished.length)
    await finish(
      attempt,
      kept.canUndo ? 'partial' : 'no-changes',
      `This request is not finished: ${kept.canUndo ? 'only its note changes were kept' : 'nothing was changed'}. ${unfinished.join(' ')}${carried?.deferred.length ? '' : ' Press Continue, or reply "continue", to try again.'}`,
      {
        usage: attempt.usage,
        ...kept,
        checks: [...attempt.inspections.checks(session.state), ...unfinished.map(stillToDo), ...review.checks],
        incomplete: true,
        unfinished: unfinishedPages(attempt),
        pendingLinks: macros.pendingLinks,
        ...needs(attempt, attempt.finalText, true)
      }
    );
  // An on-device model can claim success in any language. If a site edit failed, a later
  // read or an unchanged value cannot establish success. A real correction clears editRefused.
  else if (unapplied || (attempt.toolCaps.sectionEdits && attempt.editRefused && !noted)) {
    msg.text = existingLink ? `${existingLink} Nothing on the site changed.` : UNAPPLIED_EDIT;
    await finish(attempt, 'no-changes', msg.text, {
      usage: attempt.usage,
      checks: [
        ...attempt.inspections.checks(session.state),
        { status: 'issue', text: attempt.toolCaps.sectionEdits && attempt.editRefused ? DECLINED_DEVICE_EDIT_CHECK : UNAPPLIED_EDIT_CHECK },
        ...review.checks
      ],
      ...needs(attempt, attempt.finalText, true)
    });
  }
  // A request that only captured an edition changed nothing: stopped, it was stopped; not captured, it failed.
  else if (review.outcome === 'stopped' || review.outcome === 'failed')
    await finish(
      attempt,
      review.outcome === 'stopped' ? 'cancelled' : kept.canUndo ? 'partial' : 'failed',
      review.checks[0]?.text ?? 'The client review edition was not captured.',
      { usage: attempt.usage, ...kept, checks: attempt.inspections.checks(session.state) }
    );
  else
    await finish(
      attempt,
      kept.canUndo ? (attempt.editRefused ? 'partial' : 'completed') : 'no-changes',
      attempt.finalText || (kept.canUndo ? 'Done.' : 'No changes were needed.'),
      {
        usage: attempt.usage,
        ...kept,
        ...reviewFields(review, attempt.inspections.checks(session.state)),
        ...needs(attempt, attempt.finalText, !kept.canUndo),
        // An edit that asked how to do something (#5810) cites the Help its answer was given from, unless it was
        // stopped as it ended.
        ...(attempt.finalText && !attempt.signal.aborted ? { helpSources: attempt.helpSources } : {})
      }
    );

  return 'ended';
}
