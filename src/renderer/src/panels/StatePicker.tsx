import { ChevronDown } from 'lucide-react';
import type { ResponsiveStyles, StyleScope, StyleState } from '@shared/types';
import { isGroupStyleState, parseStyleScopeKey } from '@shared/types';
import { setState } from '../store';
import { Tooltip } from '../components/Tooltip';
import { useMenu, type MenuItem } from '../components/ui';

export const STATE_LABEL: Record<StyleState, string> = {
  groupHover: 'Group hover',
  groupFocus: 'Group focus',
  hover: 'Hover',
  selected: 'Selected',
  focus: 'Focus',
  active: 'Active'
};
/** When a state's changes show, for its item in the State menu and the scope line under the band. */
const STATE_WHEN: Record<StyleState, string> = {
  groupHover: 'while the pointer is anywhere over its card',
  groupFocus: 'while anything in its card has focus',
  hover: 'while the pointer is over it',
  selected: 'while it is the chosen tab, an on toggle or an open disclosure',
  focus: 'while it has keyboard focus',
  active: 'while it is pressed'
};
/** The scope line's shorter words, where the full sentence would wrap: the menu keeps it whole. */
const STATE_NOTE: Partial<Record<StyleState, string>> = {
  groupHover: 'pointer over its card',
  groupFocus: 'focus within its card',
  selected: 'when chosen, on or open'
};
/** When a state applies, in the one line under the band. */
export const stateWhen = (state: StyleState) => STATE_NOTE[state] ?? STATE_WHEN[state];
/** The order the menu lists states in: the element's own, then its group's. */
const PICKER_STATES: StyleState[] = ['hover', 'selected', 'focus', 'active', 'groupHover', 'groupFocus'];

/** How states work, at the foot of the State menu. */
const STATE_INFO = 'A state styles the element only while it holds, and the canvas shows it in the state chosen here.';

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * The State control in the Style section's scope band: whether the next change applies at rest (Default) or on hover,
 * with keyboard focus or while pressed. A menu button beside the sizes, as the toolbar's Zoom sits beside its sizes:
 * it reads "State" at rest and the state's name, in the accent, while one is chosen. Each state that already holds
 * changes (at the size or container width being edited) carries the trays' dot in the menu, and the button carries one
 * while any state does, the chosen one's too, so the dots are never out of sight. While a state is chosen, the
 * canvas shows the selected element in it, and the line under the band says when it applies.
 */
export function StatePicker({
  styles,
  state,
  scope = 'base',
  part,
  grouped = false,
  offered,
  describedBy
}: {
  styles: ResponsiveStyles | undefined;
  state: StyleState | null;
  scope?: StyleScope;
  part?: string;
  grouped?: boolean;
  /**
   * The element's own states besides hover that the menu lists (#4047), when not all of them: a static heading is never
   * chosen, focused or pressed. StyleControls keeps any that already holds changes, or is chosen, among them.
   */
  offered?: readonly StyleState[];
  /** The line under the band that says where changes go, while a state is chosen. */
  describedBy?: string;
}) {
  const menu = useMenu();
  // Group states only where a group encloses the element, or where it already holds such changes.
  const order: Array<StyleState | null> = [
    null,
    ...PICKER_STATES.filter((st) => (isGroupStyleState(st) ? grouped : st === 'hover' || !offered || offered.includes(st)))
  ];
  const choose = (v: StyleState | null) => setState({ styleState: v, styleStatePart: v ? (part ?? null) : null });
  // A state is marked for its changes at the size or container width being edited, as the sizes are marked for the
  // chosen state, so following a dot always lands on changes that are there.
  const marked = new Set(
    Object.entries(styles ?? {}).flatMap(([k, v]) => {
      const key = parseStyleScopeKey(k);
      return key?.scope === scope && key.state && v && Object.keys(v).length ? [key.state] : [];
    })
  );
  // Default is marked for resting changes here, as the sizes are while Default is chosen.
  const resting = Object.entries(styles ?? {}).some(([k, v]) => {
    const key = parseStyleScopeKey(k);
    return key?.scope === scope && !key.state && !!v && Object.keys(v).length > 0;
  });
  const dotted = (v: StyleState | null) => (v === null ? resting : marked.has(v));
  // The button carries a dot while its menu holds a state's changes here (the chosen one's too), and says which.
  // Default's resting changes are not among them: nearly every element has some, so they would mark it always.
  const changed = order.filter((v): v is StyleState => v !== null && dotted(v));
  const name = (v: StyleState | null) => (v ? STATE_LABEL[v] : 'Default');
  const items = (): MenuItem[] => [
    { heading: 'State' },
    ...order.map((v): MenuItem => ({
      label: name(v),
      description: v ? cap(STATE_WHEN[v]) : 'At rest',
      checked: state === v,
      marked: dotted(v),
      ariaLabel: `${name(v)}${dotted(v) ? ', has its own changes' : ''}`,
      onSelect: () => choose(v)
    })),
    { separator: true },
    { info: true, label: STATE_INFO }
  ];
  // Opened over the panel, its right edge on the button's, which sits at the row's end: never over the rail beside it.
  const open = (el: HTMLElement, focusLast = false) => menu.openAt(el, items, 'State', { focusLast, end: true });
  const others = changed.map(name);
  const tip = [
    state
      ? `Styling ${STATE_LABEL[state].toLowerCase()} only`
      : order.includes('focus') || order.includes('active')
        ? 'Style hover, focus and pressed looks'
        : 'Style its hover look',
    others.length ? `${others.join(', ')} ${others.length === 1 ? 'has' : 'have'} changes` : ''
  ]
    .filter(Boolean)
    .join('. ');
  return (
    <>
      <Tooltip label="State" state={tip}>
        <button
          type="button"
          className={`style-scope-menu style-state-trigger${state ? ' on' : ''}`}
          data-state={state ?? 'default'}
          aria-label={`State, ${name(state)}${others.length ? `, ${others.join(', ')} ${others.length === 1 ? 'has' : 'have'} changes` : ''}`}
          aria-describedby={describedBy}
          {...menu.triggerProps('state')}
          onClick={(e) => open(e.currentTarget)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            open(e.currentTarget, e.key === 'ArrowUp');
          }}
        >
          <span className="style-scope-menu-label">{state ? STATE_LABEL[state] : 'State'}</span>
          <ChevronDown className="chev" aria-hidden="true" />
          {changed.length > 0 && <span className="style-scope-dot" aria-hidden="true" />}
        </button>
      </Tooltip>
      {menu.node}
    </>
  );
}
