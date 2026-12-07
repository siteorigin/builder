import { Fragment, useEffect, useId, useRef, useState } from 'react';
import type { ResponsiveStyles, StyleScope, StyleState } from '@shared/types';
import { isGroupStyleState, parseStyleScopeKey } from '@shared/types';
import { setState } from '../store';
import { Tooltip } from '../components/Tooltip';
import { InfoTip } from '../components/ui';

export const STATE_LABEL: Record<StyleState, string> = {
  groupHover: 'Group hover',
  groupFocus: 'Group focus',
  hover: 'Hover',
  selected: 'Selected',
  focus: 'Focus',
  active: 'Active'
};
/** When a state's changes show, for the note under the picker and each option's tooltip. */
const STATE_WHEN: Record<StyleState, string> = {
  groupHover: 'while the pointer is anywhere over its card',
  groupFocus: 'while anything in its card has focus',
  hover: 'while the pointer is over it',
  selected: 'while it is the chosen tab, an on toggle or an open disclosure',
  focus: 'while it has keyboard focus',
  active: 'while it is pressed'
};
/** The one-line note under the picker, where the full sentence would wrap: the tooltip keeps it whole. */
const STATE_NOTE: Partial<Record<StyleState, string>> = {
  groupHover: 'pointer over its card',
  groupFocus: 'focus within its card',
  selected: 'when chosen, on or open'
};
/** The order the picker lists states in: the element's own, then its group's. */
const PICKER_STATES: StyleState[] = ['hover', 'selected', 'focus', 'active', 'groupHover', 'groupFocus'];

/** How states work, behind the info button beside State. */
const STATE_INFO =
  'Default styles the element at rest. A state styles it only while that state holds, and the canvas shows the selected element in the state chosen here. Only the styles a state can change are listed while one is chosen.';

/**
 * The state control, under the size picker: whether the next change applies at rest (Default) or on hover, with
 * keyboard focus or while pressed, and which states already hold changes (a dot on the option's label, named by its
 * tooltip and to screen readers). The element's own states share the first row; its card's two states, when offered,
 * take the second, so the rows never break by accident. While a state is chosen, the canvas shows the selected
 * element in it, and one line under the picker says when it applies.
 */
export function StatePicker({
  styles,
  state,
  scope = 'base',
  part,
  grouped = false
}: {
  styles: ResponsiveStyles | undefined;
  state: StyleState | null;
  scope?: StyleScope;
  part?: string;
  grouped?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  const labelId = useId();
  const noteId = useId();
  const [focusAfter, setFocusAfter] = useState(false);

  // After a key changes the state, keyboard focus lands on the newly chosen one.
  useEffect(() => {
    if (!focusAfter) return;
    group.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus();
    setFocusAfter(false);
  }, [focusAfter, state]);

  // Group states only where a group encloses the element, or where it already holds such changes.
  const order: Array<StyleState | null> = [null, ...PICKER_STATES.filter((st) => grouped || !isGroupStyleState(st))];
  const choose = (v: StyleState | null, focus = false) => {
    setState({ styleState: v, styleStatePart: v ? (part ?? null) : null });
    if (focus) setFocusAfter(true);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    const jump = e.key === 'Home' ? 0 : e.key === 'End' ? order.length - 1 : -1;
    if (!step && jump < 0) return;
    e.preventDefault();
    choose(jump >= 0 ? order[jump] : order[(order.indexOf(state) + step + order.length) % order.length], true);
  };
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
  return (
    <div className="style-state">
      <div className="style-state-head">
        <span className="style-scope-label" id={labelId}>
          State
        </span>
        <InfoTip label="State">{STATE_INFO}</InfoTip>
      </div>
      <div
        ref={group}
        className={`style-scope-picker style-state-picker${state ? ' in-state' : ''}`}
        role="radiogroup"
        aria-labelledby={labelId}
        aria-describedby={state ? noteId : undefined}
        onKeyDown={onKeyDown}
      >
        {order.map((v) => {
          const name = v ? STATE_LABEL[v] : 'Default';
          const dot = v === null ? resting : marked.has(v);
          // The card's states start their own row.
          const breakBefore =
            v !== null && isGroupStyleState(v) && order[order.indexOf(v) - 1] !== null && !isGroupStyleState(order[order.indexOf(v) - 1]!);
          return (
            <Fragment key={name}>
              {breakBefore && <span className="style-state-break" aria-hidden="true" />}
              <Tooltip state={`${v ? `Style it ${STATE_WHEN[v]}` : 'Style it at rest'}${dot ? '. Has its own changes' : ''}`}>
                <button
                  type="button"
                  role="radio"
                  className={v && isGroupStyleState(v) ? 'style-state-group' : undefined}
                  data-state={v ?? 'default'}
                  aria-checked={state === v}
                  tabIndex={state === v ? 0 : -1}
                  onClick={() => choose(v)}
                >
                  <span className="seg-label" data-label={name}>
                    {name}
                    {dot && <span className="style-scope-dot" aria-hidden="true" />}
                  </span>
                  {dot && <span className="sr-only">, has its own changes</span>}
                </button>
              </Tooltip>
            </Fragment>
          );
        })}
      </div>
      {/* One line, in the size note's form: what the state is and when it applies. */}
      {state && (
        <p className="style-scope-note" id={noteId}>
          <strong>{STATE_LABEL[state]} only</strong> · {STATE_NOTE[state] ?? STATE_WHEN[state]}
        </p>
      )}
    </div>
  );
}
