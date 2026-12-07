/**
 * The heading a placed section shows, which tells it apart from another of its kind in Layers. A code component keeps
 * it in a property; a managed design, and a layout holding what the author put in it, in its heading elements.
 */
import type { ComponentDefinition, GraphNode, InstanceNode, NodeTree, ProjectState } from '@shared/types';
import { isBinding, slotChildren, slotFallback } from '@shared/types';
import { propBindingSchema } from '@shared/bindings';
import { richTextToPlain, spansText, toRichText } from '@shared/richtext';
import { evaluate, renderedTag, rendersIn, type Scope } from '@generator/checks';

/** The heading's words, or, in the design of a component, the label of the setting it shows. */
export type SectionHeading = { words: string } | { setting: string };

/** A setting of the component being edited, which has no value of its own there. */
class Setting {
  constructor(readonly label: string) {}
}

/** The tree being read and, inside a managed design, the placement that put it there. */
interface Frame {
  tree: NodeTree;
  def?: ComponentDefinition;
  /** The placement's values; none for a page or for the design being edited. */
  scope?: Scope;
  /** The placement's slot content, and where that content is written. */
  slots?: { placed: InstanceNode; frame: Frame };
}

/** Deeper than any real nesting: a design that places itself stops here. */
const MAX_DEPTH = 24;

const own = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

/** A value as the frame reads it: a binding takes the placement's value, or names the setting being edited. */
function valueIn(v: unknown, frame: Frame): unknown {
  if (!isBinding(v)) return v;
  if (frame.scope) return evaluate(v, frame.scope);
  const label = frame.def && '$prop' in v ? propBindingSchema(frame.def.properties, v)?.label : undefined;
  return label ? new Setting(label) : undefined;
}

function headingFrom(value: unknown): SectionHeading | null {
  if (value instanceof Setting) return { setting: value.label };
  const text = typeof value === 'string' ? value : Array.isArray(value) ? richTextToPlain(toRichText(value)) : '';
  const words = text.replace(/\s+/g, ' ').trim();
  return words ? { words } : null;
}

/** The property a code component heads itself with. A `title` with no heading level names something else (a video). */
function headingProp(def: ComponentDefinition): string | undefined {
  if (own(def.properties, 'heading')?.type === 'string') return 'heading';
  return own(def.properties, 'title')?.type === 'string' && own(def.properties, 'headingLevel') ? 'title' : undefined;
}

function placementHeading(state: ProjectState, n: InstanceNode, frame: Frame, depth: number): SectionHeading | null {
  const def = own(state.components, n.definitionId);
  if (!def || depth > MAX_DEPTH) return null;
  const given = (name: string) => (Object.hasOwn(n.props, name) ? valueIn(n.props[name], frame) : def.properties[name].default);
  if (!def.tree) {
    const prop = headingProp(def);
    if (prop) return headingFrom(given(prop));
    // A layout has no heading of its own: it is told apart by the first one put in it.
    for (const slot of Object.keys(def.slots ?? {})) {
      const found = firstHeading(state, slotChildren(n, slot), frame, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const props = Object.fromEntries(Object.keys(def.properties).map((name) => [name, given(name)]));
  // Whatever a visitor can open (a tab, a disclosure) counts, so the name does not follow the canvas.
  const inner: Frame = { tree: def.tree, def, scope: { props, everyState: true }, slots: { placed: n, frame } };
  return firstHeading(state, def.tree.rootIds, inner, depth + 1);
}

/** The first heading with words among these nodes, in the order the page shows them. */
function firstHeading(state: ProjectState, ids: string[], frame: Frame, depth: number): SectionHeading | null {
  for (const id of ids) {
    const n: GraphNode | undefined = own(frame.tree.nodes, id);
    if (!n || depth > MAX_DEPTH) continue;
    if (frame.scope && !rendersIn(state, frame.tree, frame.scope, n)) continue;
    let found: SectionHeading | null = null;
    if (n.kind === 'text') {
      const value = valueIn(n.text, frame);
      if (n.rich || Array.isArray(value)) {
        for (const block of Array.isArray(value) ? toRichText(value) : []) {
          if (block.type === 'h2' || block.type === 'h3' || block.type === 'h4') found ??= headingFrom(spansText(block.spans));
        }
      } else if (/^h[1-6]$/.test(renderedTag(n, frame.scope ?? { props: {} }, frame.def).tag)) found = headingFrom(value);
    } else if (n.kind === 'element') {
      found = firstHeading(state, n.children, frame, depth + 1);
    } else if (n.kind === 'instance') {
      found = placementHeading(state, n, frame, depth + 1);
    } else if (n.kind === 'slot') {
      const from = frame.slots;
      const supplied = from ? slotChildren(from.placed, n.slot) : [];
      found = supplied.length
        ? firstHeading(state, supplied, from!.frame, depth + 1)
        : firstHeading(state, slotFallback(n), frame, depth + 1);
    }
    // A repeat's items are many and come and go with its list: none of them names the section.
    if (found) return found;
  }
  return null;
}

/**
 * The heading of a placement in `tree` (the page, shell, layout or design that holds it); `def` is the component whose
 * design that is, if any.
 */
export function sectionHeading(state: ProjectState, tree: NodeTree, n: InstanceNode, def?: ComponentDefinition): SectionHeading | null {
  return placementHeading(state, n, { tree, def }, 0);
}
