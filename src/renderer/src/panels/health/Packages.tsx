import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Package, ShieldAlert, ShieldCheck } from 'lucide-react';
import type { ProjectPackages } from '@shared/api';
import { api, setState, useStore } from '../../store';
import { Disclosure, HealthGroup, HealthRow } from './parts';
import { AdvisoryList, severityCounts, skipsText, worstSeverity } from '../PackageChecks';
import { dayAndTime, lowerDay } from '../../lib/when';

/**
 * The project's npm packages (#1480), in Developer mode: how many it has and how many have warnings, with the way into
 * Packages (#4631), where they are looked at, added, updated and removed; and what the last security check of this
 * opening found (#4632), by severity, with each advisory's link.
 */
export function PackagesGroup({ opening }: { opening: string }) {
  const [list, setList] = useState<ProjectPackages | null>(null);
  // Why the list couldn't be read: never shown as a project with no packages.
  const [unread, setUnread] = useState<string | null>(null);
  const runtimeState = useStore((s) => s.runtime.state);
  const asked = useRef(0);
  // Read again as the tools finish being set up, so what is counted is what the preview runs.
  // Another opening's list is never shown for this one while it is read.
  useEffect(() => setList(null), [opening]);
  useEffect(() => {
    const ask = ++asked.current;
    void api.project.packages().then(
      (r) => {
        if (ask !== asked.current) return;
        setList(r);
        setUnread(null);
      },
      (e: Error) => {
        if (ask !== asked.current) return;
        setList(null);
        setUnread(`The project’s packages couldn’t be read: ${e.message || String(e)}`);
      }
    );
  }, [opening, runtimeState]);
  const own = list?.packages.filter((p) => !p.tool) ?? [];
  const warned = list?.packages.filter((p) => p.warnings.length).length ?? 0;
  const security = list?.advisoriesAllowed ? list.advisories : null;
  const worst = security ? worstSeverity(security.advisories) : null;
  const updates = list?.registryAllowed ? list.updates : null;
  const majors = updates?.updates.filter((u) => u.kind === 'major').length ?? 0;
  const manage = (label: string) => (
    <button className="btn btn-sm" onClick={() => setState({ modal: { kind: 'packages' } })}>
      {label}
    </button>
  );
  return (
    <HealthGroup
      title="Packages"
      tone="quiet"
      anchor="packages"
      note="Code components can import these npm packages and their parts, such as searchsocket/svelte. Code the assistant writes can’t."
    >
      {/* The way into Packages stays whatever the list says: there it can be read again. */}
      <HealthRow
        tone={unread ? 'danger' : warned ? 'warn' : 'quiet'}
        icon={unread || warned ? <CircleAlert /> : <Package />}
        actions={
          <button className="btn btn-sm" onClick={() => setState({ modal: { kind: 'packages' } })}>
            Manage packages…
          </button>
        }
      >
        {unread ??
          (!list
            ? 'Reading the project’s packages…'
            : `${own.length ? (own.length === 1 ? '1 package' : `${own.length} packages`) : 'No packages yet'}${
                warned ? `, ${warned === 1 ? '1 with warnings' : `${warned} with warnings`}` : ''
              }.`)}
        {updates && updates.updates.length > 0 && (
          <span>
            {' '}
            {updates.updates.length === 1 ? '1 update available' : `${updates.updates.length} updates available`}
            {majors > 0 ? `, ${majors} major` : ''}.
          </span>
        )}
      </HealthRow>
      {security && (
        <HealthRow
          tone={worst === 'critical' || worst === 'high' ? 'danger' : worst || security.unreadable || !security.checked ? 'warn' : 'quiet'}
          icon={worst || security.unreadable || !security.checked ? <ShieldAlert /> : <ShieldCheck />}
          item="packages:security"
          actions={security.advisories.length ? manage('Review in Packages…') : undefined}
          details={
            security.advisories.length > 0 && (
              <Disclosure label="Advisories" summaryLabel="Security advisories">
                <AdvisoryList advisories={security.advisories} />
              </Disclosure>
            )
          }
        >
          {security.advisories.length
            ? `${security.advisories.length === 1 ? '1 security advisory' : `${security.advisories.length} security advisories`}: ${severityCounts(security.advisories)}.`
            : security.checked
              ? `No security advisories for the ${security.checked === 1 ? 'package' : `${security.checked} packages`} checked.`
              : 'No package was from the public npm registry, so nothing was checked.'}{' '}
          {security.unreadable > 0 && (
            <span>
              {security.unreadable === 1
                ? '1 advisory npm sent couldn’t be read'
                : `${security.unreadable} advisories npm sent couldn’t be read`}
              , so this may not be all of them.{' '}
            </span>
          )}
          <span className="muted">Checked {lowerDay(dayAndTime(new Date(security.checkedAt).toISOString()))}.</span>
          {(() => {
            const skips = skipsText(security.skipped, security.over);
            return skips ? <span className="muted"> {skips}</span> : null;
          })()}
        </HealthRow>
      )}
    </HealthGroup>
  );
}
