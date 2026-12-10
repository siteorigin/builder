import { Fragment, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Tooltip, TooltipProvider } from '../components/Tooltip';
import { insertDragging } from '../lib/insert-drag';
import { keepingPages } from '../lib/small-window-pages';
import { entryTableTakesSidebar, railPress, railSelection, sidebarBesideTable, viewChoice } from '../lib/workspace';
import { getState, setState, useStore } from '../store';
import { LEFT_TABS, RAIL_GROUPS } from './LeftTabs';

/**
 * A rail's keyboard model (WAI-ARIA APG toolbar), shared by both rails: the rail is one stop in the Tab order, on the
 * button last focused, else the selected one, and the arrow keys, Home and End move between its buttons without
 * pressing them. A stop the rail no longer has (a role change took its view away) gives way, so the rail stays in the
 * Tab order; and when that button had focus, focus goes to the stop that takes its place, never to the page's body.
 */
export function useRailStop(ids: readonly string[], selected: string | null) {
  const ref = useRef<HTMLDivElement>(null);
  const [stop, setStop] = useState<string | null>(null);
  const current = [stop, selected].find((id): id is string => !!id && ids.includes(id)) ?? ids[0];
  // Read before the rail drops it: the button with focus now is one this render takes away. Focus that has already left
  // the rail is the author's, and stays where it is.
  const refocus = useRef(false);
  const a = typeof document === 'undefined' ? null : document.activeElement;
  const leaving = a instanceof HTMLElement && ref.current?.contains(a) ? a.dataset.rail : undefined;
  if (leaving && !ids.includes(leaving)) refocus.current = true;
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    const now = document.activeElement;
    if (now && now !== document.body) return;
    ref.current?.querySelector<HTMLElement>(`[data-rail="${current}"]`)?.focus();
  });
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    // A modified key belongs to a shortcut (⇧⌘↑ moves the section), never to the rail's own arrows.
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const i = ids.indexOf(current);
    const n = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? ids.length - 1 : null;
    if (n === null || !ids.length) return;
    e.preventDefault();
    const id = ids[(n + ids.length) % ids.length];
    setStop(id);
    e.currentTarget.querySelector<HTMLElement>(`[data-rail="${id}"]`)?.focus();
  };
  return { ref, current, setStop, onKey };
}

/** A rail button's tooltip starts this far from the button: the 7px to the rail's edge, and 5px clear of it. */
export const RAIL_TIP_OFFSET = 12;

/** How long a tile dragged from Insert is held over the Layers button before Layers opens to drop it into (#4655). */
export const RAIL_SPRING_MS = 350;

/**
 * The left rail (#2893): the page tools, then below a rule the workspaces, each a named group. It says where the author
 * is, and acts on the sidebar and the centre only, never on the right panel. Each
 * button is named by the app's tooltip (#2961), the rail sharing one delay and handoff when drawn on its own. `tabs` are the views offered here (a
 * guest's role and Content mode take some away); a group with none is left out.
 */
export function Rail({ tabs }: { tabs: readonly (typeof LEFT_TABS)[number][] }) {
  const leftTab = useStore((s) => s.leftTab);
  // Content's sidebar put away for a collection's Table view (#5308): its button shows it again rather than leaving.
  const tablePutAway = useStore(entryTableTakesSidebar);
  const selected = useStore(railSelection);
  const groups = RAIL_GROUPS.map((g) => ({ ...g, tabs: tabs.filter((t) => t.group === g.id) })).filter((g) => g.tabs.length > 0);
  const ids: string[] = groups.flatMap((g) => g.tabs.map((t) => t.id));
  const { ref, current, setStop, onKey } = useRailStop(ids, selected);
  // A tile dragged from Insert and held over the Layers button opens Layers' tree (#4655), whose rows it can then be
  // dropped between or into. Leaving the button first, or the drag ending, opens nothing.
  const spring = useRef<number | undefined>(undefined);
  const unspring = () => {
    window.clearTimeout(spring.current);
    spring.current = undefined;
  };
  useEffect(() => unspring, []);
  const springLayers = () => {
    const s = getState();
    if (!insertDragging() || (s.leftTab === 'layers' && s.layersView === 'layers')) return;
    unspring();
    spring.current = window.setTimeout(() => {
      spring.current = undefined;
      if (insertDragging()) setState({ ...viewChoice(getState(), 'layers'), layersView: 'layers' });
    }, RAIL_SPRING_MS);
  };

  return (
    <TooltipProvider>
      <div ref={ref} className="rail" role="toolbar" aria-orientation="vertical" aria-label="Panels" onKeyDown={onKey}>
        {groups.map((g, i) => (
          <Fragment key={g.id}>
            {i > 0 && <div className="rail-sep" role="separator" aria-orientation="horizontal" />}
            <div className="rail-group" role="group" aria-label={g.label}>
              {g.tabs.map((t) => (
                // Beside the rail, past its edge, never over the next button.
                // The open view's button says that pressing it again puts the sidebar away.
                <Tooltip
                  key={t.id}
                  label={t.label}
                  state={
                    leftTab === t.id && !(tablePutAway && t.id === 'posts') && railPress(getState(), t.id).leftTab === null
                      ? 'Press again to hide'
                      : undefined
                  }
                  side="right"
                  offset={RAIL_TIP_OFFSET}
                >
                  <button
                    data-rail={t.id}
                    className="icon-btn"
                    tabIndex={current === t.id ? 0 : -1}
                    aria-pressed={selected === t.id}
                    aria-controls={leftTab === t.id ? 'editor-sidebar' : undefined}
                    aria-label={t.label}
                    onFocus={() => setStop(t.id)}
                    onPointerEnter={t.id === 'layers' ? springLayers : undefined}
                    onPointerLeave={t.id === 'layers' ? unspring : undefined}
                    // Asked for by name, Pages stays, in a small window too: ending a post's preview selects what was selected.
                    onClick={() => {
                      const s = getState();
                      if (t.id === s.leftTab && entryTableTakesSidebar(s)) return setState(sidebarBesideTable);
                      keepingPages(() => setState(railPress(getState(), t.id)));
                    }}
                  >
                    {t.icon}
                  </button>
                </Tooltip>
              ))}
            </div>
          </Fragment>
        ))}
      </div>
    </TooltipProvider>
  );
}
