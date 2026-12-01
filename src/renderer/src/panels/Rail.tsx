import { Fragment, useState, type KeyboardEvent } from 'react';
import { railSelected, workspaceFor } from '../lib/workspace';
import { setState, useStore } from '../store';
import { LEFT_TABS, RAIL_GROUPS } from './LeftTabs';

/**
 * The left rail (#2893): the page tools, then below a rule the workspaces, each a named group. It says where the author
 * is, and acts on the sidebar and the centre only, never on the right panel. `tabs` are the views offered here (a
 * guest's role and Content mode take some away); a group with none is left out.
 */
export function Rail({ tabs }: { tabs: readonly (typeof LEFT_TABS)[number][] }) {
  const leftTab = useStore((s) => s.leftTab);
  const workspace = useStore((s) => s.workspace);
  const groups = RAIL_GROUPS.map((g) => ({ ...g, tabs: tabs.filter((t) => t.group === g.id) })).filter((g) => g.tabs.length > 0);
  // The rail is one stop in the Tab order (WAI-ARIA APG toolbar): the button last focused, else the open view's, else
  // the open workspace's.
  const [stop, setStop] = useState<string | null>(null);
  const ids: string[] = groups.flatMap((g) => g.tabs.map((t) => t.id));
  // A stop the rail no longer has (a role change took its view away) gives way, so the rail stays in the Tab order.
  const current = [stop, leftTab, workspace].find((id): id is string => !!id && ids.includes(id)) ?? 'pages';
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = ids.indexOf(current);
    const n = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : null;
    if (n === null) return;
    e.preventDefault();
    const id = ids[(n + ids.length) % ids.length];
    setStop(id);
    e.currentTarget.querySelector<HTMLElement>(`[data-rail="${id}"]`)?.focus();
  };

  return (
    <div className="rail" role="toolbar" aria-orientation="vertical" aria-label="Panels" onKeyDown={onKey}>
      {groups.map((g, i) => (
        <Fragment key={g.id}>
          {i > 0 && <div className="rail-sep" role="separator" aria-orientation="horizontal" />}
          <div className="rail-group" role="group" aria-label={g.label}>
            {g.tabs.map((t) => (
              <button
                key={t.id}
                data-rail={t.id}
                className="icon-btn"
                tabIndex={current === t.id ? 0 : -1}
                aria-pressed={railSelected(t.id, { leftTab, workspace })}
                aria-controls={leftTab === t.id ? 'editor-sidebar' : undefined}
                title={t.label}
                aria-label={t.label}
                onFocus={() => setStop(t.id)}
                // The open view's button hides the sidebar; on a workspace's own list, it leaves the workspace too.
                onClick={() => setState(leftTab === t.id ? { leftTab: null, ...(workspaceFor(t.id) ? { workspace: null } : {}) } : { leftTab: t.id })}
              >
                {t.icon}
              </button>
            ))}
          </div>
        </Fragment>
      ))}
    </div>
  );
}
