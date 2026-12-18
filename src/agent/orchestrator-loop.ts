/** An attempt at a request, from its opening to its result: the run loop, one request to the model a step. */
import { answerQuestion, judgeEdit } from './orchestrator-answers';
import type { RunAttempt } from './orchestrator-attempt';
import { runCalls } from './orchestrator-calls';
import { hearSteers, readSteerBranches } from './orchestrator-context';
import { type Round, ended, leave, nextStep, revertAndFinish, stopAsAsked } from './orchestrator-ending';
import { routeFirstStep } from './orchestrator-groups';
import { openAttempt } from './orchestrator-opening';
import { type ModelReply, type StepReply, judgeFailure, streamStep, takeReply } from './orchestrator-stream';
import { type SentStep, addressStep, endIfTooLong, fitStep, shortenStep } from './orchestrator-window';

/**
 * One attempt at the request, on the run's model or the tier `ctl` names. An attempt that hands the request on sets
 * `ctl.handedOff`, its changes undone, and ends with no result: the next attempt gives the turn its result.
 */
export async function runAttempt(attempt: RunAttempt): Promise<void> {
  if (await openAttempt(attempt)) await runSteps(attempt);
}

/**
 * The run loop: one request to the model a step, until something gives the turn its result. Each step enters the next
 * one itself (nextStep), so the loop's own wait is never between a step's last word and the next step's first.
 */
async function runSteps(attempt: RunAttempt): Promise<void> {
  try {
    let at = nextStep(attempt);
    while (at === 'again') at = await runStep(attempt);
    await at;
  } catch (thrown) {
    let e = thrown as Error;
    // A step that Stop and keep (#6943) cut short: what the run had finished is checked and kept, as at any other point.
    if (e.message === 'Canceled' && attempt.keepAsked && !attempt.endingAsAsked) {
      try {
        return await stopAsAsked(attempt);
      } catch (again) {
        e = again as Error;
      }
    }
    const cancelled = attempt.signal.aborted || e.message === 'Canceled';
    if (cancelled) await revertAndFinish(attempt, 'cancelled', 'Stopped.');
    else await revertAndFinish(attempt, 'failed', `Something went wrong: ${e.message}`, e.message);
  }
}

/** One step: hear the author, fit the request to the window, send it, and act on the reply. */
async function runStep(attempt: RunAttempt): Promise<Round> {
  const { signal, deps } = attempt;
  await readSteerBranches(attempt);
  // Stopped, or the project closed, while they were read: nothing more is sent.
  if (signal.aborted) throw new Error('Canceled');
  if (attempt.keepAsked) return ended(stopAsAsked(attempt));
  hearSteers(attempt);

  const fitted = fitStep(attempt);
  if (!fitted) return nextStep(attempt);
  if (attempt.turns === 1 && !attempt.routerAsked) {
    attempt.routerAsked = true;
    // The pre-turn tool router (#5501), once, on the first request as it would go out: what it reads is what the
    // model would be sent. One that already fills the window is not given more tools up front. The step is then
    // asked again, with what it opened and the author's messages sent meanwhile, and nothing goes after a Stop.
    if (fitted.routable && !fitted.budget.overflow && deps.routeToolGroups) {
      const asked = await routeFirstStep(attempt, attempt.current, fitted.tools);
      if (signal.aborted) throw new Error('Canceled');
      if (asked) {
        // The step is weighed for compaction again, with what the author sent meanwhile.
        attempt.compactRetry = { setting: fitted.setting };
        attempt.turns--;
        return nextStep(attempt);
      }
    }
  }

  if (!shortenStep(attempt, fitted)) return nextStep(attempt);
  const step = addressStep(attempt, fitted);
  const tooLong = endIfTooLong(attempt, step);
  if (tooLong) return ended(tooLong);
  return streamStep(attempt, step, (reply) => followReply(attempt, step, reply));
}

/** What follows a step's reply, started at once: the step again with less, the attempt's end, its calls or its answer. */
function followReply(attempt: RunAttempt, step: SentStep, { done, failed }: StepReply): Round | Promise<Round> {
  if (failed) return leave(attempt, judgeFailure(attempt, step, failed));
  if (!done) throw new Error('Canceled');
  const taken = takeReply(attempt, done);
  if (taken) return leave(attempt, taken);
  return done.toolCalls.length ? runCalls(attempt, step, done) : concludeReply(attempt, done);
}

/** A reply with no tool calls says the model is done: a question's is its answer, an edit's is judged. */
async function concludeReply(attempt: RunAttempt, done: ModelReply): Promise<Round> {
  const { run, signal, ask } = attempt;
  // What the author sent while this reply was written is heard before the run may end (#4540); with nothing
  // sent, the run takes no more from this tick on, so nothing is taken that no step would hear.
  await readSteerBranches(attempt);
  if (signal.aborted) throw new Error('Canceled');
  if (hearSteers(attempt)) return nextStep(attempt);
  run.steerable = false;
  attempt.finalText = done.text.trim();
  return ask ? leave(attempt, answerQuestion(attempt)) : judgeEdit(attempt);
}
