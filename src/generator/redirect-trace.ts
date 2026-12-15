/**
 * Test an address (#4551), as the exported website answers it. traceRedirect follows the redirects as the website is
 * worked out from (drafts included, so a way ending at one can say so); the website is then built from its published
 * state, worked out once more, where a collection's archive page can take back an address a redirect held only beside a
 * draft. Where that reading lands somewhere else, it is the answer. An address nothing of the site's own answers can
 * still be a file the generator writes for the website (the sitemap, robots.txt, a collection's feed, llms.txt), known
 * from the same published state (#5727).
 */
import type { ProjectState } from '@shared/types';
import { createTracer, splitRedirectTarget, type RedirectTrace } from '@shared/redirects';
import { publishedState } from '@engine/published-state';
import { buildFollowsRedirect, createSectionCheck, visitorSectionId, type RedirectSection } from './redirect-sections';
import { websiteFileAt } from './website-files';
import { holdingState } from './holding';
import { holdingMode } from '@shared/site-visibility';

/** The generated files a site in Maintenance always serves beside its holding page (main/maintenance.ts holdingPageFiles). */
const MAINTENANCE_FILES = ['/robots.txt', '/favicon.ico'];

/**
 * An address followed as the website answers it, with the section visitors are sent to: whether the page they land on
 * has it, so landing on the page is not taken for landing on the section. It is the one the redirects on the way name
 * (#5729), with which of them names it (`by`) and whether the website's build stops on it when it is missing
 * (`stops`); or, where none does, the visitor's own (#6470), with no `by`, which no build follows.
 */
export type CheckedTrace = RedirectTrace & { section?: RedirectSection & { by?: string; stops: boolean } };

/**
 * A tracer for one project state: what it follows addresses with, its published state among it, is worked out once, the
 * first time an address needs it, so thousands can be asked of one.
 */
export function createRedirectTracer(state: ProjectState): (input: string) => CheckedTrace | null {
  const traceState = createTracer(state);
  let published: ProjectState | undefined;
  let tracePublished: ReturnType<typeof createTracer> | undefined;
  let held: ProjectState | undefined;
  const checks = new Map<ProjectState, ReturnType<typeof createSectionCheck>>();
  const withSection = (from: ProjectState, trace: RedirectTrace | null): CheckedTrace | null => {
    if (!trace || (trace.end.kind !== 'page' && trace.end.kind !== 'entry' && trace.end.kind !== 'archive')) return trace;
    // Visitors get no page at a draft, with a redirect to it or without.
    if ((trace.end.kind === 'page' || trace.end.kind === 'entry') && trace.end.draft) return trace;
    // The section the last redirect naming one names: the one the website's redirect page links to. A visitor's own
    // goes along only where none does, and no build follows it.
    const by = trace.hops.findLast((h) => splitRedirectTarget(h.to).hash.length > 1);
    let check = checks.get(from);
    if (!check) checks.set(from, (check = createSectionCheck(from)));
    const place = { to: trace.end.to, page: trace.end.kind === 'page' ? trace.end.page : undefined };
    if (!by) {
      const own = check(place, trace.hash, visitorSectionId);
      return own ? { ...trace, section: { ...own, stops: false } } : trace;
    }
    const section = check(place, splitRedirectTarget(by.to).hash);
    // The website's page at the address asked for links straight to the end: the build follows it there, if any.
    return section ? { ...trace, section: { ...section, by: by.from, stops: buildFollowsRedirect(from, trace.hops[0].from) } } : trace;
  };
  return (input) => {
    const trace = traceState(input);
    if (trace?.end.kind === 'none') {
      published ??= publishedState(state);
      // A file whose ending is too long to read as a file's (manifest.webmanifest) is looked up as a folder's address;
      // asked for as the file, with no final "/", it is the file's.
      const file = trace.path.length > 1 ? trace.path.replace(/\/$/, '') : trace.path;
      const typed = input.trim().replace(/[?#][\s\S]*$/, '');
      const asked = file !== trace.path && typed.endsWith(file.slice(file.lastIndexOf('/') + 1)) ? file : trace.path;
      // Held (Coming soon or Maintenance), the website writes the files of its holding page alone (generator/holding.ts),
      // and in Maintenance its server answers every address but robots.txt, favicon.ico and what the holding page loads
      // with the holding page (main/maintenance.ts): only those two are certain.
      const found =
        holdingMode(state.site) === 'maintenance' && !MAINTENANCE_FILES.includes(asked)
          ? null
          : websiteFileAt((held ??= holdingState(published)), asked);
      return found
        ? {
            ...trace,
            path: asked,
            end:
              found.kind === 'feed'
                ? { kind: 'feed', to: asked, title: found.title }
                : { kind: 'file', to: asked, title: found.title, generated: true }
          }
        : trace;
    }
    // Only an address a redirect starts at can be answered otherwise once drafts are left out: one leading to a draft
    // gives its address back to a collection's archive page there (#6014).
    if (!trace || !trace.hops.length) return withSection(state, trace);
    published ??= publishedState(state);
    if (published === state) return withSection(state, trace);
    // The published state keeps only the redirects that arrive, so one that leads nowhere is gone from it: its reading is
    // the answer only where it lands visitors somewhere the first one does not.
    const built = (tracePublished ??= createTracer(published))(input);
    const lands =
      built &&
      (built.landing !== undefined || (!built.hops.length && ['page', 'entry', 'archive', 'feed', 'file'].includes(built.end.kind)));
    return built && lands && (built.end.kind !== trace.end.kind || built.landing !== trace.landing)
      ? withSection(published, built)
      : withSection(state, trace);
  };
}
