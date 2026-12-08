import { planReplace } from '@shared/find-content';
import { guestBatchProblem } from '../../find-guest';
import { answers } from '../protocol';
import { reviewReplace } from './plan-replace';

export default answers(reviewReplace, function* ({ chosen, replacement, role, grant }, { state }) {
  const plan = planReplace(state, chosen, replacement);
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
  return { plan, refused: [...refused], remainderOk, guestRefusal: plan.error ? null : guestBatchProblem(state, plan, role, grant) };
});
