import { callLabelsLeft, callLinksLeft, planReplace } from '@shared/find-content';
import { guestBatchProblem, guestMatches } from '../../find-guest';
import { answers } from '../protocol';
import { callKey, reviewReplace } from './plan-replace';

export default answers(
  reviewReplace,
  function* ({ chosen, replacement, listed, listedWords, calls: wanted, labelsOff, role, grant }, { state }) {
    let plan = planReplace(state, chosen, replacement);
    yield;
    // Worked out from the chosen words alone, so the list stays the same as its links are chosen.
    const calls = guestMatches(state, callLinksLeft(state, chosen, replacement, plan, new Set(listed)), role, grant);
    yield;
    // The labels of the chosen call links that would still show the old number (#6815): changed with them unless left out.
    const labels = guestMatches(state, callLabelsLeft(state, chosen, replacement, plan, listedWords), role, grant);
    const also = [
      ...calls.filter((m) => !m.blocked && m.to !== undefined && wanted.includes(callKey(state, m))),
      ...labels.filter((m) => !m.blocked && m.to !== undefined && !labelsOff.includes(callKey(state, m)))
    ];
    if (also.length) {
      yield;
      plan = planReplace(state, [...chosen, ...also], replacement);
    }
    const refused = new Set<string>();
    let remainderOk = false;
    // The plan reports one error for the batch, so each chosen link is tried alone to say which ones are refused.
    if (plan.error && replacement === '') {
      for (const m of chosen) {
        yield;
        if (m.kind === 'link' && planReplace(state, [m], '').error) refused.add(m.id);
      }
      // Leaving the refused links out is offered only when what is left would really go through.
      const rest = chosen.filter((m) => !refused.has(m.id));
      if (refused.size && rest.length) {
        yield;
        remainderOk = !planReplace(state, rest, '').error;
      }
    }
    return {
      plan,
      calls,
      labels,
      refused: [...refused],
      remainderOk,
      guestRefusal: plan.error ? null : guestBatchProblem(state, plan, role, grant)
    };
  }
);
