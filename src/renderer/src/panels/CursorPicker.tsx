import { useId } from 'react';
import { CURSORS } from '@shared/styles';
import type { StyleValue } from '@shared/types';
import { OptionSelect, type OptionSelectOption } from '../components/OptionSelect';
import { CursorGlyph } from '../components/CursorGlyph';

/**
 * The Cursor style: every CSS cursor with a drawing of it, in groups, narrowed by what is typed (#4607). Its first
 * choice changes nothing here, showing what comes through (as a select's first option does).
 */
export function CursorPicker({
  label,
  value,
  ghost,
  ghostFrom,
  state,
  describedBy,
  onSet
}: {
  label: string;
  value: string | undefined;
  /** What shows through when nothing is set here: the value's name, or Default. */
  ghost: string;
  /** Where it comes from, the heading the choice is listed under, so it never reads as picking that cursor. */
  ghostFrom?: string;
  /** The field's state class: is-inherited, is-set or is-start. */
  state: string;
  describedBy?: string;
  onSet: (v: StyleValue | null) => unknown;
}) {
  const nameId = useId();
  const options: Array<OptionSelectOption<string>> = [
    {
      value: '',
      label: ghost,
      group: ghostFrom,
      icon: <CursorGlyph cursor={CURSORS.find((c) => c.value === ghost || c.label === ghost)?.value ?? 'auto'} />
    },
    // A hand-edited keyword the list has no drawing for still shows as what is set.
    ...(value !== undefined && !CURSORS.some((c) => c.value === value)
      ? [{ value, label: value, icon: <CursorGlyph cursor={value} /> }]
      : []),
    ...CURSORS.map((c) => ({
      value: c.value,
      label: c.label,
      group: c.group,
      icon: <CursorGlyph cursor={c.value} />,
      // The CSS keyword, where the name does not already say it.
      detail: c.label.toLowerCase() === c.value ? undefined : <code>{c.value}</code>
    }))
  ];
  return (
    <>
      <span id={nameId} hidden>
        {label}
      </span>
      <OptionSelect<string>
        className={`style-cursor${state}`}
        listClassName="style-cursor-list"
        value={value ?? ''}
        options={options}
        labelledBy={nameId}
        describedBy={describedBy}
        testId="style-cursor"
        search={{ label: `Search cursors for ${label}`, placeholder: 'Search cursors', empty: 'No cursor matches.' }}
        onChange={(v) => onSet(v === '' ? null : v)}
      />
    </>
  );
}
