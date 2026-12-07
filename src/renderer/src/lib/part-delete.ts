/**
 * Deleting one part of a placed section (#3356): a part that shows an optional property goes when that property is
 * emptied, as the component's own design has it, so Delete empties it. A part bound to a required property, one whose
 * content comes from elsewhere, and one the design shows whatever its property holds can't be deleted: each says why.
 */
import type { EditOperation } from '@shared/ops';
import {
  conditionHolds,
  conditionRef,
  isBinding,
  type Binding,
  type ComponentDefinition,
  type ElementRef,
  type GraphNode,
  type InstanceNode,
  type ListItem,
  type NodeTree,
  type ProjectState,
  type PropSchema
} from '@shared/types';
import { isEmptyPropValue, shownValue } from '@shared/required';
import { propBindingSchema } from '@shared/bindings';
import { teaserFields, teaserPage } from '@shared/page-teasers';
import { codePartField } from '@generator/code-part-field';
import { childLists, findParent } from '@engine/tree';
import { placedItemIndex } from '@engine/install';
import type { ProjectSnapshot } from '@shared/api';
import { listPropFor, refLabel, resolveRef } from '@shared/model';
import { editLabel } from './edit-label';
import { listEditLabel } from './list-editor';
import { contentMode } from './content-mode';
import { CONTENT_MODE_UNLOCK } from '@shared/content-mode';
import { selectionLock, structuralLockWhy } from './locks';
import { structureOffered } from './remote-session';
import type { State } from '../store';

type Own = Exclude<Binding, { $entry: string }>;
/** What Delete does to a part: the one operation that empties its property, or why it does nothing. */
export type PartDelete = { op: Extract<EditOperation, { type: 'instance.setProp' }>; label: string; seen: string } | { why: string };

/** The empty value Delete gives each kind of property a part shows. Any other kind has none. */
const EMPTY: Partial<Record<PropSchema['type'], unknown>> = {
  string: '',
  richtext: [],
  image: { assetId: null, alt: '' },
  link: { type: 'none', target: '' }
};

const own = <T>(map: Record<string, T> | undefined, key: string): T | undefined => (map && Object.hasOwn(map, key) ? map[key] : undefined);
const same = (a: unknown, b: Own): boolean =>
  isBinding(a) &&
  !('$entry' in a) &&
  ('$item' in a ? '$item' in b && a.$item === b.$item : '$prop' in b && a.$prop === b.$prop && a.field === b.field);

/** The properties an element of a design shows as its content: a button's label before its link. */
function contentOf(node: GraphNode | undefined): unknown[] {
  if (node?.kind === 'text') return [node.text];
  if (node?.kind === 'image') return [node.image];
  return node?.kind === 'link' ? [node.label, node.link] : [];
}

/** Whether emptying what `b` reads (to `empty`) leaves an element out by its own conditions. */
function hides(node: GraphNode, b: Own, empty: unknown): boolean {
  const fails = (c: GraphNode['when'], when: boolean) => !!c && same(conditionRef(c), b) && conditionHolds(c, empty, () => false) !== when;
  return fails(node.when, true) || fails(node.unless, false);
}

/** Whether everything in `id` is there for what `b` reads: its content, the containers around it and what only decorates it. */
function onlyShows(tree: NodeTree, id: string, b: Own): boolean {
  const node = own(tree.nodes, id);
  if (!node) return true;
  if (node.kind === 'icon' || node.kind === 'divider') return true;
  if (node.kind !== 'element') return contentOf(node).some((c) => same(c, b));
  return node.children.every((c) => onlyShows(tree, c, b));
}

/** Whether an element reads what `b` does anywhere: its content, its conditions, its link, its name. */
function readsField(node: GraphNode, b: Own): boolean {
  const { children: _children, ...own } = node as GraphNode & { children?: unknown };
  void _children;
  // A whole object read is a read of each of its fields, and the other way round.
  const whole = (v: unknown) =>
    isBinding(v) && '$prop' in v && '$prop' in b && v.$prop === b.$prop && (v.field === undefined || b.field === undefined);
  const within = (v: unknown): boolean => same(v, b) || whole(v) || (!!v && typeof v === 'object' && Object.values(v).some(within));
  return within(own);
}

/** Every binding an element and what it holds show as content. */
function boundIn(tree: NodeTree, id: string): Own[] {
  const node = own(tree.nodes, id);
  if (!node) return [];
  const mine = contentOf(node).filter((c): c is Own => isBinding(c) && !('$entry' in c));
  return [...mine, ...childLists(node).flatMap((l) => l.ids.flatMap((c) => boundIn(tree, c)))];
}

/**
 * What a part of a managed design shows, and whether the design leaves it out while that is empty: by a condition of
 * its own, or of a container holding nothing else. Null for a part that shows no property of its own.
 */
function designField(def: ComponentDefinition, nodeId: string): { binding: Own; goes: boolean } | null {
  const tree = def.tree;
  const node = tree && own(tree.nodes, nodeId);
  if (!tree || !node) return null;
  const shown = boundIn(tree, nodeId);
  const goes = (b: Own): boolean => {
    const schema =
      '$item' in b
        ? own((own(def.properties, listPropFor(def, nodeId) ?? '') as { fields?: Record<string, PropSchema> } | undefined)?.fields, b.$item)
        : propBindingSchema(def.properties, b);
    if (!schema || !(schema.type in EMPTY)) return false;
    // One property of the whole section shown once per item goes from every item at once.
    if ('$prop' in b && listPropFor(def, nodeId) !== undefined) return false;
    // The outermost element left out with it: a container gated on it too goes with what it holds.
    let gone: string | undefined;
    for (
      let id: string | undefined = nodeId;
      id && own(tree.nodes, id)?.kind !== 'repeat' && id !== tree.rootIds[0] && onlyShows(tree, id, b);
      id = findParent(tree, id)?.parentId ?? undefined
    )
      if (hides(tree.nodes[id], b, EMPTY[schema.type])) gone = id;
    if (!gone) return false;
    const inside = new Set<string>();
    const add = (id: string) => void (inside.add(id), childLists(tree.nodes[id]).forEach((l) => l.ids.forEach(add)));
    add(gone);
    // Anything else that reads it would change with it. Another list's field of the same name is another field.
    return Object.values(tree.nodes).every(
      (n) => inside.has(n.id) || ('$item' in b && listPropFor(def, n.id) !== listPropFor(def, nodeId)) || !readsField(n, b)
    );
  };
  const gone = shown.find(goes);
  if (gone) return { binding: gone, goes: true };
  // A layout part holding several things is the design's; one thing is what it shows.
  const first = node.kind === 'element' ? (shown.every((b) => same(b, shown[0])) ? shown[0] : undefined) : shown[0];
  return first ? { binding: first, goes: false } : null;
}

/** Whether a field, left empty, follows the page its card links to, whatever that page has for it now. */
const followsPageField = (state: ProjectState, schema: Extract<PropSchema, { type: 'list' }>, item: ListItem, field: string) =>
  !!schema.pageTeaser && !!teaserPage(state, schema.pageTeaser, item) && teaserFields(schema.pageTeaser).some(([f]) => f === field);

const required = (leaf: PropSchema) => `${leaf.label} is required, so it can’t be deleted. Edit it instead.`;

/** What Delete does to the part `ref` names in `state`, whoever asks. Null when it is no part of a placed component. */
function partDeleteIn(state: ProjectState, ref: ElementRef): PartDelete | null {
  if (!ref.instancePath.length || ref.slot !== undefined) return null;
  const name = refLabel(state, ref);
  const { def, instance: inst } = resolveRef(state, ref);
  // A code component's design is its code, with nothing to edit everywhere on the canvas.
  const design = {
    why: `${name} is part of the component’s design, so it can’t be deleted here.${def?.kind === 'code' ? '' : ' Edit the component everywhere to change it.'}`
  };
  if (ref.owner.kind === 'component' || ref.instancePath.length > 1) return design;
  if (!def || !inst) return null;
  const found = def.kind === 'code' ? (ref.partId ? codePartField(def, ref.partId) : null) : designField(def, ref.nodeId);
  if (!found) return design;
  const { binding } = found;
  const props = (inst.props ?? {}) as Record<string, unknown>;
  const prop = '$item' in binding ? listPropFor(def, ref.nodeId) : binding.$prop;
  const schema = prop === undefined ? undefined : own(def.properties, prop);
  if (prop === undefined || !schema) return design;
  const op = { type: 'instance.setProp' as const, owner: ref.owner, nodeId: inst.id, prop };
  const held = Object.hasOwn(props, prop) ? props[prop] : schema.default;
  let leaf: PropSchema | undefined;
  let value: unknown;
  let target: { itemId?: string; field?: string } = {};
  let item: ListItem | undefined;
  if ('$item' in binding) {
    if (schema.type !== 'list') return design;
    if (schema.feed || Object.hasOwn(inst.listSources ?? {}, prop))
      return { why: `${name} comes from an entry the list shows. Change it in that entry, under Content.` };
    const itemId = ref.itemPath?.[ref.itemPath.length - 1];
    leaf = own(schema.fields, binding.$item);
    if (leaf?.required) return { why: required(leaf) };
    if (leaf && itemId === undefined)
      return { why: `${name} shows once for each ${schema.itemLabel.toLowerCase()}. Select one on the page to delete it there.` };
    // A list repeated inside another shows the same items in each of the outer ones.
    if (ref.itemPath!.length > 1)
      return { why: `${name} shows in several places at once, so it can’t be deleted in one of them. Clear it in the Inspector.` };
    item =
      itemId !== undefined && Array.isArray(held)
        ? (held as ListItem[])[placedItemIndex(held as ListItem[], ref.owner, inst.id, itemId)]
        : undefined;
    if (!leaf || !item) return design;
    value = Object.hasOwn(item, binding.$item) ? item[binding.$item] : leaf.default;
    target = { itemId, field: binding.$item };
  } else {
    leaf = propBindingSchema(def.properties, binding);
    value = binding.field === undefined ? held : (shownValue(schema, held) as Record<string, unknown> | undefined)?.[binding.field];
    if (binding.field !== undefined) target = { field: binding.field };
  }
  if (isBinding(held) || isBinding(value))
    return { why: `${name} is filled in from somewhere else, so it can’t be deleted here. Change it where it comes from.` };
  if (!leaf || !Object.hasOwn(EMPTY, leaf.type)) return design;
  const empty = EMPTY[leaf.type];
  // An object that must hold something, with nothing else in it, is required as its last field.
  const last =
    schema.required &&
    schema.type === 'object' &&
    '$prop' in binding &&
    binding.field !== undefined &&
    isEmptyPropValue(schema, { ...(shownValue(schema, held) as object), [binding.field]: empty });
  if (leaf.required || last) return { why: required(leaf) };
  if (!found.goes) return design;
  // The link is what gives a card everything it shows of its page.
  if (
    item &&
    '$item' in binding &&
    schema.type === 'list' &&
    schema.pageTeaser?.link === binding.$item &&
    teaserPage(state, schema.pageTeaser, item)
  )
    return {
      why: `${name} also gives this card what it shows of the linked page, so it can’t be deleted here. Change the link in the Inspector.`
    };
  if (item && '$item' in binding && schema.type === 'list' && followsPageField(state, schema, item, binding.$item))
    return {
      why: isEmptyPropValue(leaf, value)
        ? `${name} comes from the linked page. Change it in that page’s settings.`
        : `${name} shows the linked page’s own while it is empty, so it can’t be deleted here.`
    };
  // Spaces alone can still show the part, so a text is empty only with nothing in it.
  if (leaf.type === 'string' ? (value ?? '') === '' : isEmptyPropValue(leaf, value)) return { why: `${name} is already empty.` };
  const label = editLabel(state, 'Delete', ref);
  // What the author chose to delete, as it was: the component, the field and what it held.
  const seen = JSON.stringify([def.id, prop, target, value]);
  return {
    seen,
    op: { ...op, ...target, value: structuredClone(empty) },
    label:
      target.itemId !== undefined
        ? listEditLabel(state, ref.owner, inst.id, prop, { kind: 'clear', itemId: target.itemId, field: target.field!, name }, label)
        : label
  };
}

/**
 * What Delete does to the part `ref` names now (see partDeleteIn), or why whoever is editing can't: the project is
 * read-only, Content mode protects its design, or the section is locked. Null when `ref` is no part of a placed component.
 */
export function partDelete(s: Pick<State, 'remote' | 'snapshot' | 'definitionMode'>, ref: ElementRef | null): PartDelete | null {
  const snap = s.snapshot as ProjectSnapshot | null;
  if (!snap || !ref || s.definitionMode) return null;
  const found = partDeleteIn(snap.state, ref);
  if (!found) return null;
  if (snap.readOnly) return { why: snap.readOnly.reason };
  if (!structureOffered(s)) return { why: 'Only the host and collaborators can delete parts of a section.' };
  if (contentMode(snap)) return { why: `${refLabel(snap.state, ref)} can’t be deleted. ${CONTENT_MODE_UNLOCK}` };
  if (selectionLock(snap.state, ref)) return { why: structuralLockWhy(snap.state, ref)! };
  return found;
}

/** What a menu offering Delete for the part `ref` names would delete, for deletePart to hold to; null when it offers none. */
export function partDeletable(s: Parameters<typeof partDelete>[0], ref: ElementRef | null): string | null {
  const found = partDelete(s, ref);
  return found && 'op' in found ? found.seen : null;
}

/** What a menu offered to delete (partDeletable) and the revision it read that at: only the author's own changes since,
 *  such as text typed on the canvas that lands as the menu opens (#4099), leave it on offer. */
export interface PartOffer {
  seen: string;
  revision: number;
}

/** Whether two of partDeletable's `seen` empty the same field of the same component, whatever it holds now. */
export function sameField(a: string, b: string): boolean {
  const field = (seen: string) => JSON.stringify((JSON.parse(seen) as unknown[]).slice(0, 3));
  return field(a) === field(b);
}

/** The offer a menu opening now makes for the part `ref` names (see PartOffer); null when it offers no Delete. */
export function partOffer(s: Parameters<typeof partDelete>[0], ref: ElementRef | null): PartOffer | null {
  const seen = partDeletable(s, ref);
  return seen === null || !s.snapshot ? null : { seen, revision: s.snapshot.revision };
}
