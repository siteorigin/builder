import { useId, useState } from 'react';
import { CircleAlert, ExternalLink, RefreshCw, ShieldAlert, ShieldCheck } from 'lucide-react';
import type {
  AdvisorySeverity,
  AdvisorySkips,
  PackageAdvisoriesCheck,
  PackageAdvisory,
  PackageUpdate,
  PackageUpdatesCheck,
  PackageUpdateKind
} from '@shared/api';
import { api } from '../store';
import { Spinner } from '../components/ui';
import { dayAndTime, fullWhen, lowerDay } from '../lib/when';

const open = (url: string) => void api.app.openExternal(url);

/** What each kind of update is called (#4632): a major one may break the code using it. */
export const UPDATE_LABEL: Record<PackageUpdateKind, string> = { patch: 'Patch', minor: 'Minor', major: 'Major' };

/** What each severity is called, most severe first (#4632). */
export const SEVERITY_LABEL: Record<AdvisorySeverity, string> = {
  critical: 'Critical',
  high: 'High',
  moderate: 'Moderate',
  low: 'Low',
  info: 'Info'
};
const SEVERITY_ORDER: readonly AdvisorySeverity[] = ['critical', 'high', 'moderate', 'low', 'info'];

/** The badge colour of a severity: red for critical and high, amber for the rest. */
export const severityBadge = (s: AdvisorySeverity) => (s === 'critical' || s === 'high' ? 'red' : 'amber');

/** The most severe of `advisories`, or null for none. */
export function worstSeverity(advisories: readonly PackageAdvisory[]): AdvisorySeverity | null {
  for (const s of SEVERITY_ORDER) if (advisories.some((a) => a.severity === s)) return s;
  return null;
}

/** The advisories of `check` by severity, most severe first, as “2 high, 1 moderate”. */
export function severityCounts(advisories: readonly PackageAdvisory[]): string {
  return SEVERITY_ORDER.map((s) => [s, advisories.filter((a) => a.severity === s).length] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${SEVERITY_LABEL[s].toLowerCase()}`)
    .join(', ');
}

/** When a check ended, in a sentence: “checked today, 2:34 PM”. */
function Checked({ at }: { at: number }) {
  const iso = new Date(at).toISOString();
  return (
    <time className="packages-check-when" dateTime={iso} title={fullWhen(iso)}>
      Checked {lowerDay(dayAndTime(iso))}
    </time>
  );
}

/** Why packages weren't sent to the security check, counted by where they come from (#4632). */
export function skipsText(skipped: AdvisorySkips, over: number): string | null {
  const parts = [
    skipped.private && `${skipped.private} from another registry`,
    skipped.local && `${skipped.local} from folders or files on this computer`,
    skipped.git && `${skipped.git} from Git`,
    skipped.workspace && `${skipped.workspace} of the project’s own workspaces`,
    skipped.unverified && `${skipped.unverified} whose source the lock doesn’t confirm`,
    over && `${over} past the most one check sends`
  ].filter(Boolean);
  const total = skipped.private + skipped.local + skipped.git + skipped.workspace + skipped.unverified + over;
  if (!total) return null;
  return `${total === 1 ? '1 package wasn’t' : `${total} packages weren’t`} sent: ${parts.join(', ')}.`;
}

/** A check under way, done (its last answer, which a reopened dialog still shows), or why it failed. */
export type CheckState = { running: boolean; error: { message: string; retry: boolean } | null };

/**
 * Checking for updates (#4632): asked only once looking packages up on npm is allowed for the project, the latest
 * version of each of its own packages, with the last answer (patch and minor updates apart from amber major ones),
 * when it was checked, and the packages that couldn't be checked.
 */
export function UpdatesCheck({
  check,
  state,
  registryAllowed,
  canChange,
  held,
  onAllow,
  onCheck,
  onReview
}: {
  check: PackageUpdatesCheck | null;
  state: CheckState;
  registryAllowed: boolean;
  /** Whether the project's packages can be changed now: only then are updates reviewed. */
  canChange: boolean;
  held: boolean;
  onAllow: () => void;
  onCheck: () => void;
  onReview: () => void;
}) {
  const failedId = useId();
  const [showFailed, setShowFailed] = useState(false);
  const majors = check?.updates.filter((u) => u.kind === 'major').length ?? 0;
  const safe = (check?.updates.length ?? 0) - majors;
  const said = state.running
    ? 'Checking for updates…'
    : state.error
      ? `The check for updates failed: ${state.error.message}`
      : check && registryAllowed
        ? `Checked for updates: ${check.updates.length === 1 ? '1 update' : `${check.updates.length} updates`} available${majors ? `, ${majors} major` : ''}${check.failed.length ? `, and ${check.failed.length === 1 ? '1 package' : `${check.failed.length} packages`} couldn’t be checked` : ''}.`
        : '';
  return (
    <section className="packages-check" aria-labelledby="packages-updates-head" data-testid="updates-check">
      <p className="sr-only" role="status">
        {said}
      </p>
      <div className="packages-check-head">
        <h3 id="packages-updates-head" tabIndex={-1}>
          Updates
        </h3>
        {registryAllowed ? (
          <button
            type="button"
            className="btn btn-sm"
            aria-disabled={state.running || held || undefined}
            onClick={() => !state.running && !held && onCheck()}
          >
            {state.running ? <Spinner decorative /> : <RefreshCw aria-hidden="true" />} {state.running ? 'Checking…' : 'Check for updates'}
          </button>
        ) : (
          <button type="button" className="btn btn-sm" aria-disabled={held || undefined} onClick={() => !held && onAllow()}>
            Allow and check for updates
          </button>
        )}
      </div>
      {!registryAllowed && (
        <p className="packages-note">
          Checking asks the public npm registry for the latest version of each of the project’s own packages, so npm receives their names.
          Nothing is asked until you allow it, and only for this project.
        </p>
      )}
      {state.error && (
        <p className="packages-lookup-failed" role="alert">
          {state.error.message}{' '}
          {state.error.retry && registryAllowed && (
            <button type="button" className="link-btn" onClick={onCheck}>
              Try again
            </button>
          )}
        </p>
      )}
      {check && registryAllowed && (
        <div className="packages-check-result" data-testid="updates-result">
          <p>
            {check.updates.length ? (
              <>
                {check.updates.length === 1 ? '1 update' : `${check.updates.length} updates`} available
                {majors > 0 && (
                  <>
                    {' '}
                    <span className="badge amber">{majors === 1 ? '1 major' : `${majors} major`}</span>
                  </>
                )}
                {safe > 0 && majors > 0 && <span className="sr-only">, {safe} patch or minor</span>}.
              </>
            ) : check.current ? (
              'No newer versions found.'
            ) : check.failed.length ? (
              'No package could be checked.'
            ) : (
              'None of the project’s packages could be checked here.'
            )}{' '}
            <Checked at={check.checkedAt} />
          </p>
          {check.failed.length > 0 && (
            <>
              <p className="packages-check-partial">
                <CircleAlert aria-hidden="true" /> {check.timedOut ? 'The check ran out of time: ' : ''}
                {check.failed.length === 1 ? '1 package couldn’t be checked.' : `${check.failed.length} packages couldn’t be checked.`}{' '}
                <button
                  type="button"
                  className="link-btn"
                  aria-expanded={showFailed}
                  aria-controls={failedId}
                  onClick={() => setShowFailed((v) => !v)}
                >
                  {showFailed ? 'Hide which' : 'Show which'}
                </button>
              </p>
              {showFailed && (
                <ul id={failedId} className="packages-check-failed" aria-label="Packages not checked">
                  {check.failed.map((f) => (
                    <li key={f.name}>
                      <strong>{f.name}</strong>: {f.message}
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
          {check.skipped > 0 && (
            <p className="packages-note">
              {check.skipped === 1 ? '1 package wasn’t' : `${check.skipped} packages weren’t`} checked: not set up at the version the lock
              has, or not from the public npm registry.
            </p>
          )}
          {check.updates.length > 0 && canChange && (
            <button type="button" className="btn btn-sm btn-primary" aria-disabled={held || undefined} onClick={() => !held && onReview()}>
              Review updates
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The security check (#4632): with its own consent, it sends npm only the names and versions package-lock.json
 * resolves from the public registry, never runs `npm audit`, and shows the advisories found by severity, each with its
 * link, and the packages it didn't send, counted by where they come from.
 */
export function SecurityCheck({
  check,
  state,
  allowed,
  held,
  onAllow,
  onCheck,
  onTurnOff
}: {
  check: PackageAdvisoriesCheck | null;
  state: CheckState;
  allowed: boolean;
  held: boolean;
  onAllow: () => void;
  onCheck: () => void;
  onTurnOff: () => void;
}) {
  const worst = check ? worstSeverity(check.advisories) : null;
  const skips = check ? skipsText(check.skipped, check.over) : null;
  const said = state.running
    ? 'Running the security check…'
    : state.error
      ? `The security check failed: ${state.error.message}`
      : check && allowed
        ? check.advisories.length
          ? `Security check done: ${severityCounts(check.advisories)}.`
          : check.checked && !check.unreadable && !check.over && !Object.values(check.skipped).some(Boolean)
            ? 'Security check done: no advisories.'
            : 'Security check done, but not every package could be checked.'
        : '';
  return (
    <section className="packages-check" aria-labelledby="packages-security-head" data-testid="security-check">
      <p className="sr-only" role="status">
        {said}
      </p>
      <div className="packages-check-head">
        <h3 id="packages-security-head" tabIndex={-1}>
          Security
        </h3>
        {allowed ? (
          <button
            type="button"
            className="btn btn-sm"
            aria-disabled={state.running || held || undefined}
            onClick={() => !state.running && !held && onCheck()}
          >
            {state.running ? <Spinner decorative /> : <RefreshCw aria-hidden="true" />} {state.running ? 'Checking…' : 'Run security check'}
          </button>
        ) : (
          <button type="button" className="btn btn-sm" aria-disabled={held || undefined} onClick={() => !held && onAllow()}>
            Allow security check
          </button>
        )}
      </div>
      {!allowed && (
        <p className="packages-note">
          The security check sends npm only the names and versions of the packages package-lock.json installs from the public registry, and
          nothing else about the project. Packages from other registries, folders, Git and the project’s own workspaces are never sent. It
          doesn’t run npm audit. Nothing is sent until you allow it, and only for this project.
        </p>
      )}
      {state.error && (
        <p className="packages-lookup-failed" role="alert">
          {state.error.message}{' '}
          {state.error.retry && allowed && (
            <button type="button" className="link-btn" onClick={onCheck}>
              Try again
            </button>
          )}
        </p>
      )}
      {check && allowed && (
        <div className="packages-check-result" data-testid="security-result">
          <p>
            {check.advisories.length ? (
              <>
                <ShieldAlert aria-hidden="true" className={`packages-check-icon ${worst ? severityBadge(worst) : ''}`} />{' '}
                {check.advisories.length === 1 ? '1 advisory' : `${check.advisories.length} advisories`}: {severityCounts(check.advisories)}
                .
              </>
            ) : check.checked ? (
              <>
                <ShieldCheck aria-hidden="true" className="packages-check-icon" /> npm has no advisories for the{' '}
                {check.checked === 1 ? 'package' : `${check.checked} packages`} checked.
              </>
            ) : (
              'No package was from the public npm registry, so nothing was checked.'
            )}{' '}
            <Checked at={check.checkedAt} />
          </p>
          {check.unreadable > 0 && (
            <p className="packages-check-partial">
              <CircleAlert aria-hidden="true" />{' '}
              {check.unreadable === 1 ? '1 advisory npm sent couldn’t be read' : `${check.unreadable} advisories npm sent couldn’t be read`}
              , so this may not be all of them.
            </p>
          )}
          {skips && <p className="packages-note">{skips}</p>}
          {check.advisories.length > 0 && <AdvisoryList advisories={check.advisories} />}
        </div>
      )}
      {allowed && (
        <p className="packages-consent-off">
          The security check is on for this project.{' '}
          <button type="button" className="link-btn" onClick={onTurnOff}>
            Turn off the security check
          </button>
        </p>
      )}
    </section>
  );
}

/** Advisories, each with its severity, the package and versions it is about, and its page. */
export function AdvisoryList({ advisories, label = 'Security advisories' }: { advisories: readonly PackageAdvisory[]; label?: string }) {
  return (
    <ul className="packages-advisories" aria-label={label}>
      {advisories.map((a, i) => (
        <li key={`${a.name}:${a.id ?? i}`} className="packages-advisory" data-advisory={a.name} data-severity={a.severity}>
          <span className={`badge ${severityBadge(a.severity)}`}>{SEVERITY_LABEL[a.severity]}</span>
          <span className="packages-advisory-text">
            <strong>{a.name}</strong> <span className="mono">{a.versions.join(', ')}</span>
            <span className="packages-advisory-title">{a.title}</span>
          </span>
          {a.url && (
            <button
              type="button"
              className="link-btn packages-link"
              aria-label={`Read the advisory for ${a.name}: ${a.title}`}
              onClick={() => open(a.url!)}
            >
              Advisory <ExternalLink aria-hidden="true" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * Choosing which updates to make together (#4632): patch and minor updates chosen to start with, major ones apart and
 * left out until chosen, each with its release notes. `onReview` is given the exact versions chosen.
 */
export function UpdatePicker({
  updates,
  onReview,
  onCancel
}: {
  updates: readonly PackageUpdate[];
  onReview: (specs: string[], count: number) => void;
  onCancel: () => void;
}) {
  const [chosen, setChosen] = useState(() => new Set(updates.filter((u) => u.kind !== 'major').map((u) => u.name)));
  const safe = updates.filter((u) => u.kind !== 'major');
  const majors = updates.filter((u) => u.kind === 'major');
  const toggle = (name: string, on: boolean) =>
    setChosen((was) => {
      const next = new Set(was);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  const picked = updates.filter((u) => chosen.has(u.name));
  const row = (u: PackageUpdate) => (
    <li key={u.name} className="packages-pick" data-update={u.name} data-kind={u.kind}>
      <label className="packages-pick-label">
        <input type="checkbox" checked={chosen.has(u.name)} onChange={(e) => toggle(u.name, e.target.checked)} />
        <span className="packages-pick-name">{u.name}</span>
        <span className="mono packages-pick-versions">
          {u.installed} <span aria-hidden="true">→</span>
          <span className="sr-only">to</span> {u.latest}
        </span>
        <span className={`badge${u.kind === 'major' ? ' amber' : ''}`}>{UPDATE_LABEL[u.kind]}</span>
      </label>
      <button type="button" className="link-btn packages-link" aria-label={`Release notes for ${u.name}`} onClick={() => open(u.releases)}>
        Release notes <ExternalLink aria-hidden="true" />
      </button>
    </li>
  );
  return (
    <section className="packages-picker" aria-labelledby="packages-picker-head" data-testid="update-picker">
      <h3 id="packages-picker-head" tabIndex={-1}>
        Review updates
      </h3>
      <p className="packages-note">
        The updates chosen are worked out together, in one change to package-lock.json, and shown before anything changes.
      </p>
      {safe.length > 0 && (
        <>
          <h4 className="packages-picker-group">Patch and minor updates</h4>
          <ul className="packages-picks" aria-label="Patch and minor updates">
            {safe.map(row)}
          </ul>
        </>
      )}
      {majors.length > 0 && (
        <>
          <h4 className="packages-picker-group">Major updates</h4>
          <p className="packages-note">
            These can change how a package works and may need changes to the code using it. Read their release notes before choosing them.
          </p>
          <ul className="packages-picks" aria-label="Major updates">
            {majors.map(row)}
          </ul>
        </>
      )}
      <div className="packages-actions">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          aria-disabled={!picked.length || undefined}
          onClick={() =>
            picked.length &&
            onReview(
              picked.map((u) => `${u.name}@${u.latest}`),
              picked.length
            )
          }
        >
          {picked.length ? `Update ${picked.length === 1 ? '1 package' : `${picked.length} packages`}` : 'Choose updates'}
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
}
