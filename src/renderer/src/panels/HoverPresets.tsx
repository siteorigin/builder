import type { OwnerRef, ResponsiveStyles, StyleScope } from '@shared/types';
import type { EditOperation } from '@shared/ops';
import {
  HOVER_PRESETS,
  HOVER_PRESET_LABELS,
  hoverPresetMatch,
  hoverPresetProblem,
  type HoverPreset,
  type PresetTarget
} from '@shared/hover-presets';
import { applyOps, getState } from '../store';
import { Field } from '../components/ui';
import { forLabel, refTo } from '../lib/edit-label';

/** Where the Inspector's hover presets are applied: an element, a placement's part, or one item of it. */
export interface HoverPresetsAt {
  owner: OwnerRef;
  nodeId: string;
  partId?: string;
  itemId?: string;
  /** What the presets would be applied to; null offers none. */
  target: PresetTarget | null;
  /** The styles the presets' rules are stored in there. */
  styles: ResponsiveStyles | undefined;
  /** The part or item History names, when not the element itself ("Card", "Poetry evening"). */
  subject?: string;
}

const HINT = 'Writes the hover and focus styles for you, in one step you can undo. Visitors who ask for reduced motion see no movement.';

/**
 * Named hover effects for a card, a picture or a text link (#3492). The one whose styles are all set shows as chosen;
 * choosing None, or another, removes only those of its styles that still hold its values.
 */
export function HoverPresetField({ at, scope }: { at: HoverPresetsAt; scope: StyleScope }) {
  const { target, styles } = at;
  if (!target) return null;
  const match = (p: HoverPreset) => hoverPresetMatch(styles, p, scope);
  const fits = HOVER_PRESETS.filter((p) => !hoverPresetProblem(p, target));
  // What is set already stays reachable, so it can be removed where it no longer fits.
  const shown = HOVER_PRESETS.filter((p) => fits.includes(p) || match(p) !== 'none');
  // A picture would zoom here once the box around it clips.
  const unframed = target.kind === 'image' && target.framed === false && !shown.includes('zoom-image');
  if (!shown.length && !unframed) return null;
  const active = shown.find((p) => match(p) === 'all') ?? '';
  const leftover = shown.filter((p) => match(p) === 'some');
  const op = (preset: HoverPreset, on: boolean): EditOperation => ({
    type: 'node.setHoverPreset',
    owner: at.owner,
    nodeId: at.nodeId,
    ...(at.partId !== undefined ? { partId: at.partId } : {}),
    ...(at.itemId !== undefined ? { itemId: at.itemId } : {}),
    scope,
    preset,
    on
  });
  const named = (what: string) => {
    const st = getState().snapshot?.state;
    const sized = scope === 'base' ? what : `${what} (${scope})`;
    return st ? forLabel(st, sized, refTo(at.owner, at.nodeId), at.subject) : sized;
  };
  const choose = (value: string) => {
    const next = HOVER_PRESETS.find((p) => p === value);
    const off = [active, ...leftover].filter((p): p is HoverPreset => !!p && p !== next);
    const ops = [...off.map((p) => op(p, false)), ...(next ? [op(next, true)] : [])];
    if (ops.length)
      void applyOps(
        ops,
        named(
          next ? `Apply ${HOVER_PRESET_LABELS[next].toLowerCase()}` : `Remove ${HOVER_PRESET_LABELS[active || leftover[0]].toLowerCase()}`
        )
      );
  };
  return (
    <Field
      label="Hover effect"
      hint={
        unframed ? (
          'Zoom image needs the box around this picture to clip it: set that box’s Overflow to Clip first.'
        ) : leftover.length ? (
          <>
            {leftover.map((p) => HOVER_PRESET_LABELS[p]).join(' and ')} was changed here, so some of its styles stay.{' '}
            <button
              type="button"
              className="link-btn"
              onClick={() =>
                void applyOps(
                  leftover.map((p) => op(p, false)),
                  named(`Remove ${HOVER_PRESET_LABELS[leftover[0]].toLowerCase()}`)
                )
              }
            >
              Remove them
            </button>
          </>
        ) : (
          HINT
        )
      }
    >
      <select className="select" value={active} disabled={!shown.length} onChange={(e) => choose(e.target.value)}>
        <option value="">None</option>
        {shown.map((p) => (
          <option key={p} value={p}>
            {HOVER_PRESET_LABELS[p]}
          </option>
        ))}
      </select>
    </Field>
  );
}
