/** One step's request to the model, its reply as it streams, and what follows a refusal or a failure. */
import type { EscalationReason } from '@shared/ai-routing';
import { isLocalStudent } from '@shared/ai-students';
import { turnModelText } from '@shared/turn-model';
import { attachedFileChars } from './attached-files';
import { PICTURE_REFUSED, collapseOldestPart, dropPictures } from './budget';
import { type CallContext, recordedStream } from './learning';
import { teacherRefusal } from './teacher';
import { offeredGroups } from './tool-groups';
import { roomToFix } from './orchestrator-checks';
import type { AdapterNote, CanonicalModelRequest, ModelEvent } from './types';
import type { RunAttempt } from './orchestrator-attempt';
import { diagnostics, heardSteers, requestMessage } from './orchestrator-context';
import { type Leave, type Round, failForContext, revertAndFinish, stopAsAsked, stopAtLimit } from './orchestrator-ending';
import { dropRouted, runTools } from './orchestrator-groups';
import { addActivity, changedHere, readRevision, readState } from './orchestrator-project';
import { UNCHANGED, hasPrivateContext } from './orchestrator-prompts';
import { LIMITS, type ProviderRetryCode, RETRY_WAIT_CAP_MS, addUsage, providerRecovered, sleep } from './orchestrator-shared';
import type { ChatActivity } from '@shared/api';
import { type SentStep, foldForRefusal, narrowTools, restoreHistory } from './orchestrator-window';

/** Why a request's model over the network was not asked (#5178). */
const OFFLINE_RUN = 'This computer is offline, so the AI could not be reached. Send the request again once you are back online.';
/** Model errors that say the tier could not take the request (after its retries), not that the request is wrong. */
const UNAVAILABLE = new Set<string>(['network', 'overloaded', 'rate_limit', 'unreachable', 'quota_exhausted']);
/** Provider failures the request did not cause and no setting fixes (#3974): the same request is offered again. */
const RESEND = new Set<string>(['network', 'overloaded', 'rate_limit', 'unreachable']);

/** A step's reply from the model. */
export type ModelReply = Extract<ModelEvent, { type: 'done' }>;
/** A step the provider refused or failed. */
type ModelFailure = Extract<ModelEvent, { type: 'error' }>;
/** What a step came to: the model's reply, or why it has none. */
export interface StepReply {
  done: ModelReply | null;
  failed: ModelFailure | null;
}

/**
 * Send the step, read the model's reply, and go on to what `follow` makes of it. The attempt ends instead when its tier
 * was withdrawn or the time limit passed. The frontier check, the request and what follows its reply are one function, so
 * nothing the author does comes between them: `follow` is called in the tick that read the reply's end.
 */
export async function streamStep(
  attempt: RunAttempt,
  step: SentStep,
  follow: (reply: StepReply) => Round | Promise<Round>
): Promise<Round> {
  const { budget, stableTools, stableSystem, tools, sentTools, sentSystem, taught } = step;
  const { run, msg, ctl, signal, work, ad, label, teacher, limitMs, timeLimit, items, owner, deps } = attempt;
  // The frontier is asked once more as its first request goes out (#3866), whether routing chose it or handed the
  // request to it: one turned off, given another model or left without a key since is never sent the request.
  if (!attempt.frontierCleared && ctl.target?.tier === 'frontier') {
    if (!(await owner.offeredNow(ctl.target))) {
      // Withdrawn because the computer went offline (#5178): said so, and offered again as it was once back online.
      if (deps.offline?.()) await revertAndFinish(attempt, 'failed', `${OFFLINE_RUN} ${UNCHANGED}`, 'offline', 'resend');
      else
        await revertAndFinish(
          attempt,
          'failed',
          `Automatic routing no longer offers ${turnModelText({ provider: ad.provider, label })}, so the request was not sent to it. ${UNCHANGED}`,
          'tier withdrawn'
        );
      return 'ended';
    }
    // A Stop pressed while Settings were read is not missed: nothing is sent after it.
    if (signal.aborted) throw new Error('Canceled');
    attempt.frontierCleared = true;
  }
  // Nor is a Stop and keep (#6943) pressed since the step began: the model is asked nothing more.
  if (attempt.keepAsked) {
    await stopAsAsked(attempt);
    return 'ended';
  }
  // Stream one model turn with bounded retries for temporary provider errors. The time limit also ends a
  // reply in progress, so a server that keeps streaming cannot outlast it; Stop still means Stop.
  let done: Extract<ModelEvent, { type: 'done' }> | null = null;
  let failed: Extract<ModelEvent, { type: 'error' }> | null = null;
  /** Measured once the turn is prepared, and before a retry, in case a busy loop held the timer back. */
  const remaining = () => limitMs - (attempt.activeMs + Date.now() - attempt.lastResume);
  if (remaining() <= 0) {
    await stopAtLimit(attempt, timeLimit, 'time limit');
    return 'ended';
  }
  let expired = false;
  const turn = new AbortController();
  const forwardStop = () => turn.abort();
  work.addEventListener('abort', forwardStop, { once: true });
  const deadline = setTimeout(() => {
    expired = true;
    turn.abort();
  }, remaining());
  // A provider retry still waiting to hear whether asking again worked (#6941): the model's first answer says it did.
  let retrying: { step: ChatActivity; code: ProviderRetryCode; message: string } | null = null;
  try {
    for (let tries = 0; ; tries++) {
      let turnText = '';
      let err: Extract<ModelEvent, { type: 'error' }> | null = null;
      // Reasoning models spend part of the output budget thinking, so the adapter's full budget is used.
      const request: CanonicalModelRequest = {
        model: ad.model,
        system: sentSystem,
        stableSystem: taught?.system.stable ?? stableSystem,
        items,
        tools: sentTools,
        stableTools,
        maxOutputTokens: budget.maxOutputTokens
      };
      // Offline (#5178), a model over the network is never asked, nor asked again: the turn fails as a lost
      // connection does, its work undone as for any failure, for the author to try again once back online.
      if (run.remote && deps.offline?.()) {
        failed = { type: 'error', code: 'network', message: OFFLINE_RUN };
        break;
      }
      attempt.turnRequest = ++attempt.requests;
      const learnCall: CallContext = {
        call: 'turn',
        provider: ad.provider,
        requestIndex: attempt.turnRequest,
        step: attempt.turns,
        attempt: tries
      };
      // A teacher's request its target could not take is refused as the target's adapter refuses it.
      const refused = teacher ? teacherRefusal(teacher, request) : null;
      if (!refused) attempt.sentOrder = tools.map((t) => t.name);
      const send = (note?: (n: AdapterNote) => void): AsyncIterable<ModelEvent> =>
        refused
          ? (async function* () {
              yield refused;
            })()
          : // An edit's request says so to the adapter alone (#5810): the recorded request stays as it was.
            ad.adapter.streamTurn(attempt.constrainedJson && !attempt.ask ? { ...request, edits: true } : request, turn.signal, note);
      for await (const ev of run.learn ? recordedStream(run.learn, learnCall, request, send, taught?.note) : send()) {
        // Anything but an error is the model answering, so it has this turn's request.
        if (ev.type !== 'error') {
          run.reached = true;
          heardSteers(attempt);
        }
        if (signal.aborted) throw new Error('Canceled');
        if (expired || attempt.keepAsked) break;
        if (ev.type === 'text') {
          // Within an attempt, the text before this piece is the one last sent (the same string), so the piece
          // goes as it is; the attempt's first piece is checked against what was sent.
          const follows = turnText !== '' && run.sentText?.id === msg.id && run.sentText.text === msg.text;
          turnText += ev.delta;
          msg.text = attempt.finalText + turnText;
          owner.emitText(run, msg, follows ? ev.delta : undefined);
        } else if (ev.type === 'done') done = ev;
        else if (ev.type === 'error') err = ev;
      }
      if (signal.aborted) throw new Error('Canceled');
      // A reply that finished in time is used; one cut off by the limit is not.
      if (done) {
        // The provider answered in full, so the retry worked: its step says so, not the error it was retrying (#6941).
        if (retrying) {
          retrying.step.label = providerRecovered(retrying.code);
          retrying.step.status = 'done';
          retrying = null;
          owner.emitMessage(run, msg);
        }
        break;
      }
      if (expired || attempt.keepAsked) break;
      if (!err || err.code === 'cancelled') throw new Error('Canceled');
      // The free SiteOrigin tier's wait is the service's own (#3865): asking again sooner only meets another refusal,
      // so it is waited out in full when the run has the time, and the run ends when it hasn't.
      const asked = ad.provider === 'siteorigin' ? err.retryAfterMs : undefined;
      const fits = asked === undefined || asked <= RETRY_WAIT_CAP_MS || asked < remaining();
      const hostLimited = teacher && err.code === 'rate_limit';
      // One retry for a teacher timeout. A stalled request can consume minutes and still be billed.
      const retries = teacher && err.stalled ? 1 : LIMITS.providerRetries;
      if (!hostLimited && ['rate_limit', 'overloaded', 'network'].includes(err.code) && tries < retries && fits) {
        const wait = asked ?? Math.min(err.retryAfterMs ?? 1000 * 3 ** tries, RETRY_WAIT_CAP_MS);
        const label =
          wait > RETRY_WAIT_CAP_MS ? `${err.message} Retrying in ${Math.ceil(wait / 1000)} seconds…` : `${err.message} Retrying…`;
        // One step for every retry until the provider answers: it is in progress while the run waits and asks again.
        if (retrying) {
          retrying.step.label = label;
          owner.emitMessage(run, msg);
        }
        const a: ChatActivity = retrying?.step ?? addActivity(attempt, label, 'provider');
        retrying = { step: a, code: err.code as ProviderRetryCode, message: err.message };
        await sleep(wait, turn.signal);
        if (signal.aborted) throw new Error('Canceled');
        if (attempt.keepAsked) {
          a.status = 'done';
          break;
        }
        if (expired || remaining() <= 0) {
          expired = true;
          break;
        }
        continue;
      }
      failed = err;
      break;
    }
  } finally {
    clearTimeout(deadline);
    work.removeEventListener('abort', forwardStop);
    // A retry the provider never answered did not work, whatever the run keeps or however it ends: its step says what
    // went wrong, no longer that it is retrying.
    if (retrying) {
      retrying.step.status = 'error';
      retrying.step.label = retrying.message;
      owner.emitMessage(run, msg);
    }
  }
  // Asked to stop and keep what is finished (#6943): a reply cut short, or one that asks for more, is let go. One that
  // was the model's last word, whole, is judged as ever: the request may be finished.
  if (attempt.keepAsked && (!done || done.toolCalls.length || done.stopReason === 'max_tokens' || done.stopReason === 'refusal')) {
    if (done) attempt.usage = addUsage(attempt.usage, done.usage);
    await stopAsAsked(attempt);
    return 'ended';
  }
  if (expired && !done) {
    // Valid work so far is kept, as at any other limit.
    msg.text = attempt.finalText;
    await stopAtLimit(attempt, timeLimit, 'time limit');
    return 'ended';
  }
  return follow({ done, failed });
}

/** What follows a request the provider refused or failed: the same step asked again with less, or the attempt's end. */
export function judgeFailure(attempt: RunAttempt, step: SentStep, failed: ModelFailure): Leave {
  const { firstFit, sentSystem, sentTools } = step;
  const { run, msg, ad, capabilities, requestFiles, requestBranches, items, requestItem, owner } = attempt;
  // The provider's count is the real one: a request it finds too long keeps the valid work so far.
  const tooLong =
    failed.code === 'invalid_request' &&
    (!!failed.context || /context.{0,20}(length|window|limit)|too long|too many tokens|maximum context/i.test(failed.message));
  // A request with a website's picture (#3273) the provider would not take, for whatever reason it gives about
  // the image (its size, its type, its data, a model that takes none): asked again without it, as below.
  const pictureRefused =
    !tooLong &&
    (failed.code === 'invalid_request' || failed.code === 'unknown') &&
    /(?<![a-z])(?:images?|vision)(?![a-z])/i.test(failed.message) &&
    items.some((i) => i.kind === 'tool_result' && !!i.image);
  // The same step is asked again without the brief, before anything else gives way, as when the app's own
  // estimate finds it too long. It does not count against the step limit, and nothing it showed is kept.
  // The groups the router opened before the first request go before anything else (#5501).
  if (tooLong && attempt.turns === 1 && dropRouted(attempt, 'context limit')) {
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  // The first request goes again without the project's diagnostics, before the brief or any tool.
  if (tooLong && firstFit && attempt.diagnosticsRoom > 0 && diagnostics(attempt)) {
    attempt.diagnosticsRoom = 0;
    requestItem.text = requestMessage(attempt);
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  if (tooLong && attempt.briefShown && hasPrivateContext(readState(attempt))) {
    attempt.briefShown = false;
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  // Then a website's picture (#3273), whose result keeps the design it measured, and the same step asked again:
  // nothing is lost, whatever the run has changed.
  if ((tooLong || pictureRefused) && dropPictures(items, pictureRefused ? PICTURE_REFUSED : undefined)) {
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  // Then the conversations the request names, told in short (#5174), and the same step asked again: only the
  // request's context changes, so nothing is lost, whatever the run has changed.
  if (tooLong && attempt.branchDetail === 'full' && requestBranches.length) {
    attempt.branchDetail = 'compact';
    requestItem.text = requestMessage(attempt);
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  if (tooLong && changedHere(attempt)) {
    return stopAtLimit(attempt, "the model's context limit", 'context limit');
  }
  // The first request's attached files show less of their text (a quarter, then none), the rest one
  // read_attached_file away, and the same step is asked again (#1925).
  if (tooLong && firstFit && requestFiles.length && attempt.fileChars > 0) {
    const quarter = Math.floor(attachedFileChars(capabilities.contextWindowTokens) / 4);
    attempt.fileChars = attempt.fileChars > quarter ? quarter : 0;
    requestItem.text = requestMessage(attempt);
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  // Then the earlier conversation, summarised further and the same step asked again, as long as each refusal
  // leaves it smaller. Nothing has changed yet, so a refusal after that still loses no work.
  if (tooLong && foldForRefusal(attempt, sentSystem, sentTools, failed.context)) {
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  // Then an older part of a post, page or file, one per refusal, which the model can read again (#1925).
  if (tooLong && collapseOldestPart(items, readRevision(attempt), !!ad.onDevice || isLocalStudent(attempt.teacher))) {
    attempt.turns--;
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  // The first request of a run, refused by the server's own count: the small tools may still fit. The same
  // turn is asked again, so it does not count against the step limit, and nothing it showed is kept.
  if (tooLong && failed.context && attempt.turns === 1 && narrowTools(attempt)) {
    // The small tools may hold what the general ones could not: they start from the earlier conversation as
    // it was before the refusals, summarised again only as far as they need.
    if (attempt.beforeRefusals) restoreHistory(attempt, attempt.beforeRefusals);
    attempt.turns--;
    attempt.current = runTools(attempt);
    // The refused request's order holds nothing a server kept: the small tools start their own.
    attempt.sentOrder = [];
    requestItem.text = requestMessage(attempt);
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    return 'again';
  }
  if (tooLong && failed.context) {
    return failForContext(attempt, sentSystem, sentTools, failed.message, failed.context);
  }
  // Native parsing is atomic. No part of an invalid batch reached a tool. Give
  // the local editor one fresh turn with its actual menu. Never echo the failed
  // response, guess its arguments, open a group or retry a refused write here.
  if (
    ad.onDevice &&
    !attempt.teacher &&
    !tooLong &&
    failed.code === 'invalid_request' &&
    failed.malformed &&
    !attempt.deviceReplyRetried &&
    !attempt.declinedLocalChange &&
    !attempt.writeRefused &&
    sentTools.length &&
    roomToFix(attempt)
  ) {
    attempt.deviceReplyRetried = true;
    const groups = offeredGroups(sentTools.find((t) => t.name === 'request_tools'));
    // A new instruction ends the read grant. Only a fresh read can make these
    // section tools available again, even though the revision did not change.
    const names = sentTools.map((t) => t.name).filter((name) => !['edit_section', 'add_section', 'move_section'].includes(name));
    const advice = [
      'The last tool call was invalid. Nothing from that response ran.',
      'Use one listed tool with its exact arguments, or explain the limitation.',
      'Available now: ' + names.join(', ') + '.'
    ];
    if (names.length < sentTools.length) advice.push('Read the page again with read_page before using section tools.');
    if (groups.length) advice.push('Use request_tools to open a listed group before calling its tools.');
    if (!attempt.ask && groups.includes('page_options')) advice.push('For draft or page settings, open page_options first.');
    if (!attempt.ask && groups.includes('page_manage')) advice.push('For page removal, open page_manage first.');
    msg.text = attempt.finalText;
    owner.emitText(run, msg);
    items.push({ kind: 'user', text: advice.join(' ') });
    return 'again';
  }
  // A rejected key, or a server or model that is not usable as set up, is fixed in AI settings; an account with
  // no credit, on the provider's billing page.
  // The free SiteOrigin tier has no key: a refused session is tested in Settings, and a used-up allowance waits
  // for its reset or another provider, neither on a billing page (#3865).
  const free = ad.provider === 'siteorigin';
  // A request the provider could not take (offline, overloaded, rate limiting) was fine: it is offered again as it
  // was once the provider is back (#3974).
  const repair =
    failed.billing && !free
      ? 'billing'
      : failed.code === 'auth'
        ? free
          ? 'settings'
          : 'key'
        : failed.setup || failed.code === 'quota_exhausted'
          ? 'settings'
          : RESEND.has(failed.code)
            ? 'resend'
            : undefined;
  const said =
    failed.code === 'auth' && !free
      ? 'The AI provider rejected the API key. Update it in Settings.'
      : `The AI request failed: ${failed.message}`;
  // A lower tier that stopped answering, answered with nothing usable, could not fit the request, or whose service
  // could not take it, hands it on (#3866).
  const escalate: EscalationReason | undefined = failed.stalled
    ? 'stalled'
    : failed.malformed
      ? 'malformed'
      : tooLong
        ? 'context'
        : UNAVAILABLE.has(failed.code)
          ? 'unavailable'
          : undefined;
  return revertAndFinish(attempt, 'failed', said, failed.message, repair, [], escalate);
}

/** Add the reply to the history; a cut-off or declined one goes round again or ends the attempt. */
export function takeReply(attempt: RunAttempt, done: ModelReply): Leave | null {
  const { msg, ask, items } = attempt;
  attempt.usage = addUsage(attempt.usage, done.usage);
  // A truncated stream disqualifies the entire recording, even after a successful retry.
  // Preserve the usage and stop billing a guided batch for an unrecoverable attempt.
  const guidedBatch = attempt.teacher === 'siteorigin' && attempt.run.teacherRunbook;
  if (done.stopReason === 'max_tokens' && (guidedBatch || !done.toolCalls.length)) {
    // A cut-off turn is dropped from the history (an empty assistant message is invalid for some
    // providers) and the model is asked to redo it in smaller steps.
    if (guidedBatch || ++attempt.truncations > LIMITS.truncationRetries) {
      return revertAndFinish(
        attempt,
        'failed',
        guidedBatch
          ? 'The teacher response was cut off before it finished.'
          : 'The model response was cut off before it finished, even in smaller steps.',
        'truncated',
        undefined,
        [],
        'stalled'
      );
    }
    msg.text = attempt.finalText;
    if (attempt.ad.onDevice && !attempt.teacher && !ask) {
      const text = attempt.mutated
        ? 'Only the unfinished reply was cut off. Successful edits are already applied. Do not repeat them. If the work is complete, answer in one short sentence now. Otherwise do just the next missing step.'
        : 'The last reply was cut off before any edits were applied. Do just the next step. Keep your answer short.';
      items.push({ kind: 'user', text });
      if (attempt.assignment) attempt.assignment.recovery = items.at(-1);
      return 'again';
    }
    items.push({
      kind: 'user',
      text: ask
        ? 'Your last response reached the output limit before it finished. Answer again, more briefly.'
        : 'Your last response reached the output limit before it finished, so nothing in it was applied. Redo it in smaller steps: at most about 10 operations per apply_operations call (for example one page or one section at a time).'
    });
    return 'again';
  }
  // A paid teacher can repeatedly exhaust its entire reply budget, alternating with short reads.
  // Bound retries across that attempt. Other chats reset the counter after a complete response.
  if (!attempt.teacher) attempt.truncations = 0;
  // Once the model has answered what the author added, an answer kept from before it no longer fits what they
  // asked for, as after an answered question.
  if (attempt.steeredSince) {
    attempt.steeredSince = false;
    attempt.unlinked = '';
  }
  items.push({ kind: 'assistant', text: done.text, toolCalls: done.toolCalls, providerData: done.providerData });
  if (done.stopReason === 'refusal') {
    return revertAndFinish(attempt, 'failed', 'The model declined this request.', 'refusal');
  }

  return null;
}
