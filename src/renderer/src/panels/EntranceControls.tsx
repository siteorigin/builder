import type { ElementNode, EntranceEffect, ImageAppearPreset, ImageNode, InstanceNode, OwnerRef, ProjectState, RepeatNode, TextNode } from '@shared/types';
import { APPEAR_PRESETS, IMAGE_APPEAR_PRESETS, TEXT_APPEAR_PRESETS, isAppearPreset, isImageAppearPreset, isTextAppearPreset } from '@shared/types';
import { entranceCapable } from '@engine/tree';
import { inheritedEntrance, resolveEntrance, type EntranceResolution, type EntranceSource } from '@engine/entrance';
import { applyOps, getState } from '../store';
import { Field, SwitchRow } from '../components/ui';
import { forLabel, refTo } from '../lib/edit-label';

/** `what` was done to the entrance of `nodeId`, named for History from the project as it is now. */
function named(what: string, owner: OwnerRef, nodeId: string): string {
  const st = getState().snapshot?.state;
  return st ? forLabel(st, what, refTo(owner, nodeId)) : what;
}

/** Each entrance as the editor names it. */
export const APPEAR_LABELS: Record<EntranceEffect, string> = { fade: 'Fade', lift: 'Lift', 'scale-subtle': 'Subtle scale', words: 'Words' };

/** Each image entrance as the Inspector names it. */
export const IMAGE_APPEAR_LABELS: Record<ImageAppearPreset, string> = { settle: 'Settle in' };

/** Where an entrance comes from, in words. */
export const ENTRANCE_SOURCE_WORDS: Record<EntranceSource, string> = { node: 'set here', off: 'turned off here', design: 'from the design', site: 'from Site styles' };

/** An entrance and its source ("Lift · from Site styles"); "None" when nothing chooses one. */
export function entranceWords({ preset, source }: EntranceResolution): string {
  const what = preset ? APPEAR_LABELS[preset] : 'None';
  return source ? `${what} · ${ENTRANCE_SOURCE_WORDS[source]}` : what;
}

/**
 * The entrance a node gets, for a section's summary line, or nothing when nothing chooses one. An image's and a
 * heading's are only ever their own.
 */
export function appearSummary(state: ProjectState, owner: OwnerRef, node: ElementNode | InstanceNode | ImageNode | TextNode): string | undefined {
  if (node.kind === 'image') return isImageAppearPreset(node.appear) ? IMAGE_APPEAR_LABELS[node.appear] : undefined;
  if (node.kind === 'text') return isTextAppearPreset(node.appear) ? APPEAR_LABELS[node.appear] : undefined;
  const entrance = resolveEntrance(state, owner, node.id);
  return entrance.source ? entranceWords(entrance) : undefined;
}

const HINT = 'Plays the first time it scrolls into view. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.';
const WORDS_HINT = 'Its words rise in one after another the first time it scrolls into view. A heading that can’t be split without changing how it wraps fades in whole. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.';

/**
 * How a section, container or heading enters when it first scrolls into view. A section or container can follow what
 * it inherits (its design's entrance, else the site's motion style; engine/entrance.ts), turn the entrance off, or
 * choose one; a plain-text heading reveals its words, or simply shows.
 */
export function EntranceField({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode | InstanceNode | TextNode }) {
  const set = (value: string) =>
    void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: value || null }], named(value === 'none' ? 'Turn entrance off' : value ? 'Set entrance' : node.kind === 'text' ? 'Clear entrance' : 'Follow inherited entrance', owner, node.id));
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
  // A value the editor does not know (a hand-edited file) is no choice, as it is to the site.
  const value = isAppearPreset(node.appear) || node.appear === 'none' ? node.appear : '';
  const inherited = inheritedEntrance(state, owner, node.id);
  // A choice left from before the component changed: it can only be cleared (the engine refuses any other).
  const leftover = node.kind === 'instance' && !entranceCapable(state, state.components[node.definitionId]);
  return (
    <Field
      label="Entrance"
      hint={
        <>
          {entranceWords(resolveEntrance(state, owner, node.id))}
          <span className="field-hint-note">{HINT}</span>
        </>
      }
    >
      <select className="select" value={value} onChange={(e) => set(e.target.value)}>
        <option value="">Follow ({inherited.source ? entranceWords(inherited) : 'no entrance'})</option>
        <option value="none" disabled={leftover}>
          None
        </option>
        {APPEAR_PRESETS.map((p) => (
          <option key={p} value={p} disabled={leftover}>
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
