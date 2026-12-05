import { useRef } from 'react';
import type { ElementNode, EntranceEffect, ImageNode, InstanceNode, OwnerRef, RepeatNode, RevealEdge, TextNode } from '@shared/types';
import { APPEAR_PRESETS, REVEAL_EDGES, TEXT_APPEAR_PRESETS, isAppearPreset, isImageAppearPreset, isTextAppearPreset, revealParts, revealPreset } from '@shared/types';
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
/** Each edge a reveal can uncover a picture from, as the Inspector names it. */
export const REVEAL_EDGE_LABELS: Record<RevealEdge, string> = { bottom: 'Bottom', top: 'Top', left: 'Left', right: 'Right' };

/** An image's entrance in words ("Settle in", "Reveal from the left, settling in"), or nothing. */
export function imageAppearLabel(preset: unknown): string | undefined {
  if (!isImageAppearPreset(preset)) return undefined;
  const reveal = revealParts(preset);
  if (!reveal) return 'Settle in';
  return `Reveal${reveal.edge === 'bottom' ? '' : ` from the ${reveal.edge}`}${reveal.settle ? ', settling in' : ''}`;
}

/** The entrance a node shows, in words for a section's summary line ("Lift in"), or nothing. */
export function appearSummary(node: ElementNode | InstanceNode | ImageNode | TextNode, design?: EntranceEffect): string | undefined {
  if (node.kind === 'image') return imageAppearLabel(node.appear);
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

const IMAGE_HINTS = {
  none: 'Plays the first time it scrolls into view; an image already on screen shows at once. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.',
  settle: 'Fades in while it eases to its size inside its frame, the first time it scrolls into view; an image already on screen shows at once. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.',
  reveal: 'Uncovers from one edge inside its frame, which never moves, the first time it scrolls into view; an image already on screen shows at once. Without JavaScript, in print and for visitors who ask for reduced motion, it simply shows.'
};

/**
 * How an image enters when it first scrolls into view: it settles in, reveals (from an edge, settling in as it
 * uncovers or not), or simply shows. Each choice is one value, written in one edit.
 */
export function ImageEntranceField({ owner, node }: { owner: OwnerRef; node: ImageNode }) {
  // The value last sent and not yet landed: a second change made before the first lands (an edge, then Settle in)
  // builds on it rather than on what the Inspector last drew, so neither undoes the other.
  const sent = useRef<{ value: string; seq: number } | undefined>(undefined);
  const set = (value: string, what: string) => {
    const mine = { value, seq: (sent.current?.seq ?? 0) + 1 };
    sent.current = mine;
    void applyOps([{ type: 'node.setContent', owner, nodeId: node.id, field: 'appear', value: value || null }], named(what, owner, node.id)).finally(() => {
      if (sent.current === mine) sent.current = undefined;
    });
  };
  const preset = isImageAppearPreset(node.appear) ? node.appear : undefined;
  const reveal = revealParts(preset);
  const latest = () => revealParts(sent.current ? sent.current.value : preset) ?? reveal ?? { edge: 'bottom' as RevealEdge, settle: false };
  const kind = reveal ? 'reveal' : preset ? 'settle' : 'none';
  const choose = (next: string) => set(next === 'reveal' ? revealPreset('bottom', false) : next === 'settle' ? 'settle' : '', next === 'none' ? 'Clear entrance' : 'Set entrance');
  return (
    <>
      <Field label="Entrance" hint={IMAGE_HINTS[kind]}>
        <select className="select" value={kind} onChange={(e) => choose(e.target.value)}>
          <option value="none">None</option>
          <option value="settle">Settle in</option>
          <option value="reveal">Reveal</option>
        </select>
      </Field>
      {reveal && (
        <>
          <Field label="Reveal from">
            <select className="select" value={reveal.edge} onChange={(e) => set(revealPreset(e.target.value as RevealEdge, latest().settle), 'Set entrance')}>
              {REVEAL_EDGES.map((edge) => (
                <option key={edge} value={edge}>
                  {REVEAL_EDGE_LABELS[edge]}
                </option>
              ))}
            </select>
          </Field>
          <SwitchRow checked={reveal.settle} label="Settle in as it uncovers" hint="Eases the picture from slightly larger to its size while the edge moves." onChange={(v) => set(revealPreset(latest().edge, v), 'Set entrance')} />
        </>
      )}
    </>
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
