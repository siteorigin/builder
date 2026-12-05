import type { ElementNode, EntranceEffect, ImageAppearPreset, ImageNode, InstanceNode, OwnerRef, RepeatNode, TextNode } from '@shared/types';
import { APPEAR_PRESETS, IMAGE_APPEAR_PRESETS, TEXT_APPEAR_PRESETS, isAppearPreset, isImageAppearPreset, isTextAppearPreset } from '@shared/types';
import { applyOps, getState } from '../store';
import { Field, SwitchRow } from '../components/ui';
import { forLabel, refTo } from '../lib/edit-label';

/** `what` was done to the entrance of `nodeId`, named for History from the project as it is now. */
function named(what: string, owner: OwnerRef, nodeId: string): string {
  const st = getState().snapshot?.state;
  return st ? forLabel(st, what, refTo(owner, nodeId)) : what;
}

/** Each entrance as the Inspector names it. */
export const APPEAR_LABELS: Record<EntranceEffect, string> = { fade: 'Fade in', lift: 'Lift in', 'scale-subtle': 'Subtle scale', words: 'Words' };
/** Each image entrance as the Inspector names it. */
export const IMAGE_APPEAR_LABELS: Record<ImageAppearPreset, string> = { settle: 'Settle in' };

/** The entrance a node shows, in words for a section's summary line ("Lift in"), or nothing. */
export function appearSummary(node: ElementNode | InstanceNode | ImageNode | TextNode, design?: EntranceEffect): string | undefined {
  if (node.kind === 'image') return isImageAppearPreset(node.appear) ? IMAGE_APPEAR_LABELS[node.appear] : undefined;
  if (node.appear === 'none') return undefined;
  // A value the editor does not know (a hand-edited file) is no entrance: the site ignores it too.
  const own = node.kind === 'text' ? (isTextAppearPreset(node.appear) ? node.appear : undefined) : isAppearPreset(node.appear) ? node.appear : design;
  return own ? APPEAR_LABELS[own] : undefined;
}

const HINT = 'Plays the first time it scrolls into view. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.';
const WORDS_HINT = 'Its words rise in one after another the first time it scrolls into view. A heading that can’t be split without changing how it wraps fades in whole. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.';

/**
 * How a section, container or heading enters when it first scrolls into view. A section (a placement) can follow its
 * design's own entrance (`design`), choose another, or turn it off; a container has one or none; a plain-text heading
 * reveals its words, or simply shows.
 */
export function EntranceField({ owner, node, design }: { owner: OwnerRef; node: ElementNode | InstanceNode | TextNode; design?: EntranceEffect }) {
  const set = (value: string) =>
    void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: value || null }], named(value && value !== 'none' ? 'Set entrance' : value ? 'Turn entrance off' : 'Clear entrance', owner, node.id));
  if (node.kind === 'text') {
    return (
      <Field label="Entrance" hint={WORDS_HINT}>
        <select className="select" value={isTextAppearPreset(node.appear) ? node.appear : ''} onChange={(e) => set(e.target.value)}>
          <option value="">None</option>
          {TEXT_APPEAR_PRESETS.map((p) => (
            <option key={p} value={p}>
              {APPEAR_LABELS[p]}
            </option>
          ))}
        </select>
      </Field>
    );
  }
  const placement = node.kind === 'instance';
  // A container's `none` (kept for the site's motion style) shows as None, as no entrance does.
  const value = isAppearPreset(node.appear) || (placement && node.appear === 'none') ? node.appear : '';
  return (
    <Field label="Entrance" hint={HINT}>
      <select className="select" value={value} onChange={(e) => set(e.target.value)}>
        {placement && (design || value === 'none') ? (
          <>
            <option value="">Design’s own ({design ? APPEAR_LABELS[design].toLowerCase() : 'none'})</option>
            <option value="none">None</option>
          </>
        ) : (
          <option value="">None</option>
        )}
        {APPEAR_PRESETS.map((p) => (
          <option key={p} value={p}>
            {APPEAR_LABELS[p]}
          </option>
        ))}
      </select>
    </Field>
  );
}

const IMAGE_HINT = 'Fades in while it eases to its size inside its frame, the first time it scrolls into view; an image already on screen shows at once. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.';

/** How an image enters when it first scrolls into view: it settles in, or simply shows. */
export function ImageEntranceField({ owner, node }: { owner: OwnerRef; node: ImageNode }) {
  const set = (value: string) => void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: value || null }], named(value ? 'Set entrance' : 'Clear entrance', owner, node.id));
  return (
    <Field label="Entrance" hint={IMAGE_HINT}>
      <select className="select" value={isImageAppearPreset(node.appear) ? node.appear : ''} onChange={(e) => set(e.target.value)}>
        <option value="">None</option>
        {IMAGE_APPEAR_PRESETS.map((p) => (
          <option key={p} value={p}>
            {IMAGE_APPEAR_LABELS[p]}
          </option>
        ))}
      </select>
    </Field>
  );
}

/** For a list in a component's design: whether items that come into view together enter one after another. */
export function StaggerSwitch({ owner, node }: { owner: OwnerRef; node: RepeatNode }) {
  return (
    <SwitchRow
      checked={node.appearStagger === true}
      label="Stagger item entrances"
      hint="Items that come into view together start their entrances one after another. Give the item an entrance for this to show."
      onChange={(v) => void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'appearStagger', value: v }], named(v ? 'Stagger entrances' : 'Stop staggering entrances', owner, node.id))}
    />
  );
}
