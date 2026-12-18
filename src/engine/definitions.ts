/**
 * Definition-level editing of project components: removal, property schema, parts, variants, slots and
 * property bindings. Every operation keeps instances consistent with the definition it changes.
 */
import { handlesProblems, partVariables, partVariablesProblems } from '@shared/part-variables';
import { controlLoss } from './layout-controls';
import { parseAssetIcon } from '@shared/asset-icons';
import type {
  Collection,
  ComponentDefinition,
  Comparison,
  EntryBinding,
  GraphNode,
  InstanceNode,
  ListItem,
  ListProp,
  NodeTree,
  ObjectProp,
  OwnerRef,
  ProjectState,
  PropSchema,
  ScalarPropSchema,
  SlotDef,
  StateAction,
  TableValue
} from '@shared/types';
import { slotDecl, slotDeclProblem, slotFill } from './slots';
import { propBindingName, propBindingSchema } from '@shared/bindings';
import { propLabelClash } from '@shared/prop-labels';
import { isDateFieldValue } from '@shared/dates';
import {
  repeatProp,
  ELEMENT_ACTIONS,
  ELEMENT_TAGS,
  ICON_POSITIONS,
  TEXT_TAGS,
  conditionRef,
  isBinding,
  isBindingRef,
  isEntryBinding,
  isEntryListLoop,
  isStateRef,
  sameValueType,
  slotChildren
} from '@shared/types';
import { rowFieldSchema } from '@shared/collection-rows';
import { loopMembers, loopScope, type RowScope } from './collection-sources';
import { formDestinationLookup } from './form-destinations';
import { codeImports } from './code-imports';
import {
  ENTRY_CONTENT_FIELDS,
  entryChoiceProblem,
  entryComparisonProblem,
  entryFieldSchema,
  entryRowsBindingProblem,
  isEntryDateField
} from '@shared/entry-fields';
import { galleryFitProblem } from '@shared/gallery-field';
import {
  entryListField,
  listBindingMap,
  listBindingProblem,
  mappedListProp,
  rowListFitProblem,
  rowListSchema
} from '@shared/entry-list-binding';
import type { Op } from '@shared/ops';
import { STYLE_PROP_MAP, styleBindingProblem, styleSetFor } from '@shared/styles';
import { richTextToPlain, toRichText } from '@shared/richtext';
import { axesOf, codeAxisProblems, findVariant, variantOptions } from '@shared/variants';
import { EngineError, fail, findParent, getNode, getTree, instancesOf, subtreeIds } from './tree';
import { clone, placedDefaultItems, placedItemId } from './install';
import { bindingSource, requiredValueProblems } from './required';
import { REQUIRED_REFUSAL, isEmptyPropValue, optionalSchema, requiredGap, shownValue } from '@shared/required';
import { normalizeProp, tableCell } from './values';
import { editTable } from './table';
import { releaseKept } from '@shared/site-name';
import { dropDetailKeeps, renameDetailKeeps, watchDesignKeeps } from './business-details';
import {
  MAX_UI_STATES,
  STATE_FIELDS,
  acceptedTypes,
  bindingProblem,
  bindingSites,
  boundSchema,
  styleBindingSites,
  type StyleBindingSite,
  checkPropName,
  checkStateName,
  enclosingList,
  isProtoKey,
  normalizeDefault,
  normalizeProperties,
  normalizePropSchema,
  damagedState,
  normalizeUiState,
  stateActionProblem,
  uiStateProblem,
  stateRefProblem,
  stateUsers,
  withState,
  type BindField
} from './schema';
import { setTemplate, templateKindOf } from './storefront-templates';
import { defFile } from '@shared/component-paths';
import { keepPlaceholderMarks } from './form-keys';
import { namesFormFields } from '@shared/form-contract';

type OpResult = Record<string, unknown>;

function own<T>(rec: Record<string, T> | undefined, key: string): T | undefined {
  return rec && Object.hasOwn(rec, key) ? rec[key] : undefined;
}

function projectDef(state: ProjectState, id: string): ComponentDefinition {
  const def = own(state.components, id) ?? fail(`Component "${id}" does not exist.`);
  if (def.owner !== 'project')
    throw new EngineError(
      'SCOPE_MISMATCH',
      `"${def.name}" belongs to the theme. Fork it first with component.fork, then edit the returned project definition.`
    );
  return def;
}

const ID_RE = /^[a-z][a-zA-Z0-9]{0,39}$/;
const validId = (id: string, re = ID_RE) => re.test(id) && !isProtoKey(id);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------
// Dependencies and removal
// ---------------------------------------------------------------------------

/**
 * Code components whose source still needs `defId`: declared dependencies and an import of its file. (Managed trees
 * are covered by `instancesOf`.)
 */
export function dependentsOf(state: ProjectState, defId: string): ComponentDefinition[] {
  return Object.values(state.components).filter((d) => codeNeeds(state, d, defId));
}

/** Whether a code component's source needs `defId` (see `dependentsOf`). */
export function codeNeeds(state: ProjectState, d: ComponentDefinition, defId: string): boolean {
  if (d.id === defId || d.kind !== 'code') return false;
  const target = own(state.components, defId);
  const file = target ? `/${defFile(target).split('/').pop()}` : null;
  return (d.dependencies ?? []).includes(defId) || (!!file && !!d.source?.includes(file));
}

/** Overrides of a part that no longer exists style nothing; drop them, shared and per item, from every placement. */
export function dropPartOverrides(state: ProjectState, defId: string, partId: string) {
  for (const { node } of instancesOf(state, defId)) {
    if (node.overrides && Object.hasOwn(node.overrides, partId)) {
      delete node.overrides[partId];
      if (!Object.keys(node.overrides).length) delete node.overrides;
    }
    if (node.itemOverrides && Object.hasOwn(node.itemOverrides, partId)) {
      delete node.itemOverrides[partId];
      if (!Object.keys(node.itemOverrides).length) delete node.itemOverrides;
    }
  }
}

/** Definitions a definition's tree places directly. */
export function directDependencies(def: ComponentDefinition): string[] {
  const ids = new Set<string>();
  for (const n of Object.values(def.tree?.nodes ?? {})) if (n.kind === 'instance') ids.add(n.definitionId);
  return [...ids].sort();
}

/** The longest component name an operation accepts. */
const NAME_MAX = 60;
/** One trailing "(unique)" or "(unique 3)" that an earlier separate copy added. */
const UNIQUE_SUFFIX = /\s*\(unique(?:\s+\d+)?\)\s*$/i;
/** Room kept for the suffixes most series reach, up to " (unique 99)", so every copy in a series has the same stem. */
const STEM_MAX = NAME_MAX - ' (unique 99)'.length;

/** A name without the suffixes earlier copies added, cut to `max` without splitting a character in two. */
function copyStem(name: string, max = STEM_MAX): string {
  let stem = name.trim();
  for (;;) {
    while (UNIQUE_SUFFIX.test(stem)) stem = stem.replace(UNIQUE_SUFFIX, '');
    if (stem.length <= max) break;
    // A cut can expose a suffix that was mid-name, so the loop looks again.
    stem = stem.slice(0, /[\uD800-\uDBFF]/.test(stem[max - 1]) ? max - 1 : max).trimEnd();
  }
  return stem || 'Component';
}

/**
 * The name a separate copy of a component gets when the author gives none: "Card (unique)", then "Card (unique 2)"
 * and so on. Suffixes an earlier copy added are replaced rather than stacked, and the name is one no installed
 * component has yet, so every variant in the library can be told apart.
 */
export function uniqueCopyName(state: ProjectState, name: string): string {
  const stem = copyStem(name);
  const taken = new Set(Object.values(state.components).map((d) => d.name.trim().toLowerCase()));
  for (let i = 1; ; i++) {
    const suffix = i === 1 ? ' (unique)' : ` (unique ${i})`;
    const candidate = `${copyStem(stem, NAME_MAX - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

/** A component name as two are told apart: case and spacing aside. */
export const nameKey = (name: string): string => name.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * The name an imported component lands under beside another of the same name (#3468): its own when none has it (by
 * `nameKey`, among `taken`), and otherwise "Pricing card 2", then "Pricing card 3" and so on, the name cut to make room
 * for the number without splitting a character in two. A number the name ends in already is its own, and stays.
 */
export function numberedName(taken: ReadonlySet<string>, name: string): string {
  if (!taken.has(nameKey(name))) return name;
  const own = name.trim() || 'Component';
  for (let i = 2; ; i++) {
    const suffix = ` ${i}`;
    let stem = own;
    if (stem.length > NAME_MAX - suffix.length) {
      const max = NAME_MAX - suffix.length;
      stem = stem.slice(0, /[\uD800-\uDBFF]/.test(stem[max - 1]) ? max - 1 : max).trimEnd();
    }
    const candidate = `${stem}${suffix}`;
    if (!taken.has(nameKey(candidate))) return candidate;
  }
}

/**
 * The one change that removes a component together with every placement of it (#1540): each placement that is not
 * inside another one being removed, then the component. `placements` counts every placement that goes, nested ones too.
 */
export function removalWithPlacements(
  state: ProjectState,
  defId: string
): { operations: Array<Op<'node.remove'> | Op<'component.remove'>>; placements: number } {
  const uses = instancesOf(state, defId);
  const operations: Array<Op<'node.remove'> | Op<'component.remove'>> = [];
  const byOwner = new Map<string, typeof uses>();
  for (const u of uses) {
    const key = `${u.owner.kind}:${u.owner.id}`;
    byOwner.set(key, [...(byOwner.get(key) ?? []), u]);
  }
  for (const group of byOwner.values()) {
    const tree = getTree(state, group[0].owner);
    const inside = new Set<string>();
    for (const u of group) for (const id of subtreeIds(tree, u.node.id)) if (id !== u.node.id) inside.add(id);
    for (const u of group) if (!inside.has(u.node.id)) operations.push({ type: 'node.remove', owner: u.owner, nodeId: u.node.id });
  }
  operations.push({ type: 'component.remove', definitionId: defId });
  return { operations, placements: uses.length };
}

export function componentRemove(state: ProjectState, op: Op<'component.remove'>): OpResult {
  const def = own(state.components, op.definitionId) ?? fail(`Component "${op.definitionId}" does not exist.`);
  const uses = instancesOf(state, def.id);
  if (uses.length)
    fail(
      `"${def.name}" is used ${plural(uses.length, 'time')} (${[...new Set(uses.map((u) => u.label))].join(', ')}). Remove those uses first.`
    );
  const dependents = dependentsOf(state, def.id);
  if (dependents.length) fail(`"${def.name}" is needed by ${dependents.map((d) => `"${d.name}"`).join(', ')}.`);
  // A storefront template (#3219): its pages go back to the default design.
  const template = templateKindOf(state, def.id);
  if (template) setTemplate(state.site, template, null);
  delete state.components[def.id];
  delete state.themeLock.components[def.id];
  return {};
}

// ---------------------------------------------------------------------------
// Property schema
// ---------------------------------------------------------------------------

function describeNode(n: GraphNode): string {
  return n.name ?? (n.kind === 'link' ? 'a button' : n.kind === 'instance' ? 'a nested component' : `a ${n.kind} element`);
}

/** A style that follows a property, in words: "the text color of Heading", "the background of a button in its dark look". */
function styleSiteWords(site: StyleBindingSite): string {
  const what = Object.hasOwn(STYLE_PROP_MAP, site.property) ? STYLE_PROP_MAP[site.property].label.toLowerCase() : site.property;
  return `the ${what} of ${site.node ? describeNode(site.node) : 'a removed element'}${site.option ? ` in its ${site.option.id} look` : ''}`;
}

/**
 * Put a property schema in place, moving every instance's content to it. Content that no longer fits blocks the change.
 * `bindingsChecked`: the design's bindings were already checked against the whole new schema (a design built whole).
 */
function applyPropSchema(state: ProjectState, def: ComponentDefinition, name: string, schema: PropSchema, bindingsChecked = false) {
  const prev = own(def.properties, name);
  if (own(def.state, name)) fail(`"${def.name}" already has UI state "${name}". A property needs a name of its own.`);
  if (!prev && Object.keys(def.properties).length >= 60) fail('A component can have at most 60 properties.');
  for (const site of bindingsChecked ? [] : bindingSites(def)) {
    const b = site.binding;
    if ('$prop' in b && b.$prop === name) {
      // A binding to one field of an object reads that field's schema.
      const bound = propBindingSchema({ [name]: schema }, b);
      if (!bound)
        fail(
          `"${name}" is shown by ${describeNode(site.node)} through its field "${b.field}". Keep that field in an object property, or unbind it first.`
        );
      const nested = site.field === 'prop' ? state.components[(site.node as InstanceNode).definitionId]?.properties[site.prop!] : undefined;
      const ok = acceptedTypes(site.node, site.field as BindField, nested);
      if (ok && !ok.includes(bound.type))
        fail(
          `"${propBindingName(b)}" is shown by ${describeNode(site.node)} as its ${site.field === 'prop' ? site.prop : site.field}, which needs a ${ok.join(' or ')} property. Unbind it first.`
        );
      const problem = bindingProblem(state, site, bound);
      if (problem) fail(`"${name}" cannot change this way: ${describeNode(site.node)} ${problem}`);
    }
    if ('$item' in b && enclosingRepeatProp(def, site.node.id) === name) {
      if (schema.type !== 'list') fail(`"${name}" is repeated in the design, so it must stay a list.`);
      const f = own(schema.fields, b.$item);
      if (!f) fail(`List items of "${name}" are shown using the field "${b.$item}". Keep that field, or unbind it first.`);
      const nested = site.field === 'prop' ? state.components[(site.node as InstanceNode).definitionId]?.properties[site.prop!] : undefined;
      const ok = acceptedTypes(site.node, site.field as BindField, nested);
      if (ok && !ok.includes(f.type))
        fail(`The list field "${b.$item}" is shown by ${describeNode(site.node)}, which needs a ${ok.join(' or ')} field.`);
      const problem = bindingProblem(state, site, f);
      if (problem) fail(`The list field "${b.$item}" cannot change this way: ${describeNode(site.node)} ${problem}`);
    }
  }
  // A style that follows the property must still take whatever token of its group a placement can choose.
  for (const site of bindingsChecked ? [] : styleBindingSites(def)) {
    if (site.prop !== name) continue;
    const problem = styleBindingProblem({ properties: { ...def.properties, [name]: schema } }, site.node, site.property, { $prop: name });
    if (problem)
      fail(`"${name}" cannot change this way: ${styleSiteWords(site)} follows it. ${problem} Give that style a value of its own first.`);
  }
  // Changing the type of a property that has content keeps that content only where the conversion is lossless.
  const lossless: Record<string, string[]> = {
    string: ['richtext', 'enum', 'number'],
    richtext: ['string'],
    enum: ['string'],
    number: ['string']
  };
  // A token property that takes another group (or a Shopify property another kind) is as much a change of type: no value of the old one fits it.
  const retyped = prev && !sameValueType(prev, schema);
  const carried = movedTokenFields(prev, schema);
  // List items carry IDs, and each placement needs its own, as a new placement gets them. A property that starts
  // holding items now gives every placement without a value its own copy of the default items, so no two share an
  // item's ID and the items the Inspector shows are the ones its edits find. A computed list stores nothing.
  const startsList = schema.type === 'list' && !schema.feed && (prev?.type !== 'list' || !!prev.feed);
  const ownItems = (owner: OwnerRef, node: InstanceNode) => {
    // Item styles kept for the default items (from before the property was removed) move to the placement's copies.
    const defaults = new Set((schema.default as ListItem[]).map((it) => it.id));
    for (const entry of Object.values(node.itemOverrides ?? {})) {
      if (entry?.list !== name || !entry.items || typeof entry.items !== 'object' || Array.isArray(entry.items)) continue;
      entry.items = Object.fromEntries(
        Object.entries(entry.items).map(([id, rs]) => [defaults.has(id) ? placedItemId(owner, node.id, id) : id, rs])
      );
    }
    return placedDefaultItems(owner, node, schema.default);
  };
  // A computed list showed a collection's entries whatever a placement held for it: an empty list held there is not content.
  const fromFeed = prev?.type === 'list' && !!prev.feed;
  const placeholder = (v: unknown) => fromFeed && !isBinding(v) && (!Array.isArray(v) || !v.length);
  const placements = instancesOf(state, def.id);
  const settleKeeps = watchDesignKeeps(
    placements.map((p) => p.node),
    name,
    prev
  );
  for (const { node, label, owner } of placements) {
    if (!Object.hasOwn(node.props, name) || (startsList && placeholder(node.props[name]))) {
      if (startsList) node.props[name] = ownItems(owner, node);
      continue;
    }
    const v = carried(node.props[name]);
    if (isBinding(v)) {
      // Bound straight through from an enclosing component: both ends must keep the same type.
      const parent = owner.kind === 'component' ? state.components[owner.id] : undefined;
      const from = parent ? boundSchema(parent, node.id, v) : undefined;
      if (from && !sameValueType(from, schema))
        fail(`"${parent!.name}" passes its ${typeName(from)} property to "${name}". Change both together, or unbind it there first.`);
      // What arrives through the binding must never be empty where the property now requires a value.
      const source = from ?? bindingSource(state, owner, node, v, schema);
      const gap = source ? requiredGap(source, schema) : null;
      if (gap)
        fail(
          `${label}: ${describeNode(node)} takes “${source!.label}” as “${schema.label}”: ${gap}. Make it required there first, or unbind it.`
        );
      continue;
    }
    // A value still at the old default (a list's copied items, or a theme placement's copy made unique) is kept where
    // the new type can hold it, and otherwise starts over: a list from the new default items, anything else following
    // the new default (#2831).
    const atDefault = retyped && JSON.stringify(v) === JSON.stringify(prev!.default);
    const startOver = () => {
      if (schema.type === 'list') node.props[name] = ownItems(owner, node);
      else delete node.props[name];
    };
    const convertible = !retyped || (lossless[prev!.type] ?? []).includes(schema.type);
    if (atDefault && (!convertible || schema.type === 'list')) {
      startOver();
      continue;
    }
    if (!convertible)
      fail(
        `${label}: "${name}" has content that a ${typeName(schema)} property cannot keep. Remove the property and add it again to start over.`
      );
    try {
      // Rich text kept as a plain string keeps its words.
      const kept = retyped && prev!.type === 'richtext' && schema.type === 'string' ? richTextToPlain(toRichText(v)) : v;
      // A value left empty stays: a property made required now reports each placement still missing it, never refusing
      // the change. One the change itself would empty (content the new type cannot keep) is refused, as an edit is.
      const next = normalizeProp(optionalSchema(schema), kept, state, `${def.name} → ${schema.label}`);
      const emptied = emptiedByChange(prev, schema, v, next, `${def.name} → ${schema.label}`);
      if (emptied) fail(emptied, REQUIRED_REFUSAL);
      if (namesFormFields(def)) keepPlaceholderMarks(v, next);
      node.props[name] = next;
    } catch (e) {
      if (!(e instanceof EngineError)) throw e;
      if (atDefault) {
        startOver();
        continue;
      }
      fail(`${label}: ${e.message} Change that content first, or remove the property and add it again.`, e.details);
    }
  }
  def.properties[name] = schema;
  settleKeeps(schema);
}

/** A property's type as a message names it: a token property takes one group's tokens and no other, a Shopify one products or collections. */
const typeName = (schema: PropSchema | ScalarPropSchema) =>
  schema.type === 'token' ? `${schema.tokenGroup} token` : schema.type === 'shopify' ? `Shopify ${schema.bindingKind}` : schema.type;

/**
 * Carries a placement's list items or object through a change of a field to or from a token or a Shopify product or collection, or to another token group or kind:
 * no value of the old field fits the new one, so a value still at what it started with (the object's own default for
 * the field, else the field's) takes the new start. Anything else is left for the new schema to refuse: a new item's
 * ID does not say which starting item it came from.
 */
function movedTokenFields(prev: PropSchema | undefined, schema: PropSchema): (v: unknown) => unknown {
  const kept = (v: unknown) => v;
  if ((prev?.type !== 'list' && prev?.type !== 'object') || prev.type !== schema.type) return kept;
  const next = schema as ListProp | ObjectProp;
  const moves = Object.entries(next.fields).flatMap(([field, now]) => {
    const was = own(prev.fields, field);
    const bare = (s: ScalarPropSchema) => s.type === 'token' || s.type === 'shopify';
    if (!was || (!bare(was) && !bare(now))) return [];
    return sameValueType(was, now) ? [] : [{ field, was, now }];
  });
  if (!moves.length) return kept;
  const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v) && !isBinding(v);
  // An object can start a field at a default of its own.
  const start = (of: PropSchema, field: string, otherwise: unknown) =>
    of.type === 'object' && record(of.default) && Object.hasOwn(of.default, field) ? of.default[field] : otherwise;
  const move = (holder: unknown) => {
    if (!record(holder)) return holder;
    const out = { ...holder };
    for (const m of moves)
      if (Object.hasOwn(out, m.field) && JSON.stringify(out[m.field]) === JSON.stringify(start(prev, m.field, m.was.default)))
        out[m.field] = clone(start(schema, m.field, m.now.default));
    return out;
  };
  return (v) => (Array.isArray(v) ? v.map(move) : move(v));
}

/**
 * The first required value a schema change would leave empty that held something before it (under the old schema):
 * its message, or null. One that was empty already, or new with the change, is reported instead (requiredProblems).
 */
function emptiedByChange(prev: PropSchema | undefined, schema: PropSchema, before: unknown, after: unknown, label: string): string | null {
  if (!prev) return null;
  const row = (list: unknown, id: string) =>
    Array.isArray(list)
      ? (list as Array<Record<string, unknown> | null>).find((it) => !!it && typeof it === 'object' && it.id === id)
      : undefined;
  for (const p of requiredValueProblems(schema, after, label)) {
    let was: unknown;
    let wasSchema: PropSchema | ScalarPropSchema | undefined;
    if (!p.key) [was, wasSchema] = [shownValue(prev, before), prev];
    else if (!p.key.includes('|')) {
      // One field of an object, as the placement held it (a field it left out showed a default, and still does).
      const o = before && typeof before === 'object' && !Array.isArray(before) ? (before as Record<string, unknown>) : {};
      if (!Object.hasOwn(o, p.key)) continue;
      [was, wasSchema] = [o[p.key], prev.type === 'object' && Object.hasOwn(prev.fields, p.key) ? prev.fields[p.key] : undefined];
    } else {
      const at = p.key.lastIndexOf('|');
      const item = row(before, p.key.slice(0, at));
      const field = p.key.slice(at + 1);
      if (!item || !Object.hasOwn(item, field)) continue;
      [was, wasSchema] = [item[field], prev.type === 'list' && Object.hasOwn(prev.fields, field) ? prev.fields[field] : undefined];
    }
    if (wasSchema && !isEmptyPropValue(wasSchema as PropSchema, was)) return p.message;
  }
  return null;
}

function enclosingRepeatProp(def: ComponentDefinition, nodeId: string): string | null {
  const tree = def.tree!;
  // A tree damaged by hand can list a node under itself: each parent is visited once.
  const seen = new Set<string>([nodeId]);
  let cur = findParent(tree, nodeId);
  while (cur?.parentId && !seen.has(cur.parentId)) {
    seen.add(cur.parentId);
    const p = tree.nodes[cur.parentId];
    if (p?.kind === 'repeat') return repeatProp(p) ?? null;
    cur = findParent(tree, cur.parentId);
  }
  return null;
}

function removeProp(state: ProjectState, def: ComponentDefinition, name: string, bindingsChecked = false) {
  const sites = bindingsChecked ? [] : bindingSites(def).filter((s) => '$prop' in s.binding && s.binding.$prop === name);
  const filtering = sites.find((s) => s.field === 'filter');
  if (filtering)
    fail(`"${name}" turns on the category filter of ${describeNode(filtering.node)}. Change the design without that filter first.`);
  if (sites.length)
    fail(`"${name}" is still shown by ${sites.map((s) => describeNode(s.node)).join(', ')}. Unbind or remove those elements first.`);
  const styled = bindingsChecked ? [] : styleBindingSites(def).filter((s) => s.prop === name);
  if (styled.length)
    fail(`"${name}" still paints ${[...new Set(styled.map(styleSiteWords))].join(', ')}. Give those styles values of their own first.`);
  delete def.properties[name];
  for (const { node } of instancesOf(state, def.id)) {
    delete node.props[name];
    releaseKept(node, name);
    dropDetailKeeps(node, name);
  }
}

/**
 * A schema as JSON without its label, its own settings in any order. What they hold keeps its order: a list's or an
 * object's fields in another order are another schema.
 */
const settingsJson = (schema: object): string => {
  const rec = schema as Record<string, unknown>;
  return JSON.stringify(
    Object.keys(rec)
      .filter((k) => k !== 'label' && rec[k] !== undefined)
      .sort()
      .map((k) => [k, rec[k]])
  );
};

export function setPropSchema(state: ProjectState, op: Op<'component.setPropSchema'>): OpResult {
  const def = projectDef(state, op.definitionId);
  // A schema that differs from the stored one only in its label renames what authors see and nothing else: the
  // property keeps its name (even one older rules allowed), its bindings and every placement's value as stored.
  const prev = own(def.properties, op.prop);
  if (prev && settingsJson(op.schema) === settingsJson(prev)) {
    const label = typeof op.schema.label === 'string' ? op.schema.label.trim().slice(0, 80) : '';
    if ((label || op.prop) !== prev.label) checkLabelFree(def, def.properties, op.prop, label || op.prop);
    prev.label = label || op.prop;
    return {};
  }
  checkPropName(op.prop);
  const schema = normalizePropSchema(op.schema, state, op.prop);
  // Only a label that changes is checked: one a property already has never blocks an edit to its other settings.
  if (schema.label !== prev?.label) checkLabelFree(def, def.properties, op.prop, schema.label);
  applyPropSchema(state, def, op.prop, schema);
  return {};
}

/**
 * Refuse a label another property of a design already reads as (#5899): placements list properties by label, so two
 * that read the same can't be told apart. A code component's labels come from its source, which says what it says.
 */
function checkLabelFree(def: ComponentDefinition, properties: Record<string, PropSchema>, prop: string, label: string) {
  if (def.kind !== 'managed') return;
  const clash = propLabelClash(properties, label, prop);
  if (clash)
    fail(
      `"${def.name}" already has a property called "${properties[clash].label}" ("${clash}"). Give "${prop}" a label that reads differently, or show "${clash}" instead.`
    );
}

/**
 * Put a managed component's properties in a new order: what each placement's Content lists them in. Every property
 * keeps its schema, its bindings and each placement's value; only the order changes.
 */
export function orderProperties(state: ProjectState, op: Op<'component.orderProperties'>): OpResult {
  const def = projectDef(state, op.definitionId);
  if (def.kind !== 'managed') fail(`"${def.name}" is a code component; its properties are ordered in its source.`);
  const keys = Object.keys(def.properties);
  const seen = new Set<string>();
  for (const name of op.order) {
    if (!own(def.properties, name)) fail(`"${def.name}" has no property "${name}".`);
    if (seen.has(name)) fail(`"${name}" is listed twice.`);
    seen.add(name);
  }
  const missing = keys.filter((k) => !seen.has(k));
  if (missing.length) fail(`The order leaves out ${missing.map((k) => `"${k}"`).join(', ')}. List every property of "${def.name}".`);
  def.properties = Object.fromEntries(op.order.map((name) => [name, def.properties[name]]));
  return {};
}

/**
 * Change only a property's default: what placements without a value of their own show, and what new placements start
 * with. Its schema and every placement's own value stay as they are.
 */
export function setPropDefault(state: ProjectState, op: Op<'component.setPropDefault'>): OpResult {
  const def = projectDef(state, op.definitionId);
  const schema = own(def.properties, op.prop) ?? fail(`"${def.name}" has no property "${op.prop}".`);
  const label = `${def.name} → ${schema.label}`;
  if (op.tableEdit) {
    // One step of the table editor's, by row and column ID, on the default as it is saved now.
    if (op.value !== undefined) fail(`${label}: send a new default or one table step, not both.`);
    if (schema.type !== 'table') fail(`"${op.prop}" is not a table property.`);
    const r = editTable(schema.default, op.tableEdit, label, tableCell(state));
    schema.default = normalizeDefault(schema, r.value, state, label) as TableValue;
    return r.rowId ? { rowId: r.rowId } : r.columnId ? { columnId: r.columnId } : {};
  }
  if (op.value === undefined) fail(`${label}: setPropDefault needs the new default as its value.`);
  const settleKeeps = watchDesignKeeps(
    instancesOf(state, def.id).map((p) => p.node),
    op.prop,
    schema
  );
  // An object's default can change one field at a time; the fields left out keep theirs.
  (schema as { default: unknown }).default = normalizeDefault(
    schema,
    op.value,
    state,
    label,
    schema.type === 'object' ? schema.default : undefined
  );
  settleKeeps(schema);
  return {};
}

export function removePropSchema(state: ProjectState, op: Op<'component.removePropSchema'>): OpResult {
  const def = projectDef(state, op.definitionId);
  if (!own(def.properties, op.prop)) fail(`"${def.name}" has no property "${op.prop}".`);
  removeProp(state, def, op.prop);
  return {};
}

/** A stored property that goes by another name in a replaced schema. */
export interface PropRename {
  from: string;
  to: string;
}

/** Renames that each move one stored property to one property of the new schema. */
function checkRenames(def: ComponentDefinition, next: Record<string, PropSchema>, renames: PropRename[]) {
  if (!renames.length) return;
  // A design binds properties by name; only code components, which have none, rename this way.
  if (def.tree) fail(`"${def.name}" shows its properties in its design, so they cannot be renamed this way.`);
  const from = new Set<string>();
  const to = new Set<string>();
  for (const r of renames) {
    if (!own(def.properties, r.from)) fail(`"${def.name}" has no property "${r.from}" to rename.`);
    if (!Object.hasOwn(next, r.to)) fail(`"${r.from}" is renamed to "${r.to}", which is not one of the new properties.`);
    if (r.from === r.to) fail(`"${r.from}" is renamed to itself.`);
    if (from.has(r.from)) fail(`"${r.from}" is renamed twice.`);
    if (to.has(r.to)) fail(`More than one property is renamed to "${r.to}".`);
    from.add(r.from);
    to.add(r.to);
  }
}

/**
 * Move renamed properties all at once (so two names can swap): the schema, every placement's value, bound or not,
 * and the examples. A destination that held another property's value has had it removed already.
 */
function moveProps(state: ProjectState, def: ComponentDefinition, renames: PropRename[]) {
  const move = (rec: Record<string, unknown>) => {
    const held = renames.filter((r) => Object.hasOwn(rec, r.from)).map((r) => [r.to, rec[r.from]] as const);
    for (const r of renames) {
      delete rec[r.from];
      delete rec[r.to];
    }
    for (const [to, v] of held) rec[to] = v;
  };
  move(def.properties as Record<string, unknown>);
  const renamed = new Map(renames.map((r) => [r.from, r.to]));
  for (const { node } of instancesOf(state, def.id)) {
    move(node.props);
    // One item's styles name the list they were set for: a renamed list keeps them.
    for (const entry of Object.values(node.itemOverrides ?? {}))
      if (entry && typeof entry === 'object' && typeof entry.list === 'string' && renamed.has(entry.list))
        entry.list = renamed.get(entry.list)!;
    // A brand text kept through renames is the old property's: the one now under its name starts afresh.
    for (const r of renames) {
      releaseKept(node, r.from);
      releaseKept(node, r.to);
    }
    // A value kept through changes of the site's details moves with its property (#1368).
    renameDetailKeeps(node, renamed);
  }
  for (const ex of def.examples ?? []) if (ex.props) move(ex.props);
}

/**
 * Replace a definition's whole property schema (used when saving a code component's manifest, and by a design built
 * whole). `renames` names the stored properties that the new schema keeps under another name, so their content moves
 * instead of being removed. `bindingsChecked`: the design in place has had every binding checked against `raw` already,
 * so only the placements' content is moved and checked here.
 */
export function replaceProperties(
  state: ProjectState,
  def: ComponentDefinition,
  raw: Record<string, unknown>,
  renames: PropRename[] = [],
  { bindingsChecked = false } = {}
) {
  const next = normalizeProperties(raw, state);
  checkRenames(def, next, renames);
  // Each label checked against the ones before it, so the message names the first of two that read the same.
  const seen: Record<string, PropSchema> = {};
  for (const [name, schema] of Object.entries(next)) {
    checkLabelFree(def, seen, name, schema.label);
    seen[name] = schema;
  }
  const from = new Set(renames.map((r) => r.from));
  const to = new Set(renames.map((r) => r.to));
  // Removed: a stored property the new schema leaves out, or whose name a renamed one takes over.
  for (const name of Object.keys(def.properties))
    if (!from.has(name) && (!Object.hasOwn(next, name) || to.has(name))) removeProp(state, def, name, bindingsChecked);
  if (renames.length) moveProps(state, def, renames);
  // Each property then takes its new schema, checked against the content it moved with.
  const ordered: Record<string, PropSchema> = {};
  for (const [name, schema] of Object.entries(next)) {
    applyPropSchema(state, def, name, schema, bindingsChecked);
    ordered[name] = def.properties[name];
  }
  // Keep the order the caller gave, so an edited manifest reads the way it was written.
  def.properties = ordered;
  // Examples keep only the properties the component has, with values their schemas accept.
  for (const ex of def.examples ?? []) {
    for (const [name, v] of Object.entries(ex.props ?? {})) {
      const schema = own(def.properties, name);
      try {
        if (schema) ex.props[name] = normalizeProp(schema, v, state, `${def.name} example`);
        else delete ex.props[name];
      } catch (e) {
        if (!(e instanceof EngineError)) throw e;
        delete ex.props[name];
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Parts, variants and slots
// ---------------------------------------------------------------------------

export function setPart(state: ProjectState, op: Op<'component.setPart'>): OpResult {
  const def = projectDef(state, op.definitionId);
  const prev = own(def.parts, op.partId);
  // A part the component has keeps the name it was loaded with; a new one needs a plain name.
  if (!prev && !validId(op.partId)) fail(`Part IDs must be camelCase identifiers ("${op.partId}").`);
  let node: GraphNode | undefined;
  if (def.kind === 'managed' && def.tree) {
    node = getNode(def.tree, op.nodeId);
    if (op.partId === 'root' && op.nodeId !== def.tree.rootIds[0]) fail('The root part is always the outermost element.');
    if (node.kind === 'slot' || node.kind === 'repeat') fail('Slots and repeats render no element of their own, so they cannot be parts.');
    const other = Object.entries(def.parts).find(([pid, p]) => pid !== op.partId && p.nodeId === op.nodeId);
    if (other) fail(`That element is already the "${other[0]}" part.`);
  } else {
    if (op.partId === 'root' && op.nodeId !== 'root') fail('The root part of a code component is always "root".');
    if (!/^[a-z][\w-]{0,40}$/.test(op.nodeId)) fail(`"${op.nodeId}" is not a valid part name.`);
  }
  let controls: string[] | undefined;
  if (op.styleControls) {
    const bad = op.styleControls.filter((c) => !Object.hasOwn(STYLE_PROP_MAP, c));
    if (bad.length) fail(`Unknown style properties: ${bad.join(', ')}.`);
    controls = [...new Set(op.styleControls)];
  } else controls = prev && prev.nodeId === op.nodeId ? prev.styleControls : node ? styleSetFor(node) : undefined;
  // A code component's part keeps the list its code repeats it over (see declareCodeNames).
  const list = def.kind === 'code' && prev ? prev.list : undefined;
  // And the variables its code reads (shared/part-variables.ts), which a split may be bound to.
  const variables = def.kind === 'code' && prev ? prev.variables : undefined;
  // Its variables and the splits bound to them must still be ones a release could declare: a split's part may not
  // start placing itself on the columns the split shares out, say. Only what this edit would newly break refuses it.
  const before = new Set(variableProblems(def));
  const next = {
    nodeId: op.nodeId,
    label: op.label.trim(),
    ...(controls ? { styleControls: controls } : {}),
    ...(list !== undefined ? { list } : {}),
    ...(variables !== undefined ? { variables } : {})
  };
  const broken = variableProblems({ ...def, parts: { ...def.parts, [op.partId]: next } }).find((p) => !before.has(p));
  if (broken) fail(`"${def.name}": ${broken}`);
  def.parts[op.partId] = next;
  return {};
}

/** What is wrong with `def`'s part variables and the handles bound to them, as a release's loader reads them. */
const variableProblems = (def: ComponentDefinition) => [...partVariablesProblems(def), ...handlesProblems(def)];

/** `def` as it would stand without option `id` of axis `axisId` (and without the axis, were it its last), for a check. */
function removedOption(def: ComponentDefinition, axisId: string, id: string): ComponentDefinition {
  const { [id]: _gone, ...options } = def.variantAxes![axisId].options;
  const axes = { ...def.variantAxes };
  if (Object.keys(options).length) axes[axisId] = { ...axes[axisId], options };
  else delete axes[axisId];
  return { ...def, variantAxes: axes };
}

/** A part or slot name as its label: "priceTotal" is "Price total". */
const labelOf = (id: string) =>
  id
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase()
    .replace(/^./, (c) => c.toUpperCase());

/**
 * Declares the parts and slots a code component's code shows (as the code check reads them from its syntax tree) that
 * its contract does not have yet, each under its own name: "total" is the "Total" part, "content" the "Content" slot.
 * Names that are not plain camelCase words are left to the code check to report. Nothing is taken away: a part or slot
 * the code no longer shows keeps its placements' styles and content until it is removed.
 *
 * Which list each part is shown once per item of (`lists`, read from the item class the code gives it) is the code's
 * to say every time it is saved: a part whose code no longer gives it one item's class, or names a list that is not
 * one of the component's own, is styled for every item together again, and any one item's styles wait unused.
 */
export function declareCodeNames(
  def: Pick<ComponentDefinition, 'kind' | 'parts' | 'slots'> & { properties?: ComponentDefinition['properties'] },
  names: { parts: readonly string[]; slots: readonly string[]; lists?: Readonly<Record<string, string>> }
): void {
  if (def.kind !== 'code') return;
  for (const id of names.parts) if (id !== 'root' && validId(id) && !own(def.parts, id)) def.parts[id] = { nodeId: id, label: labelOf(id) };
  for (const name of names.slots) if (validId(name) && !own(def.slots, name)) (def.slots ??= {})[name] = { label: labelOf(name) };
  if (!names.lists || !def.properties) return;
  for (const id of Object.keys(def.parts)) {
    const part = def.parts[id];
    const list = id === 'root' ? undefined : own(names.lists, id);
    const schema = list !== undefined ? own(def.properties, list) : undefined;
    if (list !== undefined && schema?.type === 'list' && !schema.feed) part.list = list;
    else delete part.list;
  }
}

/** The declared slots of a component that hold content in at least one of its placements. */
export function filledSlots(state: ProjectState, def: ComponentDefinition): string[] {
  const uses = instancesOf(state, def.id);
  return Object.keys(def.slots ?? {}).filter((slot) => uses.some((u) => slotChildren(u.node, slot).length > 0));
}

export function removePart(state: ProjectState, op: Op<'component.removePart'>): OpResult {
  const def = projectDef(state, op.definitionId);
  if (op.partId === 'root') fail('Every component keeps its root part.');
  const part = own(def.parts, op.partId) ?? fail(`"${def.name}" has no part "${op.partId}".`);
  // What placements set for its layout controls is never lost unsaid (#6333): each goes on its own first, naming them.
  for (const [key, v] of partVariables(def, op.partId)) {
    const id = key.slice(key.indexOf(':') + 1);
    const { placements, places } = controlLoss(state, def, id);
    if (placements)
      fail(
        `"${def.name}": the part "${part.label}" has the layout control “${v.label}”, set on ${plural(placements, 'placement')} (${places.join(', ')}). Remove that control first, with component.removePartVariable.`
      );
  }
  delete def.parts[op.partId];
  dropPartOverrides(state, def.id, op.partId);
  // A handle that names the part (a split between it and another, an edge dragging its side), or sets a variable it
  // declared, goes with it. Read defensively: a hand-edited project's handles may not be well formed.
  if (Array.isArray(def.handles)) {
    const names = (h: Record<string, unknown> | null | undefined) =>
      !!h && (h.part === op.partId || h.edgePart === op.partId || (Array.isArray(h.between) && h.between.includes(op.partId)));
    const kept = def.handles.filter((h) => !names(h as unknown as Record<string, unknown> | null));
    if (kept.length) def.handles = kept;
    else delete def.handles;
  }
  return {};
}

export function setVariant(state: ProjectState, op: Op<'component.setVariant'>): OpResult {
  const def = projectDef(state, op.definitionId);
  const existing = Object.keys(def.variantAxes ?? {});
  const holding = existing.filter((a) => Object.hasOwn(def.variantAxes![a].options, op.variant));
  // Without a named axis: the axis that already has this option, the only axis, or a first one.
  const axisId =
    op.axis ??
    (holding.length === 1
      ? holding[0]
      : existing.length === 1
        ? existing[0]
        : existing.length
          ? fail(`"${def.name}" has several variant axes (${existing.join(', ')}). Name the axis.`)
          : 'style');
  // An axis or option the component has keeps the ID it was loaded with; a new one needs a plain ID.
  const had = own(def.variantAxes, axisId);
  if (!had && !validId(axisId)) fail(`Variant axis names must be camelCase identifiers ("${axisId}").`);
  if (!(had && own(had.options, op.variant)) && !validId(op.variant, /^[a-z][a-z0-9-]{0,39}$/))
    fail(`Variant IDs use lowercase letters, numbers and hyphens ("${op.variant}").`);
  if (op.prop !== undefined && def.kind !== 'code')
    fail(`"${def.name}" is a design, which takes every variant itself: only a code component takes one through a property.`);
  const problemKey = (p: { axis: string; kind: string }) => `${p.axis}:${p.kind}`;
  const wrong = new Set(codeAxisProblems(def).map(problemKey));
  // Code that places this component passes each axis under the prop it has now, written into its source: while any
  // such code still names that prop, the axis stays on it (a batch that changes that code first may move it).
  const moving = def.kind === 'code' && op.prop !== undefined && had?.prop !== undefined && op.prop !== had.prop;
  const named = moving ? new RegExp(`\\b${had!.prop!.replace(/[^A-Za-z0-9_]/g, '')}\\b`) : null;
  const caller = named
    ? Object.values(state.components).find((d) => codeImports(state, d, def.id) && named.test(d.source ?? ''))
    : undefined;
  if (caller)
    fail(
      `"${caller.name}" places "${def.name}" in its code and passes its ${had!.label || axisId} as ${had!.prop}, which would no longer reach it. Keep the axis on ${had!.prop}.`
    );
  def.variantAxes ??= {};
  // A new axis starts with a plain base option as its default, so placements keep the look they had and can choose the
  // new option (a picker needs two to choose between).
  const axis =
    own(def.variantAxes, axisId) ??
    (def.variantAxes[axisId] = {
      label: axisId.charAt(0).toUpperCase() + axisId.slice(1),
      default: 'default',
      options: op.variant === 'default' ? {} : { default: { label: 'Default' } }
    });
  if (op.axisLabel) axis.label = op.axisLabel.trim();
  axis.options[op.variant] = { ...(own(axis.options, op.variant) ?? {}), label: op.label.trim() };
  if (op.makeDefault) axis.default = op.variant;
  // Code takes the axis through the property its manifest names: the one given (a rename in the code follows it),
  // otherwise the one it has, otherwise the axis's own name.
  if (def.kind === 'code') axis.prop = op.prop ?? axis.prop ?? axisId;
  const problem = codeAxisProblems(def).find((p) => !wrong.has(problemKey(p)));
  if (problem) fail(`"${def.name}": ${problem.message.charAt(0).toUpperCase()}${problem.message.slice(1)}`);
  return {};
}

export function removeVariant(state: ProjectState, op: Op<'component.removeVariant'>): OpResult {
  const def = projectDef(state, op.definitionId);
  const found = findVariant(def, op.variant, op.axis);
  if ('error' in found) fail(found.error);
  // A placement inside another component that chooses this option through a property would lose it.
  for (const { node, owner } of instancesOf(state, def.id)) {
    const chosen = node.variants?.[found.axis];
    const parent = owner.kind === 'component' ? state.components[owner.id] : undefined;
    if (parent && isStateRef(chosen) && damagedState(parent, chosen.$state))
      fail(
        `"${parent.name}" chooses the ${found.axis} through its UI state "${chosen.$state}", which is damaged. Declare it again there first.`
      );
    const from = parent && isBindingRef(chosen) ? boundSchema(parent, node.id, chosen) : undefined;
    if (from?.type === 'enum' && from.options.some((o) => o.value === found.id))
      fail(
        `"${parent!.name}" can choose the ${found.axis} "${found.id}" through its "${from.label}" ${isStateRef(chosen) ? 'UI state' : 'choice'}. Remove that option there first.`
      );
  }
  // A part variable or a handle that belongs to the option would name one the component no longer has.
  const before = new Set(variableProblems(def));
  const axis = def.variantAxes![found.axis];
  const named = variableProblems(removedOption(def, found.axis, found.id)).find((p) => !before.has(p));
  if (named)
    fail(`"${def.name}": the ${found.axis} "${found.id}" can't be removed while one of its variables or handles belongs to it: ${named}`);
  delete axis.options[found.id];
  const left = Object.keys(axis.options);
  if (!left.length) delete def.variantAxes![found.axis];
  else if (axis.default === found.id) axis.default = left[0];
  if (!Object.keys(def.variantAxes!).length) delete def.variantAxes;
  for (const { node } of instancesOf(state, def.id)) {
    if (node.variants?.[found.axis] !== found.id) continue;
    delete node.variants[found.axis];
    if (!Object.keys(node.variants).length) delete node.variants;
  }
  return {};
}

export function setSlot(state: ProjectState, op: Op<'component.setSlot'>): OpResult {
  const def = projectDef(state, op.definitionId);
  if (!validId(op.slot)) fail(`Slot names must be camelCase identifiers ("${op.slot}").`);
  def.slots ??= {};
  // What the operation leaves out stays as it was; null takes it away.
  const next: SlotDef = { ...(own(def.slots, op.slot) ?? {}), label: op.label.trim() };
  const description = op.description?.trim();
  if (op.componentIds?.some((c) => !c.trim())) fail('Name each component the slot takes by its ID.');
  for (const [key, value] of [
    ['description', op.description === undefined ? undefined : description || null],
    ['categories', op.categories === undefined ? undefined : op.categories === null ? null : [...new Set(op.categories)]],
    [
      'componentIds',
      op.componentIds === undefined ? undefined : op.componentIds === null ? null : [...new Set(op.componentIds.map((c) => c.trim()))]
    ],
    ['primitives', op.primitives === undefined ? undefined : op.primitives === null ? null : [...new Set(op.primitives)]],
    ['max', op.max]
  ] as const) {
    if (value === null) delete next[key];
    else if (value !== undefined) (next as unknown as Record<string, unknown>)[key] = value;
  }
  // Where this design passes the slot's content on to a component inside it, that component's slot must still take
  // what it can now bring: measured before and after, so content already over a limit is never made worse.
  const forwards = Object.values(def.tree?.nodes ?? {}).flatMap((n) =>
    // Directly, or inside the fallback of another slot handed on there.
    n.kind !== 'instance'
      ? []
      : Object.keys(n.slots ?? {})
          .filter((k) =>
            slotChildren(n, k).some((c) =>
              subtreeIds(def.tree!, c).some(
                (id) => def.tree!.nodes[id]?.kind === 'slot' && (def.tree!.nodes[id] as { slot: string }).slot === op.slot
              )
            )
          )
          .map((k) => ({ inst: n, slot: k }))
  );
  const fillOf = (f: (typeof forwards)[number]) => {
    const decl = slotDecl(state, f.inst, f.slot);
    return decl ? { decl, fill: slotFill(state, def.tree!, slotChildren(f.inst, f.slot), decl, def) } : undefined;
  };
  const before = forwards.map(fillOf);
  def.slots[op.slot] = next;
  forwards.forEach((f, i) => {
    const now = fillOf(f);
    if (!now) return;
    // An inner slot already over its limit reports the same problem however much more it takes, so the save would not
    // notice more; anything else this change breaks there is refused when the whole edit is saved.
    const was = before[i];
    if (now.decl.max !== undefined && was && was.fill.count > now.decl.max && now.fill.count > was.fill.count)
      fail(`The “${now.decl.label}” slot it passes this content to holds at most ${now.decl.max}.`);
  });
  // Placements keep their content: a contract it no longer fits is refused until that content moves.
  for (const { node, owner, label } of instancesOf(state, def.id)) {
    const placed = node.slots?.[op.slot];
    if (!Array.isArray(placed) || !placed.length) continue;
    // Every tree a placement can sit in (a collection's layout too), as instancesOf found it.
    const tree = owner.kind === 'component' ? state.components[owner.id]?.tree : getTree(state, owner);
    if (!tree || slotDeclProblem(next)) continue;
    const design = owner.kind === 'component' ? state.components[owner.id] : undefined;
    const fill = slotFill(state, tree, placed, next, design);
    if (fill.refused)
      fail(`${label}: the “${next.label}” slot already holds ${fill.refused.what}, which it would no longer take. Move it out first.`);
    if (next.max !== undefined && fill.count > next.max)
      fail(`${label}: the “${next.label}” slot already holds more than ${next.max}. Move some of it out first.`);
  }
  return {};
}

/** `designReplaced`: the caller replaces the design's tree and parts itself (a rebuild), so they are left as they are. */
export function removeSlot(state: ProjectState, op: Op<'component.removeSlot'>, opts: { designReplaced?: boolean } = {}): OpResult {
  const def = projectDef(state, op.definitionId);
  if (!own(def.slots, op.slot)) fail(`"${def.name}" has no slot "${op.slot}".`);
  const filled = instancesOf(state, def.id).filter((u) => u.node.slots?.[op.slot]?.length);
  if (filled.length)
    fail(
      `The "${def.slots![op.slot].label}" slot has content in ${plural(filled.length, 'place')} (${[...new Set(filled.map((u) => u.label))].join(', ')}). Move or remove it first.`
    );
  // The placeholder that rendered the slot goes with it, and its fallback content, with the parts and variant styles
  // of that content.
  if (def.tree && !opts.designReplaced) {
    const removed = new Set<string>();
    for (const n of Object.values(def.tree.nodes)) {
      if (n.kind !== 'slot' || n.slot !== op.slot || removed.has(n.id)) continue;
      const info = findParent(def.tree, n.id);
      if (info) info.list.splice(info.index, 1);
      for (const id of subtreeIds(def.tree, n.id)) removed.add(id);
    }
    for (const id of removed) delete def.tree.nodes[id];
    for (const [pid, part] of Object.entries(def.parts))
      if (pid !== 'root' && removed.has(part.nodeId)) {
        delete def.parts[pid];
        dropPartOverrides(state, def.id, pid);
      }
    for (const { option: v } of variantOptions(def))
      for (const nid of Object.keys(v.styles ?? {})) if (removed.has(nid)) delete v.styles![nid];
  }
  delete def.slots![op.slot];
  if (!Object.keys(def.slots!).length) delete def.slots;
  for (const { node } of instancesOf(state, def.id)) {
    if (!node.slots || !(op.slot in node.slots)) continue;
    delete node.slots[op.slot];
    if (!Object.keys(node.slots).length) delete node.slots;
  }
  return {};
}

// ---------------------------------------------------------------------------
// UI state
// ---------------------------------------------------------------------------

/** The project-owned managed definition whose design UI state belongs to. */
function stateDef(state: ProjectState, id: string): ComponentDefinition & { tree: NonNullable<ComponentDefinition['tree']> } {
  const def = projectDef(state, id);
  if (def.kind !== 'managed' || !def.tree) fail(`"${def.name}" is a code component; it keeps its UI state in its source.`);
  return def as ComponentDefinition & { tree: NonNullable<ComponentDefinition['tree']> };
}

const STATE_USES: Partial<Record<BindField | 'stateAction', string>> = {
  when: 'shows only when it',
  unless: 'hides when it',
  variant: 'chooses a variant from it',
  stateAction: 'changes it'
};

/** "the Monthly button (changes it), the Annual panel (shows only when it)". */
function describeUsers(users: ReturnType<typeof stateUsers>): string {
  return users.map((u) => `${describeNode(u.node)} (${STATE_USES[u.field] ?? `reads it as its ${u.field}`})`).join(', ');
}

/**
 * Add a UI state variable, or change one. Every node that reads or changes it must still fit: a comparison with a
 * value it can hold, a nested variant whose options include all of its own, a button action of the right kind.
 */
export function setState(state: ProjectState, op: Op<'component.setState'>): OpResult {
  const def = stateDef(state, op.definitionId);
  checkStateName(def, op.state);
  if (!own(def.state, op.state) && Object.keys(def.state ?? {}).length >= MAX_UI_STATES)
    fail(`A component can have at most ${MAX_UI_STATES} UI state variables.`);
  const schema = normalizeUiState(op.schema, op.state);
  // A change that leaves out the label or the starting value keeps the ones the state has, where they still fit:
  // relabelling a choice never moves every placement to its first option.
  const prev = own(def.state, op.state);
  if ((op.schema.label === undefined || !op.schema.label.trim()) && typeof prev?.label === 'string' && prev.label.trim())
    schema.label = prev.label;
  if (
    prev &&
    op.schema.initial === undefined &&
    !damagedState(def, op.state) &&
    prev.type === schema.type &&
    (schema.type !== 'enum' || schema.options.some((o) => o.value === prev.initial))
  )
    schema.initial = prev.initial as never;
  const next = withState(def, op.state, schema);
  // An item state holds an item of one of the component's own lists.
  const declaration = uiStateProblem(next, op.state, schema);
  if (declaration) fail(`"${op.state}" cannot change this way: ${declaration}`);
  for (const site of bindingSites(next)) {
    if (!isStateRef(site.binding) || site.binding.$state !== op.state) continue;
    const problem = stateRefProblem(state, next, site, site.binding);
    if (problem) fail(`"${op.state}" cannot change this way: ${describeNode(site.node)} ${problem}`);
  }
  for (const n of Object.values(def.tree.nodes)) {
    if (n.kind !== 'link' || n.stateAction?.state !== op.state) continue;
    const problem = stateActionProblem(next, n.stateAction, n.id);
    if (problem) fail(`"${op.state}" cannot change this way: ${describeNode(n)} ${problem}`);
  }
  def.state = next.state;
  return {};
}

/** Remove a UI state variable that nothing reads or changes any more. */
export function removeState(state: ProjectState, op: Op<'component.removeState'>): OpResult {
  const def = stateDef(state, op.definitionId);
  const declared = own(def.state, op.state) ?? fail(`"${def.name}" has no UI state "${op.state}".`);
  const users = stateUsers(def, op.state);
  if (users.length)
    fail(`"${declared.label || op.state}" is still used by ${describeUsers(users)}. Unbind those or remove what they do first.`);
  delete def.state![op.state];
  if (!Object.keys(def.state!).length) delete def.state;
  return {};
}

/** Set or clear what a button in a component's design does to the component's UI state. Its link stays as it is. */
export function nodeSetStateAction(state: ProjectState, op: Op<'node.setStateAction'>): OpResult {
  if (op.owner.kind !== 'component') fail("Buttons change UI state only inside a component's design. Edit the component first.");
  const def = stateDef(state, op.owner.id);
  const node = getNode(def.tree, op.nodeId);
  if (node.kind !== 'link') fail(`${describeNode(node)} is not a button, so it cannot change UI state.`);
  if (op.action === null) {
    delete node.stateAction;
    return {};
  }
  if (node.clickAction !== undefined)
    fail(`${describeNode(node)} does something else when clicked. Clear that (clickAction null) before it changes UI state.`);
  const action = clone(op.action) as StateAction;
  if (damagedState(def, action.state))
    fail(`The UI state "${action.state}" of "${def.name}" is damaged. Declare it again with component.setState first.`);
  const problem = stateActionProblem(def, action, node.id);
  if (problem) fail(`${describeNode(node)} ${problem}`);
  node.stateAction = action;
  return {};
}

// ---------------------------------------------------------------------------
// Bindings
// ---------------------------------------------------------------------------

const FIELD_KINDS: Record<BindField, GraphNode['kind'][] | null> = {
  text: ['text'],
  image: ['image'],
  fallbackAlt: ['image'],
  link: ['link', 'element', 'text'],
  label: ['link'],
  appearance: ['link'],
  icon: ['icon', 'link'],
  iconPosition: ['link'],
  ariaLabel: ['element', 'icon', 'link'],
  datetime: ['text'],
  tag: ['element', 'text'],
  action: ['element'],
  list: ['repeat'],
  // Set with the rest of the filter (component.upsert); node.setBinding cannot name it.
  filter: ['repeat'],
  prop: ['instance'],
  variant: ['instance'],
  when: null,
  unless: null
};
const APPEARANCES = ['primary', 'secondary', 'text', 'light', 'link', 'plain'];

/** The literal a field keeps when it is unbound: the bound property's current default where it fits. */
function literalFor(field: BindField, node: GraphNode, schema: PropSchema | undefined, nested: PropSchema | undefined): unknown {
  const d = schema?.default;
  switch (field) {
    case 'text':
      if (node.kind === 'text' && node.rich) return toRichText(d);
      return Array.isArray(d) ? richTextToPlain(toRichText(d)) : String(d ?? '');
    case 'label':
      return String(d ?? '');
    case 'appearance':
      return APPEARANCES.includes(String(d)) ? String(d) : 'primary';
    case 'icon':
      // A button showed no icon while its property was empty, and keeps showing none.
      if (node.kind === 'link' && !(typeof d === 'string' && d.trim())) return undefined;
      // A library SVG (#2112) stays the one the property showed.
      return typeof d === 'string' && (/^[a-z0-9-]{1,40}$/.test(d) || parseAssetIcon(d) !== undefined) ? d : 'sparkles';
    case 'image':
      return schema?.type === 'image' ? clone(d) : { assetId: null, alt: '' };
    case 'link':
      // A card without a destination is just its container.
      // So are a text's words: plain words.
      if (node.kind === 'element' || node.kind === 'text')
        return schema?.type === 'link' && (d as { type?: string })?.type !== 'none' ? clone(d) : undefined;
      return schema?.type === 'link' ? clone(d) : { type: 'none', target: '' };
    case 'ariaLabel':
      return typeof d === 'string' && d.trim() ? d : undefined;
    // The date the text stated by default stays its date; anything else leaves the text undated.
    case 'datetime':
      return isDateFieldValue(typeof d === 'string' ? d.trim() : d, true) ? (d as string).trim() : undefined;
    case 'iconPosition':
      return (ICON_POSITIONS as unknown[]).includes(d) ? d : undefined;
    case 'action':
      // Explicitly nothing: without an action, a destination the container keeps would make it a card again.
      return (ELEMENT_ACTIONS as unknown[]).includes(d) ? d : 'none';
    case 'tag': {
      const tags: readonly string[] = node.kind === 'text' ? TEXT_TAGS : ELEMENT_TAGS;
      return typeof d === 'string' && tags.includes(d) ? d : node.kind === 'text' ? 'p' : 'div';
    }
    case 'prop':
      return clone(schema && nested && schema.type === nested.type ? d : nested?.default);
    default:
      return undefined;
  }
}

/**
 * node.setBinding in a collection's layout: an element (or a section placed there) shows one of the entry's fields,
 * or stops showing it and keeps an empty value of its own. Only entry fields can be bound there.
 */
function templateSetBinding(state: ProjectState, op: Op<'node.setBinding'>): OpResult {
  const collection = Object.hasOwn(state.collections ?? {}, op.owner.id)
    ? state.collections[op.owner.id]
    : fail(`Collection "${op.owner.id}" does not exist.`);
  return entrySetBinding(state, op, { tree: collection.settings.template, collection, read: '$entry' });
}

/**
 * node.setBinding on an element inside a collection loop (see ./collection-sources), in any tree: it shows a field of
 * each row's entry (`{ $item: field }`), or stops showing it. Undefined when the edit is not one of those.
 */
function loopSetBinding(state: ProjectState, op: Op<'node.setBinding'>): OpResult | undefined {
  const b = op.binding;
  if (b !== null && !('$item' in b)) return undefined;
  // A theme's design is edited only once forked (refused below, as any edit of it is).
  if (op.owner.kind === 'component' && state.components[op.owner.id]?.owner !== 'project') return undefined;
  const tree = getTree(state, op.owner);
  const loop = loopMembers(tree).get(op.nodeId);
  if (!loop) return undefined;
  if (b === null) {
    // Unbinding what a row reads; anything else on the element is the tree's own to unbind.
    const node = getNode(tree, op.nodeId);
    const holder = (op.field === 'prop' ? (node as InstanceNode).props : node) as Record<string, unknown> | undefined;
    const current = holder?.[op.field === 'prop' ? (op.prop ?? '') : op.field];
    const condition = op.field === 'when' || op.field === 'unless';
    // A row's condition that is not set has nothing to clear (Entry content clears the other test's with each rule).
    if (condition && current === undefined && op.eq === undefined && op.ne === undefined) return {};
    const ref = condition ? conditionRef(current) : current;
    if (!(isBinding(ref) && '$item' in ref)) return undefined;
  }
  const loopNode = getNode(tree, loop.id);
  const scope =
    loopScope(state, op.owner, loop) ??
    fail(
      `${describeNode(loopNode)} ${isEntryListLoop(loop) ? 'repeats a list field the entries do not have. Choose one of their list fields first.' : 'shows a collection the project does not have. Choose its collection first.'}`
    );
  const collection =
    scope.collection ??
    (Object.hasOwn(state.collections, op.owner.id) ? state.collections[op.owner.id] : fail(`Collection "${op.owner.id}" does not exist.`));
  return entrySetBinding(state, op, { tree, collection, read: '$item', scope });
}

/**
 * node.setBinding reading an entry: the entry a layout is shown for (`$entry`), or a row of a loop (`$item`): a
 * collection loop's entry, or a row of the entry's list field (`scope`).
 */
function entrySetBinding(
  state: ProjectState,
  op: Op<'node.setBinding'>,
  at: { tree: NodeTree; collection: Collection; read: '$entry' | '$item'; scope?: RowScope }
): OpResult {
  const { collection, scope } = at;
  const readField = (b: object): string => String((b as Record<string, unknown>)[at.read]);
  const schemaOf = (f: string) =>
    scope ? scope.field(f) : at.read === '$item' ? rowFieldSchema(collection, f) : entryFieldSchema(collection, f);
  const node = getNode(at.tree, op.nodeId);
  const field = op.field as BindField;
  const kinds = FIELD_KINDS[field];
  if (kinds && !kinds.includes(node.kind)) fail(`${describeNode(node)} has no "${field}" to bind.`);
  if (field === 'link' && node.kind === 'text' && node.rich)
    fail(`${describeNode(node)} is rich text, which links its words span by span. Only plain text leads somewhere as a whole.`);
  if (!ENTRY_CONTENT_FIELDS.has(field))
    fail(
      `A layout's ${field === 'list' ? 'repeats' : field === 'variant' ? 'section variants' : `${field}s`} are the same for every entry; only content can show an entry's fields.`
    );
  const condition = field === 'when' || field === 'unless';
  if (op.eq !== undefined && op.ne !== undefined) fail('A condition compares with "eq" or "ne", not both.');
  if ((op.eq !== undefined || op.ne !== undefined) && (!condition || op.binding === null))
    fail('Only a "when" or "unless" binding compares its value, with "eq" or "ne".');
  let nested: PropSchema | undefined;
  if (field === 'prop') {
    if (!op.prop) fail('Name the property of the placed section to bind with "prop".');
    const nd = state.components[(node as InstanceNode).definitionId];
    nested = own(nd?.properties, op.prop) ?? fail(`"${nd?.name ?? 'This component'}" has no property "${op.prop}".`);
  }
  const holder = (field === 'prop' ? (node as InstanceNode).props : node) as Record<string, unknown>;
  const key = field === 'prop' ? op.prop! : field;
  const current = holder[key];
  if (op.binding === null) {
    if (condition || field === 'fallbackAlt') delete holder[key];
    else if (isBindingRef(current)) {
      // What is left is empty, never one entry's value: the layout is every entry's.
      const literal = field === 'prop' ? clone(nested?.default) : literalFor(field, node, undefined, nested);
      if (literal === undefined) delete holder[key];
      else holder[key] = literal;
    }
    // What the field read until now, so the run's report can say what it was disconnected from.
    return isBindingRef(current) ? { cleared: clone(current) } : {};
  }
  const b = op.binding;
  if (at.read === '$entry' && !isEntryBinding(b))
    fail(
      `A collection's layout shows the entry's fields: bind to { "$entry": field }. Properties, list items and UI state belong to components.`
    );
  if (at.read === '$item' && !('$item' in b && Object.keys(b).length === 1))
    fail(
      scope?.list
        ? 'An element of a repeated list shows a field of each row: bind to { "$item": field }.'
        : 'An element of a collection loop shows a field of each entry: bind to { "$item": field }.'
    );
  const read = readField(b);
  const schema =
    schemaOf(read) ??
    fail(
      scope?.list
        ? `Rows of “${scope.list.label}” have no field "${read.slice(0, 60)}"${Object.keys(scope.list.fields ?? {}).length ? `: use ${Object.keys(scope.list.fields).join(', ')}` : ''}.`
        : `Entries of ${collection.settings.name} have no field "${read.slice(0, 60)}".`
    );
  // Where a form sends what visitors write is the site's own, never an entry's: its service, its setting, or a design's
  // property that passes one of them on. Said before whether the field would fit, since no field ever may.
  if (field === 'prop' && formDestinationLookup(state)((node as InstanceNode).definitionId, op.prop!))
    fail(
      `${describeNode(node)} cannot take where it sends what visitors write (“${own(state.components[(node as InstanceNode).definitionId]?.properties, op.prop!)?.label ?? op.prop}”) from “${schema.label}”: a form's destination is set on the form, never read from an entry.`
    );
  if (schema.type === 'enum' && !Array.isArray((schema as { options?: unknown }).options))
    fail(`"${schema.label}" is damaged: it has no choices. Set its choices in the collection's settings first.`);
  if (field === 'datetime' && !(scope ? scope.date(read) : isEntryDateField(collection, read)))
    fail(
      `"${schema.label}" is not a date: a text can state the publication date (publishedAt), the last update (updatedAt) or a date field.`
    );
  const ok = acceptedTypes(node, field, nested);
  if (ok && !ok.includes(schema.type))
    fail(
      `"${schema.label}" cannot be shown as ${field === 'prop' ? `"${op.prop}"` : `the ${field}`}: it needs a ${ok.join(' or ')} field.`
    );
  const choice = entryChoiceProblem(schema, nested);
  if (choice) fail(`"${schema.label}" ${choice}`);
  // A list field's rows fill any list, each item field from the cell the map names (shared/entry-list-binding.ts); a
  // gallery's photos fill a list of pictures, item by item; a list filled from a collection shows its entries instead.
  const rows = at.read === '$entry' && field === 'prop' ? entryListField(collection, read) : undefined;
  const map = rows ? listBindingMap(rows, nested, b as EntryBinding) : undefined;
  if (Object.hasOwn(b, 'fields') && !rows)
    fail(`Only a placed section's list showing the rows of a list field names the cell that fills each item field ("fields").`);
  if (field === 'prop' && schema.type === 'list') {
    const fit = rows
      ? listBindingProblem(rows, nested, map)
      : ((scope?.list ? null : entryRowsBindingProblem(collection, read)) ??
        (scope?.list ? galleryFitProblem(schema, nested) : rowListFitProblem(read, schema, nested)));
    if (fit) fail(fit);
    if (own((node as InstanceNode).listSources, op.prop!) !== undefined)
      fail(
        `${describeNode(node)} shows entries of a collection as “${nested?.label ?? op.prop}”. Disconnect it from the collection first.`
      );
  }
  const comparison =
    op.eq !== undefined
      ? ({ ref: clone(b), eq: op.eq } as Comparison)
      : op.ne !== undefined
        ? ({ ref: clone(b), ne: op.ne } as Comparison)
        : undefined;
  const compared = comparison ? (scope ? scope.comparison(read) : entryComparisonProblem(collection, read)) : null;
  if (compared) fail(compared);
  const problem = bindingProblem(
    state,
    { node, field, prop: op.prop, comparison },
    rows && map ? mappedListProp(rows, nested, map) : scope?.list ? schema : rowListSchema(read, schema, nested)
  );
  if (problem) fail(`${describeNode(node)} ${problem}`);
  // The map is kept as it is read now, so a cell added later under an item field's name never starts filling it.
  holder[key] = comparison ?? (rows && map ? { $entry: read, fields: { ...map } } : clone(b));
  return {};
}

export function nodeSetBinding(state: ProjectState, op: Op<'node.setBinding'>): OpResult {
  // A button that copies or calls an endpoint goes nowhere: a bound link could give it somewhere to go.
  if (op.field === 'link' && op.binding !== null) {
    let n: GraphNode | undefined;
    try {
      n = getTree(state, op.owner).nodes[op.nodeId];
    } catch {
      // A missing owner is refused below, as ever.
    }
    if (n?.kind === 'link' && n.clickAction !== undefined)
      fail(`${describeNode(n)} does something else when clicked. Clear that (clickAction null) before binding its link.`);
  }
  // Inside a collection loop an element reads each row's entry, in any tree.
  const looped = loopSetBinding(state, op);
  if (looped) return looped;
  if (op.owner.kind === 'template') return templateSetBinding(state, op);
  if (op.owner.kind !== 'component') fail('Bindings only exist inside component definitions. Edit the component first.');
  const def = projectDef(state, op.owner.id);
  if (def.kind !== 'managed' || !def.tree) fail(`"${def.name}" is a code component; its properties are used in source.`);
  const node = getNode(def.tree, op.nodeId);
  const field = op.field as BindField;
  const kinds = FIELD_KINDS[field];
  if (kinds && !kinds.includes(node.kind)) fail(`${describeNode(node)} has no "${field}" to bind.`);
  if (field === 'link' && node.kind === 'text' && node.rich)
    fail(`${describeNode(node)} is rich text, which links its words span by span. Only plain text leads somewhere as a whole.`);
  const condition = field === 'when' || field === 'unless';
  if (op.eq !== undefined && op.ne !== undefined) fail('A condition compares with "eq" or "ne", not both.');
  if ((op.eq !== undefined || op.ne !== undefined) && (!condition || op.binding === null))
    fail('Only a "when" or "unless" binding compares its value, with "eq" or "ne".');
  let nested: PropSchema | undefined;
  if (field === 'prop') {
    if (!op.prop) fail('Name the nested property to bind with "prop".');
    const nd = state.components[(node as InstanceNode).definitionId];
    nested = own(nd?.properties, op.prop) ?? fail(`"${nd?.name ?? 'This component'}" has no property "${op.prop}".`);
    // A computed list is filled from a collection's entries where it is placed; handing it items would replace them.
    if (op.binding !== null && nested.type === 'list' && nested.feed)
      fail(`"${nested.label}" of "${nd!.name}" fills itself from a collection's entries and cannot be bound to a property.`);
  }
  const nestedDef = node.kind === 'instance' ? state.components[node.definitionId] : undefined;
  const axis = field === 'variant' ? (op.axis ?? fail('Name the variant axis to bind with "axis".')) : undefined;
  const axisDef =
    axis !== undefined
      ? (axesOf(nestedDef ?? {}).find(([a]) => a === axis)?.[1] ??
        fail(`"${nestedDef?.name ?? 'This component'}" has no variant axis "${axis}".`))
      : undefined;
  const inst = node as InstanceNode;
  const holder = (field === 'prop' ? inst.props : field === 'variant' ? (inst.variants ?? {}) : node) as Record<string, unknown>;
  const key = field === 'prop' ? op.prop! : (axis ?? field);
  const current = holder[key];
  if (op.binding === null) {
    if (condition || field === 'fallbackAlt') delete holder[key];
    else if (field === 'list') fail('Repeated items always come from a list property. Remove the repeat instead.');
    else if (field === 'variant' && isBindingRef(current)) {
      // The placement keeps the option the property showed by default, where the nested component has it.
      const d = boundSchema(def, node.id, current)?.default;
      if (typeof d === 'string' && Object.hasOwn(axisDef!.options, d)) holder[key] = d;
      else delete holder[key];
      if (inst.variants && !Object.keys(inst.variants).length) delete inst.variants;
    } else if (isBindingRef(current)) {
      // A field the node may leave out (a card destination, an accessible name) goes when nothing usable is left.
      // State read where content belongs (a hand edit) leaves the value it starts at.
      const literal = literalFor(field, node, boundSchema(def, node.id, current), nested);
      if (literal === undefined) delete holder[key];
      else holder[key] = literal;
    }
    return isBindingRef(current) ? { cleared: clone(current) } : {};
  }
  const b = op.binding;
  if ('$item' in b && field === 'list') fail('A repeat must use a list property ($prop), not a list item field.');
  if ('$state' in b) {
    if (!STATE_FIELDS.has(field))
      fail(
        `${describeNode(node)} cannot read UI state as its ${field}: only "when", "unless" and a nested component's "variant" read UI state.`
      );
    if (!own(def.state, b.$state)) fail(`"${def.name}" has no UI state "${b.$state}". Add it with component.setState first.`);
  }
  const schema = boundSchema(def, node.id, b);
  if (!schema) {
    if ('$state' in b) fail(`The UI state "${b.$state}" of "${def.name}" is damaged. Declare it again with component.setState.`);
    if ('$prop' in b && b.field !== undefined && own(def.properties, b.$prop)) {
      const p = def.properties[b.$prop];
      fail(
        p.type === 'object'
          ? `"${p.label}" has no field "${b.field}". Fields: ${Object.keys(p.fields).join(', ')}.`
          : `"${p.label}" is not an object property, so it has no field "${b.field}".`
      );
    }
    if ('$prop' in b) fail(`"${def.name}" has no property "${b.$prop}". Add it with component.setPropSchema first.`);
    if ('$entry' in b) fail('Only a collection layout reads entry fields.');
    fail(enclosingList(def, node.id) ? `The list has no field "${b.$item}".` : 'Only elements inside a repeat can show list item fields.');
  }
  const ok = acceptedTypes(node, field, nested);
  const what = '$state' in b ? 'state' : 'property';
  if (ok && !ok.includes(schema.type))
    fail(
      `A ${schema.type} ${what} cannot be used as ${field === 'prop' ? `"${op.prop}"` : `the ${field}`}. It needs a ${ok.join(' or ')} ${what}.`
    );
  if (field === 'list' && '$prop' in b && enclosingRepeatProp(def, node.id) === b.$prop)
    fail('A repeat cannot repeat the list it is already inside.');
  const comparison =
    op.eq !== undefined
      ? ({ ref: clone(b), eq: op.eq } as Comparison)
      : op.ne !== undefined
        ? ({ ref: clone(b), ne: op.ne } as Comparison)
        : undefined;
  const site = { node, field, prop: axis ?? op.prop, comparison };
  const problem = '$state' in b ? stateRefProblem(state, def, site, b) : bindingProblem(state, site, schema);
  if (problem) fail(`${describeNode(node)} ${problem}`);
  const before = holder[key];
  holder[key] = comparison ?? clone(b);
  if (field === 'prop') dropDetailKeeps(inst, op.prop!);
  if (field === 'variant') inst.variants = holder as Record<string, string>;
  if (field === 'list') {
    // Everything inside the repeat that shows an item field must find it, with a fitting type, in the new list.
    for (const site of bindingSites(def)) {
      if (!('$item' in site.binding) || !isInside(def, site.node.id, node.id)) continue;
      const f = boundSchema(def, site.node.id, site.binding);
      const nestedSchema =
        site.field === 'prop' ? state.components[(site.node as InstanceNode).definitionId]?.properties[site.prop!] : undefined;
      const ok = acceptedTypes(site.node, site.field, nestedSchema);
      if (!f || (ok && !ok.includes(f.type)) || bindingProblem(state, site, f)) {
        holder[key] = before;
        fail(
          `${describeNode(site.node)} inside the repeat shows "${site.binding.$item}", which "${(b as { $prop: string }).$prop}" items do not have${f ? ' in a fitting type' : ''}.`
        );
      }
    }
  }
  return {};
}

/** Whether `nodeId` sits below `ancestorId` in a definition's tree. */
function isInside(def: ComponentDefinition, nodeId: string, ancestorId: string): boolean {
  let cur = findParent(def.tree!, nodeId);
  while (cur?.parentId) {
    if (cur.parentId === ancestorId) return true;
    cur = findParent(def.tree!, cur.parentId);
  }
  return false;
}
