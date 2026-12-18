import { callLabelsLeft, callLinksLeft, contactEntries, planReplace as planWith, type ContentMatch } from '@shared/find-content';
import { contentModeRefusal } from '@pipeline/content-mode';
import { guestBatchProblem, guestMatches } from '../../find-guest';
import { answers } from '../protocol';
import { callKey, reviewReplace } from './plan-replace';

export default answers(
  reviewReplace,
  function* ({ chosen, replacement, listed, listedWords, calls: wanted, labelsOff, sample, role, grant }, { state }) {
    const entriesOf = (ms: ContentMatch[]) => (sample && replacement === '' ? contactEntries(state, ms, sample) : []);
    const planReplace = (ms: ContentMatch[]) => {
      const entries = entriesOf(ms);
      const plan = planWith(state, ms, replacement, entries);
      // Content mode protects a section's list: the removal says so here, where its words alone could have changed.
      const held = entries.length && !plan.error ? contentModeRefusal(state, plan.operations) : null;
      return held ? { ...plan, operations: [], error: held.message } : plan;
    };
    let plan = planReplace(chosen);
    yield;
    // Worked out from the chosen words alone, so the list stays the same as its links are chosen.
    const calls = guestMatches(state, callLinksLeft(state, chosen, replacement, plan, new Set(listed)), role, grant);
    yield;
    // The labels of the chosen call links that would still show the old number (#6815): changed with them unless left out.
    let labels = guestMatches(state, callLabelsLeft(state, chosen, replacement, plan, listedWords), role, grant);
    const base = plan;
    const also = calls.filter((m) => !m.blocked && m.to !== undefined && wanted.includes(callKey(state, m)));
    let shown = labels.filter((m) => !m.blocked && m.to !== undefined && !labelsOff.includes(callKey(state, m)));
    if (also.length || shown.length) {
      yield;
      plan = planReplace([...chosen, ...also, ...shown]);
    }
    // A label the project refuses (a design's length limit, alone or with the others) is held with its reason, so it never
    // stops the rest: each is added to the batch in turn, and kept while the batch still goes through.
    if (plan.error && shown.length && !base.error) {
      const said = new Map<string, string>();
      const kept: typeof shown = [];
      for (const m of shown) {
        yield;
        const error = planReplace([...chosen, ...also, ...kept, m]).error;
        if (error) said.set(m.id, error);
        else kept.push(m);
      }
      shown = kept;
      yield;
      plan = planReplace([...chosen, ...also, ...shown]);
      labels = labels.map((m) => {
        const error = said.get(m.id);
        if (!error) return m;
        const { to: _to, ...held } = m;
        void _to;
        return { ...held, blocked: error };
      });
    }
    const entries = entriesOf(chosen).filter((e) => !e.keeps);
    const refused = new Set<string>();
    let remainderOk = false;
    // The plan reports one error for the batch, so each chosen link is tried alone to say which ones are refused.
    if (plan.error && replacement === '') {
      const whole = new Set(entries.flatMap((e) => e.matches));
      for (const m of chosen) {
        yield;
        // A link in a contact detail that goes whole goes with it.
        if (whole.has(m.id)) continue;
        if (m.kind === 'link' && planReplace([m]).error) refused.add(m.id);
      }
      // Leaving the refused links out is offered only when what is left would really go through.
      const rest = chosen.filter((m) => !refused.has(m.id));
      if (refused.size && rest.length) {
        yield;
        remainderOk = !planReplace(rest).error;
      }
    }
    return {
      plan,
      calls,
      labels,
      entries,
      refused: [...refused],
      remainderOk,
      guestRefusal: plan.error ? null : guestBatchProblem(state, plan, role, grant)
    };
  }
);
