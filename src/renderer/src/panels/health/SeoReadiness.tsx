import { useEffect, useId, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Bot, CircleAlert, CircleCheck, Info, Link2, Network, Share2, TriangleAlert, Wrench } from 'lucide-react';
import { type SeoFinding, type SeoPillar, SEO_PILLARS } from '@shared/seo';
import { diagnosticKey } from '@pipeline/validate';
import { getState, useStore } from '../../store';
import type { ProjectState } from '@shared/types';
import { aiHandoffOffered, viewRole } from '../../lib/remote-session';
import { destinationLabel } from '../../lib/destinations';
import { openEditorDestination } from '../../lib/open-destination';
import { findingHandoff } from '@shared/seoHandoff';
import { AiHandoffButton } from '../../components/AiHandoff';
import { Disclosure as Fold } from '../../components/ui';
import {
  matchesSeoFilter,
  needsFixing,
  seoFilterCounts,
  seoPillarGroups,
  seoReadiness,
  seoSeverityChoices,
  SEO_PILLAR_NAMES,
  sharedRuns,
  sharedValue,
  type SeoAuditResult,
  type SeoPillarFilter,
  type SeoSeverityFilter
} from '../../lib/seo-health';
import { reachable, HealthRow, Disclosure, offeredFix, ShowMore, useRowBatches, ROWS_AT_ONCE } from './parts';

const PILLAR_ICONS: Record<SeoPillar, ReactNode> = {
  technical: <Wrench aria-hidden="true" />,
  entity: <Network aria-hidden="true" />,
  agentic: <Bot aria-hidden="true" />,
  content: <Link2 aria-hidden="true" />,
  social: <Share2 aria-hidden="true" />
};
const SEVERITY_NAMES: Record<SeoSeverityFilter, string> = { all: 'All', error: 'Problems', warning: 'Warnings', info: 'Notes' };
/** How many findings it takes before Search & AI readiness offers its filters. */
const SEO_FILTER_FROM = 10;

/**
 * What keeps the website from being found, shared and read by search engines, link previews and AI agents (the SEO
 * audit), apart from the project's own checks above: counted on its own, so the status bar's count stays the project's.
 * Its findings are grouped by pillar and filtered by pillar and severity; each that one place fixes leads there, and
 * each the AI can fix offers Fix with AI.
 */
export function SeoReadiness({ audit, state, focusOnOpen }: { audit: SeoAuditResult; state: ProjectState; focusOnOpen: boolean }) {
  const headId = useId();
  const pillarId = useId();
  const severityId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  // A long list's first rows, and the rest on request (#5315).
  const batches = useRowBatches();
  const pillarRef = useRef<HTMLSelectElement>(null);
  // Chosen afresh each time the dialog opens, and kept while findings come and go.
  const [pillar, setPillar] = useState<SeoPillarFilter>('all');
  const [severity, setSeverity] = useState<SeoSeverityFilter>('all');
  const findings = audit.ok ? audit.findings : [];
  // The control in this section that last had focus: a row's action goes with its finding once that is fixed.
  const lastFocused = useRef<HTMLElement | null>(null);
  const keys = findings.map(diagnosticKey).join('\n');
  const opened = useRef(false);
  // Asked for while the project's search and AI readiness was still being checked, the dialog opened on its summary:
  // the section takes focus when it comes, unless the author has moved it since.
  useEffect(() => {
    if (focusOnOpen && document.activeElement?.classList.contains('health-summary')) headingRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    // Not on opening: the dialog chooses where focus starts.
    if (!opened.current) return void (opened.current = true);
    const active = document.activeElement;
    if ((!active || active === document.body) && lastFocused.current && !lastFocused.current.isConnected) headingRef.current?.focus();
  }, [keys]);
  const onFocus = (e: FocusEvent<HTMLElement>) => void (lastFocused.current = e.target);
  // Focus that moved elsewhere in the dialog is not this section's to bring back; focus lost with a removed row is.
  const onBlur = (e: FocusEvent<HTMLElement>) => {
    if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) lastFocused.current = null;
  };
  const counts = seoFilterCounts(findings, pillar, severity);
  const filtered = pillar !== 'all' || severity !== 'all';
  // A short list is read faster than two menus are worked: the filters come in once there are many findings (and stay
  // while one is in use).
  const filterable = findings.length >= SEO_FILTER_FROM || filtered;
  const due = findings.filter(needsFixing);
  // With something to fix, the notes (suggestions only) wait below it, folded, rather than sitting between warnings. An
  // area chosen with only notes in it shows them as its list.
  const inArea = findings.filter((f) => matchesSeoFilter(f, pillar, 'all'));
  const split = severity === 'all' && inArea.some(needsFixing) && inArea.some((f) => !needsFixing(f));
  const groups = seoPillarGroups(split ? due : findings, pillar, severity);
  const noteGroups = split
    ? seoPillarGroups(
        findings.filter((f) => !needsFixing(f)),
        pillar,
        'all'
      )
    : [];
  const noteCount = noteGroups.reduce((n, g) => n + g.findings.length, 0);
  const shown = groups.reduce((n, g) => n + g.findings.length, 0) + noteCount;
  const readiness = seoReadiness(findings);
  const runsOf = (list: typeof groups) => list.reduce((n, g) => n + sharedRuns(g.findings).length, 0);
  const cut =
    runsOf(groups) > batches.limit('due') ||
    runsOf(noteGroups) > batches.limit('notes') ||
    // A shared description lists its first pages too.
    [...groups, ...noteGroups].some((g) => sharedRuns(g.findings).some((run) => run.length > ROWS_AT_ONCE));
  /** A list by area: its first rows, and the rest on request (#5315), each area's under its name. */
  const pillarList = (list: typeof groups, key: string) => {
    const limit = batches.limit(key);
    const runs = list.flatMap((g) => sharedRuns(g.findings).map((run) => ({ g, run })));
    const shownRuns = runs.slice(0, limit);
    const count = (rs: typeof runs) => rs.reduce((n, r) => n + r.run.length, 0);
    return (
      <ul className="health-list" data-seo-list={key}>
        {list
          .filter((g) => shownRuns.some((r) => r.g === g))
          .map((g) => (
            <li key={g.pillar} className="health-place" data-pillar={g.pillar}>
              <h4>
                {PILLAR_ICONS[g.pillar]}
                {g.name}
              </h4>
              <ul>
                {shownRuns
                  .filter((r) => r.g === g)
                  .map(({ run }) =>
                    run.length > 1 ? (
                      <SeoSharedRow key={diagnosticKey(run[0])} findings={run} state={state} />
                    ) : (
                      <SeoRow key={diagnosticKey(run[0])} finding={run[0]} state={state} />
                    )
                  )}
              </ul>
            </li>
          ))}
        {runs.length > limit && (
          <ShowMore
            label={key === 'notes' ? 'Show more notes' : 'Show more findings'}
            shown={count(shownRuns)}
            total={count(runs)}
            onMore={() =>
              batches.more(
                key,
                () => headingRef.current?.closest('section')?.querySelectorAll<HTMLElement>(`[data-seo-list="${key}"] .health-row`)[limit]
              )
            }
          />
        )}
      </ul>
    );
  };
  const clear = () => {
    setPillar('all');
    setSeverity('all');
    pillarRef.current?.focus();
  };
  const tone = !audit.ok || readiness.tone === 'ok' ? 'quiet' : readiness.tone;
  return (
    <section
      className={`health-group seo-readiness ${tone}`}
      aria-labelledby={headId}
      data-group="seo"
      data-testid="health-seo"
      onFocus={onFocus}
      onBlur={onBlur}
    >
      <h3 id={headId} ref={headingRef} tabIndex={-1} data-autofocus={focusOnOpen || undefined}>
        Search &amp; AI readiness {/* The count is what to fix when there is any, else the notes: said, as it is not seen. */}
        {findings.length > 0 && (
          <span className="health-count">
            {due.length || findings.length}
            <span className="sr-only">{due.length ? ' to fix' : findings.length === 1 ? ' note' : ' notes'}</span>
          </span>
        )}
      </h3>
      {!audit.ok ? (
        <p className="health-note seo-readiness-summary">
          <Info aria-hidden="true" />
          <span>Search &amp; AI readiness couldn’t be checked: {audit.message}</span>
        </p>
      ) : (
        // With something to fix, the heading's count and the folded notes say what a summary would: the findings follow
        // at once. Ready, or with notes alone, the summary says so.
        readiness.tone !== 'warn' && (
          <p className={`health-note seo-readiness-summary ${readiness.tone}`}>
            {readiness.tone === 'ok' ? <CircleCheck aria-hidden="true" /> : <Info aria-hidden="true" />}
            {/* With notes alone, the heading's count says how many: the line says only that they are optional. */}
            <span>
              {readiness.tone === 'ok' && <strong>{readiness.headline}. </strong>}
              {readiness.detail}
            </span>
          </p>
        )
      )}
      {filterable && (
        <div className="seo-filters">
          <label htmlFor={pillarId}>Area</label>
          <select
            id={pillarId}
            ref={pillarRef}
            className="select sm"
            value={pillar}
            onChange={(e) => setPillar(e.target.value as SeoPillarFilter)}
          >
            <option value="all">All areas ({counts.pillars.all})</option>
            {SEO_PILLARS.map((p) => (
              <option key={p} value={p}>
                {SEO_PILLAR_NAMES[p]} ({counts.pillars[p]})
              </option>
            ))}
          </select>
          <label htmlFor={severityId}>Severity</label>
          <select id={severityId} className="select sm" value={severity} onChange={(e) => setSeverity(e.target.value as SeoSeverityFilter)}>
            {[...new Set([...seoSeverityChoices(findings), severity])].map((s) => (
              <option key={s} value={s}>
                {SEVERITY_NAMES[s]} ({counts.severities[s]})
              </option>
            ))}
          </select>
          <span className="seo-showing" role="status">
            {filtered
              ? `${shown} of ${findings.length} match${noteCount ? `, including ${noteCount === 1 ? '1 optional note' : `${noteCount} optional notes`}` : ''}`
              : // Only while every row is drawn: a long list says how many it shows at its foot (#5315).
                !cut && <span className="sr-only">All {findings.length} findings shown</span>}
          </span>
        </div>
      )}
      {groups.length > 0 ? (
        <>
          {pillarList(groups, 'due')}
          {noteCount > 0 && (
            <Fold className="seo-notes" summary={`${noteCount === 1 ? '1 note' : `${noteCount} notes`}, optional`}>
              <p className="health-note">
                Suggestions that help the website be found and shared. Nothing here needs fixing before you publish.
              </p>
              {pillarList(noteGroups, 'notes')}
            </Fold>
          )}
        </>
      ) : (
        findings.length > 0 && (
          <p className="health-note seo-empty">
            <span>
              No {severity === 'all' ? 'findings' : SEVERITY_NAMES[severity].toLowerCase()}
              {pillar === 'all' ? '' : ` in ${SEO_PILLAR_NAMES[pillar]}`}.{' '}
              <button type="button" className="link-btn" onClick={clear}>
                Clear filters
              </button>
            </span>
          </p>
        )
      )}
    </section>
  );
}

/** One finding: what it is, why it matters, the way to where it is fixed when one place fixes it, and Fix with AI when the AI can. */
function SeoRow({ finding: f, state }: { finding: SeoFinding; state: ProjectState }) {
  // A guest (#1853) is taken only where its role reaches, and offered Fix with AI only as AiHandoffButton offers it (#1854).
  const role = useStore(viewRole);
  const offersAi = useStore(aiHandoffOffered);
  const dest = reachable(f.destination, role, state);
  const fix = offeredFix(offersAi, role, () => findingHandoff(state, f));
  return (
    <HealthRow
      tone={f.severity === 'error' ? 'danger' : f.severity === 'warning' ? 'warn' : 'quiet'}
      icon={f.severity === 'error' ? <CircleAlert /> : f.severity === 'warning' ? <TriangleAlert /> : <Info />}
      rule={f}
      actions={
        dest || fix ? (
          <>
            {dest && (
              <button className="btn btn-sm" onClick={() => openEditorDestination(dest)}>
                {destinationLabel(dest)}
              </button>
            )}
            {fix && <AiHandoffButton label="Fix with AI" request={() => findingHandoff(getState().snapshot?.state ?? state, f)} />}
          </>
        ) : undefined
      }
      // With a way to the fix beside it, why it matters is there when asked for; without one, the explanation says what
      // to do, so it stays in view.
      details={
        dest || fix ? (
          <Disclosure label="Why it matters" summaryLabel={`Why it matters: ${f.message}`}>
            {f.explanation}
          </Disclosure>
        ) : undefined
      }
    >
      <span className="sr-only">{f.severity === 'error' ? 'Problem: ' : f.severity === 'warning' ? 'Warning: ' : 'Note: '}</span>
      {f.message}
      {!(dest || fix) && <span className="health-hint">{f.explanation}</span>}
    </HealthRow>
  );
}

/**
 * Pages that share one description: one item, said once with the words they share, and each page's way to its own
 * fix below it. The audit still counts one finding per page, since each page is fixed on its own.
 */
function SeoSharedRow({ findings, state }: { findings: SeoFinding[]; state: ProjectState }) {
  const textId = useId();
  // Many pages sharing one description list their first, and the rest on request (#5315).
  const [limit, setLimit] = useState(ROWS_AT_ONCE);
  const listRef = useRef<HTMLUListElement>(null);
  const shared = findings.map(sharedValue);
  const first = findings[0];
  const names = shared.map((v) => v!.name);
  const listed = names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join(' and ');
  const role = useStore(viewRole);
  const offersAi = useStore(aiHandoffOffered);
  return (
    <HealthRow
      tone={first.severity === 'error' ? 'danger' : first.severity === 'warning' ? 'warn' : 'quiet'}
      icon={first.severity === 'error' ? <CircleAlert /> : first.severity === 'warning' ? <TriangleAlert /> : <Info />}
      rule={first}
      details={
        <>
          <ul className="seo-shared-pages" ref={listRef}>
            {findings.slice(0, limit).map((f, k) => {
              const dest = reachable(f.destination, role, state);
              const fix = offeredFix(offersAi, role, () => findingHandoff(state, f));
              return (
                <li key={diagnosticKey(f)}>
                  <span id={`${textId}-${k}`} className="seo-shared-name">
                    {names[k]}
                  </span>
                  {/* Named by the page and the finding, so each page's actions say whose they are. */}
                  <div className="seo-shared-actions" role="group" aria-labelledby={`${textId}-${k} ${textId}`}>
                    {dest && (
                      <button className="btn btn-sm" onClick={() => openEditorDestination(dest)}>
                        {destinationLabel(dest)}
                      </button>
                    )}
                    {fix && <AiHandoffButton label="Fix with AI" request={() => findingHandoff(getState().snapshot?.state ?? state, f)} />}
                  </div>
                </li>
              );
            })}
            {findings.length > limit && (
              <li className="health-more">
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    const from = limit;
                    flushSync(() => setLimit(from + ROWS_AT_ONCE));
                    listRef.current?.querySelectorAll<HTMLElement>(':scope > li')[from]?.querySelector<HTMLElement>('button')?.focus();
                  }}
                >
                  Show more pages
                </button>
                <span className="health-more-count">
                  {limit} of {findings.length} shown
                </span>
              </li>
            )}
          </ul>
          <Disclosure label="Why it matters" summaryLabel={`Why it matters: ${listed} have the same ${shared[0]!.what}`}>
            {first.explanation}
          </Disclosure>
        </>
      }
    >
      <span className="sr-only">{first.severity === 'error' ? 'Problem: ' : first.severity === 'warning' ? 'Warning: ' : 'Note: '}</span>
      <span id={textId}>
        {listed} have the same {shared[0]!.what}: “{shared[0]!.value}”{/[.!?…]$/.test(shared[0]!.value) ? '' : '.'}
      </span>
    </HealthRow>
  );
}
