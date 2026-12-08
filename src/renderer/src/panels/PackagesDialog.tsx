import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Check,
  CircleAlert,
  ExternalLink,
  FileCode,
  Package,
  PackagePlus,
  RotateCcw,
  Search,
  ShieldAlert,
  TriangleAlert,
  Wrench,
  X
} from 'lucide-react';
import type {
  PackageAdvisory,
  PackageCaution,
  PackageChange,
  PackageChangePhase,
  PackageChangeProgress,
  PackageChangeResult,
  PackageDiffEntry,
  PackageReview,
  PackageRegistryDetails,
  PackageSearchHit,
  PackageSpot,
  PackageUpdate,
  PackageUsage,
  PackageWarning,
  ProjectPackage,
  ProjectPackages,
  RegistryResult
} from '@shared/api';
import { api, setState, useStore } from '../store';
import { Modal, Spinner } from '../components/ui';
import { Tooltip } from '../components/Tooltip';
import { isImeComposing } from '../lib/ime';
import { codePathProblem } from '@shared/code-workspace';
import {
  AdvisoryList,
  type CheckState,
  SecurityCheck,
  severityBadge,
  severityCounts,
  SEVERITY_LABEL,
  UPDATE_LABEL,
  UpdatePicker,
  UpdatesCheck,
  worstSeverity
} from './PackageChecks';

/** What each caution says (#4631): never a reason not to add the package, only something to know first. */
export const CAUTIONS: Record<PackageCaution, { label: string; detail: string }> = {
  deprecated: { label: 'Deprecated', detail: 'Its authors say not to use this version.' },
  'very-new': { label: 'Very new', detail: 'First published less than 14 days ago.' },
  'few-downloads': { label: 'Few downloads', detail: 'Downloaded fewer than 500 times last week.' },
  'install-scripts': {
    label: 'Runs install scripts',
    detail:
      'It asks npm to run scripts as it installs. SiteOrigin Builder blocks install scripts by default, so it may not work as it expects.'
  }
};

/** A warning found in the project's own files, as the author is told it. */
export function warningText(w: PackageWarning): string {
  if (w.kind === 'engines') return `It asks for Node.js ${w.wants}, and the website tools run on Node.js ${w.node}.`;
  return w.installed === null
    ? `It needs “${w.peer}” ${w.wants} alongside it, which isn’t set up.`
    : `It needs “${w.peer}” ${w.wants} alongside it, and ${w.installed} is set up.`;
}

/** The package's page on npm's website. */
const npmPage = (name: string) => `https://www.npmjs.com/package/${name}`;
const open = (url: string) => void api.app.openExternal(url);
/** Search results are asked for this long after the last key. */
const SEARCH_DELAY = 300;
/** Results whose cautions are looked up at once. */
const LOOKUPS = 3;
/** Stop whatever the registry is still being asked for the project: its answers are no longer wanted. */
const stopLookups = (opening: string) => void api.project.cancelPackageLookups(opening).catch(() => undefined);

/** A lookup of what the registry says of a package: still going, done, or why not. */
type Lookup =
  { state: 'loading' } | { state: 'done'; details: PackageRegistryDetails } | { state: 'failed'; message: string; retry: boolean };
const lookupOf = (r: RegistryResult<PackageRegistryDetails>): Lookup =>
  r.ok ? { state: 'done', details: r.value } : { state: 'failed', message: r.message, retry: r.retry };
const lookupFailed = (e: Error): Lookup => ({ state: 'failed', message: e.message || String(e), retry: true });

/** Whether focus is nowhere the author can see: on nothing, on a control gone from the page, or in hidden content. */
const focusLost = () => {
  const at = document.activeElement;
  return !at || at === document.body || !at.isConnected || !!at.closest('[hidden]');
};

/** A change to the packages (#4634): none, under way, or worked out and waiting to be applied. */
type Flow =
  | { stage: 'idle' }
  | { stage: 'running'; id: string; title: string; kind: 'review' | 'apply' | 'rollback' }
  | { stage: 'review'; review: PackageReview; fromAdd: boolean };
/** The step work of each kind starts on, until the main process says where it is. */
const FIRST_STEP: Record<Extract<Flow, { stage: 'running' }>['kind'], PackageChangePhase> = {
  review: 'resolving',
  apply: 'installing',
  rollback: 'restoring'
};
/** How the last change ended, as the dialog says it. */
type ChangeOutcome = Pick<PackageChangeResult, 'ok' | 'message' | 'undo' | 'problems'>;

function TryAgain({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" className="link-btn" onClick={onClick}>
      Try again
    </button>
  );
}

function Cautions({ details, skip }: { details: PackageRegistryDetails; skip?: PackageCaution }) {
  const cautions = details.cautions.filter((c) => c !== skip);
  if (!cautions.length) return null;
  return (
    <ul className="packages-cautions" aria-label="Cautions">
      {cautions.map((c) => (
        <li key={c} className="packages-caution" data-caution={c}>
          <TriangleAlert aria-hidden="true" />
          <span>
            <strong>{CAUTIONS[c].label}.</strong> {c === 'deprecated' && details.deprecated ? details.deprecated : CAUTIONS[c].detail}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What the registry couldn't say, so the cautions it would give are unknown, with a way to ask again when it may help. */
function Missing({ details, onRetry }: { details: PackageRegistryDetails; onRetry: () => void }) {
  const { record, downloads, retry } = details.missing;
  if (!record && !downloads) return null;
  return (
    <p className="packages-missing">
      {[record, downloads].filter(Boolean).join(' ')} Some cautions may be unknown. {retry && <TryAgain onClick={onRetry} />}
    </p>
  );
}

function Links({ name, homepage, repository }: { name: string; homepage: string | null; repository: string | null }) {
  const link = (label: string, url: string) => (
    <button type="button" className="link-btn packages-link" onClick={() => open(url)}>
      {label} <ExternalLink aria-hidden="true" />
    </button>
  );
  return (
    <p className="packages-links">
      {homepage && link('Website', homepage)}
      {repository && link('Source', repository)}
      {link('npm', npmPage(name))}
    </p>
  );
}

const downloadsText = (n: number) => `${n.toLocaleString()} last week`;

/** Where the project uses a package, as Package Details asks for it: still being found, found, or why not. */
type UsageState = { state: 'loading' } | { state: 'done'; usage: PackageUsage } | { state: 'failed'; message: string };

/** What a spot is written in, as the author knows it: a code component by name, a script by its name, else the file. */
const spotFile = (s: PackageSpot) => (s.component ? s.component.name : s.script ? `package.json, the “${s.script}” script` : s.file);

/** Whether the code workspace opens a spot: a code component's, or a file of the kinds it opens (not JSX or Sass). */
const opens = (s: PackageSpot) => !!s.component || (s.kind !== 'script' && !codePathProblem(s.file));

/**
 * Open the code workspace at a spot: a code component in its own editor, a file of the project's own in the workspace's.
 * Where `all` has more places in the same one, they go along to be stepped through (#4630).
 */
const openSpot = (s: PackageSpot, all: PackageSpot[]) => {
  const places = new Map(
    all
      .filter((o) => opens(o) && o.component?.id === s.component?.id && (s.component || o.file === s.file))
      .sort((a, b) => a.line - b.line || a.column - b.column)
      .map((o) => [`${o.line}:${o.column}`, { line: o.line, column: o.column }])
  );
  const at = {
    kind: 'code-workspace' as const,
    line: s.line,
    column: s.column,
    ...(places.size > 1 ? { spots: [...places.values()] } : {})
  };
  setState({ modal: s.component ? { ...at, component: s.component.id } : { ...at, file: s.file } });
};

/**
 * Where the project's own files use the package (#4633), found offline: each spot a link into the code workspace, or
 * for a script, where it is. With none found, never that the package is unused: code can name a package in ways no
 * scan can follow, and a scan that stopped short says so.
 */
function PackageUses({ name, opening }: { name: string; opening: string }) {
  const [usage, setUsage] = useState<UsageState>({ state: 'loading' });
  const [asks, setAsks] = useState(0);
  // Why package.json couldn't be handed to the developer's code editor, when it couldn't.
  const [handOff, setHandOff] = useState<string | null>(null);
  const openManifest = () => {
    setHandOff(null);
    void api.project.openInEditor(opening, { kind: 'manifest' }).then(
      (r) => !r.ok && setHandOff(r.message),
      (e: Error) => setHandOff(e.message || String(e))
    );
  };
  useEffect(() => {
    let live = true;
    setUsage({ state: 'loading' });
    void api.project.packageUsage(opening, name).then(
      (r) => live && setUsage(r.ok ? { state: 'done', usage: r.usage } : { state: 'failed', message: r.message }),
      (e: Error) => live && setUsage({ state: 'failed', message: e.message || String(e) })
    );
    return () => {
      live = false;
    };
  }, [opening, name, asks]);
  return (
    <section className="packages-uses" aria-labelledby="packages-uses-head">
      <h4 id="packages-uses-head">Used in</h4>
      {usage.state === 'loading' ? (
        <p className="packages-uses-note">
          <Spinner decorative /> Finding where the project uses it…
        </p>
      ) : usage.state === 'failed' ? (
        <p className="packages-uses-note" role="alert">
          {usage.message} <TryAgain onClick={() => setAsks((n) => n + 1)} />
        </p>
      ) : usage.usage.spots.length ? (
        <>
          <ul className="packages-uses-list" aria-label={`Where the project uses ${name}`}>
            {usage.usage.spots.map((s, i) => (
              <li key={i} data-spot={`${s.file}:${s.line}:${s.column}`}>
                {s.kind === 'script' ? (
                  // package.json is no file the workspace opens: it goes to the developer's own code editor.
                  <button
                    type="button"
                    className="packages-use go"
                    aria-label={`Open package.json in your code editor, line ${s.line}, where the “${s.script}” script runs ${s.spec}`}
                    onClick={openManifest}
                  >
                    <FileCode aria-hidden="true" />
                    <span className="packages-use-file">{spotFile(s)}</span>
                    <span className="packages-use-at muted">line {s.line}</span>
                    <code className="packages-use-spec">{s.spec}</code>
                  </button>
                ) : !opens(s) ? (
                  <span className="packages-use">
                    <FileCode aria-hidden="true" />
                    <span className="packages-use-file">{spotFile(s)}</span>
                    <span className="packages-use-at muted">line {s.line}</span>
                    <code className="packages-use-spec">{s.spec}</code>
                  </span>
                ) : (
                  <button
                    type="button"
                    className="packages-use go"
                    aria-label={`Open ${spotFile(s)} at line ${s.line}, column ${s.column}, where it uses ${s.spec}`}
                    onClick={() => openSpot(s, usage.usage.spots)}
                  >
                    <FileCode aria-hidden="true" />
                    <span className="packages-use-file">{spotFile(s)}</span>
                    <span className="packages-use-at muted">line {s.line}</span>
                    <code className="packages-use-spec">{s.spec}</code>
                  </button>
                )}
              </li>
            ))}
          </ul>
          {handOff && (
            <p className="packages-uses-note failed" role="alert">
              {handOff}
            </p>
          )}
          {!usage.usage.complete && (
            <p className="packages-uses-note">Not all of the project’s code could be read here, so it may be used in other places too.</p>
          )}
        </>
      ) : (
        <p className="packages-uses-note">
          No direct use found.{' '}
          {usage.usage.complete
            ? 'Code can still load a package by a name it works out as it runs.'
            : 'Not all of the project’s code could be read here, so a use may be in a file or script that wasn’t read.'}
        </p>
      )}
    </section>
  );
}

/** What each step of a change to the packages is called (#4634). */
const STEP_LABELS: Record<PackageChangePhase, string> = {
  resolving: 'Resolving',
  installing: 'Installing tools',
  verifying: 'Verifying',
  restoring: 'Rolling back'
};

/** One side of a package's change: what package.json asks for, and what the lock settles on when that says more. */
function Version({ wanted, resolved }: { wanted: string | null; resolved: string | null }) {
  if (wanted === null) return <span className="packages-diff-none">None</span>;
  return (
    <>
      <span className="mono">{wanted}</span>
      {resolved && resolved !== wanted && <span className="packages-diff-locked">Locked at {resolved}</span>}
    </>
  );
}

const CHANGE_LABEL: Record<PackageDiffEntry['change'], string> = { added: 'Added', removed: 'Removed', changed: 'Changed' };

/**
 * A change to the packages as npm worked it out, before anything of the project changes (#4634): each package whose
 * entry changes, what package.json asks for and the lock settles on before and after, with major updates marked.
 */
function ChangeReview({ review, onApply, onDismiss }: { review: PackageReview; onApply: () => void; onDismiss: () => void }) {
  const majors = review.diff.filter((d) => d.major).length;
  return (
    <section className="packages-review" aria-labelledby="packages-review-head" data-testid="package-review">
      <h3 id="packages-review-head" tabIndex={-1}>
        {review.title}
      </h3>
      <p className="packages-note">npm worked this change out away from the project. Nothing in the project changes until you apply it.</p>
      {review.diff.length ? (
        <table className="packages-diff" aria-label="Version changes">
          <thead>
            <tr>
              <th scope="col">Package</th>
              <th scope="col">Now</th>
              <th scope="col">After</th>
            </tr>
          </thead>
          <tbody>
            {review.diff.map((d) => (
              <tr key={d.name} data-diff={d.name} data-change={d.change}>
                <th scope="row">
                  <span className="packages-diff-name">{d.name}</span>
                  {d.change !== 'changed' && <span className="badge">{CHANGE_LABEL[d.change]}</span>}
                  {d.major && <span className="badge packages-row-warn">Major update</span>}
                  {d.fromSection && (
                    <span className="packages-diff-locked">
                      Moves from {d.fromSection} to {d.section}
                    </span>
                  )}
                </th>
                <td>
                  <Version wanted={d.wantedBefore} resolved={d.resolvedBefore} />
                </td>
                <td>
                  <Version wanted={d.wantedAfter} resolved={d.resolvedAfter} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="packages-note">No package the project names changes: only packages they use do, in package-lock.json.</p>
      )}
      {majors > 0 && (
        <p className="packages-caution">
          <TriangleAlert aria-hidden="true" />
          <span>
            {majors === 1 ? 'A major update' : `${majors} major updates`} can change how a package works. After applying, the code
            components’ imports are checked, and the change rolls back if any no longer work.
          </span>
        </p>
      )}
      <div className="packages-actions">
        <button type="button" className="btn btn-sm btn-primary" onClick={onApply} data-autofocus>
          Apply change
        </button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onDismiss}>
          Cancel
        </button>
      </div>
    </section>
  );
}

/**
 * Package work under way (#4634): its steps, the one it is on, a stop while one is taken, and npm's output to show
 * or hide, as the main process sends it (cleaned of secrets, its newest 64 KiB).
 */
function ChangeProgress({
  title,
  steps,
  progress,
  cancelling,
  onCancel
}: {
  title: string;
  steps: PackageChangePhase[];
  progress: { phase: PackageChangePhase; log: string; trimmed: boolean; cancellable: boolean };
  cancelling: boolean;
  onCancel: () => void;
}) {
  const [showLog, setShowLog] = useState(false);
  const logId = useId();
  const logRef = useRef<HTMLPreElement>(null);
  const at = Math.max(0, steps.indexOf(progress.phase));
  // The newest output stays in view as it comes, as a terminal shows it.
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [progress.log, showLog]);
  return (
    <section className="packages-progress" aria-labelledby="packages-progress-head" data-testid="package-progress" aria-busy="true">
      <h3 id="packages-progress-head" tabIndex={-1}>
        {title}
      </h3>
      <progress className="packages-progress-bar" max={steps.length} value={at} aria-label={`Step ${at + 1} of ${steps.length}`} />
      <ol className="packages-steps">
        {steps.map((step, i) => (
          <li
            key={step}
            className={`packages-step${i < at ? ' done' : i === at ? ' active' : ''}`}
            aria-current={i === at ? 'step' : undefined}
            data-step={step}
          >
            <span className="packages-step-mark">{i < at ? <Check aria-hidden="true" /> : i === at ? <Spinner decorative /> : null}</span>
            {i < at && <span className="sr-only">Done: </span>}
            {STEP_LABELS[step]}
          </li>
        ))}
      </ol>
      <div className="packages-actions">
        <button
          type="button"
          className="btn btn-sm"
          aria-disabled={!progress.cancellable || cancelling || undefined}
          onClick={() => progress.cancellable && !cancelling && onCancel()}
        >
          {cancelling ? 'Canceling…' : 'Cancel'}
        </button>
        <button type="button" className="link-btn" aria-expanded={showLog} aria-controls={logId} onClick={() => setShowLog((v) => !v)}>
          {showLog ? 'Hide log' : 'Show log'}
        </button>
      </div>
      {!progress.cancellable && progress.phase === 'restoring' && (
        <p className="packages-note">The package files are being put back, which can’t be stopped.</p>
      )}
      {showLog && (
        <div className="packages-log-wrap">
          {progress.trimmed && <p className="packages-note">Older output isn’t shown.</p>}
          <pre id={logId} ref={logRef} className="packages-log" aria-label="npm output" tabIndex={0}>
            {progress.log || 'No output yet.'}
          </pre>
        </div>
      )}
    </section>
  );
}

/** A package the project has, as its own files say it, and what the registry says of the version set up when allowed. */
function InstalledDetails({
  p,
  opening,
  registryAllowed,
  update,
  advisories,
  actions
}: {
  p: ProjectPackage;
  opening: string;
  registryAllowed: boolean;
  /** Its update, as the last check for updates found it (#4632). */
  update: PackageUpdate | null;
  /** The advisories the last security check found for the version set up (#4632). */
  advisories: PackageAdvisory[];
  actions: ReactNode;
}) {
  const [online, setOnline] = useState<Lookup | null>(null);
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    setOnline(null);
    if (!registryAllowed) return;
    let live = true;
    setOnline({ state: 'loading' });
    void api.project.packageDetails(opening, p.name, p.installed ?? undefined).then(
      (r) => live && setOnline(lookupOf(r)),
      (e: Error) => live && setOnline(lookupFailed(e))
    );
    return () => {
      live = false;
      stopLookups(opening);
    };
  }, [opening, p.name, p.installed, registryAllowed, asks]);
  const details = online?.state === 'done' ? online.details : null;
  // A package not set up is described at npm's latest version, and said so.
  const latest = details?.version && details.version !== p.installed ? details.version : null;
  return (
    <section className="packages-details" aria-labelledby="packages-details-name" data-package={p.name}>
      <header className="packages-details-head">
        <h3 id="packages-details-name">{p.name}</h3>
        {p.tool && <span className="badge">Website tool</span>}
      </header>
      {(p.description ?? details?.description) && <p className="packages-description">{p.description ?? details?.description}</p>}
      <dl className="packages-facts">
        <dt>Asked for</dt>
        <dd className="mono">{p.wanted || 'Any version'}</dd>
        <dt>Set up</dt>
        <dd className="mono">{p.installed ?? 'Not set up yet'}</dd>
        {update && (
          <>
            <dt>Latest</dt>
            <dd>
              <span className="mono">{update.latest}</span>{' '}
              <span className={`badge${update.kind === 'major' ? ' amber' : ''}`}>{UPDATE_LABEL[update.kind]}</span>{' '}
              <button
                type="button"
                className="link-btn packages-link"
                aria-label={`Release notes for ${p.name}`}
                onClick={() => open(update.releases)}
              >
                Release notes <ExternalLink aria-hidden="true" />
              </button>
            </dd>
          </>
        )}
        <dt>License</dt>
        <dd>{p.license ?? details?.license ?? 'Not given'}</dd>
        {registryAllowed && (
          <>
            <dt>Downloads</dt>
            <dd>
              {online?.state === 'loading' ? (
                <Spinner decorative />
              ) : details?.weeklyDownloads != null ? (
                downloadsText(details.weeklyDownloads)
              ) : (
                'Unknown'
              )}
            </dd>
          </>
        )}
      </dl>
      {(p.warnings.length > 0 || p.installScripts) && (
        <ul className="packages-warnings" aria-label="Warnings">
          {p.warnings.map((w, i) => (
            <li key={i} className="packages-warning" data-warning={w.kind}>
              <CircleAlert aria-hidden="true" />
              <span>{warningText(w)}</span>
            </li>
          ))}
          {p.installScripts && (
            <li className="packages-caution" data-caution="install-scripts">
              <TriangleAlert aria-hidden="true" />
              <span>
                <strong>{CAUTIONS['install-scripts'].label}.</strong> {CAUTIONS['install-scripts'].detail}
              </span>
            </li>
          )}
        </ul>
      )}
      {advisories.length > 0 && <AdvisoryList advisories={advisories} label={`Security advisories for ${p.name}`} />}
      {details && latest && details.cautions.length > 0 && <p className="packages-note">What npm says of its latest version, {latest}:</p>}
      {details && <Cautions details={details} skip={p.installScripts && !latest ? 'install-scripts' : undefined} />}
      {details && <Missing details={details} onRetry={() => setAsks((n) => n + 1)} />}
      {online?.state === 'failed' && (
        <p className="packages-lookup-failed" role="alert">
          {online.message} {online.retry && <TryAgain onClick={() => setAsks((n) => n + 1)} />}
        </p>
      )}
      <Links name={p.name} homepage={p.homepage ?? details?.homepage ?? null} repository={p.repository ?? details?.repository ?? null} />
      <PackageUses name={p.name} opening={opening} />
      {actions && <div className="packages-actions">{actions}</div>}
    </section>
  );
}

type SearchState =
  | { state: 'idle' }
  | { state: 'loading' }
  | { state: 'done'; hits: PackageSearchHit[] }
  | { state: 'failed'; message: string; retry: boolean };

/**
 * Adding a package: searching the public npm registry once the author allows it for the project, each match with
 * the cautions of what the registry says of it at the version shown; or by name, with a version or tag, as npm reads
 * it. `onAdd` settles with whether it was added.
 */
function AddPackage({
  opening,
  registryAllowed,
  ownRegistry,
  held,
  onConsent,
  onAdd
}: {
  opening: string;
  registryAllowed: boolean;
  ownRegistry: boolean;
  held: boolean;
  onConsent: (allowed: boolean) => void;
  onAdd: (spec: string) => Promise<boolean>;
}) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<SearchState>({ state: 'idle' });
  const [lookups, setLookups] = useState<Record<string, Lookup>>({});
  const [asks, setAsks] = useState(0);
  const [spec, setSpec] = useState('');
  const specId = useId();
  // Each search is numbered: an answer to one since replaced is never shown.
  const asked = useRef(0);
  // Turned off, the search is forgotten: turned on again (or a turning off that failed), nothing is asked unasked.
  useEffect(() => {
    if (!registryAllowed) setQuery('');
  }, [registryAllowed]);

  useEffect(() => {
    const q = query.trim();
    const ask = ++asked.current;
    if (!registryAllowed || !q) return void setSearch({ state: 'idle' });
    setSearch({ state: 'loading' });
    let sent = false;
    const timer = setTimeout(() => {
      sent = true;
      void api.project.searchPackages(opening, q).then(
        (r: RegistryResult<PackageSearchHit[]>) => {
          if (ask !== asked.current) return;
          setSearch(r.ok ? { state: 'done', hits: r.value } : { state: 'failed', message: r.message, retry: r.retry });
        },
        (e: Error) => ask === asked.current && setSearch({ state: 'failed', message: e.message || String(e), retry: true })
      );
    }, SEARCH_DELAY);
    return () => {
      clearTimeout(timer);
      // A search replaced (or the registry turned off) is stopped, and the lookups of its matches with it.
      if (sent) stopLookups(opening);
    };
  }, [query, opening, registryAllowed, asks]);

  // What the registry says of each match, a few at a time, for this search alone.
  const hits = search.state === 'done' ? search.hits : null;
  const look = useRef<(hit: PackageSearchHit) => Promise<void>>(async () => {});
  useEffect(() => {
    setLookups({});
    if (!hits?.length) return;
    let live = true;
    look.current = async (hit) => {
      setLookups((l) => ({ ...l, [hit.name]: { state: 'loading' } }));
      const l = await api.project.packageDetails(opening, hit.name, hit.version).then(lookupOf, lookupFailed);
      if (live) setLookups((was) => ({ ...was, [hit.name]: l }));
    };
    const queue = [...hits];
    const next = async (): Promise<void> => {
      const hit = queue.shift();
      if (!hit || !live) return;
      await look.current(hit);
      return next();
    };
    for (let i = 0; i < LOOKUPS; i++) void next();
    return () => {
      live = false;
    };
  }, [hits, opening]);

  const status =
    search.state === 'loading'
      ? 'Searching npm…'
      : search.state === 'done'
        ? search.hits.length
          ? `${search.hits.length === 1 ? '1 package' : `${search.hits.length} packages`} found on npm.`
          : `npm has no packages that match “${query.trim()}”.`
        : '';

  return (
    <section className="packages-add" aria-labelledby="packages-add-head">
      <h3 id="packages-add-head">Add a package</h3>
      {registryAllowed ? (
        <>
          <div className={`search packages-search${query ? ' has-query' : ''}`}>
            <Search aria-hidden="true" />
            <input
              className="input"
              type="search"
              placeholder="Search npm"
              aria-label="Search npm"
              value={query}
              spellCheck={false}
              autoComplete="off"
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === 'Enter') e.preventDefault();
              }}
            />
            {query && (
              <Tooltip label="Clear">
                <button className="icon-btn sm search-clear" aria-label="Clear search" onClick={() => setQuery('')}>
                  <X />
                </button>
              </Tooltip>
            )}
          </div>
          <p className="sr-only" role="status">
            {status}
          </p>
          {search.state === 'loading' && (
            <p className="packages-searching" aria-hidden="true">
              <Spinner decorative /> Searching npm…
            </p>
          )}
          {search.state === 'failed' && (
            <p className="packages-lookup-failed" role="alert">
              {search.message} {search.retry && <TryAgain onClick={() => setAsks((n) => n + 1)} />}
            </p>
          )}
          {search.state === 'done' && !search.hits.length && (
            <p className="packages-none" aria-hidden="true">
              {status}
            </p>
          )}
          {search.state === 'done' && search.hits.length > 0 && (
            <ul className="packages-results" aria-label="Packages on npm">
              {search.hits.map((h) => {
                const l = lookups[h.name];
                return (
                  <li key={h.name} className="packages-result" data-result={h.name}>
                    <div className="packages-result-head">
                      <strong className="packages-result-name">{h.name}</strong>
                      <span className="mono packages-result-version">{h.version}</span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        aria-disabled={held || undefined}
                        aria-label={`Add ${h.name} ${h.version}`}
                        onClick={() => !held && void onAdd(`${h.name}@${h.version}`)}
                      >
                        Add
                      </button>
                    </div>
                    {h.description && <p className="packages-result-description">{h.description}</p>}
                    {l?.state === 'loading' && (
                      <p className="packages-result-meta">
                        <Spinner decorative /> Checking…
                      </p>
                    )}
                    {l?.state === 'done' && (
                      <>
                        <p className="packages-result-meta">
                          {l.details.weeklyDownloads != null && <span>{downloadsText(l.details.weeklyDownloads)}</span>}
                          {l.details.license && <span>{l.details.license}</span>}
                          <button type="button" className="link-btn packages-link" onClick={() => open(npmPage(h.name))}>
                            npm <ExternalLink aria-hidden="true" />
                          </button>
                        </p>
                        <Cautions details={l.details} />
                        <Missing details={l.details} onRetry={() => void look.current(h)} />
                      </>
                    )}
                    {l?.state === 'failed' && (
                      <p className="packages-result-meta">
                        {l.message} {l.retry && <TryAgain onClick={() => void look.current(h)} />}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {ownRegistry && (
            <p className="packages-note">
              This project’s npm settings (.npmrc) name a registry of their own, and packages are added from it: it may have other packages
              or versions than the public registry searched here.
            </p>
          )}
        </>
      ) : (
        <div className="packages-consent">
          <p>
            Search the public npm registry to find a package and see what to know before adding it. npm receives what you search for and the
            names of the packages you look at. Nothing is asked until you allow it, and only for this project.
          </p>
          <button type="button" className="btn btn-sm" onClick={() => onConsent(true)}>
            Allow searching npm for this project
          </button>
        </div>
      )}
      <form
        className="packages-by-name"
        onSubmit={(e) => {
          e.preventDefault();
          const typed = spec.trim();
          // What was typed stays until it is added, so a refused one can be corrected.
          if (typed && !held) void onAdd(typed).then((added) => added && setSpec((now) => (now.trim() === typed ? '' : now)));
        }}
      >
        <label className="field-label" htmlFor={specId}>
          Add by name
        </label>
        <span className="packages-by-name-row">
          <input
            id={specId}
            className="input sm mono"
            value={spec}
            placeholder="zod or zod@4.1.0"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            onChange={(e) => setSpec(e.target.value)}
          />
          <button type="submit" className="btn btn-sm" aria-disabled={held || !spec.trim() || undefined}>
            Add
          </button>
        </span>
      </form>
    </section>
  );
}

const matches = (p: ProjectPackage, filter: string) =>
  !filter || p.name.toLowerCase().includes(filter) || (p.description ?? '').toLowerCase().includes(filter);

/**
 * Packages (#4631), in Developer mode, for a project on this computer: the npm packages the project's code components
 * may import and the website's own tools, filtered by name, each with what its own files say and what may stop it
 * working; adding one, by searching the public npm registry once the author allows it for the project, or by name;
 * and updating, removing, or updating every one (#1480). Each change is shown as npm worked it out before it is made,
 * then made step by step with a stop, its output to read, a check of the code's imports after, and a rollback (#4634).
 */
export function PackagesDialog() {
  const opening = useStore((s) => s.snapshot?.workspaceKey ?? '');
  const readOnly = useStore((s) => !!s.snapshot?.readOnly);
  const runtimeState = useStore((s) => s.runtime.state);
  const [list, setList] = useState<ProjectPackages | null>(null);
  const [unread, setUnread] = useState<string | null>(null);
  // Taken back at the click: nothing more is asked while the change is saved.
  const [registryAllowed, setRegistryAllowed] = useState(false);
  const [filter, setFilter] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  // What the pane shows besides a change (#4632): the package chosen, adding one, the checks, or choosing updates.
  const [pane, setPane] = useState<'details' | 'add' | 'checks' | 'pick'>('details');
  const adding = pane === 'add';
  const [updatesState, setUpdatesState] = useState<CheckState>({ running: false, error: null });
  const [securityState, setSecurityState] = useState<CheckState>({ running: false, error: null });
  // A change to the packages (#4634): being worked out or made (`running`), or worked out and waiting to be applied.
  const [flow, setFlow] = useState<Flow>({ stage: 'idle' });
  const [progress, setProgress] = useState<PackageChangeProgress | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<ChangeOutcome | null>(null);
  // Said apart from the last change's result, so a failed consent never takes its Rollback away.
  const [consentError, setConsentError] = useState<string | null>(null);
  // The work whose progress is shown: an event of any other is never shown.
  const shownWork = useRef<string | null>(null);
  const works = useRef(0);
  const asked = useRef(0);
  // Turned off here: nothing is asked again until the author allows it again, even when saving that failed.
  const turnedOff = useRef(false);
  // Turning it off couldn't be saved: still on for the project, so the way to turn it off stays in reach.
  const [stopUnsaved, setStopUnsaved] = useState(false);
  const filterRef = useRef<HTMLInputElement>(null);
  const close = () => setState({ modal: null });

  const load = () => {
    const ask = ++asked.current;
    return api.project.packages().then(
      (r) => {
        if (ask !== asked.current) return;
        setList(r);
        setRegistryAllowed(r.registryAllowed && !turnedOff.current);
        setUnread(null);
      },
      (e: Error) => {
        if (ask !== asked.current) return;
        setList(null);
        setUnread(`The project’s packages couldn’t be read: ${e.message || String(e)}`);
      }
    );
  };
  // Read again as the tools finish being set up, so the versions shown are the ones the preview runs.
  useEffect(() => void load(), [opening, runtimeState]);
  // Nothing asked of the registry outlives the dialog, nor does a change waiting to be applied.
  // The opening the dialog is open for: a consent saved after it closed, or after another project opened, starts no
  // check (#4632).
  const live = useRef<string | null>(opening);
  useEffect(() => {
    live.current = opening;
    return () => {
      live.current = null;
      stopLookups(opening);
      void api.project.cancelPackageChecks(opening).catch(() => undefined);
      void api.project.cancelPackageChange(opening).catch(() => undefined);
    };
  }, [opening]);
  // Where the change shown has got to.
  useEffect(
    () =>
      api.on('packages:progress', (p: PackageChangeProgress) => {
        if (p.opening === opening && p.id === shownWork.current) setProgress(p);
      }),
    [opening]
  );

  // The first package with warnings is shown as it opens, else the first of the project's own, else the first tool.
  useEffect(() => {
    if (!list || (selected && list.packages.some((p) => p.name === selected))) return;
    const first = list.packages.find((p) => p.warnings.length) ?? list.packages[0];
    setSelected(first?.name ?? null);
  }, [list, selected]);

  const changeable = !readOnly && !!list && !list.locked;
  const held = flow.stage !== 'idle';
  /** Focus goes to the filter when the control that was clicked went with the change, never nowhere. */
  const refocus = () =>
    requestAnimationFrame(() => {
      if (focusLost()) filterRef.current?.focus();
    });
  // The control that started a change is hidden while it runs or waits: focus goes to what replaced it.
  useEffect(() => {
    if (flow.stage === 'idle') return;
    const id = flow.stage === 'review' ? 'packages-review-head' : 'packages-progress-head';
    requestAnimationFrame(() => {
      if (focusLost()) document.getElementById(id)?.focus();
    });
  }, [flow.stage]);
  /** Start package work, shown from here on: settles with its answer, or the error it failed with. */
  const run = async <T,>(title: string, kind: Extract<Flow, { stage: 'running' }>['kind'], ask: (id: string) => Promise<T>) => {
    const id = `packages-${Date.now()}-${++works.current}`;
    shownWork.current = id;
    setProgress(null);
    setCancelling(false);
    setResult(null);
    setFlow({ stage: 'running', id, title, kind });
    return ask(id);
  };
  /** Work a change out: a review is shown to apply, else what came of it. Settles with whether it was made at once. */
  const change = async (c: PackageChange, title: string): Promise<boolean> => {
    if (held) return false;
    try {
      const r = await run(title, 'review', (id) => api.project.reviewPackageChange(c, opening, id));
      if (r.ok && r.review) {
        setFlow({ stage: 'review', review: r.review, fromAdd: 'add' in c });
        return false;
      }
      setResult({ ok: r.ok, message: r.message ?? 'Nothing was changed.' });
      setFlow({ stage: 'idle' });
      refocus();
      return r.ok;
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message || String(e) });
      setFlow({ stage: 'idle' });
      refocus();
      return false;
    }
  };
  /** Make (or roll back) a change, holding every control until the list is read again. */
  const make = async (title: string, kind: 'apply' | 'rollback', ask: (id: string) => Promise<PackageChangeResult>, fromAdd = false) => {
    try {
      const r = await run(title, kind, ask);
      setResult(r);
      if (r.ok && fromAdd) setPane('details');
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message || String(e) });
    } finally {
      // Held until the list is read again, so a control of a package just removed can't act twice.
      await load();
      shownWork.current = null;
      setFlow({ stage: 'idle' });
      refocus();
    }
  };
  const apply = (review: PackageReview, fromAdd: boolean) =>
    void make(review.title, 'apply', (id) => api.project.applyPackageChange(opening, review.token, id), fromAdd);
  const rollback = (undo: string) =>
    void make('Rolling the change back', 'rollback', (id) => api.project.rollbackPackageChange(opening, undo, id));
  const dismiss = () => {
    void api.project.cancelPackageChange(opening).catch(() => undefined);
    setFlow({ stage: 'idle' });
    setResult({ ok: true, message: 'The change wasn’t applied. Nothing was changed.' });
    refocus();
  };
  const cancel = () => {
    if (flow.stage !== 'running') return;
    setCancelling(true);
    void api.project.cancelPackageChange(opening, flow.id).catch(() => undefined);
  };
  /** Focus `id` (a heading) when the control that had focus went with a change of the pane. */
  const focusHead = (id: string) =>
    requestAnimationFrame(() => {
      if (focusLost()) document.getElementById(id)?.focus();
    });
  /** Show the checks (#4632), their first heading taking focus when the control clicked went. */
  const showChecks = () => {
    if (held) return;
    setPane('checks');
    focusHead('packages-updates-head');
  };
  /** Run a check (#4632), then read the list again, which carries its answer for the files it read. */
  const runCheck = async (
    kind: 'updates' | 'advisories',
    set: (s: CheckState | ((was: CheckState) => CheckState)) => void
  ): Promise<void> => {
    if (live.current !== opening) return;
    set({ running: true, error: null });
    focusHead(kind === 'updates' ? 'packages-updates-head' : 'packages-security-head');
    try {
      const r = kind === 'updates' ? await api.project.checkPackageUpdates(opening) : await api.project.checkPackageAdvisories(opening);
      set({ running: false, error: r.ok ? null : { message: r.message, retry: r.retry } });
    } catch (e) {
      set({ running: false, error: { message: (e as Error).message || String(e), retry: true } });
    }
    await load();
  };
  const checkUpdates = () => void runCheck('updates', setUpdatesState);
  const checkSecurity = () => void runCheck('advisories', setSecurityState);
  /** Allow looking packages up on npm for the project, then check for updates at once (#4632). */
  const allowUpdates = async () => {
    if ((await consent(true)) && live.current === opening) checkUpdates();
  };
  /** Allow the security check for the project, or turn it off (#4632): kept apart from looking packages up. */
  const securityConsent = async (allowed: boolean) => {
    setSecurityState({ running: false, error: null });
    try {
      const r = await api.project.setPackageAdvisoryConsent(opening, allowed);
      if (!r.ok) setSecurityState({ running: false, error: { message: r.message ?? 'Nothing was changed.', retry: false } });
      else if (r.allowed && allowed && live.current === opening) return void (await runCheck('advisories', setSecurityState));
    } catch (e) {
      setSecurityState({ running: false, error: { message: (e as Error).message || String(e), retry: false } });
    }
    await load();
    refocus();
  };
  const consent = async (allowed: boolean): Promise<boolean> => {
    turnedOff.current = !allowed;
    if (!allowed) {
      setRegistryAllowed(false);
      stopLookups(opening);
    }
    let saved = false;
    setConsentError(null);
    try {
      const r = await api.project.setPackageRegistryConsent(opening, allowed);
      saved = r.ok && r.allowed === allowed;
      if (!r.ok) setConsentError(r.message ?? 'Nothing was changed.');
    } catch (e) {
      setConsentError((e as Error).message || String(e));
    }
    setStopUnsaved(!allowed && !saved);
    if (!allowed) setUpdatesState({ running: false, error: null });
    await load();
    // The control that was clicked may have gone with the change: focus goes to the filter, never nowhere.
    refocus();
    return saved;
  };

  const f = filter.trim().toLowerCase();
  const own = useMemo(() => (list?.packages ?? []).filter((p) => !p.tool && matches(p, f)), [list, f]);
  const tools = useMemo(() => (list?.packages ?? []).filter((p) => p.tool && matches(p, f)), [list, f]);
  const current = list?.packages.find((p) => p.name === selected) ?? null;
  const warned = (list?.packages ?? []).filter((p) => p.warnings.length).length;
  // The last checks' answers (#4632), while each is allowed: updates of the project's own packages still set up at the
  // version checked, and the advisories for the version set up.
  const updates = registryAllowed
    ? (list?.updates?.updates ?? []).filter((u) => list?.packages.some((p) => !p.tool && p.name === u.name && p.installed === u.installed))
    : [];
  const updateOf = (p: ProjectPackage) => updates.find((u) => u.name === p.name && u.installed === p.installed) ?? null;
  const advisoriesOf = (p: ProjectPackage) =>
    (list?.advisories?.advisories ?? []).filter((a) => a.name === p.name && p.installed !== null && a.versions.includes(p.installed));
  const advisoryCount = list?.advisories?.advisories.length ?? 0;
  const majors = updates.filter((u) => u.kind === 'major').length;
  const openPicker = () => {
    if (held || !changeable || !updates.length) return;
    setPane('pick');
    requestAnimationFrame(() => document.getElementById('packages-picker-head')?.focus());
  };

  const row = (p: ProjectPackage) => (
    <li key={p.name}>
      <button
        type="button"
        className="packages-row"
        aria-pressed={pane === 'details' && selected === p.name}
        aria-disabled={held || undefined}
        data-package-row={p.name}
        onClick={() => {
          // Held while a change runs or waits to be applied: the pane it came from stays as it was.
          if (held) return;
          setSelected(p.name);
          setPane('details');
        }}
      >
        <span className="packages-row-name">{p.name}</span>
        <span className="packages-row-version mono">{p.installed ?? (p.wanted ? `${p.wanted}, not set up` : 'Not set up')}</span>
        {(() => {
          const worst = worstSeverity(advisoriesOf(p));
          const update = updateOf(p);
          if (!p.warnings.length && !worst && !update) return null;
          return (
            <span className="packages-row-badges">
              {worst && (
                <span className={`badge ${severityBadge(worst)}`} data-severity={worst}>
                  <ShieldAlert aria-hidden="true" /> {SEVERITY_LABEL[worst]}
                  <span className="sr-only"> security advisory</span>
                </span>
              )}
              {update && (
                <span className={`badge${update.kind === 'major' ? ' amber' : ''}`} data-update-kind={update.kind}>
                  {UPDATE_LABEL[update.kind]}
                  <span className="sr-only"> update to {update.latest}</span>
                </span>
              )}
              {p.warnings.length > 0 && (
                <span className="badge packages-row-warn">
                  <CircleAlert aria-hidden="true" /> {p.warnings.length === 1 ? '1 warning' : `${p.warnings.length} warnings`}
                </span>
              )}
            </span>
          );
        })()}
      </button>
    </li>
  );

  const actions =
    current && !current.tool && changeable ? (
      <>
        {updateOf(current) && (
          <button className="btn btn-sm" aria-disabled={held || undefined} onClick={openPicker}>
            Review updates
          </button>
        )}
        <button
          className="btn btn-sm btn-ghost"
          aria-disabled={held || undefined}
          onClick={() => void change({ remove: current.name }, `Remove “${current.name}”`)}
        >
          Remove
        </button>
      </>
    ) : null;

  let lists: ReactNode;
  if (unread)
    lists = (
      <p className="packages-none">
        <button type="button" className="btn btn-sm" onClick={() => void load()}>
          Read them again
        </button>
      </p>
    );
  else if (!list)
    lists = (
      <p className="packages-none">
        <Spinner decorative /> Reading the project’s packages…
      </p>
    );
  else
    lists = (
      <>
        <div className="packages-group-row">
          <h3 className="packages-group">Project packages</h3>
        </div>
        {own.length ? (
          <ul className="packages-list" aria-label="Project packages">
            {own.map(row)}
          </ul>
        ) : (
          <p className="packages-none">{f ? 'No project packages match.' : 'No packages yet. Add one to import it in a code component.'}</p>
        )}
        <h3 className="packages-group">
          <Wrench aria-hidden="true" /> Website tools
        </h3>
        {tools.length ? (
          <ul className="packages-list" aria-label="Website tools">
            {tools.map(row)}
          </ul>
        ) : (
          <p className="packages-none">{f ? 'No website tools match.' : 'None.'}</p>
        )}
      </>
    );

  return (
    <Modal
      title="Packages"
      icon={<Package aria-hidden="true" />}
      onClose={close}
      wide
      footer={
        <button className="btn" onClick={close}>
          Close
        </button>
      }
    >
      <div className="packages" data-testid="packages">
        <div className="packages-tools">
          <div className={`search packages-filter${filter ? ' has-query' : ''}`}>
            <Search aria-hidden="true" />
            <input
              ref={filterRef}
              className="input"
              type="search"
              placeholder="Filter packages"
              aria-label="Filter packages"
              value={filter}
              spellCheck={false}
              autoComplete="off"
              onChange={(e) => setFilter(e.target.value)}
            />
          </div>
          {list && (
            <button
              type="button"
              className="btn btn-sm"
              aria-pressed={pane === 'checks' || pane === 'pick'}
              aria-disabled={held || undefined}
              onClick={() => !held && setPane((v) => (v === 'checks' || v === 'pick' ? 'details' : 'checks'))}
            >
              <ShieldAlert aria-hidden="true" /> Updates and security
            </button>
          )}
          {changeable && (
            <button
              type="button"
              className="btn btn-sm"
              aria-pressed={adding}
              aria-disabled={held || undefined}
              onClick={() => !held && setPane((v) => (v === 'add' ? 'details' : 'add'))}
            >
              <PackagePlus aria-hidden="true" /> Add package
            </button>
          )}
        </div>
        {list?.locked && !readOnly && <p className="packages-locked">{list.locked}</p>}
        {unread && (
          <p className="field-error" role="alert">
            {unread}
          </p>
        )}
        {warned > 0 && (
          <p className="packages-summary">
            <CircleAlert aria-hidden="true" /> {warned === 1 ? '1 package has' : `${warned} packages have`} warnings: choose one to see why.
          </p>
        )}
        {(advisoryCount > 0 || updates.length > 0) && pane !== 'checks' && pane !== 'pick' && (
          <p className="packages-summary" data-testid="checks-summary">
            {advisoryCount > 0 && (
              <>
                <ShieldAlert aria-hidden="true" /> {advisoryCount === 1 ? '1 security advisory' : `${advisoryCount} security advisories`}:{' '}
                {severityCounts(list!.advisories!.advisories)}.{' '}
              </>
            )}
            {updates.length > 0 && (
              <>
                {updates.length === 1 ? '1 update available' : `${updates.length} updates available`}
                {majors > 0 ? `, ${majors} major` : ''}.{' '}
              </>
            )}
            <button type="button" className="link-btn" aria-disabled={held || undefined} onClick={showChecks}>
              Show updates and security
            </button>
          </p>
        )}
        <div className="packages-body">
          <div className="packages-column">{lists}</div>
          <div className="packages-pane">
            {flow.stage === 'review' ? (
              <ChangeReview review={flow.review} onApply={() => apply(flow.review, flow.fromAdd)} onDismiss={dismiss} />
            ) : flow.stage === 'running' ? (
              <ChangeProgress
                title={flow.title}
                steps={
                  flow.kind === 'rollback'
                    ? ['restoring']
                    : ['resolving', 'installing', progress?.phase === 'restoring' ? 'restoring' : 'verifying']
                }
                progress={progress ?? { phase: FIRST_STEP[flow.kind], log: '', trimmed: false, cancellable: flow.kind !== 'rollback' }}
                cancelling={cancelling}
                onCancel={cancel}
              />
            ) : null}
            {/* Kept while a change runs, hidden, so what was typed to add stays to correct when it is refused. */}
            <div className="packages-pane-body" hidden={flow.stage !== 'idle'}>
              {pane === 'pick' && changeable && updates.length ? (
                <UpdatePicker
                  key={list?.updates?.checkedAt}
                  updates={updates}
                  onCancel={showChecks}
                  onReview={(specs, n) =>
                    void change(
                      { update: specs },
                      n === 1 ? `Update “${specs[0].slice(0, specs[0].lastIndexOf('@'))}”` : `Update ${n} packages`
                    )
                  }
                />
              ) : pane === 'checks' || pane === 'pick' ? (
                <>
                  <UpdatesCheck
                    check={list?.updates ? { ...list.updates, updates } : null}
                    state={updatesState}
                    registryAllowed={registryAllowed}
                    canChange={changeable}
                    held={held}
                    onAllow={() => void allowUpdates()}
                    onCheck={checkUpdates}
                    onReview={openPicker}
                  />
                  <SecurityCheck
                    check={list?.advisories ?? null}
                    state={securityState}
                    allowed={!!list?.advisoriesAllowed}
                    held={held}
                    onAllow={() => void securityConsent(true)}
                    onCheck={checkSecurity}
                    onTurnOff={() => void securityConsent(false)}
                  />
                </>
              ) : adding && changeable ? (
                <AddPackage
                  opening={opening}
                  registryAllowed={registryAllowed}
                  ownRegistry={!!list?.ownRegistry}
                  held={held}
                  onConsent={(allowed) => void consent(allowed)}
                  onAdd={(spec) => change({ add: spec }, `Add “${spec}”`)}
                />
              ) : current ? (
                <InstalledDetails
                  key={current.name}
                  p={current}
                  opening={opening}
                  registryAllowed={registryAllowed}
                  update={updateOf(current)}
                  advisories={advisoriesOf(current)}
                  actions={actions}
                />
              ) : (
                list && <p className="packages-none">Choose a package to see its details.</p>
              )}
              {current?.tool && pane === 'details' && (
                <p className="packages-note">The website’s own tools stay at the versions the site was made with.</p>
              )}
            </div>
          </div>
        </div>
        {consentError && (
          <p className="packages-result-line failed" role="alert" data-testid="consent-error">
            <CircleAlert aria-hidden="true" /> {consentError}
          </p>
        )}
        {stopUnsaved && !registryAllowed && list?.registryAllowed && (
          <p className="packages-consent-off">
            Looking packages up on npm is still on for this project, as saved. Nothing more is looked up here until you allow it again.{' '}
            <button type="button" className="link-btn" onClick={() => void consent(false)}>
              Stop looking packages up on npm
            </button>
          </p>
        )}
        {registryAllowed && (
          <p className="packages-consent-off">
            Looking packages up on npm is on for this project: npm receives what you search for and the names of the packages shown.{' '}
            <button type="button" className="link-btn" onClick={() => void consent(false)}>
              Stop looking packages up on npm
            </button>
          </p>
        )}
        <p className="sr-only" role="status">
          {flow.stage === 'running'
            ? `${flow.title}: ${STEP_LABELS[progress?.phase ?? FIRST_STEP[flow.kind]]}.`
            : flow.stage === 'review'
              ? `${flow.review.title}: review the change, then apply it.`
              : (result?.message ?? '')}
        </p>
        {flow.stage === 'idle' && result && (
          <div className={`packages-result-line${!result.ok ? ' failed' : ''}`}>
            {result.ok ? <Check aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
            <div className="packages-result-text">
              <p>{result.message}</p>
              {!!result.problems?.length && (
                <ul className="packages-problems" aria-label="Problems found">
                  {result.problems.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              )}
            </div>
            {result.undo && changeable && (
              <button type="button" className="btn btn-sm" onClick={() => rollback(result.undo!)}>
                <RotateCcw aria-hidden="true" /> Rollback
              </button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
