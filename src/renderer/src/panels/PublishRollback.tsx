/**
 * Earlier deployments (#3880): a fold on the target card, for a host that keeps its target's deployments and can put
 * one back live (its capabilities' `rollback`). Opened, it asks the host for the target's recent deployments, newest
 * first, with the one it serves now marked; Roll back on any other asks once, then runs as a publish does (hosting-run.ts),
 * checked and recorded, with what the target served as it was chosen, so a target changed since is refused. Asked
 * again after each publish's result, and on Refresh. Not offered for a Password protected website, nor one that was
 * when last published: an earlier deployment may not ask for the password.
 */
import { useEffect, useId, useRef, useState } from 'react';
import { ExternalLink, LoaderCircle } from 'lucide-react';
import type { HostingBinding, HostingDeployment, HostingLiveDeployment } from '@shared/hosting';
import { pagesRouteGated } from '@shared/route-protection';
import { passwordProtected } from '@shared/site-visibility';
import { api, useStore } from '../store';
import { Disclosure } from '../components/Disclosure';

/** When a deployment was made, as the list says it: the date and time in the author's own way, or that it isn't known. */
export function deployedOn(iso: string | null): string {
  if (!iso) return 'Date not known';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? 'Date not known' : d.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/** Whether a rollback is offered for `binding` while the website's own setting is `protectedSite`. */
export const rollbackOffered = (binding: HostingBinding, protectedSite: boolean): boolean =>
  !protectedSite && !binding.receipt?.hostProtected && binding.receipt?.smoke?.expect !== 'locked';

type FoldProps = {
  binding: HostingBinding;
  /** The host by name, with the account when known. */ host: string;
  disabled: boolean;
  /** The last publish's result shown: the list is asked again when it changes. */ published?: string;
  onRollback: (deployId: string, expectedLive: string | null) => Promise<void>;
};

/** The fold, while a rollback is offered: one no longer offered is put away whole, its list and question with it. */
export function PublishRollback(props: FoldProps) {
  // Password protected, or a Pages project's pages are (#5516): an earlier deployment may not ask for the password.
  const protectedSite = useStore(
    (s) => passwordProtected(s.snapshot?.state.site) || (!!s.snapshot && pagesRouteGated(s.snapshot.state, props.binding.kind))
  );
  return rollbackOffered(props.binding, protectedSite) ? <RollbackFold {...props} /> : null;
}

function RollbackFold({ binding, host, disabled, published, onRollback }: FoldProps) {
  const [open, setOpen] = useState(false);
  const [asks, setAsks] = useState(0);
  const [list, setList] = useState<{ deployments: HostingDeployment[]; live: HostingLiveDeployment | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // The deployment whose Roll back was pressed, asked about once before anything goes to the host.
  const [confirming, setConfirming] = useState<string | null>(null);
  const confirmId = useId();
  const confirmGo = useRef<HTMLButtonElement>(null);
  const { id } = binding;
  // The question takes the focus as it opens, beside the deployment it asks about.
  useEffect(() => confirmGo.current?.focus(), [confirming]);

  useEffect(() => {
    if (!open) return;
    let current = true;
    setLoading(true);
    setProblem(null);
    setConfirming(null);
    Promise.resolve()
      .then(() => api.project.hostingDeployments(id))
      .then((r) => {
        if (!current) return;
        if (r.ok && r.bindingId === id) setList({ deployments: r.deployments, live: r.live });
        else {
          setList(null);
          setProblem(r.ok ? 'The deployments could not be read. Try again.' : r.message);
        }
      })
      .catch(() => current && (setList(null), setProblem('The deployments could not be read. Try again.')))
      .finally(() => current && setLoading(false));
    return () => void (current = false);
  }, [id, open, published, asks]);

  const live = list?.live ?? null;
  const chosen = confirming ? list?.deployments.find((d) => d.deployId === confirming) : undefined;
  return (
    <Disclosure
      className="publish-rollback"
      summary="Earlier deployments"
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      testId="publish-rollback"
    >
      <p className="publish-rollback-about">
        Put an earlier version of the site back live at {host}, in place of what it serves now. Nothing in the project changes, and
        publishing again replaces it.
      </p>
      {loading && !list && (
        <p className="publish-rollback-state" role="status">
          <LoaderCircle className="spin" aria-hidden /> Reading the deployments…
        </p>
      )}
      {problem && (
        <p className="publish-rollback-state danger" role="alert" data-testid="publish-rollback-problem">
          {problem}
        </p>
      )}
      {list && list.deployments.length === 0 && (
        <p className="publish-rollback-state">{host} has no earlier deployment to roll back to yet.</p>
      )}
      {list && list.deployments.length > 0 && (
        <ul className="publish-rollback-list" aria-label="Earlier deployments" data-testid="publish-rollback-list">
          {list.deployments.map((d) => {
            const isLive = d.deployId === live?.deployId;
            return (
              <li key={d.deployId} className="publish-rollback-row" data-deploy={d.deployId} data-live={isLive || undefined}>
                <span className="publish-rollback-when">
                  {deployedOn(d.createdAt)}
                  {isLive && <span className="publish-rollback-live">Live now</span>}
                </span>
                {d.url && (
                  <a
                    className="publish-rollback-open"
                    href={d.url}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={`Open the deployment from ${deployedOn(d.createdAt)}`}
                  >
                    Open <ExternalLink aria-hidden />
                  </a>
                )}
                {!isLive && (
                  <button
                    type="button"
                    className="btn publish-rollback-go"
                    aria-disabled={disabled || loading || undefined}
                    aria-expanded={confirming === d.deployId}
                    aria-controls={confirming === d.deployId ? confirmId : undefined}
                    aria-label={`Roll back to the deployment from ${deployedOn(d.createdAt)}`}
                    onClick={() => !disabled && !loading && setConfirming((c) => (c === d.deployId ? null : d.deployId))}
                  >
                    Roll back
                  </button>
                )}
                {chosen && confirming === d.deployId && (
                  <div className="publish-rollback-confirm" id={confirmId} data-testid="publish-rollback-confirm">
                    <p id={`${confirmId}-q`}>
                      Roll {binding.siteName} back to the deployment from {deployedOn(chosen.createdAt)}? Visitors get it in place of what{' '}
                      {host} serves now, and its home page is checked.
                    </p>
                    <span className="publish-rollback-actions">
                      <button
                        type="button"
                        ref={confirmGo}
                        className="btn btn-primary"
                        aria-disabled={disabled || undefined}
                        aria-describedby={`${confirmId}-q`}
                        data-testid="publish-rollback-confirm-go"
                        onClick={() => {
                          if (disabled) return;
                          setConfirming(null);
                          void onRollback(chosen.deployId, live?.deployId ?? null);
                        }}
                      >
                        Roll back
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={(e) => {
                          // Back to the Roll back it answers, which stays where it was.
                          const row = e.currentTarget.closest('li');
                          setConfirming(null);
                          row?.querySelector<HTMLButtonElement>('.publish-rollback-go')?.focus();
                        }}
                      >
                        Don’t roll back
                      </button>
                    </span>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {(list || problem) && (
        <button
          type="button"
          className="link-btn publish-rollback-refresh"
          aria-disabled={loading || undefined}
          onClick={() => !loading && setAsks((n) => n + 1)}
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      )}
    </Disclosure>
  );
}
