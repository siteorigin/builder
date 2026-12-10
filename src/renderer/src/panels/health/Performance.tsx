import { useId } from 'react';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import {
  BUDGETED_KINDS,
  KIND_NAMES,
  bytesText,
  type PagePerformance,
  type PerformanceFinding,
  type PerformanceStatus
} from '@shared/performance';
import { setState } from '../../store';
import { AiHandoffButton } from '../../components/AiHandoff';
import { Disclosure as Fold, Facts } from '../../components/ui';
import { HealthRow, Disclosure, ShowMore, useRowBatches } from './parts';

/**
 * A finding to look at (a warning, or a problem as a project's Project health rules may show one: #4553), as against a
 * note. Out of date, it keeps its icon in neutral ink: it was found at the last export, not now.
 */
const raised = (f: PerformanceFinding) => f.severity !== 'info';
function findingLook(f: PerformanceFinding, stale: boolean) {
  const error = f.severity === 'error';
  const warn = f.severity === 'warning';
  return {
    tone: stale || !(error || warn) ? ('quiet' as const) : error ? ('danger' as const) : ('warn' as const),
    icon: error ? <CircleAlert /> : warn ? <TriangleAlert /> : <Info />,
    said: error || warn ? `${error ? 'Problem' : 'Warning'}${stale ? ' at the last export' : ''}: ` : 'Note: '
  };
}

/** What a finding is, in a few words, for the row it is on: the whole of it is in the row's details. */
function findingLead(f: PerformanceFinding, p: PagePerformance | null, budgets: PerformanceStatus['report']['budgets']): string | null {
  switch (f.code) {
    case 'PERF_OVER_BUDGET':
      return p && f.kind
        ? `${KIND_NAMES[f.kind]} ${bytesText(p.totals[f.kind])}, over the ${bytesText(budgets[f.kind])} budget`
        : 'Over its download budget';
    case 'PERF_HERO_NOT_PRELOADED':
      return 'Its main picture isn’t preloaded';
    case 'PERF_PRELOAD_UNUSED':
      return 'A file it preloads isn’t used';
    case 'PERF_SIZES_MISMATCH':
      return 'Pictures are sized for the wrong space';
    case 'PERF_IMAGE_OVERSIZED':
      return 'Pictures larger than they show';
    case 'PERF_IMAGE_UNDERSIZED':
      return 'Pictures smaller than they show';
    case 'PERF_CACHE_NO_RULE':
      return 'Scripts and styles aren’t cached for long';
    case 'PERF_CACHE_SHORT':
      return 'Scripts and styles are cached only briefly';
    case 'PERF_CACHE_UNKNOWN':
      return 'The host’s caching rules couldn’t be read';
    default:
      return null;
  }
}

/** A finding for the whole website: what it is, in a few words, with what to change in its details. */
function SiteFindingRow({
  finding: f,
  budgets,
  stale
}: {
  finding: PerformanceFinding;
  budgets: PerformanceStatus['report']['budgets'];
  stale: boolean;
}) {
  const look = findingLook(f, stale);
  const lead = findingLead(f, null, budgets);
  if (!lead) return <PerformanceRow finding={f} stale={stale} />;
  return (
    <HealthRow
      tone={look.tone}
      icon={look.icon}
      rule={f}
      details={
        <Disclosure label="What to change" summaryLabel={`What to change: ${lead}`}>
          <p className="health-kept">{f.message}</p>
        </Disclosure>
      }
    >
      <span className="sr-only">{look.said}</span>
      <strong>Whole website</strong>
      <span className="health-hint">{lead}</span>
    </HealthRow>
  );
}

/**
 * How a performance finding reads in its row: what it says, as a warning or a note. Out of date, a warning keeps its
 * triangle in neutral ink: it was found at the last export, not now.
 */
function PerformanceRow({ finding: f, stale }: { finding: PerformanceFinding; stale: boolean }) {
  const look = findingLook(f, stale);
  return (
    <HealthRow tone={look.tone} icon={look.icon} rule={f}>
      <span className="sr-only">{look.said}</span>
      {f.message}
    </HealthRow>
  );
}

/** A page's download by kind, one fact each for a line of Facts: "Scripts 120 KB", "Styles 30 KB", the kinds over budget said so. */
function pageBytes(p: PagePerformance, budgets: PerformanceStatus['report']['budgets']): string[] {
  // Other files (a video, a document) only when the page downloads any.
  const kinds = [...BUDGETED_KINDS, 'html' as const, ...(p.totals.other ? (['other'] as const) : [])];
  const exceeds = (k: (typeof kinds)[number]) => k !== 'html' && k !== 'other' && p.totals[k] > budgets[k];
  return kinds.map(
    (k) => `${KIND_NAMES[k]} ${bytesText(p.totals[k])}${exceeds(k) ? ` (over ${bytesText(budgets[k as keyof typeof budgets])})` : ''}`
  );
}

/** How many warnings the last export measured, across the website and its pages: Project health's way there counts them. */
export function performanceWarnings(status: PerformanceStatus | null): number {
  if (!status) return 0;
  const { report } = status;
  return [...report.findings, ...report.pages.flatMap((p) => p.findings)].filter(raised).length;
}

/** One page of the report: its download by kind, and below it, its findings, largest files and fonts. */
function PerformancePage({
  page: p,
  budgets,
  stale
}: {
  page: PagePerformance;
  budgets: PerformanceStatus['report']['budgets'];
  stale: boolean;
}) {
  const warnings = p.findings.filter(raised);
  const leads = [...new Set(warnings.map((f) => findingLead(f, p, budgets) ?? f.message))];
  const name = p.title ? `${p.title} (${p.route})` : p.route;
  if (p.status === 'unmeasured')
    return (
      <HealthRow tone="quiet" icon={<Info />}>
        <strong>{name}</strong>{' '}
        <span className="health-hint">
          Not measured: {(p.detail ?? 'it could not be read').replace(/\.$/, '').replace(/^\p{Lu}(?=\p{Ll})/u, (c) => c.toLowerCase())}.
        </span>
      </HealthRow>
    );
  return (
    <HealthRow
      tone={warnings.length && !stale ? 'warn' : 'quiet'}
      icon={warnings.length ? <TriangleAlert /> : p.complete ? <CircleCheck /> : <Info />}
      details={
        <Disclosure
          label={
            warnings.length
              ? 'What to change, sizes and largest files'
              : p.findings.length
                ? 'Notes, sizes and largest files'
                : 'Sizes and largest files'
          }
          summaryLabel={`${warnings.length ? 'What to change, sizes' : p.findings.length ? 'Notes, sizes' : 'Sizes'} and largest files of ${name}`}
        >
          {p.findings.length > 0 && (
            <ul className="health-list perf-findings">
              {p.findings.map((f, i) => (
                <PerformanceRow key={i} finding={f} stale={stale} />
              ))}
            </ul>
          )}
          <dl className="health-terms">
            <dt>Downloads</dt>
            <dd>
              <Facts>{pageBytes(p, budgets)}</Facts>
            </dd>
            <dt>Largest files</dt>
            <dd>{p.largest.length ? p.largest.map((r) => `${r.url} (${bytesText(r.bytes)})`).join(', ') : 'None'}</dd>
            <dt>Fonts</dt>
            <dd>
              {p.fonts.length
                ? p.fonts.map((r) => `${r.url} (${bytesText(r.bytes)}${r.preloaded ? ', preloaded' : ''})`).join(', ')
                : 'None loaded'}
            </dd>
            <dt>Largest picture on the first screen</dt>
            <dd>
              {p.hero
                ? `${p.hero.url}, ${p.hero.preloaded ? 'preloaded' : 'not preloaded'}${p.hero.from === 'estimate' ? ' (judged by its size: the browser reported no largest paint)' : ''}`
                : 'None'}
            </dd>
          </dl>
        </Disclosure>
      }
    >
      <span className="sr-only">{warnings.length ? (stale ? 'Warning at the last export: ' : 'Warning: ') : ''}</span>
      <strong>{name}</strong>
      {!p.complete && ' (measured in part: some files were still arriving, or its pictures could not be read)'}
      {/* Each warning leads, in a few words; what it found, and every size, is in the details. */}
      {leads.length ? (
        leads.map((lead) => (
          <span key={lead} className="health-hint">
            {lead}
          </span>
        ))
      ) : (
        <span className="health-hint">
          <Facts>{pageBytes(p, budgets)}</Facts>
        </span>
      )}
    </HealthRow>
  );
}

/**
 * What the last website export measured of each page's first visit (#1488): its download by kind against budgets,
 * whether the largest picture on its first screen is preloaded, pictures that do not fit their space, and how the host
 * caches the website's hashed files. Nothing is measured until the website is exported, and a change since makes it
 * out of date, which it says; either way it offers the export.
 */
export function PerformanceReadiness({ status }: { status: PerformanceStatus | null }) {
  const headId = useId();
  // A long report's first rows, and the rest on request (#5315).
  const batches = useRowBatches();
  const exportSite = () => setState({ modal: { kind: 'export', tab: 'files' } });
  if (!status)
    return (
      <section
        className="health-group performance-readiness quiet"
        aria-labelledby={headId}
        data-group="performance"
        data-testid="health-performance"
      >
        <div className="health-group-head">
          <h3 id={headId} tabIndex={-1}>
            Performance
          </h3>
          <button className="btn btn-sm" onClick={exportSite}>
            Export website…
          </button>
        </div>
        <p className="health-note">
          <Info aria-hidden="true" />{' '}
          <span>
            Not measured yet. Each page is measured as the website is exported: what a first visit downloads, whether its main picture is
            preloaded, and how its pictures fit.
          </span>
        </p>
      </section>
    );
  const { report, stale } = status;
  const more = (key: string) => {
    const from = batches.limit(key);
    batches.more(
      key,
      () => document.getElementById(headId)?.closest('section')?.querySelectorAll<HTMLElement>(`[data-perf-list="${key}"] > li`)[from]
    );
  };
  const warnings = performanceWarnings(status);
  // Pages with warnings, and those not measured or measured only in part, before the rest.
  const flagged = report.pages.filter((p) => p.status === 'unmeasured' || !p.complete || p.findings.some(raised));
  const fine = report.pages.filter((p) => !flagged.includes(p));
  // When the last export was: its time, with its day when that wasn't today.
  const at = new Date(report.measuredAt);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const stamp = Number.isNaN(at.getTime())
    ? ''
    : at.toDateString() === new Date().toDateString()
      ? ` at ${time}`
      : ` on ${at.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${time}`;
  return (
    <section
      // Out of date, it is the last export's record, for reference: no longer raised as a check, its count neutral.
      className={`health-group performance-readiness ${warnings && !stale ? 'warn' : 'quiet'}`}
      aria-labelledby={headId}
      data-group="performance"
      data-testid="health-performance"
    >
      <div className="health-group-head">
        <h3 id={headId} tabIndex={-1}>
          Performance{' '}
          {warnings > 0 && (
            <span className="health-count">
              {warnings}
              <span className="sr-only">
                {' '}
                {warnings === 1 ? 'warning' : 'warnings'}
                {stale && ' at the last export'}
              </span>
            </span>
          )}
        </h3>
        <div className="perf-actions" role="group" aria-labelledby={headId}>
          <button className="btn btn-sm" onClick={exportSite}>
            Export again…
          </button>
          {/* Improving what was measured waits for a measure of the project as it is now. */}
          {warnings > 0 && !stale && (
            <AiHandoffButton
              label="Improve with AI"
              request={() => ({
                mode: 'edit',
                scope: 'site',
                text: 'Make the website load faster: work through the performance findings the last export measured'
              })}
            />
          )}
        </div>
      </div>
      {/* Out of date, that leads: the findings below are the last export's, and the next step is to measure again. */}
      <p className={`health-note${stale ? ' stale' : ''}`}>
        <Info aria-hidden="true" />{' '}
        <span>
          {stale ? (
            <>
              <strong>Out of date: the project has changed since the last export{stamp}. Export again to check it as it is now. </strong>
              Measured as a first visit
            </>
          ) : (
            `Measured at the last export${stamp}, as a first visit`
          )}{' '}
          at a {report.viewport.width}px window with nothing cached. Sizes are before the host compresses them.
        </span>
      </p>
      <ul className="health-list" data-perf-list="flagged">
        {[
          ...report.findings.map((f, i) => <SiteFindingRow key={`site-${i}`} finding={f} budgets={report.budgets} stale={!!stale} />),
          ...flagged.map((p) => <PerformancePage key={p.route} page={p} budgets={report.budgets} stale={!!stale} />)
        ].slice(0, batches.limit('flagged'))}
        {report.findings.length + flagged.length > batches.limit('flagged') && (
          <ShowMore
            label="Show more results"
            shown={batches.limit('flagged')}
            total={report.findings.length + flagged.length}
            onMore={() => more('flagged')}
          />
        )}
      </ul>
      {fine.length > 0 && (
        <Fold className="seo-notes" summary={`${fine.length === 1 ? '1 page' : `${fine.length} pages`} with no warnings`}>
          <ul className="health-list" data-perf-list="fine">
            {fine.slice(0, batches.limit('fine')).map((p) => (
              <PerformancePage key={p.route} page={p} budgets={report.budgets} stale={!!stale} />
            ))}
            {fine.length > batches.limit('fine') && (
              <ShowMore label="Show more pages" shown={batches.limit('fine')} total={fine.length} onMore={() => more('fine')} />
            )}
          </ul>
        </Fold>
      )}
    </section>
  );
}
