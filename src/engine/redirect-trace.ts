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
    // Only a way that lands somewhere through redirects can be answered otherwise once drafts are left out.
    if (!trace || !trace.hops.length || trace.landing === undefined) return trace;
    published ??= publishedState(state);
    if (published === state) return trace;
    const built = traceRedirect(published, input);
    return built && (built.end.kind !== trace.end.kind || built.landing !== trace.landing) ? built : trace;
  };
}
