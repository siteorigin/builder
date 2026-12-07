/**
 * The SEO and agentic readiness audit (pipeline/seo-audit.ts) as Project health and the export dialog show it: its
 * findings by pillar, the counts its filters show, and a one-line readiness summary. Everything here only reads the
 * findings, so the dialogs and their tests read one answer.
 */
import type { ProjectState } from '@shared/types';
import type { SeoFinding, SeoPillar } from '@shared/seo';
import { SEO_PILLARS } from '@shared/seo';
import { runSeoAudit } from '@pipeline/seo-audit';
import { applyHealthRules, healthRulesOf } from '@shared/health-rules';

/** Each pillar by the name the author reads, in SEO_PILLARS order. */
export const SEO_PILLAR_NAMES: Record<SeoPillar, string> = {
  technical: 'Address & indexing',
  entity: 'Who publishes the site',
  agentic: 'AI agents',
  content: 'Content & links',
  social: 'Sharing & site icon'
};

export type SeoSeverity = SeoFinding['severity'];
export type SeoPillarFilter = SeoPillar | 'all';
export type SeoSeverityFilter = SeoSeverity | 'all';

/** The audit's findings, or why it could not read the project: a damaged project is Project health's to report, never a reason it cannot open. */
export type SeoAuditResult = { ok: true; findings: SeoFinding[] } | { ok: false; message: string };

/** The audit as the project's Project health rules have it (#4553): a check turned off is gone, one changed is at its level. */
export function auditForHealth(state: ProjectState): SeoAuditResult {
  try {
    return { ok: true, findings: applyHealthRules(runSeoAudit(state), healthRulesOf(state.manifest)) };
  } catch (e) {
    return { ok: false, message: (e as Error)?.message || String(e) };
  }
}

const audited = new WeakMap<ProjectState, SeoAuditResult>();

/**
 * The audit of one saved project state, worked out once however often it is asked for: the chat's starters ask on
 * every render of an empty conversation, and a saved state is never changed, only replaced.
 */
export function auditOnce(state: ProjectState): SeoAuditResult {
  let result = audited.get(state);
  if (!result) audited.set(state, (result = auditForHealth(state)));
  return result;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
/** How each severity is counted, as Project health names its own lists. */
const SEVERITY_WORDS: Record<SeoSeverity, string> = { error: 'problem', warning: 'warning', info: 'note' };

/** "2 warnings and 3 notes", or whichever of them there are; empty when there are none. */
export function seoCountsText(findings: readonly SeoFinding[]): string {
  const parts = (['error', 'warning', 'info'] as const)
    .map((s) => [s, findings.filter((f) => f.severity === s).length] as const)
    .filter(([, n]) => n > 0);
  const words = parts.map(([s, n]) => plural(n, SEVERITY_WORDS[s]));
  return words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** The project health line that points at the readiness findings, with a verb that agrees with how many there are. */
export function seoCheckBeforePublishText(findings: readonly SeoFinding[]): string {
  return `Worth checking before you publish, as ${findings.length === 1 ? 'is' : 'are'} ${seoCountsText(findings)} in Search & AI readiness.`;
}

/** Whether a finding keeps the website from being found or shared, as against a suggestion. */
export const needsFixing = (f: SeoFinding) => f.severity !== 'info';

export function matchesSeoFilter(f: SeoFinding, pillar: SeoPillarFilter, severity: SeoSeverityFilter): boolean {
  return (pillar === 'all' || f.pillar === pillar) && (severity === 'all' || f.severity === severity);
}

/**
 * What each filter choice would show, with the other filter as it is: a pillar's count reads the chosen severity, and
 * a severity's count the chosen pillar, so every number is what pressing it lists.
 */
export function seoFilterCounts(findings: readonly SeoFinding[], pillar: SeoPillarFilter, severity: SeoSeverityFilter) {
  const pillars = { all: 0 } as Record<SeoPillarFilter, number>;
  for (const p of SEO_PILLARS) pillars[p] = 0;
  const severities: Record<SeoSeverityFilter, number> = { all: 0, error: 0, warning: 0, info: 0 };
  for (const f of findings) {
    if (matchesSeoFilter(f, 'all', severity)) (pillars.all++, pillars[f.pillar]++);
    if (matchesSeoFilter(f, pillar, 'all')) (severities.all++, severities[f.severity]++);
  }
  return { pillars, severities };
}

/** The severities the severity filter offers: all of them, then each one the audit can name. A problem only when there is one. */
export function seoSeverityChoices(findings: readonly SeoFinding[]): SeoSeverityFilter[] {
  return ['all', ...(findings.some((f) => f.severity === 'error') ? (['error'] as const) : []), 'warning', 'info'];
}

/** The findings the filters show, grouped by pillar in SEO_PILLARS order, each group in the audit's own order. Empty pillars are left out. */
export function seoPillarGroups(findings: readonly SeoFinding[], pillar: SeoPillarFilter = 'all', severity: SeoSeverityFilter = 'all') {
  return SEO_PILLARS.map((p) => ({
    pillar: p,
    name: SEO_PILLAR_NAMES[p],
    findings: findings.filter((f) => f.pillar === p && matchesSeoFilter(f, pillar, severity))
  })).filter((g) => g.findings.length > 0);
}

/**
 * How ready the website is for search engines, link previews and AI agents, in a headline and a line: what was found,
 * and how many areas need fixing (any with a problem or a warning), or that the rest are suggestions.
 */
export function seoReadiness(findings: readonly SeoFinding[]): { tone: 'warn' | 'quiet' | 'ok'; headline: string; detail: string } {
  if (!findings.length)
    return {
      tone: 'ok',
      headline: 'Ready for search and AI',
      detail: 'Nothing keeps search engines, link previews or AI agents from finding and reading the website.'
    };
  const attention = SEO_PILLARS.filter((p) => findings.some((f) => f.pillar === p && needsFixing(f)));
  if (!attention.length)
    return {
      tone: 'quiet',
      headline: seoCountsText(findings),
      detail: 'Nothing needs fixing. The notes are suggestions that help the website be found and shared.'
    };
  return {
    tone: 'warn',
    headline: seoCountsText(findings),
    // The areas are named by the groups listed below the summary: it says how many.
    detail:
      attention.length === SEO_PILLARS.length
        ? `All ${SEO_PILLARS.length} areas need attention.`
        : `${attention.length} of ${SEO_PILLARS.length} areas ${attention.length === 1 ? 'needs' : 'need'} attention.`
  };
}

/**
 * What a "same description as" finding says: whose, which field, and the words they share. Null for any other finding,
 * and for one with no field to lead to (a collection's index, written in the SEO view): Project health says that one
 * on its own row, where its explanation says where it is fixed, rather than as a name with no way to its fix (#4212).
 */
export function sharedValue(f: SeoFinding): { name: string; what: string; value: string } | null {
  if (!f.code.endsWith('_DUPLICATE') || !f.destination) return null;
  const m = /^(.+?) has the same (.+?) as .+?: “(.*)”\.?$/su.exec(f.message);
  return m ? { name: m[1], what: m[2], value: m[3] } : null;
}

/** A pillar's findings in order, the pages sharing one description (or title) collected into one run. */
export function sharedRuns(findings: readonly SeoFinding[]): SeoFinding[][] {
  const runs: SeoFinding[][] = [];
  const byValue = new Map<string, SeoFinding[]>();
  for (const f of findings) {
    const v = sharedValue(f);
    const key = v && `${f.code}\n${v.value}`;
    const run = key ? byValue.get(key) : undefined;
    if (run) run.push(f);
    else {
      runs.push([f]);
      if (key) byValue.set(key, runs[runs.length - 1]);
    }
  }
  return runs;
}
