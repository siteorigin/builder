import type { GraphNode, ProjectState } from '@shared/types';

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
export function contentFieldHolding(state: ProjectState, node: GraphNode | undefined, holds: (x: unknown) => boolean): ContentField | undefined {
  if (!node) return undefined;
  if (node.kind === 'image') return within(node.image, holds) ? { prop: 'image' } : undefined;
  if (node.kind === 'link') return within(node.link, holds) ? { prop: 'link' } : undefined;
  if (node.kind === 'text') return within(node.text, holds) ? { prop: 'text' } : undefined;
  if (node.kind !== 'instance') return undefined;
  const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
  if (!def) return undefined;
  for (const [prop, schema] of Object.entries(def.properties)) {
    if (!Object.hasOwn(node.props, prop)) continue;
    const v = node.props[prop];
    if (!within(v, holds)) continue;
    if (schema.type === 'list' && Array.isArray(v)) {
      for (const item of v as Array<Record<string, unknown>>) {
        if (!item || typeof item !== 'object' || typeof item.id !== 'string') continue;
        const field = Object.keys(schema.fields).find((f) => Object.hasOwn(item, f) && within(item[f], holds));
        if (field !== undefined) return { prop, itemId: item.id, field };
      }
    } else if (schema.type === 'object' && v && typeof v === 'object' && !Array.isArray(v) && !holds(v)) {
      const o = v as Record<string, unknown>;
      const field = Object.keys(schema.fields).find((f) => Object.hasOwn(o, f) && within(o[f], holds));
      if (field !== undefined) return { prop, field };
    }
    return { prop };
  }
  return undefined;
}
