/**
 * Test an address (#4551), as the exported website answers it. traceRedirect follows the redirects as the website is
 * worked out from (drafts included, so a way ending at one can say so); the website is then built from its published
 * state, worked out once more, where a collection's archive page can take back an address a redirect held only beside a
 * draft. Where that reading lands somewhere else, it is the answer.
 */
import type { ProjectState } from '@shared/types';
import { traceRedirect, type RedirectTrace } from '@shared/redirects';
import { publishedState } from './published-state';

/** A tracer for one project state: its published state is worked out once, the first time an address needs it. */
export function createRedirectTracer(state: ProjectState): (input: string) => RedirectTrace | null {
  let published: ProjectState | undefined;
  return (input) => {
    const trace = traceRedirect(state, input);
    // Only an address a redirect starts at can be answered otherwise once drafts are left out, and never one ending at a
    // draft, which the published state has no word for.
    if (!trace || !trace.hops.length || ((trace.end.kind === 'page' || trace.end.kind === 'entry') && trace.end.draft)) return trace;
    published ??= publishedState(state);
    if (published === state) return trace;
    // The published state keeps only the redirects that arrive, so one that leads nowhere is gone from it: its reading is
    // the answer only where it lands visitors somewhere the first one does not.
    const built = traceRedirect(published, input);
    const lands =
      built &&
      (built.landing !== undefined || (!built.hops.length && ['page', 'entry', 'archive', 'feed', 'file'].includes(built.end.kind)));
    return built && lands && (built.end.kind !== trace.end.kind || built.landing !== trace.landing) ? built : trace;
  };
}
