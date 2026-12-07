import { useEffect, useRef, useState } from 'react';
import { CircleAlert, Package } from 'lucide-react';
import type { ProjectPackages } from '@shared/api';
import { api, setState, useStore } from '../../store';
import { HealthGroup, HealthRow } from './parts';

/**
 * The project's npm packages (#1480), in Developer mode: how many it has and how many have warnings, with the way into
 * Packages (#4631), where they are looked at, added, updated and removed.
 */
export function PackagesGroup({ opening }: { opening: string }) {
  const [list, setList] = useState<ProjectPackages | null>(null);
  // Why the list couldn't be read: never shown as a project with no packages.
  const [unread, setUnread] = useState<string | null>(null);
  const runtimeState = useStore((s) => s.runtime.state);
  const asked = useRef(0);
  // Read again as the tools finish being set up, so what is counted is what the preview runs.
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
      </HealthRow>
    </HealthGroup>
  );
}
