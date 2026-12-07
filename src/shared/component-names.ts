import type { ComponentDefinition, GraphNode } from './types';
import { axesOf } from './variants';
import { defKey } from './component-paths';

/** Identifier suffix for slot snippet names (always prefixed, so reserved words are safe). */
export function safeIdent(name: string): string {
  return /^[a-zA-Z_][a-zA-Z0-9_]*$/.test(name) ? name : `_${name.replace(/[^a-zA-Z0-9_]/g, '_')}`;
}

export function nodeClass(def: ComponentDefinition, nodeId: string): string {
  return `so-${defKey(def.id)}__${nodeId}`;
}
/** The class a definition's root carries for one option of a variant axis. */
export function variantClass(def: ComponentDefinition, axis: string, option: string): string {
  return `so-${defKey(def.id)}--${axis}-${option}`;
}
/**
 * The axes with an option that styles a node other than the root, in axis order. Such a node carries the root's
 * class for that axis's selected option too, and variant rules match the two classes on the node itself, never through
 * the root above it: a placement of the same component inside this one (in a slot) has roots of its own between, and
 * must keep its own options.
 */
export function nodeAxes(def: ComponentDefinition, nodeId: string): string[] {
  if (nodeId === def.tree?.rootIds[0]) return [];
  return axesOf(def).flatMap(([axis, a]) =>
    Object.values(a.options).some((o) => !!o.styles && Object.hasOwn(o.styles, nodeId)) ? [axis] : []
  );
}
/** The prop a design's generated file receives an axis's selected option through. */
export const variantProp = (axis: string) => `variant_${safeIdent(axis)}`;
export function overrideClass(instanceId: string, partId: string): string {
  return `so-o-${instanceId}-${partId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}
/**
 * The class a code placement's root takes in the editor's preview only (never in the website), given through the same
 * hook as its root styles, so the editor finds the element those styles reach before any is saved.
 */
export const CODE_ROOT_CLASS = 'so-code-root';
export function pageNodeClass(nodeId: string): string {
  return `so-n-${nodeId}`.replace(/[^a-zA-Z0-9_-]/g, '-');
}

/** The identifier a slot's snippet is generated under. */
export const slotIdent = (slot: string) => `slot_${safeIdent(slot)}`;
/** Names safe to write into a class: what `defKey`, node IDs and variant IDs are made of. */
const CLASS_PART = /^[A-Za-z0-9_-]{1,80}$/;
/**
 * Inert copies of the classes a detached node had in its design (`so--d-…`). No definition's class can start that
 * way (`defKey` trims leading punctuation), so no component rule matches them, while the theme's hooks on class
 * endings (a dark section's colours, print rules) read them as before.
 */
export function detachedClasses(node: Pick<GraphNode, 'detachedFrom'>): string[] {
  const d = node.detachedFrom;
  if (!d || typeof d !== 'object' || !CLASS_KEY.test(String(d.component)) || !CLASS_PART.test(String(d.node))) return [];
  const out = [`so--d-${d.component}__${d.node}`];
  const options = d.options && typeof d.options === 'object' ? d.options : {};
  for (const axis of Object.keys(options).sort())
    if (CLASS_PART.test(axis) && CLASS_PART.test(String(options[axis]))) out.push(`so--d-${d.component}--${axis}-${options[axis]}`);
  return out;
}

/** A `defKey`, which spells out an unusual ID whole and so runs longer. */
const CLASS_KEY = /^[A-Za-z0-9_-]{1,400}$/;
