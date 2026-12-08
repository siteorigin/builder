/**
 * One axis of a placement's design (its tone, its layout) as the Inspector's Design section offers it, where the canvas
 * can show an option before it is chosen (lib/variant-preview, #4595): the option the pointer or the keys are on shows on
 * the page, and only a click, Enter or Space chooses it. Escape, Tab or a click elsewhere closes the list with the page
 * as it was. The option chosen stays on the page from that moment until the page shows its save.
 */
import { useEffect, useId, useRef } from 'react';
import type { OwnerRef, VariantAxis } from '@shared/types';
import { viewKey } from '@shared/template-view';
import { Field } from '../../components/ui';
import { OptionSelect } from '../../components/OptionSelect';
import { VariantPicker, type VariantContext } from '../../lib/variant-preview';
import { getState } from '../../store';

/** The project and page the canvas shows, as an open list reads them for each option it works out. */
function context(): VariantContext {
  const s = getState();
  return {
    state: s.snapshot?.state ?? null,
    view: viewKey(s) ?? '',
    quiet: !!s.snapshot?.aiBusy,
    workspace: s.snapshot?.workspaceKey ?? ''
  };
}

export function VariantField({
  owner,
  nodeId,
  axisId,
  axis,
  value,
  hint,
  disabled,
  onChoose
}: {
  owner: OwnerRef;
  nodeId: string;
  axisId: string;
  axis: VariantAxis;
  /** The option the placement chooses now. */
  value: string;
  hint?: string;
  /** A project open read-only: nothing to choose. */
  disabled?: boolean;
  /** Save the option chosen; what it returns (the save's result) is what the page keeps the option for. */
  onChoose: (option: string) => unknown;
}) {
  const id = useId();
  // The list open now: each opening works out its options afresh, and its closing takes what it showed off the page.
  const picker = useRef<VariantPicker | null>(null);
  useEffect(
    () => () => {
      picker.current?.close();
      picker.current = null;
    },
    []
  );
  const options = Object.entries(axis.options).map(([option, o]) => ({ value: option, label: o.label }));
  return (
    <Field label={axis.label} hint={hint} controlId={id}>
      <OptionSelect
        id={id}
        className="variant-options"
        listClassName="variant-options-list"
        labelledBy={`${id}-label`}
        describedBy={hint ? `${id}-note` : undefined}
        testId={`variant-${axisId}`}
        value={value}
        options={options}
        tabChooses={false}
        disabled={disabled}
        onOpenChange={(open) => {
          picker.current?.close();
          picker.current = open ? new VariantPicker({ owner, nodeId, axis: axisId }, context) : null;
        }}
        onActive={(option) => picker.current?.point(option)}
        onChange={(option) => (picker.current ? picker.current.choose(option, () => onChoose(option)) : onChoose(option))}
      />
    </Field>
  );
}
