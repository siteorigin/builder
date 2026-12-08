import { useId } from 'react';
import { Plus } from 'lucide-react';
import type { GraphNode, ElementNode, ProjectState, OwnerRef, ElementRef, DividerNode } from '@shared/types';
import { DIVIDER_SHAPES, DIVIDER_ICON } from '@shared/types';
import { isCarouselTrack } from '@engine/card-links';
import { findParent } from '@engine/tree';
import { treeFor } from '@shared/model';
import { forLabel, refTo } from '../../lib/edit-label';
import { insertHere } from '../../lib/actions';
import { applyOps, getState, useStore } from '../../store';
import { SwitchRow, Field } from '../../components/ui';
import { IconPicker } from '../PropEditors';
import { EntrySourceNote } from '../CollectionListControls';
import { entryAt } from '../../lib/entry-source';
import { LEVEL, Section } from './chrome';

/** Says which properties a code component's own code marks important, which styles set here cannot beat. */
/** Whether the Inspector offers a container the Carousel switch: a bulleted list, or any element left with the mark, so it can be taken off. */
export const carouselOffered = (node: GraphNode): node is ElementNode =>
  node.kind === 'element' && (node.tag === 'ul' || node.carousel !== undefined);

/** Makes a bulleted list a carousel (`ElementNode.carousel`). */
export function CarouselSwitch({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode }) {
  // Any mark shows as on, so a damaged one (`false` or text in a hand-edited document) can be taken off too.
  const on = node.carousel !== undefined;
  // Turning it off is always open; turning it on is not while the list is itself a link.
  const blocked = !on && !isCarouselTrack({ ...node, carousel: true });
  return (
    <SwitchRow
      checked={on}
      disabled={blocked}
      label="Carousel"
      hint={blocked ? 'Only a bulleted list (ul) that is not itself a link or opens something when clicked can be a carousel.' : undefined}
      info="The list scrolls sideways a slide at a time, with Previous and Next buttons when its slides don’t all fit. Use a Horizontal stack layout that doesn’t wrap, or leave Layout unset: any other layout keeps its own arrangement."
      onChange={(v) =>
        void applyOps(
          [{ type: 'node.setContent', owner, nodeId: node.id, field: 'carousel', value: v }],
          forLabel(state, v ? 'Turn on carousel' : 'Turn off carousel', refTo(owner, node.id))
        )
      }
    />
  );
}

/**
 * Adds an empty slide to the end of a carousel (#4233): a Stack made a list item in the same change, selected so the
 * next element inserted fills it. Offered while every slide is the list's own, not repeated from a list or collection.
 */
export function AddSlideButton({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode }) {
  const tree = treeFor(state, owner);
  const own = (id: string) => (tree && Object.hasOwn(tree.nodes, id) ? tree.nodes[id] : undefined);
  if (!tree || !isCarouselTrack(node) || node.children.some((id) => own(id)?.kind !== 'element')) return null;
  const add = () => {
    const snap = getState().snapshot;
    if (!snap) return;
    void insertHere(
      { primitive: 'stack', slide: `Slide ${node.children.length + 1}` },
      'slide',
      'element',
      { owner, parentId: node.id },
      snap
    );
  };
  return (
    <button type="button" className="btn btn-sm insp-inline-btn" onClick={add}>
      <Plus /> Add slide
    </button>
  );
}

/**
 * Adds a new, empty expandable section just after this one (#4233), in the same container or slot, so several can
 * stand one after another as an accordion. Not for one repeated from a list, nor the top of a design or page, where
 * nothing goes beside it.
 */
export function AddExpandableButton({ state, owner, node }: { state: ProjectState; owner: OwnerRef; node: ElementNode }) {
  const tree = treeFor(state, owner);
  if (!tree || node.tag !== 'details') return null;
  const at = findParent(tree, node.id);
  const parent = at?.parentId && Object.hasOwn(tree.nodes, at.parentId) ? tree.nodes[at.parentId] : undefined;
  if (!at || !parent || (parent.kind !== 'element' && parent.kind !== 'instance')) return null;
  const add = () => {
    const snap = getState().snapshot;
    if (!snap) return;
    void insertHere(
      { primitive: 'expandable' },
      'expandable section',
      'element',
      { owner, parentId: at.parentId, ...(at.slot !== undefined ? { slot: at.slot } : {}), index: at.index + 1 },
      snap
    );
  };
  return (
    <button type="button" className="btn btn-sm insp-inline-btn" onClick={add}>
      <Plus /> Add expandable section after
    </button>
  );
}

/**
 * Marks a container as an interaction group (a card): hovering it, or focus inside it, shows the group states of the
 * elements inside it.
 */
export function GroupSwitch({ owner, node }: { owner: OwnerRef; node: ElementNode }) {
  return (
    <SwitchRow
      checked={node.interactionGroup === true}
      label="Interaction group"
      info="Hovering it, or focus anywhere inside it, shows the Group hover and Group focus styles of the elements inside it. A group inside it is a group of its own: what that one holds follows it instead."
      onChange={(v) =>
        void applyOps(
          [{ type: 'node.setContent', owner, nodeId: node.id, field: 'interactionGroup', value: v }],
          v ? 'Make interaction group' : 'Turn off interaction group'
        )
      }
    />
  );
}

/** The entry a selected element is shown for, in a section of its own, when it is one row of a collection loop (#3018). */
export function EntryNoteSection({ state, selection }: { state: ProjectState; selection: ElementRef }) {
  const sample = useStore((s) => (s.templateMode && !s.templateMode.archive ? s.templateMode.entryId : null));
  if (!entryAt(state, selection, sample)) return null;
  return (
    <Section title="Entry" id="prim-entry" level={LEVEL}>
      <EntrySourceNote state={state} selection={selection} />
    </Section>
  );
}

/** What each divider shape draws, as the Inspector says it under the Shape choice. */
const SHAPE_HINTS: Record<(typeof DIVIDER_SHAPES)[number], string> = {
  line: 'A plain line, which screen readers announce as a separator.',
  wave: 'Decorative: a fine wavy line in this divider’s text color, hidden from screen readers.',
  angle: 'Decorative: a fine zigzag line in this divider’s text color, hidden from screen readers.',
  icon: 'Decorative: fine lines either side of an icon, in this divider’s text color, hidden from screen readers.'
};

/** A divider's shape, and the icon of one drawn around an icon: part of the design, never bound to a property. */
export function DividerShapeFields({ node, onChange }: { node: DividerNode; onChange: (field: 'shape' | 'icon', value: string) => void }) {
  const shapeId = useId();
  const iconId = useId();
  // As the site shows it: a shape or icon a hand-edited document names that cannot be drawn shows as a line, or the
  // default icon (validation reports it).
  const shape = (DIVIDER_SHAPES as readonly unknown[]).includes(node.shape) ? (node.shape ?? 'line') : 'line';
  return (
    <>
      <Field label="Shape" controlId={shapeId} hint={SHAPE_HINTS[shape]}>
        <select id={shapeId} className="select" value={shape} onChange={(e) => onChange('shape', e.target.value)}>
          <option value="line">Line</option>
          <option value="angle">Angle</option>
          <option value="wave">Wave</option>
          <option value="icon">Line with icon</option>
        </select>
      </Field>
      {shape === 'icon' && (
        <Field label="Icon" controlId={iconId}>
          <IconPicker id={iconId} value={typeof node.icon === 'string' ? node.icon : DIVIDER_ICON} onChange={(v) => onChange('icon', v)} />
        </Field>
      )}
    </>
  );
}

/**
 * The Style section of a list or a slot: each renders what it holds and no element of its own, so nothing styled on it
 * would show (#3091). It says where the styles go instead, and clears any a hand edit left on it.
 */
export function UnstyledStructure({
  node,
  id,
  stored,
  onClear
}: {
  node: GraphNode & { kind: 'repeat' | 'slot' };
  id: string;
  stored: boolean;
  onClear: () => void;
}) {
  return (
    <Section title="Style" id={id} level={LEVEL}>
      <p className="faint insp-note">
        {node.kind === 'repeat' ? 'A list' : 'A slot'} shows what it holds with no element of its own, so it has no styles. Select the
        container around it to lay out its {node.kind === 'repeat' ? 'items' : 'content'}, or an element inside it to style that.
      </p>
      {stored && (
        <button className="insp-mini" onClick={onClear}>
          Clear the styles stored on it
        </button>
      )}
    </Section>
  );
}
