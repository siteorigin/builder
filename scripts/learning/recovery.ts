/** Count observable responses to tool errors in judged conversations. These counts never affect a verdict. */
import type { TrajectoryExample, TrajectoryTurn } from '@agent/learning-export';
import type { WireMessage } from '@agent/student-wire';

type Step = Pick<TrajectoryTurn, 'messageIndex' | 'lossWeight' | 'overrides'>;
type Track = { messages: WireMessage[]; turns: Step[] };

/** Only the results right after this call, as the next prompt saw them, can establish a recovery. */
function actions(t: Track, step: Step, ok: boolean, next?: Step) {
  const reply = t.messages[step.messageIndex];
  if (reply.role !== 'assistant' || !reply.tool_calls) return [];
  const ids = new Set<string>();
  for (let i = step.messageIndex + 1; i < (next?.messageIndex ?? t.messages.length); i++) {
    const m = next?.overrides.find((o) => o.index === i)?.message ?? t.messages[i];
    if (m.role !== 'tool') break;
    try {
      if (JSON.parse(m.content)?.ok === ok) ids.add(m.tool_call_id);
    } catch {
      // A shortened or plain-text result is insufficient evidence.
    }
  }
  return reply.tool_calls.filter((call) => ids.has(call.id)).map((call) => call.function);
}

/** after_tool_error can persist for the rest of the conversation. Count each immediate positive-weight response once. */
export function recoverySummary(tracks: readonly Track[]) {
  let runs = 0,
    responses = 0,
    sameTool = 0,
    repairCalls = 0;
  const byTool = new Map<string, number>();
  for (const t of tracks) {
    const before = responses;
    for (let i = 1; i < t.turns.length; i++) {
      const current = t.turns[i];
      const previous = t.turns[i - 1];
      if (!current.lossWeight || previous.lossWeight) continue;
      const failed = new Set(actions(t, previous, false, current).map((action) => action.name));
      if (!failed.size) continue;
      const succeeded = actions(t, current, true);
      if (!succeeded.length) continue;
      responses++;
      for (const name of failed) byTool.set(name, (byTool.get(name) ?? 0) + 1);
      const repeated = succeeded.filter((action) => failed.has(action.name));
      if (repeated.length) sameTool++;
      repairCalls += repeated.filter((action) => action.arguments.repair === true).length;
    }
    if (responses > before) runs++;
  }
  return { runs, responses, sameTool, repairCalls, otherTool: responses - sameTool, byFailedTool: Object.fromEntries(byTool) };
}

export type ReviewedSteps = {
  candidate: readonly Pick<TrajectoryTurn, 'lossWeight' | 'changedSite'>[];
  judged: readonly Pick<TrajectoryTurn, 'lossWeight' | 'changedSite'>[];
  task: readonly number[];
  evidence: readonly number[];
};

/** Account for all targets in kept runs. A mistake the exporter already excluded is counted
 * once, even if both reviewers also flagged it. This only reads the two completed exports. */
export function stepReviewSummary(runs: readonly ReviewedSteps[]) {
  const counts = {
    runsWithExclusions: 0,
    targets: 0,
    excluded: 0,
    alreadyExcluded: 0,
    taskOnly: 0,
    evidenceOnly: 0,
    both: 0,
    editTargets: 0,
    excludedEdits: 0
  };
  for (const { candidate, judged, task, evidence } of runs) {
    if (candidate.length !== judged.length) throw new Error('The candidate and judged steps do not line up.');
    const prior = counts.excluded;
    const first = new Set(task),
      second = new Set(evidence);
    for (const [i, step] of candidate.entries()) {
      const a = first.has(i + 1),
        b = second.has(i + 1);
      const masked = !step.lossWeight || a || b;
      if (masked !== (judged[i].lossWeight === 0)) throw new Error('The exported loss mask disagrees with the candidate and review steps.');
      if (!masked) {
        counts.targets++;
        if (step.changedSite) counts.editTargets++;
        continue;
      }
      counts.excluded++;
      if (step.changedSite) counts.excludedEdits++;
      if (!step.lossWeight) counts.alreadyExcluded++;
      else if (a && b) counts.both++;
      else if (a) counts.taskOnly++;
      else counts.evidenceOnly++;
    }
    if (counts.excluded > prior) counts.runsWithExclusions++;
  }
  return counts;
}

type AdvisedTrack = {
  messages: WireMessage[];
  turns: Array<Step & { requestIndex: number }>;
  meta: Pick<TrajectoryExample['meta'], 'source' | 'frontierAccess' | 'frontierStandIn' | 'frontierModel'>;
};
type AdvisoryCounts = { sent: number; delivered: number; questionTargets: number; answersInInput: number; paired: number };

/** A result shortened or replaced for this prompt is not evidence that the full answer was available. */
function fullAnswer(m: WireMessage | undefined, callId: string): boolean {
  if (m?.role !== 'tool' || m.tool_call_id !== callId) return false;
  try {
    const body = JSON.parse(m.content);
    return body?.ok === true && typeof body.answer === 'string' && !!body.answer.trim();
  } catch {
    return false;
  }
}

/**
 * Count both halves of the learning opportunity in judged data. An answer repeated across a long
 * conversation counts once. This says what was visible, never whether the advice was good.
 */
export function consultationSummary(tracks: readonly AdvisedTrack[]) {
  const byModel: Record<string, AdvisoryCounts> = {};
  let withAccess = 0;
  let withoutCall = 0;
  for (const { messages, turns, meta } of tracks) {
    if (turns.some((s) => messages[s.messageIndex]?.role !== 'assistant'))
      throw new Error('Every training turn must identify an assistant message.');
    if (!meta.frontierAccess) continue;
    withAccess++;
    const calls = meta.source.consultations ?? [];
    if (!calls.length) {
      withoutCall++;
      continue;
    }
    const model = meta.frontierModel?.model ?? meta.frontierStandIn?.model;
    if (!model) throw new Error('A recorded consultation needs a model.');
    const counts = (byModel[model] ??= { sent: 0, delivered: 0, questionTargets: 0, answersInInput: 0, paired: 0 });
    for (const { requestIndex, parentRequestIndex, toolCallId } of calls) {
      if (turns.some((s) => s.requestIndex === requestIndex)) throw new Error('A consultation cannot be an editor turn.');
      counts.sent++;
      const parent = turns.find((s) => s.requestIndex === parentRequestIndex);
      if (parent?.lossWeight) counts.questionTargets++;
      const at = messages.findIndex((m, i) => i > (parent?.messageIndex ?? -1) && fullAnswer(m, toolCallId));
      if (at === -1) continue;
      counts.delivered++;
      const visible = turns.some(
        (s) =>
          s.lossWeight && s.messageIndex > at && fullAnswer(s.overrides.find((o) => o.index === at)?.message ?? messages[at], toolCallId)
      );
      if (visible) counts.answersInInput++;
      if (visible && parent?.lossWeight) counts.paired++;
    }
  }
  return { withAccess, withoutCall, byModel };
}
