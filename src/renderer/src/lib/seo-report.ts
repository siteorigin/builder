/**
 * Everything the editor shows of the site's search and AI readiness, worked out together from one saved state (#4300):
 * the SEO audit as Project health has it (seo-health.ts), the SEO view's documents (seo-view.ts) and its overview of
 * them (seo-overview.ts), the overview reading that same audit. The editor's project worker works it out
 * (project-worker/queries/seo-report.worker-query.ts), and every surface that reads it shares one answer for each state
 * (seo-report-cache.ts): the chat's starters, Project health, the export dialog and the SEO view.
 *
 * Plain functions over the project, with nothing of the editor's, so the worker can run them.
 */
import type { ProjectState } from '@shared/types';
import { inGenerationDay } from '@shared/generation-day';
import { auditForHealthSteps, type SeoAuditResult } from './seo-health';
import { seoOverview, type SeoOverviewRow } from './seo-overview';
import { seoDocuments, type SeoDocumentGroup } from './seo-view';

export interface SeoReport {
  /** The SEO audit's findings, as the project's Project health rules have them, or why it could not read the project. */
  audit: SeoAuditResult;
  /** The SEO view's documents, as its list groups them. */
  documents: SeoDocumentGroup[];
  /** Where each of them stands, as the SEO view's overview says it. */
  overview: SeoOverviewRow[];
}

/** `steps` run a part at a time, each part read on `day`: a day is never held across a yield, when other work may run. */
function* onDay<T>(day: string, steps: Generator<void, T, void>): Generator<void, T, void> {
  for (;;) {
    const step = inGenerationDay(day, () => steps.next());
    if (step.done) return step.value;
    yield;
  }
}

/**
 * The report of `state` as it reads on `day` (an index listing entries by date lists others on another, #4227), a part
 * at a time (the audit a rule at a time): each part is worked out whole, and the worker may take a change of the
 * project between two of them, letting a report no longer wanted go.
 */
export function* seoReportSteps(state: ProjectState, day: string): Generator<void, SeoReport, void> {
  const audit = yield* onDay(day, auditForHealthSteps(state));
  yield;
  // A record the view can't place costs the view its lists, never the audit its findings (which report the damage).
  const documents = inGenerationDay(day, () => orNone(() => seoDocuments(state)));
  yield;
  const overview = inGenerationDay(day, () => orNone(() => seoOverview(state, audit)));
  return { audit, documents, overview };
}

function orNone<T>(list: () => T[]): T[] {
  try {
    return list();
  } catch (e) {
    console.warn('The SEO view could not list the project’s documents.', e);
    return [];
  }
}

/** The report of `state` on `day`, all at once: in the editor's own thread, when its project worker can't answer. */
export function seoReportOf(state: ProjectState, day: string): SeoReport {
  const steps = seoReportSteps(state, day);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}
