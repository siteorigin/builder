/**
 * The code workspace's checks (#1483): compile every Svelte file of the site and of the project's own code, run the
 * project's own tests (its package.json `test` script, as `npm test` runs it), and read what the preview's server and
 * the previewed page reported, all without leaving the app. Checks run in the main process, which sends their progress
 * (`project-check:update`); they go on while the workspace is closed, and a workspace opened again shows them.
 */
import { useEffect, useRef, useState } from 'react';
import { CircleAlert, CircleCheck, CircleSlash, Play, Square, TriangleAlert } from 'lucide-react';
import type { PreviewLogLine, ProjectCheckRun, ProjectCheckTask } from '@shared/code-workspace';
import { defFile } from '@shared/component-paths';
import { api, useStore } from '../store';
import { Tooltip } from '../components/Tooltip';
import { Spinner, Tabs } from '../components/ui';
import type { WorkspaceFile } from './CodeWorkspace';
import type { PreviewIssue } from './WorkspacePreview';

/** A check's run as the main process sent it, or null for anything else. */
const runOf = (r: unknown): ProjectCheckRun | null => {
  const v = r as ProjectCheckRun | null;
  return v &&
    typeof v.runId === 'string' &&
    (v.task === 'svelte' || v.task === 'test') &&
    Array.isArray(v.lines) &&
    Array.isArray(v.problems)
    ? v
    : null;
};

/** How often the preview log is read while it is on screen. */
const LOG_POLL_MS = 1500;
/** The most lines of the preview's log the panel keeps. */
const LOG_LINES = 300;

export type ChecksTab = 'svelte' | 'test' | 'log';
type Tab = ChecksTab;

/** What failed in the checks, for the workspace to say while they are put away: how many kinds, and in words. */
export interface ChecksStatus {
  failing: number;
  text: string;
  /** How the run that ended last ended, to be said once. */
  announce: string;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The checks stay with the workspace while put away (`shown` false), so a run that ends meanwhile is still told
 * (`onStatus`) and is there when they show again.
 */
export function WorkspaceChecks({
  shown,
  tab,
  onTab,
  opening,
  issues,
  onOpen,
  own,
  listed,
  dirty,
  changedAt,
  onStatus
}: {
  shown: boolean;
  tab: ChecksTab;
  onTab: (tab: ChecksTab) => void;
  opening: string | null;
  issues: PreviewIssue[];
  /** Open a problem's file, at its line. */
  onOpen: (f: WorkspaceFile, line?: number, spots?: { line: number }[]) => void;
  /** The project's own files the workspace lists: a problem in one of them opens it. */
  own: ReadonlySet<string>;
  /** The listing of the project's own files is whole: a Svelte file outside it is one the site makes. */
  listed: boolean;
  /** The open file has edits not saved yet, which the checks, run on the saved files, leave out. */
  dirty: boolean;
  /** When the files last changed (a save, or a newer version on disk): a run started before it is out of date. */
  changedAt: number;
  onStatus: (status: ChecksStatus) => void;
}) {
  // Once the strip is open, its height holds as its tabs change, so the tabs stay under the pointer and the code
  // above stays put; it is measured again the next time the strip opens.
  const strip = useRef<HTMLElement>(null);
  const [held, setHeld] = useState<number | null>(null);
  useEffect(() => {
    if (!shown) setHeld(null);
  }, [shown]);
  const setTab = (next: ChecksTab) => {
    // never below the strip's least height, so test output still has lines to show.
    if (shown && next !== tab && strip.current) setHeld((h) => h ?? Math.max(170, strip.current!.getBoundingClientRect().height));
    onTab(next);
  };
  const [runs, setRuns] = useState<Partial<Record<ProjectCheckTask, ProjectCheckRun>>>({});
  const [refused, setRefused] = useState<Partial<Record<ProjectCheckTask, string>>>({});
  const runtime = useStore((s) => s.runtime);
  const components = useStore((s) => s.snapshot?.state.components);
  // How each run that ends while the workspace is open ended, to be said once: each run by its ID, a repeat of the
  // same result included; runs that ended before it opened are shown, not said.
  const [announce, setAnnounce] = useState('');
  const said = useRef(new Set<string>());

  useEffect(() => {
    if (!opening) return;
    let current = true;
    const take = (run: ProjectCheckRun) =>
      setRuns((was) => (was[run.task] && was[run.task]!.startedAt > run.startedAt ? was : { ...was, [run.task]: run }));
    void (async () => {
      let list: unknown;
      try {
        list = await api.project.checks(opening);
      } catch {
        return;
      }
      if (!current || !Array.isArray(list)) return;
      // Newest first: the newest of each kind is the one shown.
      for (const r of [...list].reverse()) {
        const run = runOf(r);
        if (run) take(run);
      }
    })();
    const off = api.on('project-check:update', (r) => {
      const run = runOf(r);
      if (!current || !run || run.opening !== opening) return;
      take(run);
      if (run.status !== 'running' && !said.current.has(run.runId)) {
        said.current.add(run.runId);
        const text = `${run.task === 'svelte' ? 'Svelte check' : 'Tests'}: ${run.summary ?? run.status}`;
        // The same words again are a change all the same, so a repeated result is said again.
        setAnnounce((was) => (was === text ? `${text}\u00a0` : text));
      }
    });
    return () => {
      current = false;
      if (typeof off === 'function') off();
    };
  }, [opening]);

  const start = async (task: ProjectCheckTask) => {
    if (!opening) return;
    setRefused((r) => ({ ...r, [task]: undefined }));
    let r: Awaited<ReturnType<typeof api.project.runCheck>>;
    try {
      r = await api.project.runCheck(opening, task);
    } catch {
      r = { ok: false, message: 'The check could not be started.' };
    }
    if (r && r.ok === true && runOf(r.run)) setRuns((was) => ({ ...was, [task]: r.run }));
    else setRefused((was) => ({ ...was, [task]: r && r.ok === false ? r.message : 'The check could not be started.' }));
  };
  const stop = async (run: ProjectCheckRun) => {
    if (!opening) return;
    try {
      await api.project.stopCheck(opening, run.runId);
    } catch {
      // A run that already ended has nothing to stop.
    }
  };

  /**
   * Where a problem's file opens, when the workspace opens it (a code component's, or the project's own), and the name
   * it goes by there: a code component by its own name.
   */
  const fileFor = (path: string | undefined): { target: WorkspaceFile; name: string } | null => {
    if (!path) return null;
    const def = Object.values(components ?? {}).find((d) => d.kind === 'code' && d.owner === 'project' && defFile(d) === path);
    if (def) return { target: { kind: 'component', definitionId: def.id }, name: def.name };
    return own.has(path) ? { target: { kind: 'file', path }, name: path } : null;
  };

  /** A Svelte file the site makes from its pages: outside the project's own files, with the whole listing read, and no pack's component. */
  const made = (path?: string) =>
    !!path &&
    listed &&
    path.endsWith('.svelte') &&
    !own.has(path) &&
    !Object.values(components ?? {}).some((d) => d.kind === 'code' && defFile(d) === path);

  const errors = issues.length + (runtime.state === 'error' ? 1 : 0);
  const failed = (r?: ProjectCheckRun) => r?.status === 'failed' || r?.status === 'timed-out';
  const svelteCount = failed(runs.svelte) ? runs.svelte!.problems.length : 0;
  const failing = [
    failed(runs.svelte) ? (svelteCount ? plural(svelteCount, 'Svelte problem') : 'the Svelte check failed') : '',
    failed(runs.test) ? (runs.test!.status === 'timed-out' ? 'the tests timed out' : 'tests failed') : '',
    errors ? plural(errors, 'preview error') : ''
  ].filter(Boolean);
  const status = failing.join(', ');
  const told = useRef(onStatus);
  told.current = onStatus;
  useEffect(
    () => told.current({ failing: failing.length, text: status ? status[0].toUpperCase() + status.slice(1) : '', announce }),
    [failing.length, status, announce]
  );
  const when = { dirty, changedAt };
  return (
    <section
      className={`cw-checks${held ? ' held' : ''}`}
      aria-label="Checks"
      hidden={!shown}
      ref={strip}
      style={held ? { height: held } : undefined}
    >
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        label="Checks"
        idBase="cw-checks"
        keepMounted
        panelClassName="cw-checks-panel"
        options={[
          {
            value: 'svelte',
            label: 'Svelte check',
            icon: <RunMark run={runs.svelte} />,
            extra: <TabCount n={svelteCount} what="problem" />,
            panel: () => (
              <SvelteCheck
                run={runs.svelte}
                refused={refused.svelte}
                when={when}
                onRun={() => void start('svelte')}
                onOpen={onOpen}
                fileFor={fileFor}
                made={made}
              />
            )
          },
          {
            value: 'test',
            label: 'Tests',
            icon: <RunMark run={runs.test} />,
            panel: () => (
              <TestRun
                run={runs.test}
                refused={refused.test}
                when={when}
                visible={shown && tab === 'test'}
                onRun={() => void start('test')}
                onStop={(run) => void stop(run)}
              />
            )
          },
          {
            value: 'log',
            label: 'Preview log',
            icon: errors ? <CircleAlert className="cw-run-mark failed" aria-hidden="true" /> : undefined,
            extra: <TabCount n={errors} what="error" />,
            panel: () => <PreviewLog opening={opening} visible={shown && tab === 'log'} issues={issues} />
          }
        ]}
      />
    </section>
  );
}

/** A tab's count of what is wrong, read with its name ("Svelte check, 3 problems"). */
function TabCount({ n, what }: { n: number; what: string }) {
  if (!n) return null;
  return (
    <>
      <span className="cw-tab-count" aria-hidden="true">
        {n}
      </span>
      <span className="sr-only">, {plural(n, what)}</span>
    </>
  );
}

/** How a check's last run ended, as a mark before its tab's name, said in words to a screen reader. */
function RunMark({ run }: { run?: ProjectCheckRun }) {
  if (!run) return null;
  if (run.status === 'running')
    return (
      <>
        <Spinner decorative />
        <span className="sr-only">Running: </span>
      </>
    );
  const Icon = run.status === 'passed' ? CircleCheck : run.status === 'failed' || run.status === 'timed-out' ? CircleAlert : CircleSlash;
  const word =
    run.status === 'passed'
      ? 'Passed'
      : run.status === 'failed'
        ? 'Failed'
        : run.status === 'timed-out'
          ? 'Timed out'
          : run.status === 'cancelled'
            ? 'Stopped'
            : 'Not run';
  return (
    <>
      <Icon className={`cw-run-mark ${run.status}`} aria-hidden="true" />
      <span className="sr-only">{word}: </span>
    </>
  );
}

/** What a run's result is measured against: the open file's unsaved edits, and when a save last landed. */
interface RunWhen {
  dirty: boolean;
  changedAt: number;
}

/** How the check's last run went. Said aloud by the workspace's own status, not here: this tab may be hidden. */
function Summary({ run, refused, idle, when }: { run?: ProjectCheckRun; refused?: string; idle: string; when: RunWhen }) {
  if (refused)
    return (
      <p className="cw-check-summary failed" role="alert">
        <CircleAlert aria-hidden="true" /> {refused}
      </p>
    );
  if (!run) return <p className="cw-check-summary">{idle}</p>;
  if (run.status === 'running')
    return (
      <p className="cw-check-summary">
        <Spinner decorative /> <span>{run.task === 'svelte' ? 'Compiling…' : 'Running the tests…'}</span>
      </p>
    );
  // A run from before the last save ran on files that changed since; one while edits are unsaved, on the saved files.
  const since = when.changedAt > run.startedAt ? ', before the files last changed' : when.dirty ? ', on the saved files' : '';
  return (
    <p className={`cw-check-summary ${run.status}`}>
      {run.status === 'passed' ? (
        <CircleCheck aria-hidden="true" />
      ) : run.status === 'failed' || run.status === 'timed-out' ? (
        <CircleAlert aria-hidden="true" />
      ) : (
        <CircleSlash aria-hidden="true" />
      )}
      <span>
        {run.summary}
        {run.endedAt && (
          <span className="cw-check-when">
            {' '}
            at {new Date(run.endedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            {since}
          </span>
        )}
      </span>
    </p>
  );
}

function SvelteCheck({
  run,
  refused,
  when,
  onRun,
  onOpen,
  fileFor,
  made
}: {
  run?: ProjectCheckRun;
  refused?: string;
  when: RunWhen;
  onRun: () => void;
  onOpen: (f: WorkspaceFile, line?: number, spots?: { line: number }[]) => void;
  fileFor: (path?: string) => { target: WorkspaceFile; name: string } | null;
  made: (path?: string) => boolean;
}) {
  const running = run?.status === 'running';
  /** The lines of a file with problems, to step through once one of them is opened (#4630). */
  const linesIn = (file?: string) =>
    [...new Set(run?.problems.flatMap((p) => (p.file === file && p.line ? [p.line] : [])))].sort((a, b) => a - b).map((line) => ({ line }));
  return (
    <div className="cw-check">
      <div className="cw-check-head">
        <Summary
          run={run}
          refused={refused}
          when={when}
          idle="Compiles every Svelte file of the site and of your own code, as the website’s build does, saved versions only."
        />
        {/* Unavailable while it runs, and still where focus was: a keyboard press is not thrown back to the dialog. */}
        <button type="button" className="btn btn-sm" onClick={() => !running && onRun()} aria-disabled={running || undefined}>
          <Play aria-hidden="true" /> {run ? 'Check again' : 'Check Svelte files'}
        </button>
      </div>
      {!!run?.problems.length && (
        <ul className="cw-check-problems">
          {run.problems.map((p, i) => {
            const found = fileFor(p.file);
            const where = `${found?.name ?? p.file ?? ''}${p.line ? `:${p.line}` : ''}`;
            // What the message is about first, as a code editor's problems list has it; where it is after, a jump
            // where the workspace opens the file and plain where it does not (a page the site makes).
            const row = (
              <>
                <CircleAlert className="cw-problem-mark" aria-hidden="true" />
                <span className="cw-problem-text">{p.message}</span>
                {/* A file of the site's own making (a page's route) is fixed where it is made, not here. */}
                {!found && made(p.file) && <span className="badge cw-problem-kind">Generated</span>}
                {where && <span className={`cw-problem-at mono${found ? ' go' : ''}`}>{where}</span>}
              </>
            );
            return (
              <li key={i}>
                {found ? (
                  <Tooltip label={where} clipped>
                    <button type="button" className="cw-problem" onClick={() => onOpen(found.target, p.line, linesIn(p.file))}>
                      {row}
                    </button>
                  </Tooltip>
                ) : (
                  <span className="cw-problem">{row}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {/* Where a generated page's problem is fixed, said once under the list rather than on each row. */}
      {run?.problems.some((p) => !fileFor(p.file) && made(p.file)) && (
        <p className="cw-check-note">
          Generated files are made from the site’s pages: fix those on the page in the canvas, or in your own code editor.
        </p>
      )}
    </div>
  );
}

/** A line of test output that says what failed: a failed test's mark, a FAIL heading, an assertion's message. */
const FAILURE_LINE = /^\s*(?:[×✗✕]|FAIL\b|→|AssertionError|Error:)/;

function TestRun({
  run,
  refused,
  when,
  visible,
  onRun,
  onStop
}: {
  run?: ProjectCheckRun;
  refused?: string;
  when: RunWhen;
  visible: boolean;
  onRun: () => void;
  onStop: (run: ProjectCheckRun) => void;
}) {
  const running = run?.status === 'running';
  const out = useRef<HTMLPreElement>(null);
  // Following the end of the output while it comes, unless the developer scrolled up to read.
  const stuck = useRef(true);
  useEffect(() => {
    const el = out.current;
    if (el && stuck.current) el.scrollTop = el.scrollHeight;
  }, [run?.lines]);
  // A run that failed opens at its first failure, where the reading starts: once, when it is first on screen.
  const failed = run?.status === 'failed' ? run.runId : null;
  const opened = useRef<string | null>(null);
  useEffect(() => {
    const el = out.current;
    const first = el?.querySelector<HTMLElement>('.cw-log-line.error');
    if (!failed || !visible || opened.current === failed || !el || !first) return;
    opened.current = failed;
    stuck.current = false;
    // On a line's edge, with the whole line before it for context, never a sliver of one.
    const before = first.previousElementSibling as HTMLElement | null;
    el.scrollTop = Math.max(0, (before ?? first).offsetTop);
  }, [failed, visible]);
  return (
    <div className="cw-check">
      <div className="cw-check-head">
        <Summary
          run={run}
          refused={refused}
          when={when}
          idle="Runs the test script in your project’s package.json, as npm test does, in the project’s folder. A project’s first test sets up Vitest to run it."
        />
        {running ? (
          <button type="button" className="btn btn-sm" onClick={() => run && onStop(run)}>
            <Square aria-hidden="true" /> Stop
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={onRun}>
            <Play aria-hidden="true" /> {run ? 'Run again' : 'Run tests'}
          </button>
        )}
      </div>
      {!!run?.lines.length && (
        <pre
          className="cw-output"
          ref={out}
          tabIndex={0}
          aria-label="Test output"
          onScroll={(e) => (stuck.current = e.currentTarget.scrollTop + e.currentTarget.clientHeight >= e.currentTarget.scrollHeight - 8)}
        >
          {run.lines.map((line, i) => (
            <span key={i} className={`cw-log-line${FAILURE_LINE.test(line) ? ' error' : ''}`}>
              {line}
              {'\n'}
            </span>
          ))}
        </pre>
      )}
    </div>
  );
}

/** What the preview's server logged (read while the tab is on screen) and what the previewed page threw. */
function PreviewLog({ opening, visible, issues }: { opening: string | null; visible: boolean; issues: PreviewIssue[] }) {
  const runtime = useStore((s) => s.runtime);
  const out = useRef<HTMLPreElement>(null);
  const [lines, setLines] = useState<PreviewLogLine[]>([]);
  const since = useRef(0);
  useEffect(() => {
    if (!opening || !visible) return;
    let current = true;
    const read = async () => {
      let got: unknown;
      try {
        got = await api.project.previewLog(opening, since.current);
      } catch {
        return;
      }
      if (!current || !Array.isArray(got) || !got.length) return;
      const fresh = (got as PreviewLogLine[]).filter((l) => typeof l.seq === 'number' && l.seq > since.current);
      if (!fresh.length) return;
      // Lines the server logged and let go of again between two reads are said to be missing, not passed over.
      const missed = since.current > 0 ? fresh[0].seq - since.current - 1 : 0;
      since.current = Math.max(since.current, ...fresh.map((l) => l.seq));
      const gap: PreviewLogLine[] =
        missed > 0
          ? [
              {
                seq: fresh[0].seq - 0.5,
                level: 'info',
                message: `… ${missed} line${missed === 1 ? '' : 's'} logged meanwhile are no longer kept`,
                time: fresh[0].time
              }
            ]
          : [];
      setLines((was) => [...was, ...gap, ...fresh].slice(-LOG_LINES));
    };
    void read();
    const timer = setInterval(() => void read(), LOG_POLL_MS);
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [opening, visible]);
  return (
    <div className="cw-check">
      <div className="cw-check-head">
        <p className="cw-check-summary">What the preview’s server logged, and errors the previewed page threw.</p>
        <button
          type="button"
          className="btn btn-sm"
          aria-disabled={!lines.length || undefined}
          onClick={() => {
            if (!lines.length) return;
            // Focus stays on the log it emptied.
            out.current?.focus();
            setLines([]);
          }}
        >
          Clear
        </button>
      </div>
      {runtime.state === 'error' && (
        <p className="cw-check-summary failed" role="alert">
          <CircleAlert aria-hidden="true" /> {runtime.message}
        </p>
      )}
      {issues.map((i) => (
        <p key={`${i.at}-${i.message}`} className="cw-check-summary failed">
          <CircleAlert aria-hidden="true" />
          <span>
            {i.kind === 'load' ? i.message : `The page threw: ${i.message}`}
            {i.file ? <span className="mono"> ({i.file})</span> : null}
          </span>
        </p>
      ))}
      <pre className="cw-output" tabIndex={0} aria-label="Preview log" ref={out}>
        {lines.length
          ? lines.map((l) => (
              <span key={l.seq} className={`cw-log-line ${l.level}`}>
                {/* Its level said by a glyph and in words, not by its ink alone. */}
                {l.level === 'error' ? (
                  <CircleAlert className="cw-log-mark" aria-hidden="true" />
                ) : l.level === 'warn' ? (
                  <TriangleAlert className="cw-log-mark" aria-hidden="true" />
                ) : null}
                {l.level === 'error' ? (
                  <span className="sr-only">Error: </span>
                ) : l.level === 'warn' ? (
                  <span className="sr-only">Warning: </span>
                ) : null}
                {l.message}
                {'\n'}
              </span>
            ))
          : issues.length || runtime.state === 'error'
            ? 'The server has logged nothing yet.'
            : 'Nothing logged yet.'}
      </pre>
    </div>
  );
}
