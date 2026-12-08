/**
 * The project's own package.json scripts a publish to the target runs (#4560), chosen in Developer mode: those to run
 * before anything is sent (one that fails stops the publish) and those to run once the host has it, each list in the
 * order they run, at most PUBLISH_HOOKS_MAX. Each change is kept at once, with the target. A script taken out of
 * package.json since it was chosen stays listed, said so, until it is removed.
 */
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ArrowUp, TriangleAlert, X } from 'lucide-react';
import { PUBLISH_HOOKS_MAX, type HostingBinding, type HostingPublishHooks } from '@shared/hosting';
import { api, useStore } from '../store';
import { Disclosure } from '../components/Disclosure';
import { Tooltip } from '../components/Tooltip';

type Phase = keyof HostingPublishHooks;

const PHASES: ReadonlyArray<{ phase: Phase; title: string; empty: string }> = [
  { phase: 'beforePublish', title: 'Before publishing', empty: 'None. A script here that fails stops the publish.' },
  { phase: 'afterPublish', title: 'After publishing', empty: 'None. These run once the host has the new version.' }
];

const NONE: HostingPublishHooks = { beforePublish: [], afterPublish: [] };

export function PublishScripts({
  binding,
  disabled,
  refresh
}: {
  binding: HostingBinding;
  /** A publish or another change is under way, or the project is read-only. */ disabled: boolean;
  /** Read the target again, once a change is kept. */ refresh(): Promise<void>;
}) {
  const developer = useStore((s) => !!s.settings?.developerMode);
  const ids = useId();
  const [scripts, setScripts] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // What was just kept, shown until the target is read again with it.
  const [kept, setKept] = useState<HostingPublishHooks | null>(null);
  const hooks = kept ?? binding.publishHooks ?? NONE;
  const { id, mode } = binding;
  const panel = useRef<HTMLDivElement>(null);
  // Where focus goes once a change is kept and the control it was on may be gone: a row's button, or a phase's add control.
  const focusNext = useRef<string | null>(null);

  useEffect(() => {
    setKept(null);
  }, [binding.publishHooks]);

  // The scripts package.json declares, read again each time the section is opened: they may have changed since.
  const reads = useRef(0);
  const read = useCallback(() => {
    const at = ++reads.current;
    Promise.resolve()
      .then(() => api.project.hostingPublishScripts())
      .then((r) => {
        if (at !== reads.current) return;
        // Only a list of names is taken as one.
        if (r?.ok === true && Array.isArray(r.scripts)) {
          setScripts(r.scripts.filter((n): n is string => typeof n === 'string'));
          setProblem(null);
        } else setProblem(r?.ok === false && typeof r.message === 'string' ? r.message : 'The project’s scripts could not be read.');
      })
      .catch(() => at === reads.current && setProblem('The project’s scripts could not be read.'));
  }, []);
  useEffect(() => {
    if (!developer) return;
    read();
    return () => void reads.current++;
  }, [developer, id, read]);

  useEffect(() => {
    const want = focusNext.current;
    if (!want || saving) return;
    focusNext.current = null;
    // Gone (the last of a list removed with nothing left to add): the section's own summary holds it.
    (panel.current?.querySelector<HTMLElement>(want) ?? panel.current?.closest('details')?.querySelector<HTMLElement>('summary'))?.focus();
  });

  if (!developer) return null;
  const off = disabled || saving;
  const save = async (next: HostingPublishHooks) => {
    if (off) return;
    setSaving(true);
    setProblem(null);
    try {
      const r = await api.project.hostingSetPublishHooks({ mode, bindingId: id, hooks: next });
      if (r.ok) {
        setKept(next);
        await refresh();
      } else setProblem(r.message);
    } catch {
      setProblem('The publish scripts could not be kept.');
    } finally {
      setSaving(false);
    }
  };
  /** Keep `list` for `phase`, then put focus on `focus` (a selector within the section) once it is shown. */
  const change = (phase: Phase, list: string[], focus: string) => {
    focusNext.current = focus;
    void save({ ...hooks, [phase]: list });
  };
  const count = hooks.beforePublish.length + hooks.afterPublish.length;

  return (
    <Disclosure
      className="publish-env publish-scripts"
      testId="publish-scripts"
      onToggle={(e) => (e.currentTarget as HTMLDetailsElement).open && read()}
      summary={
        <>
          Publish scripts
          {count > 0 && <span className="publish-scripts-count">{count}</span>}
        </>
      }
    >
      <p className="publish-env-intro">
        Scripts from the project’s package.json that run each time it is published here, one after another, in a copy of the project made
        for the publish.
      </p>
      {problem && (
        <p className="publish-env-failure" role="alert" data-testid="publish-scripts-problem">
          <TriangleAlert aria-hidden />
          <span>{problem}</span>
        </p>
      )}
      <div ref={panel}>
        {PHASES.map(({ phase, title, empty }) => {
          const list = hooks[phase];
          const when = phase === 'beforePublish' ? 'before' : 'after';
          const add = `[data-add="${phase}"]`;
          const row = (name: string, action: 'up' | 'remove') => `[data-row="${phase}:${CSS.escape(name)}"] [data-action="${action}"]`;
          const offered = (scripts ?? []).filter((n) => !list.includes(n));
          const full = list.length >= PUBLISH_HOOKS_MAX;
          const headId = `${ids}-${phase}`;
          return (
            <div key={phase} className="publish-scripts-phase" data-testid={`publish-scripts-${phase}`}>
              <h5 id={headId}>{title}</h5>
              {list.length ? (
                <ol className="publish-scripts-list" aria-labelledby={headId}>
                  {list.map((name, i) => {
                    const missing = scripts !== null && !scripts.includes(name);
                    return (
                      <li key={name} className="publish-scripts-row" data-row={`${phase}:${name}`}>
                        <code className="publish-env-name">{name}</code>
                        {missing && <span className="publish-scripts-missing">Not in package.json</span>}
                        <span className="publish-scripts-actions">
                          {i > 0 && (
                            <Tooltip label="Run earlier">
                              <button
                                type="button"
                                className="icon-btn sm"
                                aria-label={`Run ${name} earlier, ${when} publishing`}
                                aria-disabled={off || undefined}
                                data-action="up"
                                onClick={() =>
                                  change(
                                    phase,
                                    [...list.slice(0, i - 1), name, list[i - 1], ...list.slice(i + 1)],
                                    // Moved first, it has no Run earlier: its Remove holds the focus.
                                    i === 1 ? row(name, 'remove') : row(name, 'up')
                                  )
                                }
                              >
                                <ArrowUp aria-hidden />
                              </button>
                            </Tooltip>
                          )}
                          <Tooltip label="Remove">
                            <button
                              type="button"
                              className="icon-btn sm"
                              aria-label={`Remove ${name}, ${when} publishing`}
                              aria-disabled={off || undefined}
                              data-action="remove"
                              onClick={() => {
                                const next = list[i + 1] ?? list[i - 1];
                                change(
                                  phase,
                                  list.filter((n) => n !== name),
                                  next ? row(next, 'remove') : add
                                );
                              }}
                            >
                              <X aria-hidden />
                            </button>
                          </Tooltip>
                        </span>
                      </li>
                    );
                  })}
                </ol>
              ) : (
                <p className="publish-env-intro">{empty}</p>
              )}
              {full ? (
                <p className="publish-env-intro">{`At most ${PUBLISH_HOOKS_MAX} scripts run ${when} publishing.`}</p>
              ) : offered.length > 0 ? (
                <select
                  className="select publish-scripts-add"
                  aria-label={`Add a script to run ${when} publishing`}
                  data-add={phase}
                  value=""
                  disabled={off}
                  onChange={(e) => e.target.value && change(phase, [...list, e.target.value], row(e.target.value, 'remove'))}
                >
                  <option value="">Add a script…</option>
                  {offered.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              ) : scripts !== null && scripts.length === 0 ? (
                <p className="publish-env-intro">The project’s package.json declares no scripts.</p>
              ) : null}
            </div>
          );
        })}
      </div>
    </Disclosure>
  );
}
