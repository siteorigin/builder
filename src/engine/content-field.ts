import type { GraphNode, ListItem, ProjectState } from '@shared/types';
import { itemActionHidden } from './item-actions';

/**
 * One content field of a node, as the Inspector edits it: a placement's property, one field of an object property
 * (`field`), or one field of a list item (`itemId` and `field`); a basic element's own image, link or text.
 */
export interface ContentField {
  prop: string;
  itemId?: string;
  field?: string;
}

/** Whether `v`, or anything inside it, is what `holds` looks for. */
function within(v: unknown, holds: (x: unknown) => boolean, depth = 0): boolean {
  if (holds(v)) return true;
  if (!v || typeof v !== 'object' || depth > 12) return false;
  return (Array.isArray(v) ? v : Object.values(v)).some((x) => within(x, holds, depth + 1));
}

/**
 * The content field of `node` holding a value `holds` picks out (Project health's way to the field a finding is
 * about: an image with no description, a button's link, a link to a draft), narrowed to the object field or the list
 * item's field it is in. None when no field the Inspector edits holds it.
 */
export function contentFieldHolding(
  state: ProjectState,
  node: GraphNode | undefined,
  holds: (x: unknown) => boolean
): ContentField | undefined {
  return contentFieldsHolding(state, node, holds)[0];
}

/** Every content field of `node` holding a value `holds` picks out, in the order its Inspector shows them (see contentFieldHolding). */
export function contentFieldsHolding(state: ProjectState, node: GraphNode | undefined, holds: (x: unknown) => boolean): ContentField[] {
  if (!node) return [];
  if (node.kind === 'image') return within(node.image, holds) ? [{ prop: 'image' }] : [];
  if (node.kind === 'link') return within(node.link, holds) ? [{ prop: 'link' }] : [];
  if (node.kind === 'text')
    return [...(within(node.text, holds) ? [{ prop: 'text' }] : []), ...(within(node.link, holds) ? [{ prop: 'link' }] : [])];
  if (node.kind !== 'instance') return [];
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  if (!def) return [];
  const out: ContentField[] = [];
  for (const [prop, schema] of Object.entries(def.properties)) {
    if (!Object.hasOwn(node.props, prop)) continue;
    const v = node.props[prop];
    if (!within(v, holds)) continue;
    const before = out.length;
    if (schema.type === 'list' && Array.isArray(v)) {
      for (const item of v as Array<Record<string, unknown>>) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
        // A link the item's click action doesn't follow renders nothing, so it holds nothing shown (#4093).
        const unused = itemActionHidden(def, prop, item as ListItem);
        for (const f of Object.keys(schema.fields))
          if (!unused.includes(f) && Object.hasOwn(item, f) && within(item[f], holds)) out.push({ prop, itemId: item.id, field: f });
      }
    } else if (schema.type === 'object' && v && typeof v === 'object' && !Array.isArray(v) && !holds(v)) {
      const o = v as Record<string, unknown>;
      for (const f of Object.keys(schema.fields)) if (Object.hasOwn(o, f) && within(o[f], holds)) out.push({ prop, field: f });
    }
    if (out.length === before) out.push({ prop });
  }
  return out;
}
